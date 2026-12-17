import { AppError, J, cents, nowIso, similarity, normText, daysSince, parseDate, DAY } from '../lib/util.js';
import { MAYBE_LIVE, LIVE } from './markets.js';

const TEXT = ['sku', 'title', 'description', 'brand', 'category', 'subcategory', 'condition', 'size', 'color', 'source', 'notes', 'location', 'upc'];
const MONEY = { purchase_cost: 'Purchase cost', target_price: 'Price', min_price: 'Minimum price', min_profit: 'Minimum profit' };
const NUM = ['weight_oz', 'length_in', 'width_in', 'height_in'];
const LIMIT = { title: 300, description: 60000, notes: 20000 };

export class Inventory {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  clean(b, existing) {
    const o = {};
    for (const k of TEXT) if (b[k] !== undefined) { o[k] = String(b[k] ?? '').slice(0, LIMIT[k] || 500); if (k !== 'description' && k !== 'notes') o[k] = o[k].trim(); }
    for (const k in MONEY) if (b[k] !== undefined) o[k] = k === 'purchase_cost' ? cents(b[k], MONEY[k]) ?? 0 : cents(b[k], MONEY[k]);
    for (const k of NUM) if (b[k] !== undefined) { const n = b[k] === '' || b[k] == null ? null : Number(b[k]); if (n !== null && !(n >= 0 && n < 1e6)) throw new AppError('Weight and size must be positive numbers'); o[k] = n; }
    if (b.quantity !== undefined) { const n = Number(b.quantity); if (!Number.isInteger(n) || n < 0 || n > 1e6) throw new AppError('Quantity must be a whole number, zero or more'); if (existing && n < existing.reserved) throw new AppError(`${existing.reserved} of these are sold and waiting to ship, so quantity can’t go below that.`); o.quantity = n; }
    if (b.purchase_date !== undefined) { o.purchase_date = b.purchase_date ? String(parseDate(b.purchase_date) || '').slice(0, 10) || null : null; }
    if (b.attributes !== undefined) o.attributes = JSON.stringify(b.attributes || {}); if (b.shipping !== undefined) o.shipping = JSON.stringify(b.shipping || {});
    if (b.tags !== undefined) o.tags = JSON.stringify([...new Set((Array.isArray(b.tags) ? b.tags : String(b.tags || '').split(',')).map(t => String(t).trim()).filter(Boolean))].slice(0, 50));
    if (b.location_id !== undefined) o.location_id = b.location_id || null;
    return o;
  }
  create(b, { importId = null, quiet = false } = {}) {
    const o = this.clean(b); const now = nowIso();
    return this.db.tx(() => {
      const n = (this.db.get("SELECT coalesce(max(CAST(substr(internal_id,4) AS INTEGER)),0)+1 n FROM items").n); const internal_id = `BR-${String(n).padStart(6, '0')}`;
      const id = this.db.insert('items', { ...o, internal_id, sku: o.sku || `${this.ctx.settings.get('inventory').skuPrefix}${internal_id}`, import_id: importId, created_at: b.created_at || now, updated_at: now });
      if (!quiet) this.ctx.audit.log('create', 'items', id, `Added ${o.title || internal_id}`); this.ctx.emit('items'); return this.get(id);
    });
  }
  row(id) { const r = this.db.get('SELECT * FROM items WHERE id=?', id); if (!r) throw new AppError('That item doesn’t exist.', 404); return r; }
  static status(r) { if (r.archived_at) return 'archived'; const avail = r.quantity - r.reserved; if (r.quantity === 0) return r.sold_count > 0 ? 'sold' : 'out_of_stock'; if (avail === 0) return 'reserved'; return r.live > 0 ? 'listed' : 'unlisted'; }
  shape(r) {
    return { ...r, attributes: J(r.attributes), tags: J(r.tags, []), shipping: J(r.shipping), available: r.quantity - r.reserved, status: Inventory.status(r), age_days: daysSince(r.purchase_date ? r.purchase_date + 'T12:00:00' : r.created_at) };
  }
  get(id) {
    const live = `(SELECT count(*) FROM listings l WHERE l.item_id=i.id AND l.status IN (${MAYBE_LIVE.map(s => `'${s}'`)})) live`;
    const r = this.db.get(`SELECT i.*, ${live} FROM items i WHERE id=?`, id); if (!r) throw new AppError('That item doesn’t exist.', 404);
    const o = this.shape(r); o.photos = this.ctx.photos.list(id); o.listings = this.ctx.listings.forItem(id);
    o.sales = this.db.all('SELECT o.id, o.marketplace, o.external_id, o.sold_at, o.order_status, o.payment_status, oi.quantity, oi.unit_price, oi.unit_cost, oi.state FROM order_items oi JOIN orders o ON o.id=oi.order_id WHERE oi.item_id=? ORDER BY o.sold_at DESC', id);
    o.codes = this.db.all('SELECT kind, value FROM item_codes WHERE item_id=?', id); return o;
  }
  history(id) { return { events: this.db.all("SELECT e.at, l.marketplace, e.event, e.detail FROM listing_events e JOIN listings l ON l.id=e.listing_id WHERE l.item_id=? UNION ALL SELECT at, '' , action, summary FROM audit_log WHERE entity='items' AND entity_id=? ORDER BY at DESC LIMIT 300", id, id) }; }
  patch(id, b, { batch, summary, undoable = true } = {}) {
    return this.db.tx(() => {
      const cur = this.row(id); if (b.version !== undefined && Number(b.version) !== cur.version) throw new AppError('This item was changed somewhere else. Reload it before saving so nothing is lost.', 409, { code: 'conflict' });
      const o = this.clean(b, cur), changed = Object.keys(o).filter(k => String(o[k] ?? '') !== String(cur[k] ?? '')); if (!changed.length) return this.get(id);
      const after = Object.fromEntries(changed.map(k => [k, o[k]])), before = Object.fromEntries(changed.map(k => [k, cur[k]]));
      this.db.update('items', id, { ...after, updated_at: nowIso(), version: cur.version + 1 });
      this.ctx.audit.log('edit', 'items', id, summary || `Edited ${cur.title || cur.internal_id}`, { before, after, undoable, batch });
      if (['title', 'description', 'target_price', 'quantity', 'condition', 'brand', 'size', 'color', 'category'].some(k => changed.includes(k))) this.ctx.listings.syncItem(id);
      this.ctx.emit('items'); return this.get(id);
    });
  }
  duplicate(id) {
    const c = this.row(id); const keep = {}; for (const k of [...TEXT.filter(k => !['sku', 'upc', 'location'].includes(k)), ...Object.keys(MONEY), ...NUM]) keep[k] = c[k]; keep.upc = c.upc;
    const n = this.create({ ...keep, title: c.title, tags: J(c.tags, []), attributes: J(c.attributes), shipping: J(c.shipping), quantity: 1 }); this.ctx.photos.copy(id, n.id); return this.get(n.id);
  }
  archive(ids, on = true) {
    const batch = this.ctx.audit.batch(); const out = { done: 0, skipped: [] };
    this.db.tx(() => { for (const id of ids) {
      const c = this.row(id); if (!!c.archived_at === on) continue;
      if (on && c.reserved) { out.skipped.push({ id, title: c.title, reason: 'Sold and waiting to ship' }); continue; }
      if (on && this.db.get(`SELECT 1 x FROM listings WHERE item_id=? AND status IN (${LIVE.map(s => `'${s}'`)})`, id)) { out.skipped.push({ id, title: c.title, reason: 'Still listed. Remove its listings first' }); continue; }
      const at = on ? nowIso() : null; this.db.update('items', id, { archived_at: at, updated_at: nowIso(), version: c.version + 1 });
      this.ctx.audit.log(on ? 'archive' : 'restore', 'items', id, `${on ? 'Archived' : 'Restored'} ${c.title || c.internal_id}`, { before: { archived_at: c.archived_at }, after: { archived_at: at }, undoable: true, batch }); out.done++;
    } }); this.ctx.emit('items'); return { ...out, batch };
  }
  query(q = {}) {
    const w = [], p = []; const live = `(SELECT count(*) FROM listings l WHERE l.item_id=i.id AND l.status IN (${MAYBE_LIVE.map(s => `'${s}'`)}))`;
    const st = q.status || 'active';
    if (st === 'active') w.push('i.archived_at IS NULL AND i.quantity>0'); else if (st === 'archived') w.push('i.archived_at IS NOT NULL'); else if (st !== 'all') w.push('i.archived_at IS NULL');
    if (st === 'sold') w.push('i.quantity=0 AND i.sold_count>0'); if (st === 'out_of_stock') w.push('i.quantity=0 AND i.sold_count=0'); if (st === 'reserved') w.push('i.quantity>0 AND i.quantity=i.reserved');
    if (st === 'listed') w.push(`i.quantity>i.reserved AND ${live}>0`); if (st === 'unlisted') w.push(`i.quantity>i.reserved AND ${live}=0`);
    if (st === 'stale') { w.push('i.quantity>i.reserved AND coalesce(i.purchase_date, i.created_at) < ?'); p.push(new Date(Date.now() - this.ctx.settings.get('inventory').staleDays * DAY).toISOString()); }
    for (const t of normText(q.search).split(' ').filter(Boolean)) { w.push("(lower(i.title)||' '||lower(i.brand)||' '||lower(i.sku)||' '||lower(i.internal_id)||' '||lower(i.tags)||' '||lower(i.category)||' '||lower(i.subcategory)||' '||lower(i.size)||' '||lower(i.color)||' '||lower(i.upc)||' '||lower(i.location)||' '||lower(i.source)) LIKE ?"); p.push(`%${t}%`); }
    for (const k of ['brand', 'category', 'condition', 'size', 'source', 'location']) if (q[k]) { w.push(`i.${k}=?`); p.push(q[k]); }
    if (q.tag) { w.push('EXISTS (SELECT 1 FROM json_each(i.tags) WHERE value=?)'); p.push(q.tag); }
    if (q.on) { w.push(`EXISTS (SELECT 1 FROM listings l WHERE l.item_id=i.id AND l.marketplace=? AND l.status IN (${MAYBE_LIVE.map(s => `'${s}'`)}))`); p.push(q.on); }
    if (q.notOn) { w.push(`NOT EXISTS (SELECT 1 FROM listings l WHERE l.item_id=i.id AND l.marketplace=? AND l.status IN (${LIVE.map(s => `'${s}'`)}))`); p.push(q.notOn); }
    if (q.missing === 'cost') w.push('i.purchase_cost=0'); if (q.missing === 'price') w.push('i.target_price IS NULL'); if (q.missing === 'photos') w.push('NOT EXISTS (SELECT 1 FROM photos WHERE item_id=i.id)');
    if (q.import_id) { w.push('i.import_id=?'); p.push(+q.import_id); }
    const sort = { newest: 'i.created_at DESC, i.id DESC', oldest: 'coalesce(i.purchase_date,i.created_at) ASC, i.id', price_high: 'i.target_price DESC', price_low: 'i.target_price IS NULL, i.target_price ASC', cost_high: 'i.purchase_cost DESC', title: 'i.title COLLATE NOCASE', updated: 'i.updated_at DESC', brand: 'i.brand COLLATE NOCASE, i.title COLLATE NOCASE' }[q.sort] || 'i.created_at DESC, i.id DESC';
    const where = w.length ? 'WHERE ' + w.join(' AND ') : ''; const limit = Math.min(+q.limit || 60, 500), offset = +q.offset || 0;
    const t = this.db.get(`SELECT count(*) n, coalesce(sum(i.quantity),0) units, coalesce(sum(i.quantity*i.purchase_cost),0) cost, coalesce(sum((i.quantity-i.reserved)*coalesce(i.target_price,0)),0) asking FROM items i ${where}`, ...p);
    if (q.idsOnly) return { total: t.n, ids: this.db.all(`SELECT i.id FROM items i ${where}`, ...p).map(r => r.id) };
    const rows = this.db.all(`SELECT i.*, ${live} live, (SELECT file FROM photos WHERE item_id=i.id ORDER BY position, id LIMIT 1) photo, (SELECT json_group_array(json_object('m',marketplace,'s',status,'id',l.id,'j',(SELECT max(j.id) FROM jobs j WHERE j.listing_id=l.id AND j.status='needs_you'))) FROM listings l WHERE l.item_id=i.id AND l.status NOT IN ('delisted')) marks FROM items i ${where} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...p, limit, offset);
    return { total: t.n, units: t.units, cost: t.cost, asking: t.asking, items: rows.map(r => { const o = this.shape(r); o.marks = J(r.marks, []).map(({ j, ...m }) => j ? { ...m, w: this.ctx.handsfree?.will(this.db.get('SELECT * FROM jobs WHERE id=?', j)) ? 'auto' : 'you' } : m); delete o.description; return o; }) };
  }
  facets() { const g = k => this.db.all(`SELECT ${k} v, count(*) n FROM items WHERE ${k}!='' GROUP BY ${k} ORDER BY n DESC LIMIT 300`); return { brand: g('brand'), category: g('category'), subcategory: g('subcategory'), condition: g('condition'), size: g('size'), source: g('source'), location: g('location'), tags: this.db.all('SELECT value v, count(*) n FROM items, json_each(items.tags) GROUP BY value ORDER BY n DESC LIMIT 200') }; }
  bulk(ids, action) {
    const batch = this.ctx.audit.batch(), out = { done: 0, skipped: [], batch }; if (!ids?.length) throw new AppError('Choose at least one item.');
    const apply = () => { for (const id of ids) { const c = this.row(id);
      try {
        if (action.type === 'edit') { const f = { ...action.fields }; if (f.addTags) { f.tags = [...J(c.tags, []), ...f.addTags]; delete f.addTags; } if (f.removeTags) { f.tags = (f.tags || J(c.tags, [])).filter(t => !f.removeTags.includes(t)); delete f.removeTags; } this.patch(id, f, { batch, summary: `Bulk edited ${c.title}` }); }
        else if (action.type === 'price') {
          if (c.target_price == null) { out.skipped.push({ id, title: c.title, reason: 'No price set' }); continue; }
          let v = action.mode === 'percent' ? Math.round(c.target_price * (1 + action.value / 100)) : action.mode === 'amount' ? c.target_price + action.value : action.value;
          if (action.ending) v = this.ctx.pricing.round(v, '', action.ending); if (v < 0) v = 0;
          if (c.min_price && v < c.min_price) { if (action.respectFloor === false) { out.skipped.push({ id, title: c.title, reason: 'Would go below its minimum price' }); continue; } v = c.min_price; }
          this.patch(id, { target_price: v }, { batch, summary: `Changed price of ${c.title}` });
        } else throw new AppError('Unknown bulk action'); out.done++;
      } catch (e) { if (!(e instanceof AppError)) throw e; out.skipped.push({ id, title: c.title, reason: e.message }); }
    } }; this.db.tx(apply); return out;
  }
  /** Likely duplicate records: same SKU or UPC+size, or nearly identical titles within one brand. */
  duplicates() {
    const rows = this.db.all('SELECT id, internal_id, sku, title, brand, size, color, upc, quantity, (SELECT file FROM photos WHERE item_id=items.id ORDER BY position LIMIT 1) photo FROM items WHERE archived_at IS NULL AND quantity>0'); const groups = [], seen = new Set();
    const add = (list, why) => { const k = list.map(r => r.id).sort().join(); if (list.length > 1 && !seen.has(k)) { seen.add(k); groups.push({ why, items: list }); } };
    const by = (f, why) => { const m = new Map(); for (const r of rows) { const k = f(r); if (k) m.set(k, [...(m.get(k) || []), r]); } for (const g of m.values()) add(g, why); };
    by(r => r.sku && r.sku.toLowerCase(), 'Same SKU'); by(r => r.title && normText(r.title) + '|' + r.size.toLowerCase() + '|' + r.color.toLowerCase(), 'Same title, size and color');
    const bk = new Map(); for (const r of rows) { const k = normText(r.brand) || normText(r.title).split(' ')[0]; if (k) bk.set(k, [...(bk.get(k) || []), r]); }
    for (const g of bk.values()) if (g.length <= 400) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) if (g[i].size === g[j].size && similarity(g[i].title, g[j].title) >= 0.88) add([g[i], g[j]], 'Very similar titles');
    return groups.slice(0, 200);
  }
  /** Merge b into a: listings, sales and photos move; b is archived, never deleted. */
  merge(a, b, { addQuantity = false } = {}) {
    if (a === b) throw new AppError('Choose two different items.');
    return this.db.tx(() => {
      const A = this.row(a), B = this.row(b); if (B.reserved) throw new AppError('One of these is waiting to ship. Finish that order first.');
      for (const t of ['listings', 'photos', 'order_items', 'offers', 'conversations', 'jobs']) this.db.run(`UPDATE ${t} SET item_id=? WHERE item_id=?`, a, b);
      const fill = {}; for (const k of [...TEXT, ...Object.keys(MONEY), ...NUM, 'purchase_date']) if (!['sku', 'location'].includes(k) && (A[k] == null || A[k] === '' || A[k] === 0) && B[k]) fill[k] = B[k];
      this.db.update('items', a, { ...fill, quantity: A.quantity + (addQuantity ? B.quantity : 0), sold_count: A.sold_count + B.sold_count, updated_at: nowIso(), version: A.version + 1 });
      this.db.update('items', b, { quantity: 0, sold_count: 0, version: B.version + 1, archived_at: nowIso(), notes: `${B.notes}\nMerged into ${A.internal_id}`.trim() });
      this.ctx.audit.log('merge', 'items', a, `Merged ${B.internal_id} into ${A.internal_id}`); this.ctx.listings.syncItem(a); this.ctx.emit('items'); return this.get(a);
    });
  }
}
