import { AppError, J, cents, nowIso, normText, money, DAY } from '../lib/util.js';
import { MARKETS, LIVE, MAYBE_LIVE } from './markets.js';
import { Ext } from './ext.js';

const q = a => a.map(s => `'${s}'`).join(',');
const name = m => MARKETS[m]?.short || MARKETS[m]?.name || m;
/** Marketplaces where one listing can hold several units. Elsewhere a live listing always means one unit. */
export const MULTI = new Set(['ebay', 'etsy', 'depop', 'poshmark']);
const RELIST_WAIT = { poshmark: 60 }; // days; Poshmark's terms restrict repeatedly removing and relisting the same item

export class Listings {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  row(id) { const r = this.db.get('SELECT * FROM listings WHERE id=?', id); if (!r) throw new AppError('That listing doesn’t exist.', 404); return r; }
  shape(r) { return { ...r, overrides: J(r.overrides), meta: J(r.meta), market: name(r.marketplace) }; }
  event(id, event, detail = '') { this.db.insert('listing_events', { listing_id: id, at: nowIso(), event, detail }); }
  set(id, patch, event, detail) { this.db.update('listings', id, { ...patch, updated_at: nowIso() }); if (event) this.event(id, event, detail); this.ctx.emit('listings'); return this.row(id); }
  meta(id, patch) { const m = { ...J(this.row(id).meta), ...patch }; for (const k in m) if (m[k] === null) delete m[k]; this.db.update('listings', id, { meta: m }); return m; }
  job(id) { return this.db.get("SELECT id, type, status, run_at, last_error, instructions, url FROM jobs WHERE listing_id=? AND status IN ('queued','running','needs_you','blocked') ORDER BY id DESC LIMIT 1", id) || null; }
  get(id) { const r = this.shape(this.row(id)); r.job = this.job(id); r.preview = this.preview(r.item_id, r.marketplace, r); r.events = this.db.all('SELECT at, event, detail FROM listing_events WHERE listing_id=? ORDER BY id DESC LIMIT 200', id); return r; }
  forItem(id) {
    return this.db.all('SELECT * FROM listings WHERE item_id=? ORDER BY id DESC', id).map(r => { const s = this.shape(r); s.job = this.job(r.id); if (!['delisted', 'sold'].includes(r.status)) { const p = this.preview(id, r.marketplace, r); s.effective_price = p.price; s.problems = p.problems; } return s; });
  }

  /** "Mercari wouldn't take the category. It's up on eBay and Poshmark." */
  whereElse(itemId, why) { const up = this.db.all("SELECT DISTINCT marketplace FROM listings WHERE item_id=? AND status IN ('active','update_pending')", itemId).map(r => name(r.marketplace)); const s = String(why).trim().replace(/([^.!?])$/, '$1.'); return up.length ? `${s} It’s up on ${up.length > 1 ? up.slice(0, -1).join(', ') + ' and ' + up.at(-1) : up[0]}.` : s; }
  /** Everything complete enough to post, grouped by the marketplaces it isn't on yet. */
  ready() {
    const on = this.db.all("SELECT marketplace FROM connections WHERE enabled=1 AND status='ok' AND marketplace!='other'").map(r => r.marketplace), def = this.ctx.settings.get('listing').defaultMarkets, mps = on.filter(m => !def.length || def.includes(m)), out = { marketplaces: mps, groups: [], listings: 0, items: 0 }; const by = new Map();
    for (const i of this.db.all('SELECT id FROM items WHERE archived_at IS NULL AND quantity>reserved ORDER BY id DESC LIMIT 2000')) {
      const has = new Set(this.db.all("SELECT marketplace FROM listings WHERE item_id=? AND (status NOT IN ('draft','delisted','failed') OR publish_at IS NOT NULL)", i.id).map(r => r.marketplace)); const m = mps.filter(x => !has.has(x) && !this.preview(i.id, x).problems.some(p => p.level === 'error')); if (!m.length) continue;
      const k = m.join(); if (!by.has(k)) by.set(k, { marketplaces: m, item_ids: [] }); by.get(k).item_ids.push(i.id); out.listings += m.length; out.items++;
    } out.groups = [...by.values()]; return out;
  }

  /* ---------- what a listing should say ---------- */
  available(item) { return item.archived_at ? 0 : item.quantity - item.reserved; }
  /** Own price if set, otherwise the item's price with this marketplace's adjustment, never under the item's minimum. */
  priceFor(item, l, mp) {
    if (l?.price != null) return l.price; const p = this.ctx.pricing.suggest(mp, item.target_price); if (p == null) return null;
    const f = this.ctx.pricing.floor(mp, item); return p < f ? this.ctx.pricing.round(f, mp, '') : p;
  }
  categoryFor(item, mp, l) {
    const o = J(l?.overrides).category; if (o) return o; const key = normText(`${item.category} ${item.subcategory}`);
    return this.ctx.settings.raw('category_map', {})[mp]?.[key] || [item.category, item.subcategory].filter(Boolean).join(' > ');
  }
  /** Remember a marketplace category chosen for this kind of item so it is filled in next time. */
  learnCategory(item, mp, value) { const m = this.ctx.settings.raw('category_map', {}); (m[mp] ||= {})[normText(`${item.category} ${item.subcategory}`)] = value; this.ctx.settings.setRaw('category_map', m); }
  targetQuantity(item, l, mp) { const a = Math.max(0, this.available(item)); return Math.min(a, MULTI.has(mp) ? (l?.quantity ?? a) : 1); }
  build(l, item = this.ctx.inventory.row(l.item_id)) {
    const mp = l.marketplace, M = MARKETS[mp], overrides = J(l.overrides), footer = this.ctx.settings.get('listing').descriptionFooter;
    const title = (l.title || item.title || '').trim(), description = l.description ?? [item.description, footer].filter(Boolean).join('\n\n');
    const photos = this.ctx.photos.list(item.id); const order = overrides.photo_ids; const use = order?.length ? order.map(i => photos.find(p => p.id === i)).filter(Boolean) : photos;
    return {
      listing: { ...l, meta: J(l.meta), overrides }, item: { ...item, attributes: J(item.attributes), tags: J(item.tags, []), shipping: J(item.shipping) },
      title: title.length > M.titleMax && !l.title ? title.slice(0, M.titleMax).replace(/\s+\S*$/, '') : title, description: description.trim(), price: this.priceFor(item, l, mp), quantity: this.targetQuantity(item, l, mp),
      photos: use.slice(0, M.photoMax).map(p => ({ id: p.id, file: p.file, width: p.width, height: p.height, path: `${this.ctx.photos.dir}/${p.file}` })), photoCount: use.length,
      category: this.categoryFor(item, mp, l), condition: overrides.condition || item.condition, overrides, saveMeta: o => this.meta(l.id, o)
    };
  }
  preview(itemId, mp, listing) {
    const M = MARKETS[mp]; if (!M) throw new AppError('Unknown marketplace'); const item = this.ctx.inventory.row(itemId);
    listing ||= this.db.get(`SELECT * FROM listings WHERE item_id=? AND marketplace=? AND status NOT IN ('delisted','sold') ORDER BY id DESC LIMIT 1`, itemId, mp) || { item_id: itemId, marketplace: mp, overrides: '{}', meta: '{}' };
    const L = this.build({ ...listing, overrides: JSON.stringify(J(listing.overrides)), meta: JSON.stringify(J(listing.meta)) }, item), problems = [], add = (field, message, level = 'error') => problems.push({ field, message, level });
    const need = { title: ['title', L.title], description: ['description', L.description], condition: ['condition', L.condition], category: ['category', L.category], size: ['size', item.size], price: ['price', L.price], photos: ['photos', L.photoCount] };
    for (const r of M.required) if (!need[r][1]) add(r, r === 'photos' ? `${name(mp)} needs at least one photo` : `Add a ${r}`);
    if (!M.required.includes('photos') && !L.photoCount && mp !== 'other') add('photos', 'Add a photo so buyers can see it', 'warning');
    const full = (listing.title || item.title || '').trim(); if (full.length > M.titleMax) add('title', listing.title ? `${name(mp)} titles can be up to ${M.titleMax} characters` : `Title will be shortened to ${M.titleMax} characters`, listing.title ? 'error' : 'warning');
    if (L.description.length > M.descMax) add('description', `${name(mp)} descriptions can be up to ${M.descMax} characters. This one is ${L.description.length}`);
    if (L.photoCount > M.photoMax) add('photos', `Only the first ${M.photoMax} photos will be used`, 'warning');
    const floor = this.ctx.pricing.floor(mp, item);
    if (L.price != null) {
      if (M.wholeDollars && L.price % 100) add('price', `${name(mp)} only takes whole-dollar prices`);
      if (M.minPrice && L.price < M.minPrice) add('price', `The lowest price on ${name(mp)} is ${money(M.minPrice)}`);
      if (L.price < floor) add('price', `This is below your minimum of ${money(floor)} on ${name(mp)}`);
      else if (listing.price == null && this.ctx.pricing.suggest(mp, item.target_price) < floor) add('price', `Raised to ${money(L.price)} to protect your minimum`, 'warning');
    }
    if (this.available(item) < 1) add('quantity', item.archived_at ? 'This item is archived' : 'None available to sell');
    if (mp === 'etsy') { const a = J(item.attributes); if (!L.overrides.who_made && !a.who_made) add('who_made', 'Tell Etsy who made it'); if (!L.overrides.when_made && !a.when_made) add('when_made', 'Tell Etsy when it was made. Resold items must be at least 20 years old'); }
    for (const p of this.ctx.connections.adapter(mp).validate?.(L) || []) problems.push(p);
    return { marketplace: mp, title: L.title, description: L.description, price: L.price, floor, fees: L.price ? this.ctx.pricing.profit(mp, item, L.price).fees : 0, profit: L.price ? this.ctx.pricing.profit(mp, item, L.price).profit : null, category: L.category, condition: L.condition, quantity: L.quantity, photos: L.photos.map(p => p.file), problems, note: M.note || '', limits: { title: M.titleMax, description: M.descMax, photos: M.photoMax, wholeDollars: !!M.wholeDollars } };
  }

  /* ---------- editing ---------- */
  cleanPatch(b, mp, item) {
    const o = {}; for (const k of ['title', 'description']) if (b[k] !== undefined) o[k] = b[k] === '' || b[k] == null ? null : String(b[k]).slice(0, 60000);
    if (b.price !== undefined) { o.price = cents(b.price, 'Price'); const f = this.ctx.pricing.floor(mp, item); if (o.price != null && o.price < f && !b.allow_below_minimum) throw new AppError(`That’s below your minimum of ${money(f)} for this item on ${name(mp)}.`, 409, { code: 'below_floor', floor: f }); }
    if (b.quantity !== undefined) { const n = b.quantity === '' || b.quantity == null ? null : Number(b.quantity); if (n !== null && (!Number.isInteger(n) || n < 1)) throw new AppError('Quantity must be a whole number of at least 1'); o.quantity = n; }
    if (b.url !== undefined) { o.url = b.url || null; if (b.url && !/^https?:\/\//i.test(b.url)) throw new AppError('Use a full web address that starts with https://'); } if (b.external_id !== undefined) o.external_id = b.external_id || null; return o;
  }
  open(itemId, mp) { return this.db.get(`SELECT * FROM listings WHERE item_id=? AND marketplace=? AND status NOT IN ('delisted','sold') ORDER BY id DESC LIMIT 1`, itemId, mp); }
  create(itemId, mp, b = {}) {
    if (!MARKETS[mp]) throw new AppError('Unknown marketplace'); const item = this.ctx.inventory.row(itemId);
    return this.db.tx(() => {
      const ex = this.open(itemId, mp); if (ex && !b.external_id) return this.patch(ex.id, b);
      const now = nowIso(), status = b.status === 'active' ? 'active' : 'draft', p = this.cleanPatch(b, mp, item);
      const id = this.db.insert('listings', { item_id: itemId, marketplace: mp, status, overrides: b.overrides || {}, meta: b.meta || {}, ...p, ...(status === 'active' ? { listed_at: b.listed_at || now, live_price: b.live_price ?? p.price ?? this.priceFor(item, null, mp), live_quantity: b.live_quantity ?? this.targetQuantity(item, null, mp), verified_at: now, verified_by: b.by || 'import' } : {}), import_id: b.import_id || null, created_at: now, updated_at: now });
      this.event(id, status === 'active' ? 'Imported' : 'Draft created'); this.ctx.emit('listings'); this.ctx.emit('items'); return this.shape(this.row(id));
    });
  }
  patch(id, b) {
    return this.db.tx(() => {
      const l = this.row(id), item = this.ctx.inventory.row(l.item_id), o = this.cleanPatch(b, l.marketplace, item);
      if (b.overrides !== undefined) { const v = { ...J(l.overrides), ...b.overrides }; for (const k in v) if (v[k] === null || v[k] === '') delete v[k]; o.overrides = JSON.stringify(v); if (b.overrides.category) this.learnCategory(item, l.marketplace, b.overrides.category); }
      if (b.publish_at !== undefined && l.status === 'draft' && b.publish_at === null) { this.ctx.jobs.cancelFor(id, 'publish', 'Schedule removed'); o.publish_at = null; }
      if (['sold', 'delisted'].includes(l.status) && Object.keys(o).some(k => k !== 'url')) throw new AppError('This listing has ended, so it can’t be edited. List the item again instead.');
      const changed = Object.keys(o).filter(k => String(o[k] ?? '') !== String(l[k] ?? '')); if (!changed.length) return this.shape(l);
      this.set(id, Object.fromEntries(changed.map(k => [k, o[k]])), 'Edited', changed.join(', ')); if (l.status === 'failed') this.set(id, { status: 'draft', error: null });
      this.syncItem(l.item_id); return this.shape(this.row(id));
    });
  }

  /* ---------- publishing ---------- */
  publish({ item_ids, marketplaces, publish_at = null }) {
    if (!item_ids?.length) throw new AppError('Choose at least one item.'); if (!marketplaces?.length) throw new AppError('Choose at least one marketplace.');
    const at = publish_at ? new Date(publish_at) : null; if (at && Number.isNaN(at.getTime())) throw new AppError('Choose a valid date and time.'); const later = at && at > new Date();
    const out = { queued: 0, listings: [], skipped: [] };
    this.db.tx(() => { for (const iid of item_ids) { const item = this.ctx.inventory.row(iid); for (const mp of marketplaces) {
      const skip = (reason, extra) => out.skipped.push({ item_id: iid, title: item.title || item.internal_id, marketplace: mp, reason, ...extra });
      if (!MARKETS[mp] || mp === 'other') { skip('Unknown marketplace'); continue; }
      if (!this.ctx.connections.row(mp).enabled) { skip(`Connect ${name(mp)} first`, { code: 'not_connected' }); continue; }
      if (this.available(item) < 1) { skip(item.archived_at ? 'Archived' : 'None available to sell', { code: 'unavailable' }); continue; }
      let l = this.open(iid, mp); if (l && LIVE.includes(l.status)) { skip(l.status === 'publishing' ? 'Already being listed' : 'Already listed there', { code: 'already' }); continue; }
      if (!l) l = this.create(iid, mp); const bad = this.preview(iid, mp).problems.filter(p => p.level === 'error');
      if (bad.length) { this.set(l.id, { status: 'draft' }); skip(bad.map(p => p.message).join('. '), { code: 'incomplete', listing_id: l.id, problems: bad }); continue; }
      this.ctx.jobs.cancelFor(l.id, 'publish', 'Rescheduled');
      if (later) this.set(l.id, { status: 'draft', publish_at: at.toISOString(), error: null }, 'Scheduled', at.toISOString()); else this.set(l.id, { status: 'publishing', publish_at: null, error: null }, 'Publishing started');
      this.ctx.jobs.add('publish', { marketplace: mp, listing_id: l.id, item_id: iid, dedupe: `publish:${l.id}`, run_at: later ? at.toISOString() : undefined }); out.queued++; out.listings.push(l.id);
    } } }); this.ctx.emit('items'); return out;
  }
  /** Only called with proof: the marketplace answered, or the seller or extension confirmed it. */
  live(id, { externalId, url, meta, price, quantity, by = 'marketplace' }) {
    const l = this.row(id), item = this.ctx.inventory.row(l.item_id), now = nowIso(), L = this.build(l, item);
    if (url && !/^https?:\/\//i.test(url)) url = null; if (meta) this.meta(id, meta); this.meta(id, { sent: { title: L.title, description: L.description }, end_requested: null });
    const r = this.set(id, { status: 'active', external_id: externalId || l.external_id, url: url || l.url || (externalId ? MARKETS[l.marketplace].listingUrl(externalId) : null), live_price: price ?? L.price, live_quantity: quantity ?? Math.max(1, L.quantity), listed_at: l.listed_at || now, ended_at: null, publish_at: null, verified_at: now, verified_by: by, error: null }, 'Listed', by === 'marketplace' ? `Confirmed by ${name(l.marketplace)}` : `Confirmed by ${by === 'extension' ? 'the browser extension' : 'you'}`);
    this.resolve(id); this.ctx.emit('items'); const ask = J(l.meta).end_requested;
    // A sale asked for this removal, but the order may have been canceled since. Then the listing can stay.
    if (ask && !(ask.sale && this.available(item) > 0)) this.end([id], ask.reason || 'You asked to remove it', { orderId: ask.orderId, sale: !!ask.sale }); else this.syncItem(l.item_id); return r;
  }
  ended(id, { reason = 'Removed', by = 'marketplace', sale = false, orderId } = {}) {
    const l = this.row(id); if (['delisted', 'sold'].includes(l.status)) return l; if (orderId) this.meta(id, { ended_for_order: orderId });
    const now = nowIso(), r = this.set(id, { status: 'delisted', ended_at: now, live_quantity: 0, verified_at: now, verified_by: by, ended_reason: reason, error: null }, 'Removed', `${reason}. ${by === 'marketplace' ? `Confirmed by ${name(l.marketplace)}` : `Confirmed by ${by === 'extension' ? 'the browser extension' : 'you'}`}`);
    this.resolve(id); this.ctx.emit('items'); if (sale) { const it = this.ctx.inventory.row(l.item_id); this.ctx.notify.send('delist_ok', `Removed from ${name(l.marketplace)}`, { body: `${it.title} sold elsewhere and is no longer listed on ${name(l.marketplace)}.`, link: `#/inventory/${l.item_id}`, key: `delisted:${id}` }); } return r;
  }
  resolve(id) { for (const k of ['delist', 'risk', 'publish', 'sync']) this.ctx.notify.resolve(`${k}:${id}`); }

  /* ---------- ending ---------- */
  end(ids, reason = 'You removed it', { orderId, sale = false, relist = false, priority } = {}) {
    const out = { queued: 0, done: 0, skipped: [] };
    this.db.tx(() => { for (const id of ids) {
      const l = this.row(id); if (['delisted', 'sold'].includes(l.status)) { out.skipped.push({ id, reason: 'Already ended' }); continue; }
      if (['draft', 'failed', 'publishing'].includes(l.status) && !l.external_id) {
        const j = this.job(id); if (j?.status === 'running' || this.mayBePosted(j)) { this.endLater(l, { reason, orderId, sale }); out.queued++; continue; }
        // A failed publish may have reached the marketplace before the connection dropped, so check instead of assuming.
        if (l.status !== 'failed' || !this.ctx.jobs.maybePublished(id)) { this.ctx.jobs.cancelFor(id, null, reason); this.meta(id, { end_requested: null, ...(orderId ? { ended_for_order: orderId } : {}) }); this.set(id, { status: 'delisted', ended_at: nowIso(), ended_reason: 'Never posted', publish_at: null }, 'Closed before posting', reason); this.ctx.notify.resolve(`publish:${id}`); out.done++; continue; }
      }
      this.ctx.jobs.cancelFor(id, ['update', 'set_quantity', 'publish', 'verify'], 'Listing is being removed'); this.set(id, { status: 'delisting', ended_reason: reason }, 'Removal started', reason);
      const j = this.ctx.jobs.add('delist', { marketplace: l.marketplace, listing_id: id, item_id: l.item_id, order_id: orderId, payload: { reason, sale, relist }, dedupe: `delist:${id}`, priority: priority ?? (sale ? 1 : 4), max_attempts: 6 });
      if (j.existed && sale) this.db.update('jobs', j.id, { payload: { ...J(j.payload), reason, sale }, order_id: orderId || null, priority: 1, run_at: j.status === 'queued' ? nowIso() : j.run_at }); out.queued++;
    } }); this.ctx.emit('items'); return out;
  }
  /** Waiting on a person or the browser, and the final button may already have been pressed. */
  mayBePosted(j) {
    if (j?.type !== 'publish' || j.status !== 'needs_you') return false;
    const p = J(this.db.get('SELECT payload FROM jobs WHERE id=?', j.id).payload);
    return !!(p.auto_started || p.by_hand || p.restore_review);
  }
  /** Remove it as soon as it's known to be up. Until then it is never called removed. */
  endLater(l, { reason, orderId, sale }) {
    const old = J(l.meta).end_requested || {};
    this.meta(l.id, { end_requested: { reason, sale: sale || !!old.sale, orderId: orderId || old.orderId || null } });
    const j = this.job(l.id), p = j && J(this.db.get('SELECT payload FROM jobs WHERE id=?', j.id).payload);
    // While the browser is still finishing it reports back by itself. Otherwise only the seller can tell.
    if (j?.status === 'needs_you' && (p.auto_failed || !p.auto_started)) this.askIfPosted(l.id);
  }
  askIfPosted(id) {
    const l = this.row(id), item = this.ctx.inventory.row(l.item_id), sale = !!J(l.meta).end_requested?.sale, mk = name(l.marketplace);
    this.ctx.notify.send(sale ? 'duplicate_risk' : 'needs_you', `Check if ${item.title} went up on ${mk}`, {
      body: `${sale ? 'It sold elsewhere while it was being posted' : 'You removed it while it was being posted'}. If it’s on ${mk}, paste its link so Backroom can take it down.`,
      link: `#/by-hand/${id}`, key: `risk:${id}`, priority: sale ? 'critical' : 'high'
    });
  }
  /** Closed here before the marketplace's answer arrived, and now it turns out to be up. Save the link, then take it down. */
  postedAfterAll(id, { url, external_id, by }) {
    const l = this.row(id);
    if (url) { const p = this.ctx.connections.parseListing(url); if (!p || p.marketplace !== l.marketplace) throw new AppError(`That link isn’t a ${name(l.marketplace)} listing.`); external_id ||= p.external_id; }
    return this.db.tx(() => {
      const sale = this.available(this.ctx.inventory.row(l.item_id)) < 1;
      this.meta(id, { end_requested: { reason: l.ended_reason === 'Never posted' ? 'It went up after it was closed here' : l.ended_reason, sale, orderId: J(l.meta).ended_for_order || null } });
      this.live(id, { externalId: external_id, url, by });
      return this.shape(this.row(id));
    });
  }
  clone(l, extra = {}) { const m = J(l.meta); return this.create(l.item_id, l.marketplace, { title: l.title, description: l.description, price: l.price, quantity: l.quantity, overrides: J(l.overrides), allow_below_minimum: true, meta: m.config ? { config: m.config } : {}, ...extra }); }
  relist(ids) {
    const out = { queued: 0, skipped: [] };
    for (const id of ids) {
      const l = this.row(id), w = RELIST_WAIT[l.marketplace], since = l.listed_at ? (Date.now() - new Date(l.listed_at)) / DAY : 999; const skip = reason => out.skipped.push({ id, item_id: l.item_id, marketplace: l.marketplace, reason });
      if (w && since < w) { skip(`${name(l.marketplace)} restricts relisting the same item within ${w} days. Try again in ${Math.ceil(w - since)} days`); continue; }
      if (['active', 'update_pending'].includes(l.status)) { this.end([id], 'Refreshing this listing', { relist: true }); out.queued++; continue; }
      if (LIVE.includes(l.status)) { skip('Busy with another change'); continue; }
      if (this.available(this.ctx.inventory.row(l.item_id)) < 1) { skip('None available to sell'); continue; }
      if (['delisted', 'sold'].includes(l.status)) this.clone(l); const r = this.publish({ item_ids: [l.item_id], marketplaces: [l.marketplace] }); out.queued += r.queued; for (const s of r.skipped) skip(s.reason);
      if (r.queued) this.meta(id, { restorable: null });
    } return out;
  }
  /** After a canceled order, remember which listings came down because of it. They only go back up when the seller says so. */
  markRestorable(order) {
    const oid = typeof order === 'object' ? order.id : order; const ids = [];
    for (const l of this.db.all("SELECT * FROM listings WHERE status IN ('delisted','sold','delisting') AND (json_extract(meta,'$.ended_for_order')=? OR json_extract(meta,'$.sold_order')=?)", oid, oid)) if (!this.open(l.item_id, l.marketplace) || l.status === 'delisting') { this.meta(l.id, { restorable: true }); ids.push(l.id); }
    if (ids.length) this.ctx.emit('listings'); return ids;
  }
  restore(ids) {
    const out = { queued: 0, skipped: [] };
    for (const id of ids) {
      const l = this.row(id), m = J(l.meta), skip = reason => out.skipped.push({ id, item_id: l.item_id, marketplace: l.marketplace, reason });
      if (!m.restorable) { skip('This listing isn’t waiting to be restored'); continue; } if (l.status === 'delisting') { skip('Still being removed. Try again in a moment'); continue; }
      if (this.available(this.ctx.inventory.row(l.item_id)) < 1) { skip('None available to sell'); continue; }
      if (!this.open(l.item_id, l.marketplace)) this.clone(l); const r = this.publish({ item_ids: [l.item_id], marketplaces: [l.marketplace] }); if (r.queued) { this.meta(id, { restorable: null }); this.event(id, 'Restored', 'Listed again after a canceled order'); } out.queued += r.queued; for (const s of r.skipped) skip(s.reason);
    } return out;
  }

  /* ---------- keeping marketplaces in step ---------- */
  /** Compare what is live with what should be live and queue only the differences. Safe to call any number of times. */
  syncItem(itemId, { orderId, sale = false } = {}) {
    this.db.tx(() => {
      this.ctx.orders.reallocate(itemId); const item = this.ctx.inventory.row(itemId), avail = this.available(item);
      const rows = this.db.all(`SELECT * FROM listings WHERE item_id=? AND status IN (${q(LIVE)},'draft')`, itemId);
      if (avail < 1) {
        const up = rows.filter(l => !(l.status === 'draft' && !l.publish_at)); if (!up.length) return; const why = orderId || sale ? 'Sold on another marketplace' : 'None left to sell';
        for (const l of up) {
          if (l.status === 'delisting') { this.end([l.id], why, { orderId, sale: !!orderId || sale }); continue; } if (l.status === 'reserved') continue;
          if (l.status !== 'draft' && l.status !== 'publishing' && !this.ctx.jobs.auto('auto_delist')) { this.risk(l, item, `Automatic removal is turned off, so ${name(l.marketplace)} still shows it for sale.`); continue; }
          if (l.status === 'draft') { this.ctx.jobs.cancelFor(l.id, 'publish', why); this.set(l.id, { publish_at: null }, 'Schedule removed', why); } else this.end([l.id], why, { orderId, sale: !!orderId || sale });
        } return;
      }
      for (const l of rows) {
        if (!['active', 'update_pending'].includes(l.status)) continue; this.ctx.notify.resolve(`risk:${l.id}`);
        const want = this.targetQuantity(item, l, l.marketplace);
        if (MULTI.has(l.marketplace) && l.live_quantity != null && want !== l.live_quantity) {
          if (this.ctx.jobs.auto('sync_quantities')) this.ctx.jobs.add('set_quantity', { marketplace: l.marketplace, listing_id: l.id, item_id: itemId, order_id: orderId, dedupe: `quantity:${l.id}`, priority: want < l.live_quantity ? 1 : 5, payload: { sale }, max_attempts: 6 });
          else if (want < l.live_quantity) this.risk(l, item, `Only ${want} left, but ${name(l.marketplace)} still shows ${l.live_quantity}.`);
        }
        this.syncDetails(l, item);
      }
    });
  }
  risk(l, item, body) { this.ctx.notify.send('duplicate_risk', `${item.title} could sell twice`, { body, link: `#/inventory/${item.id}`, key: `risk:${l.id}` }); }
  syncDetails(l, item, { approved = false } = {}) {
    const L = this.build(l, item), m = J(l.meta); let price = L.price; const live = l.live_price, drop = live && price != null && price < live ? (1 - price / live) * 100 : 0, limit = this.ctx.jobs.auto('price_approval') ? this.ctx.settings.get('profit').approveDropPercent : 0;
    if (!approved && limit > 0 && drop > limit && m.approved_price !== price) {
      if (m.rejected_price !== price) this.askApproval(l, item, live, price, drop); price = live;
    } else if (price !== live) this.dropApproval(l.id);
    const text = m.sent && (m.sent.title !== L.title || m.sent.description !== L.description);
    if ((price != null && price !== live) || text) { if (l.status === 'active') this.set(l.id, { status: 'update_pending' }); this.ctx.jobs.add('update', { marketplace: l.marketplace, listing_id: l.id, item_id: item.id, dedupe: `update:${l.id}`, payload: {} }); }
    else if (l.status === 'update_pending') { const j = this.job(l.id); if (!j || j.type !== 'update' || ['queued', 'blocked'].includes(j.status)) { this.ctx.jobs.cancelFor(l.id, 'update', 'Nothing left to change'); this.set(l.id, { status: 'active' }); } }
  }
  askApproval(l, item, from, to, drop) {
    const ex = this.db.get("SELECT * FROM approvals WHERE kind='price_drop' AND status='pending' AND json_extract(payload,'$.listing_id')=?", l.id), payload = { listing_id: l.id, item_id: item.id, from, price: to }; const row = { title: `Drop ${item.title} to ${money(to)} on ${name(l.marketplace)}?`, detail: `That’s ${Math.round(drop)}% less than the current ${money(from)}.`, payload };
    if (ex) { if (J(ex.payload).price !== to) this.db.update('approvals', ex.id, row); } else this.db.insert('approvals', { kind: 'price_drop', ...row, status: 'pending', created_at: nowIso() });
    this.ctx.notify.send('approval', row.title, { body: row.detail, link: '#/automation?tab=approvals', key: `approval:${l.id}` }); this.ctx.emit('automations');
  }
  dropApproval(listingId) { const r = this.db.run("UPDATE approvals SET status='expired', decided_at=? WHERE kind='price_drop' AND status='pending' AND json_extract(payload,'$.listing_id')=?", nowIso(), listingId); if (r.changes) { this.ctx.notify.resolve(`approval:${listingId}`); this.ctx.emit('automations'); } }
  /** Called by automations.decide for approvals of kind price_drop. */
  decidePrice({ listing_id, price }, approve) {
    const l = this.row(listing_id); this.meta(l.id, approve ? { approved_price: price, rejected_price: null } : { rejected_price: price, approved_price: null }); this.ctx.notify.resolve(`approval:${l.id}`); this.event(l.id, approve ? 'Price drop approved' : 'Price drop declined', money(price));
    if (approve && ['active', 'update_pending'].includes(l.status)) this.syncItem(l.item_id); return this.shape(this.row(l.id));
  }
  /** The marketplace accepted these values. */
  updated(id, { price, title, description, quantity, by = 'marketplace' }) {
    const l = this.row(id), m = J(l.meta); if (title !== undefined) this.meta(id, { sent: { title, description } }); if (m.approved_price === price) this.meta(id, { approved_price: null });
    const patch = { verified_at: nowIso(), verified_by: by, error: null }; if (price != null) patch.live_price = price; if (quantity != null) patch.live_quantity = quantity; if (['update_pending', 'attention'].includes(l.status)) patch.status = 'active';
    this.set(id, patch, quantity != null && price == null ? 'Quantity updated' : 'Updated', [price != null && price !== l.live_price ? `Price ${money(price)}` : '', quantity != null ? `Quantity ${quantity}` : ''].filter(Boolean).join(', ')); this.ctx.notify.resolve(`sync:${id}`); this.ctx.notify.resolve(`delist:${id}`); if (l.status !== 'delisting') this.syncItem(l.item_id);
  }

  /** The seller or the extension reports what the marketplace page shows. */
  confirm(id, { state = 'active', url, external_id, by = 'you', price } = {}) {
    if (!['active', 'ended', 'sold'].includes(state)) throw new AppError('Choose active, ended or sold.'); const l = this.row(id);
    if (url) { const p = this.ctx.connections.parseListing(url); if (!p || p.marketplace !== l.marketplace) throw new AppError(`That link isn’t a ${name(l.marketplace)} listing.`); external_id ||= p.external_id; }
    if (state === 'active' && l.status === 'delisted' && !l.external_id && external_id && this.available(this.ctx.inventory.row(l.item_id)) < 1) return this.postedAfterAll(id, { url, external_id, by });
    const j = this.job(id); const matches = j && ((j.type === 'publish' && state === 'active') || (j.type === 'delist' && state !== 'active')); if (matches && j.status === 'running') throw new AppError('Backroom is working on this right now. Try again in a moment.', 409);
    return this.db.tx(() => {
      if (state === 'active') {
        const item = this.ctx.inventory.row(l.item_id);
        if (['delisted', 'sold', 'delisting'].includes(l.status)) { if (l.status === 'delisting' || this.available(item) < 1) { this.set(id, { status: 'attention', error: `Still live on ${name(l.marketplace)}` }, 'Still live', `Seen by ${by}`); this.risk(l, item, `${name(l.marketplace)} still shows this for sale. Remove it now.`); if (l.status !== 'delisting') this.end([id], 'Still live after it ended', { sale: true }); return this.shape(this.row(id)); } }
        if (matches) this.ctx.jobs.close(j.id, 'succeeded', `Confirmed by ${by}`); this.live(id, { externalId: external_id, url, price, by });
      } else if (state === 'ended') { const wasRelist = matches && J(this.db.get('SELECT payload FROM jobs WHERE id=?', j.id).payload); this.ctx.jobs.cancelFor(id, null, `Confirmed removed by ${by}`, matches ? j.id : null); if (matches) this.ctx.jobs.close(j.id, 'succeeded', `Confirmed by ${by}`); const p = wasRelist || {}; this.ended(id, { reason: l.ended_reason || 'Removed outside Backroom', by, sale: p.sale, orderId: matches ? this.db.get('SELECT order_id FROM jobs WHERE id=?', j.id).order_id : undefined }); if (p.relist) this.relist([id]); }
      else { this.ctx.jobs.cancelFor(id, null, 'Sold'); this.soldElsewhere(id, by); }
      return this.shape(this.row(id));
    });
  }
  /** A listing page the extension looked at. */
  seen(b) { return (this.ctx.ext ||= new Ext(this.ctx)).seen(b); }
  /** The marketplace page says sold but no order has been recorded yet. */
  soldElsewhere(id, by = 'marketplace') {
    const l = this.row(id), item = this.ctx.inventory.row(l.item_id); if (l.status === 'sold') return; const hasOrder = this.db.get("SELECT 1 x FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.listing_id=? AND o.order_status!='canceled'", id);
    this.set(id, { status: 'sold', ended_at: nowIso(), live_quantity: 0, verified_at: nowIso(), verified_by: by, error: null }, 'Sold', hasOrder ? '' : 'No order recorded yet'); this.resolve(id); if (hasOrder) return;
    this.ctx.notify.send(this.available(item) < 1 ? 'duplicate_risk' : 'new_sale', this.available(item) < 1 ? `${item.title} may have sold twice` : `${item.title} sold on ${name(l.marketplace)}`, { body: `${name(l.marketplace)} shows this as sold. Record the sale so stock and profit stay right.`, link: `#/orders?new=1&item=${l.item_id}&marketplace=${l.marketplace}`, key: `risk:${id}`, priority: 'critical' });
    this.ctx.connections.sync(l.marketplace, ['sync_orders']);
  }
  duplicates() {
    const g = this.db.all(`SELECT item_id, marketplace, count(*) n FROM listings WHERE status IN (${q(MAYBE_LIVE)}) GROUP BY item_id, marketplace HAVING n>1`).map(r => ({ why: `Listed ${r.n} times on ${name(r.marketplace)}`, rows: this.db.all(`SELECT * FROM listings WHERE item_id=? AND marketplace=? AND status IN (${q(MAYBE_LIVE)}) ORDER BY id`, r.item_id, r.marketplace) }));
    for (const r of this.db.all(`SELECT marketplace, external_id, count(DISTINCT item_id) n FROM listings WHERE external_id IS NOT NULL AND status IN (${q(MAYBE_LIVE)}) GROUP BY marketplace, external_id HAVING n>1`)) g.push({ why: `One ${name(r.marketplace)} listing is linked to ${r.n} items`, rows: this.db.all('SELECT * FROM listings WHERE marketplace=? AND external_id=?', r.marketplace, r.external_id) });
    return g.map(x => ({ why: x.why, marketplace: x.rows[0].marketplace, listings: x.rows.map(r => ({ ...this.shape(r), item_title: this.db.get('SELECT title FROM items WHERE id=?', r.item_id).title })) }));
  }
  query({ status, marketplace, search, view, item_id, limit = 60, offset = 0 } = {}) {
    if (view === 'duplicates') { const d = this.duplicates(); return { total: d.length, counts: this.counts(marketplace), listings: d.flatMap(x => x.listings), groups: d }; }
    const w = [], p = []; if (view === 'restorable') w.push("json_extract(l.meta,'$.restorable')=1"); if (view === 'scheduled') w.push("l.status='draft' AND l.publish_at IS NOT NULL");
    if (marketplace) { w.push('l.marketplace=?'); p.push(marketplace); } if (item_id) { w.push('l.item_id=?'); p.push(+item_id); }
    const group = { live: MAYBE_LIVE, busy: ['publishing', 'update_pending', 'delisting'], problems: ['failed', 'attention'], ended: ['delisted', 'sold'] }[status]; if (group) w.push(`l.status IN (${q(group)})`); else if (status && status !== 'all') { w.push('l.status=?'); p.push(status); }
    for (const t of normText(search).split(' ').filter(Boolean)) { w.push("(lower(i.title)||' '||lower(coalesce(l.title,''))||' '||lower(i.sku)||' '||lower(i.brand)||' '||lower(coalesce(l.external_id,''))) LIKE ?"); p.push(`%${t}%`); }
    const W = w.length ? 'WHERE ' + w.join(' AND ') : '', from = `FROM listings l JOIN items i ON i.id=l.item_id ${W}`;
    const rows = this.db.all(`SELECT l.*, i.title item_title, i.internal_id, i.target_price, i.quantity-i.reserved available, (SELECT file FROM photos WHERE item_id=i.id ORDER BY position, id LIMIT 1) photo ${from} ORDER BY l.updated_at DESC, l.id DESC LIMIT ? OFFSET ?`, ...p, Math.min(+limit || 60, 500), +offset || 0);
    return { total: this.db.get(`SELECT count(*) n ${from}`, ...p).n, counts: this.counts(marketplace), listings: rows.map(r => { const { description, ...s } = this.shape(r); s.job = this.job(r.id); s.shown_price = r.live_price ?? this.priceFor(this.ctx.inventory.row(r.item_id), r, r.marketplace); return s; }) };
  }
  counts(mp) { const c = Object.fromEntries(this.db.all(`SELECT status, count(*) n FROM listings ${mp ? 'WHERE marketplace=?' : ''} GROUP BY status`, ...(mp ? [mp] : [])).map(r => [r.status, r.n])); const s = a => a.reduce((t, k) => t + (c[k] || 0), 0); return { ...c, all: s(Object.keys(c)), live: s(MAYBE_LIVE), problems: s(['failed', 'attention']), ended: s(['delisted', 'sold']), restorable: this.db.get("SELECT count(*) n FROM listings WHERE json_extract(meta,'$.restorable')=1").n, scheduled: this.db.get("SELECT count(*) n FROM listings WHERE status='draft' AND publish_at IS NOT NULL").n, duplicates: this.duplicates().length }; }
}
