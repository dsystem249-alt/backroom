import { AppError, cents, localDay, nowIso } from '../lib/util.js';
import { range, addDays, dayStart, REALIZED_SQL } from './analytics.js';
import { MARKETS } from './markets.js';

/**
 * `overlap` says how a category avoids being counted twice in profit:
 *  cost  = already counted as the cost of each item when it sells, so never subtracted again.
 *  fees / shipping = only the part above what is already recorded on orders is subtracted.
 */
export const EXPENSE_CATEGORIES = [
  { key: 'inventory', label: 'Inventory purchases', overlap: 'cost', hint: 'Counted as each item sells, using the item’s cost.' }, { key: 'shipping_supplies', label: 'Shipping supplies' },
  { key: 'postage', label: 'Postage', overlap: 'shipping', hint: 'Only postage beyond what’s already on your orders lowers profit.' }, { key: 'marketplace_fees', label: 'Marketplace fees', overlap: 'fees', hint: 'Only fees beyond what’s already on your orders lower profit.' },
  { key: 'subscriptions', label: 'Subscriptions' }, { key: 'mileage', label: 'Mileage' }, { key: 'supplies', label: 'Business supplies' }, { key: 'other', label: 'Other' }
];
const EVERY = ['week', 'month', 'quarter', 'year'];
const day = v => { if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '') || Number.isNaN(dayStart(v).getTime())) throw new AppError('Choose a valid date.'); return v; };

export class Expenses {
  constructor(ctx) { this.ctx = ctx; }
  get db() { return this.ctx.db; }
  categories() { const own = this.ctx.settings.raw('expense_categories', []); return [...EXPENSE_CATEGORIES, ...own.map(c => ({ ...c, custom: true }))]; }
  label(k) { return this.categories().find(c => c.key === k)?.label || k; }
  addCategory(label) { label = String(label || '').trim().slice(0, 60); if (!label) throw new AppError('Give the category a name.'); const all = this.categories(), same = all.find(c => c.label.toLowerCase() === label.toLowerCase()); if (same) return same; const c = { key: 'c_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40) + '_' + all.length, label }; this.ctx.settings.setRaw('expense_categories', [...this.ctx.settings.raw('expense_categories', []), c]); return { ...c, custom: true }; }
  removeCategory(key) { if (this.db.get('SELECT 1 x FROM expenses WHERE category=? AND deleted_at IS NULL', key)) throw new AppError('Some expenses still use this category. Move them first.'); this.ctx.settings.setRaw('expense_categories', this.ctx.settings.raw('expense_categories', []).filter(c => c.key !== key)); }
  clean(b, cur) {
    const o = {}; if (b.date !== undefined || !cur) o.date = day(b.date || localDay()); if (b.category !== undefined || !cur) { o.category = b.category || 'other'; if (!this.categories().some(c => c.key === o.category)) throw new AppError('Choose a category.'); }
    for (const k of ['vendor', 'note']) if (b[k] !== undefined) o[k] = String(b[k] ?? '').trim().slice(0, 1000);
    const cat = o.category ?? cur?.category, miles = b.miles !== undefined ? b.miles : cur?.miles;
    if (cat === 'mileage') { const m = Number(miles); if (!(m > 0 && m < 1e5)) throw new AppError('Enter how many miles you drove.'); if (!cur || b.miles !== undefined || cur.category !== 'mileage') { o.miles = m; o.amount = Math.round(m * this.ctx.settings.get('mileageRate')); } }
    else { if (b.amount !== undefined || !cur) o.amount = cents(b.amount, 'Amount', { nullable: false }); if (cur?.miles != null) o.miles = null; } return o;
  }
  shape(r) { return { ...r, label: this.label(r.category) }; }
  get(id) { const r = this.db.get('SELECT * FROM expenses WHERE id=?', id); if (!r) throw new AppError('That expense doesn’t exist.', 404); return this.shape(r); }
  create(b) { const id = this.db.insert('expenses', { ...this.clean(b), created_at: nowIso() }); const e = this.get(id); this.ctx.audit.log('create', 'expenses', id, `Added expense ${e.label}`); this.ctx.emit('expenses'); return e; }
  patch(id, b) {
    const cur = this.db.get('SELECT * FROM expenses WHERE id=?', id); if (!cur) throw new AppError('That expense doesn’t exist.', 404); const o = this.clean(b, cur), ch = Object.keys(o).filter(k => String(o[k] ?? '') !== String(cur[k] ?? ''));
    if (ch.length) { const f = s => Object.fromEntries(ch.map(k => [k, s[k]])); this.db.update('expenses', id, f(o)); this.ctx.audit.log('edit', 'expenses', id, 'Edited expense', { before: f(cur), after: f(o), undoable: true }); this.ctx.emit('expenses'); } return this.get(id);
  }
  remove(id) { const cur = this.get(id); if (cur.deleted_at) return { batch: null }; const at = nowIso(), batch = this.ctx.audit.batch(); this.db.update('expenses', id, { deleted_at: at }); this.ctx.audit.log('delete', 'expenses', id, `Deleted expense ${cur.label}`, { before: { deleted_at: null }, after: { deleted_at: at }, undoable: true, batch }); this.ctx.emit('expenses'); return { batch }; }
  receipt(id, buf, name = '') { this.get(id); this.db.update('expenses', id, { receipt_file: buf ? this.ctx.photos.store(buf, { pdf: true }) : null, receipt_name: buf ? String(name).slice(0, 200) : null }); this.ctx.emit('expenses'); return this.get(id); }
  query({ search, category, from, to, missing, limit = 100, offset = 0 } = {}) {
    const w = ['deleted_at IS NULL'], p = []; if (category) { w.push('category=?'); p.push(category); } if (from) { w.push('date>=?'); p.push(from); } if (to) { w.push('date<=?'); p.push(to); } if (missing === 'receipt') w.push("receipt_file IS NULL AND category!='mileage'");
    for (const t of String(search || '').toLowerCase().split(/\s+/).filter(Boolean)) { w.push("lower(vendor||' '||note||' '||category) LIKE ?"); p.push(`%${t}%`); }
    const t = this.db.get(`SELECT count(*) n, coalesce(sum(amount),0) amount FROM expenses WHERE ${w.join(' AND ')}`, ...p); return { total: t.n, amount: t.amount, expenses: this.db.all(`SELECT * FROM expenses WHERE ${w.join(' AND ')} ORDER BY date DESC, id DESC LIMIT ? OFFSET ?`, ...p, Math.min(+limit, 1000), +offset).map(r => this.shape(r)), categories: this.categories() };
  }
  list(q) { return this.query(q); }
  // Recurring
  recurring() { return this.db.all('SELECT * FROM recurring_expenses ORDER BY active DESC, id').map(r => ({ ...this.shape(r), next: r.active ? this.periods(r, '9999-12-31', 1, localDay())[0] : null })); }
  saveRecurring(b, id) {
    const cur = id ? this.db.get('SELECT * FROM recurring_expenses WHERE id=?', id) : null; if (id && !cur) throw new AppError('That recurring expense doesn’t exist.', 404); const m = { ...cur, ...b }; if (!EVERY.includes(m.every || 'month')) throw new AppError('Choose how often it repeats.'); if (m.category === 'mileage') throw new AppError('Mileage can’t repeat automatically. Add each trip instead.');
    const c = this.clean({ date: m.start_date || localDay(), category: m.category, amount: m.amount, vendor: m.vendor || '', note: m.note || '' }); const o = { category: c.category, amount: c.amount, vendor: c.vendor, note: c.note, start_date: c.date, every: m.every || 'month', active: m.active === undefined ? 1 : m.active ? 1 : 0 };
    if (id) this.db.update('recurring_expenses', id, o); else id = this.db.insert('recurring_expenses', o); this.generate(); this.ctx.emit('expenses'); return this.recurring().find(r => r.id === id);
  }
  /** Stops future entries. Expenses already created stay in the books. */
  removeRecurring(id) { this.db.update('recurring_expenses', id, { active: 0 }); this.ctx.emit('expenses'); }
  periods(r, until, max = 1500, after = '') {
    const [y, m, d] = r.start_date.split('-').map(Number), out = []; for (let i = 0; i < 6000 && out.length < max; i++) { let x; if (r.every === 'week') x = addDays(r.start_date, i * 7); else { const mo = m - 1 + i * { month: 1, quarter: 3, year: 12 }[r.every]; x = localDay(new Date(y, mo, Math.min(d, new Date(y, mo + 1, 0).getDate()))); } if (x > until) break; if (x > after) out.push(x); } return out;
  }
  /** Adds every due entry that isn't there yet. Safe to run any number of times: one entry per period, even if it was deleted. */
  generate(today = localDay()) {
    let n = 0; this.db.tx(() => { for (const r of this.db.all('SELECT * FROM recurring_expenses WHERE active=1')) for (const date of this.periods(r, today)) n += Number(this.db.run('INSERT INTO expenses (date,category,amount,vendor,note,recurring_id,recurring_period,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING', date, r.category, r.amount, r.vendor, r.note, r.id, date, nowIso()).changes); }); if (n) this.ctx.emit('expenses'); return n;
  }
  byCategory(from, to) { return this.db.all('SELECT category key, count(*) count, sum(amount) amount, sum(miles) miles FROM expenses WHERE deleted_at IS NULL AND date>=? AND date<=? GROUP BY category ORDER BY amount DESC', from, to).map(r => ({ ...r, label: this.label(r.key), overlap: this.categories().find(c => c.key === r.key)?.overlap || null })); }
  /** How much of the logged expenses should lower profit, given what orders in the same period already include. */
  forProfit(from, to, t) {
    let counted = 0, total = 0; for (const c of this.byCategory(from, to)) { total += c.amount; counted += c.overlap === 'cost' ? 0 : c.overlap === 'fees' ? Math.max(0, c.amount - t.marketplace_fees - t.processing_fees) : c.overlap === 'shipping' ? Math.max(0, c.amount - t.shipping_cost) : c.amount; } return { counted, total, overlap: total - counted };
  }
  report(q = {}) {
    const r = range({ from: q.from || localDay().slice(0, 4) + '-01-01', to: q.to }); const cats = this.byCategory(r.from, r.to); const months = this.db.all("SELECT substr(date,1,7) month, sum(amount) amount, count(*) count FROM expenses WHERE deleted_at IS NULL AND date>=? AND date<=? GROUP BY 1 ORDER BY 1", r.from, r.to);
    return { from: r.from, to: r.to, total: cats.reduce((a, c) => a + c.amount, 0), categories: cats, months, years: this.db.all("SELECT substr(date,1,4) year, sum(amount) amount FROM expenses WHERE deleted_at IS NULL GROUP BY 1 ORDER BY 1 DESC"), missing_receipts: this.db.get("SELECT count(*) n FROM expenses WHERE deleted_at IS NULL AND receipt_file IS NULL AND category!='mileage' AND date>=? AND date<=?", r.from, r.to).n };
  }
  taxSummary(year = new Date().getFullYear()) {
    year = +year; if (!(year > 1999 && year < 2200)) throw new AppError('Choose a year.'); const r = range({ from: `${year}-01-01`, to: `${year}-12-31` }); const A = this.ctx.analytics, lines = A.lines(r.a, r.b), t = A.sum(lines);
    const paid = lines.filter(x => ['confirmed', 'partially_refunded', 'refunded'].includes(x.o.payment_status) && x.o.order_status !== 'canceled'); const s = (a, f) => a.reduce((n, x) => n + f(x), 0); const gross = s(paid, x => x.p.subtotal + x.p.shipping_charged);
    const refunds = s(paid, x => x.real ? x.p.refunded : x.p.subtotal + x.p.shipping_charged); const e = this.forProfit(r.from, r.to, t); const by = {}; for (const x of paid) { const m = by[x.o.marketplace] ||= { marketplace: x.o.marketplace, name: MARKETS[x.o.marketplace]?.name || x.o.marketplace, gross_receipts: 0, refunds: 0, fees: 0, orders: new Set() }; m.gross_receipts += x.p.subtotal + x.p.shipping_charged; m.refunds += x.real ? x.p.refunded : x.p.subtotal + x.p.shipping_charged; m.fees += x.real ? x.p.marketplace_fee + x.p.processing_fee : 0; m.orders.add(x.o.id); }
    const inv = A.onHand(); return { year, gross_receipts: gross, refunds, net_receipts: gross - refunds, cogs: t.cogs, gross_profit: gross - refunds - t.cogs, marketplace_fees: t.marketplace_fees + t.processing_fees, shipping_cost: t.shipping_cost, other_order_costs: t.other_cost + t.return_losses, expenses: this.byCategory(r.from, r.to), expenses_counted: e.counted, expenses_not_counted: e.overlap, estimated_profit: t.sales_profit - e.counted, miles: this.db.get("SELECT coalesce(sum(miles),0) m FROM expenses WHERE deleted_at IS NULL AND date>=? AND date<=?", r.from, r.to).m, sales_tax_collected: s(lines.filter(x => x.first && x.real), x => x.o.tax), inventory_bought: this.db.get("SELECT coalesce(sum((quantity+sold_count)*purchase_cost),0) c FROM items WHERE substr(coalesce(purchase_date,created_at),1,4)=?", String(year)).c, inventory_on_hand_now: inv.cost, marketplaces: Object.values(by).map(m => ({ ...m, orders: m.orders.size })), missing_cost: lines.filter(x => x.real && !x.l.unit_cost).length, estimated_fee_orders: new Set(lines.filter(x => x.real && x.o.fees_estimated).map(x => x.o.id)).size, note: 'A bookkeeping summary to hand to a tax preparer, not a tax return. Sales tax that marketplaces collect and pay is shown separately and isn’t income.' };
  }
  /** Compares what each paid sale should have paid out with what actually arrived. */
  reconcile(q = {}) {
    const r = range({ from: q.from || addDays(localDay(), -90), to: q.to }); const rows = this.db.all(`SELECT o.*, (SELECT group_concat(title, ', ') FROM order_items WHERE order_id=o.id) title FROM orders o WHERE ${REALIZED_SQL} AND o.sold_at>=? AND o.sold_at<? ${q.marketplace ? 'AND o.marketplace=?' : ''} ORDER BY o.sold_at DESC`, r.a, r.b, ...(q.marketplace ? [q.marketplace] : [])).map(o => {
      const expected = o.subtotal + o.shipping_charged - o.marketplace_fee - o.processing_fee - o.refunded, age = Math.floor((Date.now() - new Date(o.delivered_at || o.shipped_at || o.sold_at)) / 864e5); const received = o.payout_status === 'received' ? o.payout_amount ?? expected : null; const diff = received == null ? null : received - expected;
      const state = received == null ? (o.payout_status === 'on_hold' || o.payout_status === 'failed' ? 'problem' : age > 14 ? 'late' : 'waiting') : o.payout_amount == null ? 'unconfirmed' : Math.abs(diff) <= 1 ? 'matched' : 'different'; return { id: o.id, marketplace: o.marketplace, external_id: o.external_id, title: o.title || '', sold_at: o.sold_at, expected, received, difference: diff, payout_status: o.payout_status, payout_at: o.payout_at, payout_ref: o.payout_ref, fees_estimated: !!o.fees_estimated, state };
    });
    const c = {}; for (const s of ['matched', 'different', 'unconfirmed', 'waiting', 'late', 'problem']) c[s] = rows.filter(x => x.state === s).length; const s = (f, a = rows) => a.reduce((n, x) => n + (f(x) || 0), 0); return { from: r.from, to: r.to, counts: c, expected: s(x => x.expected), received: s(x => x.received), outstanding: s(x => x.expected, rows.filter(x => x.received == null)), difference: s(x => x.difference), orders: rows };
  }
}
