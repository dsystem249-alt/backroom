import crypto from 'node:crypto';
import { AppError, J, MIN, nowIso, sha256, token } from '../lib/util.js';
import { MARKETS } from './markets.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alike characters
const CODE_MINUTES = 10, MAX_TRIES = 8, MAX_ROWS = 1000;
const str = (v, n = 500) => v == null ? '' : String(v).slice(0, n);
const int = v => Number.isInteger(v) && v >= 0 && v < 1e11 ? v : null;
const webUrl = v => { try { const u = new URL(v); return u.protocol === 'https:' ? u.href.slice(0, 2000) : null; } catch { return null; } };

/** Everything the companion browser extension can do: pair, read waiting tasks, and report what the seller did or saw. */
export class Ext {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }

  // ---- pairing ----
  pairCode() {
    const code = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
    const expires_at = new Date(Date.now() + CODE_MINUTES * MIN).toISOString();
    this.ctx.settings.setRaw('ext_pair', { hash: sha256(code), expires_at, tries: 0 });
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expires_at };
  }
  pair(code, name) {
    const p = this.ctx.settings.raw('ext_pair'), bad = new AppError('That code isn’t right or has expired. Make a new one in Backroom under Settings.', 403, { code: 'bad_code' });
    if (!p || p.expires_at < nowIso() || p.tries >= MAX_TRIES) throw bad;
    const given = sha256(str(code, 40).toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (given !== p.hash) { this.ctx.settings.setRaw('ext_pair', { ...p, tries: p.tries + 1 }); throw bad; }
    this.ctx.settings.setRaw('ext_pair', null); // one use only
    return this.issue(name);
  }
  issue(name) { const t = token(), id = this.db.insert('devices', { name: str(name, 60).trim() || 'Browser', token_hash: sha256(t), created_at: nowIso(), last_seen_at: nowIso() }); this.ctx.audit.log('pair', 'devices', id, 'Connected a browser extension'); return { token: t, id }; }
  devices() { return this.db.all('SELECT id, name, created_at, last_seen_at FROM devices ORDER BY id'); }
  removeDevice(id) { if (!this.db.run('DELETE FROM devices WHERE id=?', id).changes) throw new AppError('That browser isn’t connected.', 404); this.ctx.audit.log('unpair', 'devices', +id, 'Disconnected a browser extension'); return { ok: true }; }
  auth(t) {
    if (!t || typeof t !== 'string') return null; const d = this.db.get('SELECT id, name, last_seen_at FROM devices WHERE token_hash=?', sha256(t)); if (!d) return null;
    if (!d.last_seen_at || Date.now() - new Date(d.last_seen_at) > MIN) this.db.update('devices', d.id, { last_seen_at: nowIso() });
    return { id: d.id, name: d.name };
  }

  // ---- tasks ----
  state() {
    const rows = this.db.all("SELECT * FROM jobs WHERE status='needs_you' ORDER BY (type='delist') DESC, priority, id LIMIT 200"), counts = {};
    for (const r of rows) counts[r.marketplace] = (counts[r.marketplace] || 0) + 1;
    const accounts = Object.fromEntries(this.db.all("SELECT marketplace, account FROM connections WHERE account!=''").map(r => [r.marketplace, r.account]));
    return { tasks: rows.map(r => this.shape(r)), counts, accounts, practice: !!this.ctx.practice, ...(this.ctx.handsfree ? { auto: this.ctx.handsfree.plan() } : {}) };
  }
  task(id) { return this.shape(this.waiting(id)); }
  waiting(id) {
    const j = this.db.get('SELECT * FROM jobs WHERE id=?', id); if (!j) throw new AppError('That task doesn’t exist.', 404);
    if (j.status !== 'needs_you') throw new AppError('That task is already finished or was canceled.', 409, { code: 'not_waiting' }); return j;
  }
  shape(j) {
    const M = MARKETS[j.marketplace] || {}, l = j.listing_id ? this.db.get('SELECT * FROM listings WHERE id=?', j.listing_id) : null;
    const itemId = j.item_id || l?.item_id, i = itemId ? this.db.get('SELECT * FROM items WHERE id=?', itemId) : null, payload = J(j.payload);
    const out = { id: j.id, type: j.type, marketplace: j.marketplace, marketplace_name: M.name || '', auto: !!this.ctx.handsfree?.will(j), copy_only: !!M.copyOnly && !this.ctx.handsfree?.on(j.marketplace), created_at: j.created_at, instructions: j.instructions || '', url: j.url || this.defaultUrl(j.type, M, l), listings_url: M.listingsUrl || '', whole_dollars: !!M.wholeDollars, payload };
    if (l) out.listing = { id: l.id, external_id: l.external_id, url: l.url, status: l.status, live_price: l.live_price };
    const ids = j.type === 'offers_to_likers' ? (payload.listings || []).map(x => x.id) : j.type === 'share_session' ? payload.listing_ids || [] : [];
    if (ids.length) { const price = new Map((payload.listings || []).map(x => [x.id, x.price])); out.targets = ids.slice(0, 500).map(id => this.db.get('SELECT l.id, l.external_id, l.url, l.status, i.title FROM listings l JOIN items i ON i.id=l.item_id WHERE l.id=?', id)).filter(x => x?.external_id && ['active', 'update_pending'].includes(x.status)).map(x => ({ id: x.id, external_id: x.external_id, url: x.url || M.listingUrl?.(x.external_id) || '', title: x.title, price: price.get(x.id) ?? null })); }
    if (!i) return { ...out, title: payload.title || M.name || 'Task', fields: {}, photos: [] };
    const o = { ...J(i.attributes), ...J(l?.overrides) }; let p = {};
    try { p = this.ctx.listings?.preview?.(i.id, j.marketplace) || {}; } catch { /* the saved listing below is enough to work from */ }
    const price = l?.price ?? p.price ?? this.ctx.pricing.suggest(j.marketplace, i.target_price);
    const fields = {
      title: str(l?.title || p.title || i.title, M.titleMax || 300), description: str(l?.description || p.description || i.description, M.descMax || 60000),
      price: price ?? null, quantity: l?.quantity ?? i.quantity - i.reserved, category: str(typeof o.category === 'string' ? o.category : [i.category, i.subcategory].filter(Boolean).join(' / ')),
      condition: str(o.condition || i.condition), brand: str(o.brand || i.brand), size: str(o.size || i.size), color: str(o.color || i.color), sku: i.sku || '', weight_oz: i.weight_oz ?? null, upc: i.upc || ''
    };
    const photos = this.ctx.photos.list(i.id).slice(0, M.photoMax || 24).map((x, n) => ({ file: x.file, url: `/api/files/${x.file}`, name: `photo-${n + 1}.${x.file.split('.').pop()}` }));
    return { ...out, title: fields.title || i.internal_id, internal_id: i.internal_id, fields, photos, whole_dollars: !!M.wholeDollars };
  }
  defaultUrl(type, M, l) {
    if (type === 'publish') return M.sellUrl || ''; if (['delist', 'update', 'set_quantity', 'verify'].includes(type)) return l?.url || M.listingsUrl || '';
    return { share_session: M.listingsUrl, sync_orders: M.soldUrl, ship: M.soldUrl, sync_messages: M.messagesUrl, message_send: M.messagesUrl, sync_offers: M.offersUrl, offer_respond: M.offersUrl, offers_to_likers: M.offersUrl, sync_listings: M.listingsUrl }[type] || '';
  }
  /** `by` is 'extension' only when the page itself showed the result, otherwise 'you' for the seller's own word. */
  async complete(id, b = {}) {
    const by = b.by === 'extension' ? 'extension' : 'you', out = { by }, j = this.ctx.jobs.late(id, b) || this.waiting(id);
    if (b.url) { out.url = this.marketUrl(j.marketplace, b.url); }
    if (b.external_id) { out.external_id = str(b.external_id, 200); if (!/^[\w.:-]+$/.test(out.external_id)) throw new AppError('That listing number doesn’t look right.'); }
    if (j.type === 'publish') {
      if (!out.url && !out.external_id) throw new AppError('Open the new listing, or paste its link, so Backroom can confirm it’s live.'); out.state = 'active';
      if (out.external_id) { const dup = this.db.get("SELECT id, item_id FROM listings WHERE marketplace=? AND external_id=? AND id!=?", j.marketplace, out.external_id, j.listing_id); if (dup) throw new AppError('That link already belongs to another listing in Backroom.', 409, { code: 'known_listing' }); }
    } else if (j.type === 'delist') {
      if (!['ended', 'sold'].includes(b.state)) throw new AppError('Backroom needs to see that the listing is gone, or your confirmation that you removed it.'); out.state = b.state;
    } else if (b.state) { if (!['active', 'ended', 'sold'].includes(b.state)) throw new AppError('Unknown listing state.'); out.state = b.state; }
    if (int(b.count) !== null) { out.count = b.count; out.sent = b.count; }
    if (j.type === 'offers_to_likers' && Array.isArray(b.sent_ids)) { const ok = new Set(b.sent_ids.map(Number)), p = J(j.payload); this.db.update('jobs', j.id, { payload: { ...p, listings: (p.listings || []).filter(x => ok.has(x.id)) } }); }
    if (j.type === 'share_session' && Array.isArray(b.shared)) for (const e of b.shared.slice(0, 500)) this.db.run("UPDATE listings SET meta=json_set(meta,'$.shared_at',?) WHERE marketplace=? AND external_id=?", nowIso(), j.marketplace, str(e, 200));
    return (await this.ctx.jobs.complete(j.id, out)) || { ok: true };
  }
  marketUrl(mp, url) {
    const u = webUrl(url), hosts = MARKETS[mp]?.hosts || [], h = u && new URL(u).hostname;
    if (!u || !hosts.some(x => h === x || h.endsWith('.' + x))) throw new AppError(`That link isn’t on ${MARKETS[mp]?.name || 'this marketplace'}.`); return u;
  }

  // ---- imports: rows wait for review in the app and change nothing until then ----
  importRows({ marketplace, kind, rows } = {}, { fresh = false } = {}) {
    if (!Object.hasOwn(MARKETS, marketplace) || MARKETS[marketplace].hidden) throw new AppError('Unknown marketplace.'); if (!['listings', 'sales'].includes(kind)) throw new AppError('Unknown import type.');
    if (!Array.isArray(rows) || !rows.length) throw new AppError('Nothing to import was found on that page.'); if (rows.length > MAX_ROWS) throw new AppError(`Send at most ${MAX_ROWS} rows at a time.`);
    const clean = rows.map(r => this.cleanRow(marketplace, kind, r)).filter(Boolean); if (!clean.length) throw new AppError('Nothing to import was found on that page.');
    if (fresh) for (const r of clean) r.fresh = true; // a sale that just happened, not history: booking it moves stock
    return this.db.tx(() => {
      const source = `extension:${marketplace}`, ex = this.db.get("SELECT * FROM imports WHERE status='waiting' AND kind=? AND source=? ORDER BY id DESC", kind, source);
      const map = new Map((ex ? J(ex.summary).rows || [] : []).map(r => [r.external_id, r]));
      for (const r of clean) { const old = map.get(r.external_id); map.set(r.external_id, old ? { ...old, ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v != null && !(Array.isArray(v) && !v.length))) } : r); }
      const all = [...map.values()].slice(0, 5000), summary = { marketplace, rows: all, count: all.length };
      const id = ex ? (this.db.update('imports', ex.id, { summary }), ex.id) : this.db.insert('imports', { kind, source, filename: null, status: 'waiting', summary, created_at: nowIso() });
      this.ctx.notify.send('needs_you', `${all.length} ${kind === 'sales' ? (all.length === 1 ? 'sale' : 'sales') : (all.length === 1 ? 'listing' : 'listings')} from ${MARKETS[marketplace].name} to review`, { ...(all.some(r => r.fresh) ? { priority: 'high', body: 'Backroom couldn’t tell which item sold, so it may still be for sale elsewhere. Check it now.' } : { body: 'Nothing is added until you check them.' }), link: `#/import?waiting=${id}`, key: `ext-import-${id}` });
      return { id, received: clean.length, waiting: all.length, skipped: rows.length - clean.length };
    });
  }
  cleanRow(mp, kind, r) {
    if (!r || typeof r !== 'object') return null; const external_id = str(r.external_id, 200); if (!/^[\w.:-]+$/.test(external_id)) return null;
    let url = null; try { url = r.url ? this.marketUrl(mp, r.url) : null; } catch { url = null; }
    const base = { external_id, url, title: str(r.title, 300), price: int(r.price), status: ['active', 'sold', 'ended'].includes(r.status) ? r.status : kind === 'sales' ? 'sold' : 'unknown' };
    if (kind === 'sales') return { ...base, sold_at: r.sold_at && !Number.isNaN(Date.parse(r.sold_at)) ? new Date(r.sold_at).toISOString() : null, buyer: str(r.buyer, 100), status_text: str(r.status_text, 60), listing_external_id: /^[\w.:-]{1,200}$/.test(r.listing_external_id || '') ? r.listing_external_id : '' };
    return { ...base, description: str(r.description, 20000), quantity: int(r.quantity), sku: str(r.sku, 100), condition: str(r.condition, 60), category: str(r.category, 200), brand: str(r.brand, 100), size: str(r.size, 60), color: str(r.color, 60), photos: (Array.isArray(r.photos) ? r.photos : []).map(webUrl).filter(Boolean).slice(0, 24) };
  }

  /** A listing page the seller chose to check. A sale seen here is flagged for review: it never changes stock by itself. */
  async seen({ marketplace, external_id, url, state } = {}) {
    if (!Object.hasOwn(MARKETS, marketplace)) throw new AppError('Unknown marketplace.'); if (!['active', 'ended', 'sold', 'unknown'].includes(state)) throw new AppError('Unknown listing state.');
    const l = this.db.get('SELECT l.*, i.title item_title FROM listings l JOIN items i ON i.id=l.item_id WHERE l.marketplace=? AND l.external_id=? ORDER BY l.id DESC', marketplace, str(external_id, 200));
    if (!l) return { known: false }; const out = { known: true, listing_id: l.id, status: l.status }; if (state === 'unknown') return out;
    const job = this.db.get("SELECT id FROM jobs WHERE listing_id=? AND type='delist' AND status='needs_you'", l.id);
    if (job) { if (state === 'active') return { ...out, still_live: true }; await this.complete(job.id, { state, by: 'extension' }); return { ...out, confirmed: true }; }
    const name = MARKETS[marketplace].name;
    if (state === 'sold' && !['sold', 'delisted'].includes(l.status)) {
      const recorded = this.db.get("SELECT 1 x FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.listing_id=? AND o.order_status!='canceled'", l.id);
      if (!recorded) this.ctx.notify.send('needs_you', `${l.item_title} looks sold on ${name}`, { body: 'Record the sale so Backroom can take it down everywhere else.', link: `#/inventory/${l.item_id}`, key: `ext-sold-${l.id}`, priority: 'high' });
      return { ...out, needs_review: !recorded };
    }
    if (state === 'active' && ['sold', 'delisted'].includes(l.status)) {
      this.ctx.notify.send('duplicate_risk', `${l.item_title} is still for sale on ${name}`, { body: 'Backroom had this listing as removed. Take it down so it can’t sell twice.', link: l.url || `#/inventory/${l.item_id}`, key: `still-live-${l.id}` }); return { ...out, still_live: true };
    }
    if (state === 'active' && l.status !== 'active') return out; if (state === 'ended' && ['sold', 'delisted'].includes(l.status)) return out;
    await this.ctx.listings.confirm(l.id, { state, url: url ? this.marketUrl(marketplace, url) : undefined, external_id: l.external_id, by: 'extension' }); return { ...out, confirmed: true };
  }
}
