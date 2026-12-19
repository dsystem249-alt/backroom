import { AppError, MarketError, J, nowIso, addMs, MIN, DAY, money } from '../lib/util.js';
import { MARKETS } from './markets.js';
import { Ext } from './ext.js';

const OPEN = "('queued','running','needs_you','blocked')";
const name = m => MARKETS[m]?.short || MARKETS[m]?.name || m || 'Backroom';
const BACKOFF = 20e3; // 20s, 40s, 80s ... capped at 30 minutes
const SYNC = ['sync_orders', 'sync_listings', 'sync_offers', 'sync_messages'];
export const JOB_LABEL = { publish: 'List', update: 'Update', delist: 'Remove', set_quantity: 'Change quantity', verify: 'Check listing', sync_orders: 'Get orders', sync_listings: 'Check listings', sync_offers: 'Get offers', sync_messages: 'Get messages', ship: 'Mark shipped', offer_respond: 'Answer offer', message_send: 'Send message', offers_to_likers: 'Send offers to likers', share_session: 'Share listings' };

/** Durable work queue. Every marketplace action goes through here so it survives restarts, retries safely and leaves a history. */
export class Jobs {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.timer = null; this.running = null; this.recover(); }
  /** Everything the browser extension needs to help with one waiting task. */
  task(id) { return (this.ctx.ext ||= new Ext(this.ctx)).shape(this.row(id)); }
  /** Work that was cut off by a crash or shutdown goes back in line, flagged so the handler checks the marketplace before acting again. */
  recover() { for (const j of this.db.all("SELECT * FROM jobs WHERE status='running'")) { this.db.update('jobs', j.id, { status: 'queued', run_at: nowIso(), payload: { ...J(j.payload), interrupted: true } }); this.log(j.id, 'Backroom stopped during this step. Checking before trying again.'); } }
  log(id, message) { this.db.insert('job_log', { job_id: id, at: nowIso(), message: String(message).slice(0, 1000) }); }
  row(id) { const r = this.db.get('SELECT * FROM jobs WHERE id=?', id); if (!r) throw new AppError('That task doesn’t exist.', 404); return r; }
  /** Is this built-in automation on? Missing row = on, and pausing everything leaves these on, because they protect against double sales. */
  auto(key) { const r = this.db.get('SELECT enabled FROM automations WHERE key=?', key); return r ? !!r.enabled : true; }
  add(type, { marketplace = null, listing_id = null, item_id = null, order_id = null, payload = {}, dedupe = null, priority = 5, run_at, max_attempts = 5 } = {}) {
    if (dedupe) { const ex = this.db.get(`SELECT * FROM jobs WHERE dedupe_key=? AND status IN ${OPEN}`, dedupe); if (ex) {
      // A change requested while the same job is mid-flight must not be lost: run it once more afterwards.
      if (ex.status === 'running' && ['update', 'set_quantity'].includes(type)) this.db.update('jobs', ex.id, { payload: { ...J(ex.payload), again: true } }); else if (ex.status === 'needs_you' && !J(ex.payload).restore_review && ['update', 'set_quantity'].includes(type)) { this.db.update('jobs', ex.id, { status: 'queued', run_at: nowIso(), payload: { ...J(ex.payload), ...payload } }); this.wake(); } return { ...this.row(ex.id), existed: true }; } }
    const id = this.db.insert('jobs', { type, marketplace, listing_id, item_id, order_id: order_id || null, payload, dedupe_key: dedupe, priority, run_at: run_at || nowIso(), max_attempts, created_at: nowIso() }); this.ctx.emit('jobs'); this.wake(); return this.row(id);
  }
  wake() { if (this.timer && !this.poked) { this.poked = true; setTimeout(() => { this.poked = false; if (!this.ctx.closed && this.timer) this.tick().catch(() => {}); }, 50).unref?.(); } }
  start() { if (!this.timer) { this.recover(); this.timer = setInterval(() => this.tick().catch(() => {}), 5000); this.timer.unref?.(); this.wake(); } }
  stop() { clearInterval(this.timer); this.timer = null; return this.running || Promise.resolve(); }
  /** Run everything that is due. One job at a time per marketplace; marketplaces run side by side. */
  tick() { if (this.ctx.closed) return Promise.resolve(); return this.running ||= this.drain().finally(() => { this.running = null; }); }
  async drain() {
    for (let i = 0; i < 1000 && !this.ctx.closed; i++) {
      const due = this.db.all("SELECT * FROM jobs WHERE status='queued' AND run_at<=? ORDER BY priority, run_at, id LIMIT 400", nowIso()); if (!due.length) return; const seen = new Set(), now = [];
      for (const j of due) { const k = j.marketplace || '-'; if (!seen.has(k)) { seen.add(k); now.push(j); } } await Promise.all(now.map(j => this.exec(j)));
    }
  }
  async exec(j) {
    const p = J(j.payload);
    if (j.marketplace && this.ctx.connections.row(j.marketplace).status === 'expired') { this.db.update('jobs', j.id, { status: 'blocked', last_error: `Sign in to ${name(j.marketplace)} again to continue.` }); this.log(j.id, 'Waiting for you to sign in again'); this.ctx.emit('jobs'); return; }
    if (!this.db.run("UPDATE jobs SET status='running', attempts=attempts+1, started_at=? WHERE id=? AND status='queued'", nowIso(), j.id).changes) return; j = this.row(j.id); this.log(j.id, `Started (try ${j.attempts})`); this.ctx.emit('jobs');
    try {
      const r = await this[`do_${j.type}`](j, p) || {}; if (this.ctx.closed) return; if (r.api !== false && j.marketplace && !r.needsYou && !r.cancel) this.ctx.connections.ok(j.marketplace, { sync: SYNC.includes(j.type) });
      if (r.needsYou) this.needsYou(j, r); else if (r.cancel) this.close(j.id, 'cancelled', r.cancel);
      else { this.close(j.id, 'succeeded', r.message || 'Done', r.result); if (J(this.row(j.id).payload).again) { const l = this.db.get('SELECT * FROM listings WHERE id=?', j.listing_id); if (l) this.ctx.listings.syncItem(l.item_id); } }
    } catch (e) { if (this.ctx.closed) return; this.failed(this.row(j.id), e); }
  }
  failed(j, e) {
    const kind = e instanceof MarketError ? e.kind : e instanceof AppError ? 'fatal' : 'retry', msg = e instanceof MarketError || e instanceof AppError ? e.message : /fetch failed|network|timeout|aborted|ECONN|ENOTFOUND/i.test(`${e.message} ${e.cause?.code || ''}`) ? `Couldn’t reach ${name(j.marketplace)}.` : `Something went wrong: ${e.message}`;
    if (!(e instanceof MarketError || e instanceof AppError) && process.env.BACKROOM_DEBUG) console.error(e); this.log(j.id, msg);
    if (kind === 'auth') { this.db.update('jobs', j.id, { status: 'blocked', attempts: Math.max(0, j.attempts - 1), last_error: msg }); this.ctx.connections.expired(j.marketplace, msg); this.ctx.emit('jobs'); return; }
    if (e.uncertain) { this.db.update('jobs', j.id, { payload: { ...J(this.row(j.id).payload), uncertain: true } }); } if (j.marketplace && kind !== 'fatal' && !e.mismatch) this.ctx.connections.trouble(j.marketplace, msg); const p = J(this.row(j.id).payload);
    if (kind === 'rate' && (p.rate || 0) < 20) { this.db.update('jobs', j.id, { status: 'queued', attempts: Math.max(0, j.attempts - 1), run_at: addMs(e.retryAfterMs || 5 * MIN), last_error: msg, payload: { ...p, rate: (p.rate || 0) + 1 } }); this.ctx.emit('jobs'); return; }
    if (kind !== 'fatal' && j.attempts < j.max_attempts) { const wait = Math.min(30 * MIN, BACKOFF * 2 ** (j.attempts - 1)); this.db.update('jobs', j.id, { status: 'queued', run_at: addMs(wait), last_error: msg }); if (j.listing_id) this.db.update('listings', j.listing_id, { error: msg }); this.log(j.id, `Trying again in ${wait < MIN ? `${Math.round(wait / 1000)} seconds` : `${Math.round(wait / MIN)} minutes`}`); this.ctx.emit('jobs'); return; }
    this.close(j.id, 'failed', msg); this.gaveUp(j, msg);
  }
  /** Out of retries. Say so loudly and leave the listing marked, never pretend. */
  gaveUp(j, msg) {
    const L = this.ctx.listings, N = this.ctx.notify, l = j.listing_id && this.db.get('SELECT l.*, i.title it FROM listings l JOIN items i ON i.id=l.item_id WHERE l.id=?', j.listing_id), mk = name(j.marketplace), link = l ? `#/inventory/${l.item_id}` : '#/activity';
    if (l && (j.type === 'delist' || j.type === 'set_quantity')) {
      L.set(l.id, { status: 'attention', error: msg }, j.type === 'delist' ? 'Removal failed' : 'Quantity change failed', msg);
      N.send('delist_failed', j.type === 'delist' ? `Couldn’t remove ${l.it} from ${mk}` : `Couldn’t change the quantity of ${l.it} on ${mk}`, { body: `${msg} ${J(j.payload).sale ? 'It already sold elsewhere, so remove it yourself now to avoid selling it twice.' : 'Open the listing to fix it, or try again.'}`, link, key: `delist:${l.id}` });
    } else if (l && j.type === 'publish') { L.set(l.id, { status: 'failed', error: msg }, 'Listing failed', msg); N.send('sync_failed', `${l.it} didn’t post to ${mk}`, { body: L.whereElse(l.item_id, msg), link: `#/by-hand/${l.id}`, key: `publish:${l.id}` }); }
    else if (l && j.type === 'update') { L.set(l.id, { status: 'attention', error: msg }, 'Update failed', msg); N.send('sync_failed', `Couldn’t update ${l.it} on ${mk}`, { body: msg, link, key: `sync:${l.id}` }); }
    else if (j.type === 'ship') { N.send('sync_failed', `${mk} wasn’t told an order shipped`, { body: `${msg} Add the tracking number on ${mk} yourself.`, link: `#/orders/${j.order_id}`, key: `shipjob:${j.order_id}` }); }
    else if (j.type === 'offer_respond') { this.ctx.offers.responseFailed(J(j.payload).offer_id, msg); N.send('sync_failed', `Your answer to an offer didn’t go through on ${mk}`, { body: msg, link: '#/offers', key: `offerjob:${J(j.payload).offer_id}` }); }
    else if (j.type === 'message_send') { this.ctx.messages.sendFailed(J(j.payload).message_id); N.send('sync_failed', `Your message didn’t send on ${mk}`, { body: msg, link: `#/messages/${J(j.payload).conversation_id}`, key: `msgjob:${J(j.payload).message_id}` }); }
    else if (!SYNC.includes(j.type)) N.send('sync_failed', `${JOB_LABEL[j.type]} failed on ${mk}`, { body: msg, link, key: `jobfail:${j.type}:${j.marketplace}` });
  }
  needsYou(j, r) {
    // Removal was asked for while this was being prepared. Nothing has been posted yet, so just close it.
    const ask = j.type === 'publish' && J(this.ctx.listings.row(j.listing_id).meta).end_requested;
    if (ask) { this.db.update('jobs', j.id, { status: 'needs_you' }); this.ctx.listings.end([j.listing_id], ask.reason, { orderId: ask.orderId, sale: ask.sale }); return; }
    this.db.update('jobs', j.id, { status: 'needs_you', url: r.url || null, instructions: r.instructions || '', last_error: null }); this.log(j.id, 'Waiting for you'); const l = j.listing_id && this.db.get('SELECT l.*, i.title it FROM listings l JOIN items i ON i.id=l.item_id WHERE l.id=?', j.listing_id), sale = J(j.payload).sale;
    const title = sale && j.type === 'delist' ? `Remove ${l.it} from ${name(j.marketplace)} now` : l ? `${JOB_LABEL[j.type]}: ${l.it} on ${name(j.marketplace)}` : `${JOB_LABEL[j.type]} on ${name(j.marketplace)}`;
    if (this.ctx.handsfree?.will(this.row(j.id)) && this.ctx.handsfree.browserSeen()) return this.ctx.emit('jobs'); // the browser will do it; problems are announced then
    this.ctx.notify.send(sale && j.type === 'delist' ? 'duplicate_risk' : 'needs_you', title, { body: sale && j.type === 'delist' ? `It already sold elsewhere. ${name(j.marketplace)} can’t be updated automatically, so this one needs you.` : r.instructions || '', link: j.type === 'publish' && l ? `#/by-hand/${l.id}` : '#/listings?view=tasks', key: `job:${j.id}` }); this.ctx.emit('jobs');
  }
  close(id, status, message, result) {
    this.db.update('jobs', id, { status, finished_at: nowIso(), ...(status === 'failed' ? { last_error: message } : status === 'succeeded' ? { last_error: null } : {}), ...(result !== undefined ? { result } : {}) }); this.log(id, message); this.ctx.notify.resolve(`job:${id}`);
    if (status === 'succeeded') { const j = this.row(id), p = J(j.payload); if (j.type === 'ship') this.ctx.notify.resolve(`shipjob:${j.order_id}`); if (p.offer_id) this.ctx.notify.resolve(`offerjob:${p.offer_id}`); if (p.message_id) this.ctx.notify.resolve(`msgjob:${p.message_id}`); this.ctx.notify.resolve(`jobfail:${j.type}:${j.marketplace}`); } this.ctx.emit('jobs');
  }
  cancelFor(listingId, types, why, exceptId) { const t = types && [].concat(types); for (const j of this.db.all("SELECT * FROM jobs WHERE listing_id=? AND status IN ('queued','needs_you','blocked')", listingId)) if ((!t || t.includes(j.type)) && j.id !== exceptId) this.close(j.id, 'cancelled', why); }
  /** A publish that failed without a clear answer may still have created a live listing. */
  maybePublished(listingId) { return !!this.db.get("SELECT 1 x FROM jobs WHERE listing_id=? AND type='publish' AND status='failed' AND json_extract(payload,'$.uncertain')=1", listingId); }
  /** Sign-in works again or an outage ended: release waiting work, and give failed removals another go since they risk double sales. */
  unblock(mp) {
    const a = this.db.run("UPDATE jobs SET status='queued', run_at=?, last_error=NULL WHERE marketplace=? AND status='blocked'", nowIso(), mp).changes; let b = 0;
    for (const l of this.db.all("SELECT id FROM listings WHERE marketplace=? AND status='attention'", mp)) { const j = this.db.get('SELECT * FROM jobs WHERE listing_id=? ORDER BY id DESC LIMIT 1', l.id); if (j?.status === 'failed' && ['delist', 'set_quantity'].includes(j.type)) { this.retry(j.id); b++; } }
    if (a) this.wake(); this.ctx.emit('jobs'); return Number(a) + b;
  }
  retry(id) {
    const j = this.row(id); if (j.status === 'blocked' && this.ctx.connections.row(j.marketplace).status === 'expired') throw new AppError(`Sign in to ${name(j.marketplace)} again first.`, 409, { code: 'auth' });
    if (!['failed', 'cancelled', 'blocked', 'queued'].includes(j.status)) throw new AppError('This task isn’t waiting to be retried.', 409);
    if (j.dedupe_key && j.status !== 'queued') { const o = this.db.get(`SELECT id FROM jobs WHERE dedupe_key=? AND status IN ${OPEN} AND id!=?`, j.dedupe_key, id); if (o) return this.get(o.id); }
    if (j.listing_id && ['failed', 'cancelled'].includes(j.status)) { const l = this.ctx.listings.row(j.listing_id); const s = { publish: 'publishing', delist: 'delisting', update: 'update_pending' }[j.type]; if (['delisted', 'sold'].includes(l.status)) throw new AppError('That listing has already ended.', 409); if (j.type === 'publish' && this.ctx.listings.available(this.ctx.inventory.row(l.item_id)) < 1) throw new AppError('None available to sell, so it can’t be listed.', 409); if (s) this.ctx.listings.set(l.id, { status: s, error: null }, 'Trying again'); }
    if (j.type === 'offer_respond' && j.status !== 'queued') this.ctx.offers.responding(J(j.payload).offer_id);
    this.db.update('jobs', id, { status: 'queued', attempts: 0, run_at: nowIso(), finished_at: null }); this.log(id, 'Trying again because you asked'); this.ctx.emit('jobs'); this.wake(); return this.get(id);
  }
  cancel(id) {
    const j = this.row(id); if (!['queued', 'needs_you', 'blocked'].includes(j.status)) throw new AppError(j.status === 'running' ? 'This is running right now, so it can’t be stopped safely.' : 'This task is already finished.', 409);
    const l = j.listing_id && this.ctx.listings.row(j.listing_id); this.close(id, 'cancelled', 'Canceled by you');
    if (l && j.type === 'publish') {
      // Removal was already asked for, and canceling says it never went up.
      const ask = J(l.meta).end_requested;
      if (ask) { this.ctx.listings.meta(l.id, { end_requested: null, ended_for_order: ask.orderId || null }); this.ctx.listings.set(l.id, { status: 'delisted', ended_at: nowIso(), ended_reason: 'Never posted', publish_at: null }, 'Closed before posting', 'You said it isn’t up'); this.ctx.listings.resolve(l.id); }
      else this.ctx.listings.set(l.id, { status: 'draft', publish_at: null }, 'Canceled before posting');
    }
    if (l && j.type === 'delist') { this.ctx.listings.set(l.id, { status: 'attention', error: 'You canceled the removal, so it may still be live.' }, 'Removal canceled'); if (this.ctx.listings.available(this.ctx.inventory.row(l.item_id)) < 1) this.ctx.listings.risk(l, this.ctx.inventory.row(l.item_id), `Nothing is left to sell, but ${name(l.marketplace)} may still show it.`); }
    if (l && ['update', 'set_quantity'].includes(j.type)) this.ctx.listings.set(l.id, { status: 'attention', error: `Changes weren’t sent to ${name(l.marketplace)}.` }, 'Update canceled');
    if (j.type === 'offer_respond') this.ctx.offers.responseFailed(J(j.payload).offer_id, 'Canceled'); if (j.type === 'message_send') this.ctx.messages.sendFailed(J(j.payload).message_id); return this.get(id);
  }
  /** A posting that was canceled here, but whose page is now up. Refusing this news would leave a live listing nobody is watching. */
  late(id, { url, external_id } = {}) {
    if (!url && !external_id) return null;
    return this.db.get(`SELECT j.* FROM jobs j JOIN listings l ON l.id=j.listing_id
      WHERE j.id=? AND j.type='publish' AND j.status='cancelled' AND l.status='delisted' AND l.external_id IS NULL`, id) || null;
  }
  /** The seller (or the extension, after seeing the page) says a hand-finished step is done. */
  complete(id, { url, external_id, state, by = 'you', sent } = {}) {
    const j = this.row(id); if (this.late(id, { url, external_id })) { this.ctx.listings.postedAfterAll(j.listing_id, { url, external_id, by }); this.log(id, 'It had been posted after all, so it’s being removed'); return this.get(id); }
    if (!['needs_you', 'blocked', 'failed'].includes(j.status)) throw new AppError('This task isn’t waiting for you.', 409); const p = J(j.payload), L = this.ctx.listings;
    return this.db.tx(() => {
      if (j.type === 'publish') L.confirm(j.listing_id, { state: 'active', url, external_id, by }); else if (j.type === 'delist') L.confirm(j.listing_id, { state: state || 'ended', by });
      else if (j.type === 'update') { const l = L.row(j.listing_id), b = L.build(l); L.updated(l.id, { price: p.price ?? b.price, title: b.title, description: b.description, by }); } else if (j.type === 'set_quantity') { const l = L.row(j.listing_id); L.updated(l.id, { quantity: p.quantity ?? L.build(l).quantity, by }); }
      else if (j.type === 'verify') { if (!state) throw new AppError('Say whether the listing is active, ended or sold.'); L.confirm(j.listing_id, { state, url, by }); } else if (j.type === 'offer_respond') this.ctx.offers.responded(p.offer_id, p.action, p.amount, by); else if (j.type === 'message_send') this.ctx.messages.sent(p.message_id); else if (j.type === 'offers_to_likers') this.ctx.offers.likersSent(p, by);
      const cur = this.row(id); if (cur.status !== 'succeeded' && !(j.type === 'delist' && state === 'active')) this.close(id, 'succeeded', `Finished by ${by}${sent ? ` (${sent})` : ''}`, sent != null ? { sent } : undefined); return this.get(id);
    });
  }
  shape(r) { return { ...r, payload: J(r.payload), result: J(r.result, null), label: JOB_LABEL[r.type] || r.type, market: name(r.marketplace), auto: r.status === 'needs_you' && !!this.ctx.handsfree?.will(r) }; }
  get(id) { const r = this.shape(this.db.get('SELECT j.*, i.title item_title, (SELECT file FROM photos WHERE item_id=j.item_id ORDER BY position, id LIMIT 1) photo FROM jobs j LEFT JOIN items i ON i.id=j.item_id WHERE j.id=?', id) || this.row(id)); r.log = this.db.all('SELECT at, message FROM job_log WHERE job_id=? ORDER BY id', id); return r; }
  list({ view = 'active', marketplace, listing_id, limit = 100, offset = 0 } = {}) {
    const w = [{ needs_you: "j.status='needs_you'", problems: "(j.status IN ('failed','blocked') AND j.created_at>?)", active: "j.status IN ('queued','running','blocked')", history: '1=1' }[view] || '1=1'], p = view === 'problems' ? [addMs(-30 * DAY)] : []; if (view === 'problems') w.push("(j.status='blocked' OR NOT EXISTS (SELECT 1 FROM jobs k WHERE k.id>j.id AND k.type=j.type AND k.marketplace IS j.marketplace AND k.listing_id IS j.listing_id AND k.order_id IS j.order_id AND k.status='succeeded'))");
    if (view === 'history') w.push(`NOT (j.type IN (${SYNC.map(s => `'${s}'`)}) AND j.status='succeeded')`); if (marketplace) { w.push('j.marketplace=?'); p.push(marketplace); } if (listing_id) { w.push('j.listing_id=?'); p.push(+listing_id); } const W = w.join(' AND ');
    const rows = this.db.all(`SELECT j.*, i.title item_title, (SELECT file FROM photos WHERE item_id=j.item_id ORDER BY position, id LIMIT 1) photo FROM jobs j LEFT JOIN items i ON i.id=j.item_id WHERE ${W} ORDER BY ${view === 'needs_you' ? 'j.priority, j.id' : 'j.id DESC'} LIMIT ? OFFSET ?`, ...p, +limit, +offset);
    return { total: this.db.get(`SELECT count(*) n FROM jobs j WHERE ${W}`, ...p).n, jobs: rows.map(r => this.shape(r)) };
  }
  /** Keep the table small: successful background syncs older than two weeks are removed. Anything touching a listing or order stays. */
  prune() { const ids = this.db.all(`SELECT id FROM jobs WHERE type IN (${SYNC.map(s => `'${s}'`)}) AND status='succeeded' AND finished_at<?`, addMs(-14 * DAY)).map(r => r.id); this.db.tx(() => { for (const i of ids) { this.db.run('DELETE FROM job_log WHERE job_id=?', i); this.db.run('DELETE FROM jobs WHERE id=?', i); } }); return ids.length; }

  /* ---------- handlers ---------- */
  ad(j, method) { return this.ctx.connections.adapter(j.marketplace, method); }
  async do_publish(j, p) {
    const LS = this.ctx.listings; let l = LS.row(j.listing_id); if (!['draft', 'publishing'].includes(l.status)) return { cancel: 'This listing is no longer waiting to be posted' };
    const bad = LS.preview(l.item_id, l.marketplace, l).problems.filter(x => x.level === 'error'); if (bad.length) { const un = bad.some(b => b.field === 'quantity'); LS.set(l.id, { status: 'draft', publish_at: null, error: un ? null : bad[0].message }, 'Not posted', bad.map(b => b.message).join('. ')); if (!un && l.publish_at) this.ctx.notify.send('sync_failed', 'A scheduled listing couldn’t be posted', { body: bad.map(b => b.message).join('. '), link: `#/inventory/${l.item_id}`, key: `publish:${l.id}` }); return { cancel: bad.map(b => b.message).join('. ') }; }
    if (l.status === 'draft') LS.set(l.id, { status: 'publishing' }, 'Publishing started', 'On schedule'); const a = this.ad(j, 'publish'); l = LS.row(l.id);
    if (l.external_id && a.verify && (p.interrupted || j.attempts > 1)) { const v = await a.verify(LS.build(l)); if (v.state === 'active') { LS.live(l.id, { externalId: l.external_id, price: v.price }); return { message: 'Already posted' }; } }
    const r = await a.publish(LS.build(LS.row(l.id))); if (r.needsYou) return { ...r, api: false };
    if (r.status !== 'active' || !r.externalId) throw new MarketError(`${name(j.marketplace)} didn’t confirm the listing is live.`); LS.live(l.id, r); return { message: 'Posted and confirmed', result: { external_id: r.externalId, url: r.url } };
  }
  async do_update(j) {
    const LS = this.ctx.listings, l = LS.row(j.listing_id); if (!['active', 'update_pending', 'attention'].includes(l.status)) return { cancel: 'This listing is no longer active' }; const a = this.ad(j, 'update'), L = LS.build(l), m = J(l.meta), lim = this.auto('price_approval') ? this.ctx.settings.get('profit').approveDropPercent : 0;
    if (l.live_price && lim > 0 && L.price < l.live_price && (1 - L.price / l.live_price) * 100 > lim && m.approved_price !== L.price) L.price = l.live_price; const ch = {}; if (L.price !== l.live_price) ch.price = L.price; if (!m.sent || m.sent.title !== L.title) ch.title = L.title; if (!m.sent || m.sent.description !== L.description) ch.description = L.description;
    if (!Object.keys(ch).length) { LS.set(l.id, { status: 'active' }); return { message: 'Nothing left to change', api: false }; } const r = await a.update(L, ch) || {}; if (r.needsYou) { this.db.update('jobs', j.id, { payload: { ...J(this.row(j.id).payload), price: L.price } }); return { ...r, api: false }; }
    if (ch.price != null && a.verify) { const v = await a.verify(L); if (v.state === 'ended' || v.state === 'sold') { this.seen(l, v); return { message: 'The listing had already ended' }; } if (v.price != null && v.price !== L.price) throw new MarketError(`${name(j.marketplace)} still shows ${money(v.price)} instead of ${money(L.price)}.`, 'retry', { mismatch: true }); }
    if (['delisting', 'delisted', 'sold'].includes(LS.row(l.id).status)) return { message: 'Updated, then ended' }; LS.updated(l.id, { price: L.price, title: L.title, description: L.description }); return { message: 'Updated' };
  }
  async do_set_quantity(j) {
    const LS = this.ctx.listings, l = LS.row(j.listing_id); if (!['active', 'update_pending', 'attention'].includes(l.status)) return { cancel: 'This listing is no longer active' }; const L = LS.build(l); if (L.quantity < 1) { LS.end([l.id], 'None left to sell', { sale: true }); return { message: 'None left, so it is being removed', api: false }; }
    if (L.quantity === l.live_quantity) { if (l.status === 'attention') LS.updated(l.id, { quantity: L.quantity }); return { message: 'Already right', api: false }; } const a = this.ad(j, 'setQuantity'), r = await a.setQuantity(L, L.quantity) || {}; if (r.needsYou) { this.db.update('jobs', j.id, { payload: { ...J(this.row(j.id).payload), quantity: L.quantity } }); return { ...r, api: false }; }
    if (a.verify) { const v = await a.verify(L); if (v.state === 'ended' || v.state === 'sold') { this.seen(l, v); return { message: 'The listing had already ended' }; } if (v.quantity != null && v.quantity !== L.quantity) throw new MarketError(`${name(j.marketplace)} still shows ${v.quantity} available instead of ${L.quantity}.`, 'retry', { mismatch: true }); }
    if (['delisting', 'delisted', 'sold'].includes(LS.row(l.id).status)) return { message: 'Updated, then ended' }; LS.updated(l.id, { quantity: L.quantity }); return { message: `Quantity is now ${L.quantity}` };
  }
  async do_delist(j, p) {
    const LS = this.ctx.listings, l = LS.row(j.listing_id); if (['delisted', 'sold'].includes(l.status)) return { message: 'Already removed', api: false }; const a = this.ad(j, 'end'), L = LS.build(l), V = a.verify ? x => a.verify(x) : null;
    // On a repeat try, look first: the last attempt may have worked even though the answer was lost.
    let v = V && (j.attempts > 1 || p.interrupted) ? await V(L) : null; if (!v || !['ended', 'sold'].includes(v.state)) { const r = await a.end(L) || {}; if (r.needsYou) return { ...r, api: false }; v = V ? await V(L) : null; }
    p = J(this.row(j.id).payload); const order = this.row(j.id).order_id; if (!v) throw new MarketError(`Backroom can’t check that ${name(j.marketplace)} removed it.`, 'fatal');
    if (v.state === 'sold') { LS.soldElsewhere(l.id); return { message: `${name(j.marketplace)} shows it as sold` }; } if (v.state !== 'ended') throw new MarketError(v.state === 'active' ? `${name(j.marketplace)} still shows this listing as live.` : `Couldn’t confirm that ${name(j.marketplace)} removed it.`, 'retry', { mismatch: true });
    LS.ended(l.id, { reason: p.reason || l.ended_reason || 'Removed', sale: p.sale, orderId: order }); if (p.relist) LS.relist([l.id]); return { message: 'Removed and confirmed' };
  }
  seen(l, v) { const LS = this.ctx.listings; LS.db.run("UPDATE listings SET verified_at=?, verified_by='marketplace' WHERE id=?", nowIso(), l.id); if (v.state === 'sold') LS.soldElsewhere(l.id); else if (v.state === 'ended') { this.cancelFor(l.id, null, 'Listing ended'); LS.ended(l.id, { reason: 'Ended outside Backroom' }); } }
  async do_verify(j) {
    const LS = this.ctx.listings, l = LS.row(j.listing_id); if (['delisted', 'sold', 'draft'].includes(l.status)) return { cancel: 'Nothing to check' }; const a = this.ad(j, 'verify'); if (!a.verify) return { cancel: 'Can’t be checked automatically' }; const v = await a.verify(LS.build(l)); if (v.needsYou) return { ...v, api: false };
    if (v.state === 'active') { LS.set(l.id, { verified_at: nowIso(), verified_by: 'marketplace', ...(v.price != null ? { live_price: v.price } : {}), ...(v.quantity != null ? { live_quantity: v.quantity } : {}) }); LS.syncItem(l.item_id); } else if (v.state !== 'unknown') this.seen(l, v); return { message: `State: ${v.state}`, result: v };
  }
  async do_sync_orders(j) {
    const a = this.ad(j), mp = j.marketplace;
    if (!a.fetchOrders) return { cancel: 'Not available for this marketplace' };
    const key = `orders_since:${mp}`, last = this.ctx.settings.raw(key), start = nowIso();
    const since = last ? addMs(-2 * DAY, last) : addMs(-30 * DAY);
    const rows = await a.fetchOrders(since);
    let added = 0, failed = 0;
    for (const order of rows) {
      try {
        const done = ['shipped', 'in_transit', 'delivered'].includes(order.fulfillment_status)
          || ['completed', 'canceled'].includes(order.order_status);
        if (this.ctx.orders.ingest(mp, order, { history: !last && done }).created) added++;
      } catch (error) {
        failed++;
        if (j.id) this.log(j.id, `Order ${order?.external_id || 'without a number'}: ${error.message}`);
      }
    }
    // Keep the previous checkpoint until every row succeeds. Replays are keyed by order number.
    const alert = `order-import:${mp}`;
    if (failed) {
      const message = `${failed} of ${rows.length} orders from ${name(mp)} need another check.`;
      this.ctx.notify.send('sync_failed', message, {
        key: alert, link: '#/orders', body: 'Other orders were saved. Check the marketplace for any missing sales while Backroom retries.'
      });
      throw new MarketError(message, 'retry');
    }
    this.ctx.notify.resolve(alert);
    this.ctx.settings.setRaw(key, start);
    return { message: `${rows.length} orders checked, ${added} new`, result: { checked: rows.length, added } };
  }
  async do_sync_listings(j) {
    const a = this.ad(j), mp = j.marketplace; if (!a.fetchListings) return { cancel: 'Not available for this marketplace' }; const start = nowIso(), rows = await a.fetchListings(), by = new Map(rows.map(r => [String(r.external_id), r])), LS = this.ctx.listings, known = new Set(); let gone = 0;
    for (const l of this.db.all('SELECT * FROM listings WHERE marketplace=? AND external_id IS NOT NULL', mp)) { known.add(l.external_id); const r = by.get(l.external_id);
      if (r && ['delisted', 'sold'].includes(l.status) && l.ended_at < start && (!r.status || r.status === 'active')) LS.confirm(l.id, { state: 'active', by: 'marketplace', external_id: l.external_id });
      else if (['active', 'update_pending'].includes(l.status) && (l.listed_at || '') < start) { if (!r) { gone++; this.add('verify', { marketplace: mp, listing_id: l.id, item_id: l.item_id, dedupe: `verify:${l.id}` }); } else if ((r.price != null && r.price !== l.live_price) || (r.quantity != null && r.quantity !== l.live_quantity)) { LS.set(l.id, { live_price: r.price ?? l.live_price, live_quantity: r.quantity ?? l.live_quantity, verified_at: start }, 'Changed on the marketplace', r.price !== l.live_price ? money(r.price) : `Quantity ${r.quantity}`); if (l.price == null && r.price != null && r.price !== l.live_price && l.status === 'active') LS.set(l.id, { price: r.price }); LS.syncItem(l.item_id); } else LS.db.update('listings', l.id, { verified_at: start, verified_by: 'marketplace' }); } }
    const fresh = rows.filter(r => !known.has(String(r.external_id))); this.ctx.settings.setRaw(`remote_listings:${mp}`, { at: start, rows: fresh }); return { message: `${rows.length} listings checked, ${fresh.length} not in Backroom yet`, result: { checked: rows.length, unknown: fresh.length, missing: gone } };
  }
  async do_sync_offers(j) { const a = this.ad(j); if (!a.fetchOffers) return { cancel: 'Not available for this marketplace' }; const r = await a.fetchOffers(); for (const o of r) this.ctx.offers.ingest(j.marketplace, o); return { message: `${r.length} offers checked` }; }
  async do_sync_messages(j) { const a = this.ad(j); if (!a.fetchConversations) return { cancel: 'Not available for this marketplace' }; const r = await a.fetchConversations(); for (const c of r) this.ctx.messages.ingest(j.marketplace, c, { canReply: !!a.sendMessage }); return { message: `${r.length} conversations checked` }; }
  async do_ship(j, p) { const o = this.ctx.orders.get(j.order_id), a = this.ad(j, 'ship'); const r = await a.ship(o, { carrier: p.carrier ?? o.carrier, tracking: p.tracking ?? o.tracking }) || {}; if (r.needsYou) return { ...r, api: false }; this.ctx.orders.event(o.id, `${name(j.marketplace)} marked it shipped`); return { message: 'Tracking sent' }; }
  async do_offer_respond(j, p) { const o = this.ctx.offers.row(p.offer_id); if (o.status !== 'pending') return { cancel: 'This offer was already answered' }; if (o.expires_at && o.expires_at < nowIso()) { this.ctx.offers.expire(); throw new AppError('This offer expired before the answer went through.'); } const r = await this.ad(j, 'respondOffer').respondOffer({ ...o, meta: J(o.meta) }, p.action, p.amount) || {}; if (r.needsYou) return { ...r, api: false }; this.ctx.offers.responded(o.id, p.action, p.amount, 'marketplace'); if (p.action === 'accept') this.ctx.connections.sync(j.marketplace, ['sync_orders']); return { message: 'Answer confirmed' }; }
  async do_message_send(j, p) { const c = this.ctx.messages.row(p.conversation_id), r = await this.ad(j, 'sendMessage').sendMessage(c, p.body) || {}; if (r.needsYou) return { ...r, api: false }; this.ctx.messages.sent(p.message_id, r.external_id); return { message: 'Sent' }; }
  async do_offers_to_likers(j, p) { const ls = p.listings.map(x => ({ ...this.ctx.listings.row(x.id), offer_price: x.price })).filter(l => ['active', 'update_pending'].includes(l.status)); if (!ls.length) return { cancel: 'None of these are still listed' }; const r = await this.ad(j, 'offersToLikers').offersToLikers({ percent: p.percent, message: p.message }, ls) || {}; if (r.needsYou) return { ...r, api: false }; this.ctx.offers.likersSent(p, 'marketplace', r); return { message: `Sent offers on ${r.sent ?? ls.length} listings`, result: r }; }
  async do_share_session(j, p) { const a = this.ad(j, 'share'); return { ...await a.share(p), api: false }; }
}
