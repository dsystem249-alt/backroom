import { AppError, J, MIN, DAY, nowIso, addMs, similarity } from '../lib/util.js';
import { MARKETS, MARKET_IDS, MAYBE_LIVE } from './markets.js';

/** What the extension can finish without the seller. Everything else still waits for a person. */
const TYPES = ['publish', 'delist', 'update', 'set_quantity', 'verify', 'offers_to_likers', 'share_session'];
const FULFILL = [[/deliver|complete/i, 'delivered'], [/transit/i, 'in_transit'], [/^shipped/i, 'shipped']];

/**
 * Hands-free mode: the paired browser does the clicking on marketplaces without an API, in the seller's own signed-in account.
 * Off until the seller turns it on for a marketplace. It stops at human checks and sign-in pages; it never tries to get past them.
 */
export class HandsFree {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  get cfg() { return this.ctx.settings.get('handsfree'); }
  get holds() { return this.ctx.settings.raw('handsfree_hold', {}); }
  browserSeen() { const t = this.db.get('SELECT max(last_seen_at) t FROM devices').t; return t && Date.now() - new Date(t) < 10 * MIN ? t : null; }
  on(mp) {
    if (this.ctx.practice || !this.cfg.markets[mp]) return false; const c = this.db.get('SELECT enabled, mode FROM connections WHERE marketplace=?', mp); return !!c?.enabled && c.mode === 'assisted';
  }
  /** Can the extension do this task by itself right now? Removing sold items keeps going while automation is paused. */
  will(j) {
    const p = J(j.payload); return TYPES.includes(j.type) && !p.restore_review && !p.auto_failed && !p.auto_started && !p.by_hand && this.on(j.marketplace) && !this.holds[j.marketplace] && (j.type === 'delist' || !this.ctx.settings.get('automation').paused);
  }
  plan() {
    const c = this.cfg, markets = MARKET_IDS.filter(m => this.on(m)), holds = this.holds, last = this.ctx.settings.raw('handsfree_sales', {});
    const due = markets.filter(m => !holds[m] && (!last[m]?.at || Date.now() - new Date(last[m].at) >= c.salesEvery * MIN)).map(m => ({ marketplace: m, url: MARKETS[m].soldUrl }));
    return { markets, speed: c.speed, sales: due };
  }
  status() {
    const last = this.ctx.settings.raw('handsfree_sales', {}), holds = this.holds;
    return { browser_seen: this.browserSeen(), paired: !!this.db.get('SELECT 1 x FROM devices'), markets: MARKET_IDS.map(m => { const c = this.db.get('SELECT enabled, mode FROM connections WHERE marketplace=?', m); return { marketplace: m, name: MARKETS[m].name, enabled: !!c?.enabled, api: c?.mode === 'api', wanted: !!this.cfg.markets[m], on: this.on(m), hold: holds[m] || null, last_sales: last[m] || null }; }) };
  }
  resume(mp) { const h = this.holds; if (mp) delete h[mp]; this.ctx.settings.setRaw('handsfree_hold', mp ? h : {}); for (const m of mp ? [mp] : MARKET_IDS) this.ctx.notify.resolve(`handsfree:${m}`); this.ctx.emit('connections'); return this.status(); }
  checkSales() { const l = this.ctx.settings.raw('handsfree_sales', {}); for (const m in l) l[m].at = null; this.ctx.settings.setRaw('handsfree_sales', l); return this.status(); }
  /** Give a task another hands-free try after the seller fixed whatever stopped it. */
  again(id) {
    const j = this.db.get("SELECT * FROM jobs WHERE id=? AND status='needs_you'", id);
    if (!j) throw new AppError('That task is already finished.', 409);
    if (j.type === 'publish' && J(this.ctx.listings.row(j.listing_id).meta).end_requested) throw new AppError('This listing is being removed, so it won’t be posted again. Check whether it went up first.', 409);
    const payload = J(j.payload), restored = payload.restore_review;
    delete payload.auto_failed;
    delete payload.auto_started;
    delete payload.by_hand;
    delete payload.restore_review;
    const patch = { payload, last_error: null };
    if (restored) {
      const connection = this.db.get('SELECT mode,enabled FROM connections WHERE marketplace=?', j.marketplace);
      if (connection?.mode === 'api' && connection.enabled && j.listing_id &&
          ['publish', 'update', 'delist', 'set_quantity'].includes(j.type)) {
        // An API task has no browser worker. Re-enter the normal queue only
        // after explicit review, retaining any future schedule and verifying first.
        payload.interrupted = true;
        patch.status = 'queued';
        patch.run_at = j.run_at > nowIso() ? j.run_at : nowIso();
      } else if (!this.on(j.marketplace) || !TYPES.includes(j.type)) {
        throw new AppError('Automatic retries are off for this task. Check the marketplace and finish it by hand.', 409);
      }
    }
    this.db.update('jobs', id, patch);
    if (patch.status === 'queued') this.ctx.jobs.wake();
    this.ctx.emit('jobs');
    return { ok: true };
  }

  /** A person is doing this one themselves, so the browser must keep its hands off. */
  byHand(id, on = true) {
    const j = this.db.get('SELECT * FROM jobs WHERE id=?', id); if (!j) throw new AppError('That task doesn’t exist.', 404); const p = J(j.payload);
    if (on && p.auto_started && !p.auto_failed && Date.now() - new Date(p.auto_started) < 3 * MIN) throw new AppError('Backroom is posting this right now. Give it a minute, so it doesn’t go up twice.', 409, { code: 'busy' });
    if (on && ['queued', 'running'].includes(j.status)) throw new AppError('Backroom is still working on this one. Give it a minute, so it doesn’t go up twice.', 409, { code: 'busy' });
    if (on) p.by_hand = nowIso(); else delete p.by_hand; this.db.update('jobs', id, { payload: p }); this.ctx.emit('jobs'); return this.ctx.jobs.get(id);
  }
  /** The extension reports where it is. `submitting` is saved before a final click, so a crash can never post the same thing twice. */
  attempt(id, { phase, reason, kind } = {}) {
    const j = this.db.get('SELECT * FROM jobs WHERE id=?', id);
    if (!j) throw new AppError('That task doesn’t exist.', 404);
    const p = J(j.payload), name = MARKETS[j.marketplace].name;
    if (phase === 'submitting') {
      // No await between the eligibility check and the claim: only one paired
      // browser can receive permission to click Publish for this attempt.
      if (p.by_hand) throw new AppError('Someone is doing this one by hand, so leave it.', 409, { code: 'not_waiting' });
      if (j.status !== 'needs_you' || j.type !== 'publish' || !this.will(j)) {
        throw new AppError('This task is already underway, stopped or complete.', 409, { code: 'not_waiting' });
      }
      const item = this.ctx.inventory.row(j.item_id);
      if (this.ctx.listings.available(item) < 1 || this.ctx.listings.row(j.listing_id).status !== 'publishing' || J(this.ctx.listings.row(j.listing_id).meta).end_requested) {
        throw new AppError('This item is no longer available to post.', 409, { code: 'not_waiting' });
      }
      this.db.update('jobs', id, { payload: { ...p, auto_started: nowIso() } });
      this.ctx.jobs.log(id, 'The browser is submitting this listing');
      return { ok: true };
    }
    if (j.status !== 'needs_you' || p.restore_review) return { ok: true };
    if (['captcha', 'login'].includes(kind)) { this.hold(j.marketplace, kind); if (p.auto_started) return this.fail(j, p, 'It was interrupted after the final button. Check whether it went through before doing it again.', name); return { ok: true, held: true }; }
    return this.fail(j, p, String(reason || 'It didn’t finish.').slice(0, 300), name);
  }
  fail(j, p, reason, name) {
    this.db.update('jobs', j.id, { payload: { ...p, auto_failed: reason }, last_error: reason }); this.ctx.jobs.log(j.id, `Hands-free stopped: ${reason}`);
    if (j.type === 'publish' && J(this.ctx.listings.row(j.listing_id).meta).end_requested) { this.ctx.listings.askIfPosted(j.listing_id); this.ctx.emit('jobs'); return { ok: true }; }
    const it = j.item_id && this.ctx.inventory.row(j.item_id), risky = j.type === 'delist' && p.sale;
    const verb = { publish: 'list', delist: 'remove', update: 'update', set_quantity: 'change the quantity of', verify: 'check' }[j.type]; this.ctx.notify.send(risky ? 'duplicate_risk' : 'needs_you', j.type === 'publish' && it ? `${it.title} didn’t post to ${name}` : it && verb ? `Couldn’t ${verb} ${it.title} on ${name}` : `${name} needs you to finish a step`, { body: j.type === 'publish' && it ? this.ctx.listings.whereElse(it.id, reason) : reason, link: j.type === 'publish' ? `#/by-hand/${j.listing_id}` : `#/listings?view=tasks&task=${j.id}`, key: `job:${j.id}`, ...(risky ? {} : { priority: 'high' }) }); this.ctx.emit('jobs'); return { ok: true };
  }
  hold(mp, kind) {
    if (!MARKETS[mp]) throw new AppError('Unknown marketplace.'); const h = this.holds; h[mp] = { kind, at: nowIso() }; this.ctx.settings.setRaw('handsfree_hold', h); const n = MARKETS[mp].name;
    this.ctx.notify.send('connection_expired', kind === 'captcha' ? `${n} wants to check that you’re a person` : `You’re signed out of ${n}`, { body: `It’s open in Backroom’s browser window. ${kind === 'captcha' ? 'Finish the check' : 'Sign in'} there and everything carries on by itself.`, link: '#/settings/extension', key: `handsfree:${mp}` }); this.ctx.emit('connections'); return { ok: true };
  }
  /** Removals are urgent. If the browser hasn't finished one within a few minutes, tell the seller instead of waiting quietly. */
  watch() {
    for (const j of this.db.all("SELECT * FROM jobs WHERE status='needs_you' AND json_extract(payload,'$.auto_started')<? AND json_extract(payload,'$.auto_failed') IS NULL", addMs(-10 * MIN))) this.fail(j, J(j.payload), 'The browser closed right after the final button. Check whether it went through before doing it again.', MARKETS[j.marketplace].name);
    for (const j of this.db.all("SELECT * FROM jobs WHERE status='needs_you' AND type='delist' AND started_at<?", addMs(-12 * MIN))) if (this.will(j) && !J(j.payload).auto_warned) {
      const p = J(j.payload), it = this.ctx.inventory.row(j.item_id); this.db.update('jobs', j.id, { payload: { ...p, auto_warned: 1 } }); this.ctx.notify.send(p.sale ? 'duplicate_risk' : 'needs_you', `${it.title} is still up on ${MARKETS[j.marketplace].name}`, { body: 'Your browser hasn’t taken it down yet. Open Chrome, or remove it yourself.', link: `#/listings?view=tasks&task=${j.id}`, key: `job:${j.id}`, priority: 'high' });
    }
  }

  /** What a row on the sold page says about its order. */
  facts(mp, r) {
    const text = r.status_text || '', paid = mp !== 'facebook' && !/pending/i.test(text);
    return { external_id: r.external_id, url: r.url, buyer: r.buyer, sold_at: r.sold_at, fulfillment_status: FULFILL.find(([x]) => x.test(text))?.[1], payment_status: paid ? 'confirmed' : 'awaiting' };
  }
  /** Orders seen on the sold page. Only a clear match to a live listing is booked; anything else waits for review. */
  sales({ marketplace: mp, rows } = {}) {
    if (!this.on(mp)) throw new AppError('Hands-free mode is off for this marketplace.', 409); if (!Array.isArray(rows)) throw new AppError('Nothing was sent.'); const name = MARKETS[mp].name, out = { booked: 0, updated: 0, review: 0, read: 0 };
    const state = this.ctx.settings.raw('handsfree_sales', {}), me = state[mp] || { seen: [] }, first = !me.baseline, seen = new Set(me.seen), unsure = [];
    for (const r0 of rows.slice(0, 500)) {
      const r = this.ctx.ext.cleanRow(mp, 'sales', r0); if (!r) continue; out.read++; const text = r.status_text, known = this.db.get('SELECT id, refunded, order_status FROM orders WHERE marketplace=? AND external_id=?', mp, r.external_id), gone = /cancel|refund|return/i.test(text);
      const n = this.facts(mp, r);
      if (known) { if (/cancel/i.test(text)) n.order_status = 'canceled';
        else if (gone) {
          if (known.refunded || ['canceled', 'returned'].includes(known.order_status)) continue;
          this.ctx.notify.send('needs_you', `Check the refund or return on ${name}`, {
            body: 'Open the order to confirm the amount and whether the item came back.',
            link: `#/orders/${known.id}`, key: `return-review:${known.id}`
          });
          seen.add(r.external_id);
          continue;
        } this.ctx.orders.ingest(mp, n); out.updated++; seen.add(r.external_id); continue; }
      if (seen.has(r.external_id)) continue; const l = gone ? null : this.match(mp, r, r0?.listing_external_id);
      if (l) { const price = r.price ?? l.live_price ?? l.price ?? 0; this.ctx.orders.ingest(mp, { ...n, subtotal: price, notes: r.price == null ? 'The sold page didn’t show a price, so this is the listed price.' : '', lines: [{ external_listing_id: l.external_id, title: r.title || l.it, quantity: 1, unit_price: price }] }); out.booked++; }
      else if (!first && !gone) unsure.push({ ...r, sold_at: r.sold_at || nowIso() }); seen.add(r.external_id);
    }
    if (unsure.length) { this.ctx.ext.importRows({ marketplace: mp, kind: 'sales', rows: unsure }, { fresh: true }); out.review = unsure.length; }
    state[mp] = { at: nowIso(), read: out.read, baseline: me.baseline || out.read > 0, seen: [...seen].slice(-3000) }; this.ctx.settings.setRaw('handsfree_sales', state);
    if (out.booked) this.ctx.audit.log('sync', 'orders', null, `Found ${out.booked} new ${out.booked === 1 ? 'sale' : 'sales'} on ${name}`, { actor: 'browser extension' }); this.ctx.emit('connections'); return out;
  }
  match(mp, r, ext) {
    const live = this.db.all(`SELECT l.*, i.title it FROM listings l JOIN items i ON i.id=l.item_id WHERE l.marketplace=? AND l.status IN (${MAYBE_LIVE.map(s => `'${s}'`)})`, mp).filter(l => !r.sold_at || !l.listed_at || new Date(r.sold_at) >= new Date(l.listed_at) - 2 * DAY);
    if (ext) return live.find(l => l.external_id === String(ext)) || null; if (!r.title) return null;
    const hit = live.filter(l => similarity(l.title || l.it, r.title) >= .95); if (hit.length < 2) return hit[0] || null; const byPrice = hit.filter(l => (l.live_price ?? l.price) === r.price); return byPrice.length === 1 ? byPrice[0] : null;
  }
}
