import { AppError, localDay, DAY, normText } from '../lib/util.js';
import { MARKETS } from './markets.js';

const BAD_ORDER = ['canceled', 'returned'], GOOD_PAY = ['confirmed', 'partially_refunded'];
/** Money only counts as earned once payment is confirmed and the sale still stands. */
export const isRealized = o => GOOD_PAY.includes(o.payment_status) && !BAD_ORDER.includes(o.order_status);
export const REALIZED_SQL = "o.payment_status IN ('confirmed','partially_refunded') AND o.order_status NOT IN ('canceled','returned')";

/** Local midnight at the start of a YYYY-MM-DD day. Handles clock changes because it builds a local Date. */
export const dayStart = (d, add = 0) => { const [y, m, x] = d.split('-').map(Number); return new Date(y, m - 1, x + add); };
export const addDays = (d, n) => localDay(dayStart(d, n));
export function range({ from, to } = {}) {
  const ok = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(dayStart(d).getTime()); const today = localDay();
  to = to || today; from = from || to.slice(0, 8) + '01'; if (!ok(from) || !ok(to)) throw new AppError('Choose valid dates.');
  if (from > to) throw new AppError('The start date is after the end date.');
  return { from, to, a: dayStart(from).toISOString(), b: dayStart(to, 1).toISOString(), days: Math.round((dayStart(to, 1) - dayStart(from)) / DAY) };
}
/** Split whole cents across weights so the parts always add back up exactly. */
export function split(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0); let used = 0, acc = 0;
  return weights.map((w, i) => { acc += sum ? w / sum : 1 / weights.length; const t = i === weights.length - 1 ? total : Math.round(total * acc); const v = t - used; used = t; return v; });
}
const ZERO = () => ({ orders: 0, units: 0, gross_revenue: 0, item_sales: 0, shipping_charged: 0, refunds: 0, net_revenue: 0, discounts: 0, cogs: 0, marketplace_fees: 0, processing_fees: 0, shipping_cost: 0, other_cost: 0, return_losses: 0, sales_profit: 0 });
const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 : null;

export class Analytics {
  constructor(ctx) { this.ctx = ctx; }
  get db() { return this.ctx.db; }

  /** One record per sold line with its exact share of every order-level amount. */
  lines(a, b, { marketplace, category, brand } = {}) {
    const orders = this.db.all(`SELECT * FROM orders WHERE sold_at>=? AND sold_at<? ${marketplace ? 'AND marketplace=?' : ''} ORDER BY sold_at`, ...[a, b, ...(marketplace ? [marketplace] : [])]);
    const by = new Map(); for (const l of this.db.all(`SELECT oi.*, i.category, i.subcategory, i.brand, i.purchase_date, i.created_at item_created, (SELECT min(listed_at) FROM listings WHERE item_id=oi.item_id) first_listed FROM order_items oi JOIN orders o ON o.id=oi.order_id LEFT JOIN items i ON i.id=oi.item_id WHERE o.sold_at>=? AND o.sold_at<? ORDER BY oi.id`, a, b)) { if (!by.has(l.order_id)) by.set(l.order_id, []); by.get(l.order_id).push(l); }
    const out = [];
    for (const o of orders) {
      const ls = by.get(o.id) || [{ quantity: 1, unit_price: o.subtotal, unit_cost: 0, title: '', state: 'history' }]; const w = ls.map(l => Math.max(0, l.unit_price * l.quantity));
      const parts = {}; for (const k of ['subtotal', 'shipping_charged', 'refunded', 'discount', 'marketplace_fee', 'processing_fee', 'shipping_cost', 'other_cost']) parts[k] = split(o[k] || 0, w);
      const real = isRealized(o);
      ls.forEach((l, i) => {
        if (category !== undefined && category !== '' && (l.category || 'Uncategorized') !== category) return; if (brand && (l.brand || 'No brand') !== brand) return;
        const p = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v[i]])); const gone = ['shipped', 'history', 'unmatched', 'oversold'].includes(l.state);
        // A sale that fell through still costs what was spent on postage, plus the item if it never came back.
        const fell = !real && (o.order_status === 'returned' || o.payment_status === 'refunded'); const loss = fell ? p.shipping_cost + p.other_cost + (l.state === 'shipped' ? l.unit_cost * l.quantity : 0) : 0;
        out.push({ o, l, real, first: i === 0, p, loss, gone, cogs: real && l.state !== 'returned' ? l.unit_cost * l.quantity : 0 });
      });
    }
    return out;
  }
  sum(lines) {
    const t = ZERO(), ids = new Set();
    for (const { o, l, real, p, loss, cogs } of lines) {
      t.return_losses += loss; if (!real) continue; ids.add(o.id);
      t.units += l.quantity; t.item_sales += p.subtotal; t.shipping_charged += p.shipping_charged; t.refunds += p.refunded; t.discounts += p.discount; t.cogs += cogs; t.marketplace_fees += p.marketplace_fee; t.processing_fees += p.processing_fee; t.shipping_cost += p.shipping_cost; t.other_cost += p.other_cost;
    }
    t.orders = ids.size; t.gross_revenue = t.item_sales + t.shipping_charged; t.net_revenue = t.gross_revenue - t.refunds;
    t.sales_profit = t.net_revenue - t.cogs - t.marketplace_fees - t.processing_fees - t.shipping_cost - t.other_cost - t.return_losses;
    t.average_price = t.units ? Math.round(t.item_sales / t.units) : null; t.margin = pct(t.sales_profit, t.net_revenue); return t;
  }
  daysToSell(lines) {
    const d = []; for (const { o, l, real } of lines) if (real && l.item_id) { const s = l.first_listed || (l.purchase_date ? l.purchase_date + 'T12:00:00' : l.item_created); if (!s) continue; const n = (new Date(o.sold_at) - new Date(s)) / DAY; if (n >= 0) d.push(n); }
    if (!d.length) return { average: null, median: null, sample: 0 }; d.sort((a, b) => a - b); return { average: Math.round(d.reduce((a, b) => a + b, 0) / d.length * 10) / 10, median: Math.round(d[d.length >> 1] * 10) / 10, sample: d.length };
  }
  group(lines, key, label = k => k) {
    const m = new Map(); for (const x of lines) { const k = key(x); if (k == null) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
    return [...m].map(([k, ls]) => ({ key: k, label: label(k), ...this.sum(ls), days_to_sell: this.daysToSell(ls).average })).filter(g => g.orders || g.return_losses).sort((a, b) => b.gross_revenue - a.gross_revenue);
  }
  static bucketOf(iso, by) {
    const d = new Date(iso); if (by === 'year') return `${d.getFullYear()}-01-01`; if (by === 'month') return localDay(d).slice(0, 8) + '01';
    if (by === 'week') d.setDate(d.getDate() - d.getDay()); return localDay(d);
  }
  series(lines, r, by) {
    const m = new Map(); for (const x of lines) { const k = Analytics.bucketOf(x.o.sold_at, by); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
    const out = []; let k = Analytics.bucketOf(dayStart(r.from), by);
    while (k <= r.to && out.length < 1200) {
      const s = this.sum(m.get(k) || []); const d = dayStart(k); if (by === 'year') d.setFullYear(d.getFullYear() + 1); else if (by === 'month') d.setMonth(d.getMonth() + 1); else d.setDate(d.getDate() + (by === 'week' ? 7 : 1));
      const next = localDay(d), end = addDays(next, -1); out.push({ start: k < r.from ? r.from : k, end: end > r.to ? r.to : end, gross_revenue: s.gross_revenue, net_revenue: s.net_revenue, profit: s.sales_profit, units: s.units, orders: s.orders }); k = next;
    }
    return out;
  }
  onHand() { return this.db.get('SELECT coalesce(sum(quantity),0) units, coalesce(sum(quantity*purchase_cost),0) cost, coalesce(sum((quantity-reserved)*coalesce(target_price,0)),0) asking, count(*) items FROM items WHERE archived_at IS NULL AND quantity>0'); }
  payouts(r, marketplace) {
    const mp = marketplace ? 'AND o.marketplace=?' : '', a = marketplace ? [marketplace] : []; const exp = 'coalesce(o.payout_amount, o.subtotal+o.shipping_charged-o.marketplace_fee-o.processing_fee-o.refunded)';
    const open = this.db.get(`SELECT count(*) n, coalesce(sum(${exp}),0) amount FROM orders o WHERE ${REALIZED_SQL} AND o.payout_status IN ('not_eligible','pending','processing') ${mp}`, ...a);
    const hold = this.db.get(`SELECT count(*) n, coalesce(sum(${exp}),0) amount FROM orders o WHERE ${REALIZED_SQL} AND o.payout_status IN ('on_hold','failed') ${mp}`, ...a);
    const got = this.db.get(`SELECT count(*) n, coalesce(sum(${exp}),0) amount FROM orders o WHERE o.payout_status='received' AND coalesce(o.payout_at,o.sold_at)>=? AND coalesce(o.payout_at,o.sold_at)<? ${mp}`, r.a, r.b, ...a);
    return { pending: open.amount, pending_count: open.n, on_hold: hold.amount, on_hold_count: hold.n, received: got.amount, received_count: got.n };
  }
  totals(r, f) {
    const lines = this.lines(r.a, r.b, f), t = this.sum(lines), filtered = !!(f.marketplace || f.category || f.brand);
    // Business expenses can't be pinned to one marketplace or category, so they only reduce the unfiltered profit.
    const e = filtered ? { counted: 0, overlap: 0, total: 0 } : this.ctx.expenses.forProfit(r.from, r.to, t); Object.assign(t, { expenses: e.counted, expenses_not_counted: e.overlap, expenses_applied: !filtered }); t.net_profit = t.sales_profit - e.counted; t.net_margin = pct(t.net_profit, t.net_revenue); return { lines, t };
  }
  report(q = {}) {
    const r = range(q), f = { marketplace: q.marketplace || undefined, category: q.category || undefined, brand: q.brand || undefined }; const { lines, t } = this.totals(r, f);
    const prevTo = addDays(r.from, -1), pr = range({ from: addDays(prevTo, -(r.days - 1)), to: prevTo }), prev = this.totals(pr, f).t;
    const change = {}; for (const k of ['gross_revenue', 'net_revenue', 'net_profit', 'sales_profit', 'units', 'orders', 'average_price']) change[k] = prev[k] ? Math.round((t[k] - prev[k]) / Math.abs(prev[k]) * 1000) / 10 : null;
    const by = ['day', 'week', 'month', 'year'].includes(q.group) ? q.group : r.days <= 31 ? 'day' : r.days <= 190 ? 'week' : r.days <= 1100 ? 'month' : 'year';
    const inv = this.onHand(), wait = new Map(), cut = new Map(); for (const x of lines) if (!x.real) { const m = x.o.order_status === 'canceled' || x.o.payment_status === 'failed' ? cut : ['refunded'].includes(x.o.payment_status) || x.o.order_status === 'returned' ? null : wait; if (m) m.set(x.o.id, (m.get(x.o.id) || 0) + x.p.subtotal + x.p.shipping_charged); }
    const refundedOrders = new Set(lines.filter(x => !x.real && (x.o.payment_status === 'refunded' || x.o.order_status === 'returned')).map(x => x.o.id)).size; const add = m => ({ count: m.size, amount: [...m.values()].reduce((a, b) => a + b, 0) });
    const bought = this.db.get('SELECT coalesce(sum((quantity+sold_count)*purchase_cost),0) c FROM items WHERE coalesce(purchase_date||\'T12:00:00\',created_at)>=?', r.from).c; const cogsSince = this.sum(this.lines(r.a, new Date(Date.now() + DAY).toISOString())).cogs;
    const avgInv = (inv.cost + Math.max(0, inv.cost + cogsSince - bought)) / 2; const tts = this.daysToSell(lines);
    return {
      from: r.from, to: r.to, group: by, filters: f, totals: t, previous: { from: pr.from, to: pr.to, ...prev }, change, series: this.series(lines, r, by),
      waiting_for_payment: add(wait), canceled: add(cut), refunded_orders: refundedOrders,
      marketplaces: this.group(lines, x => x.o.marketplace, k => MARKETS[k]?.short || MARKETS[k]?.name || k), categories: this.group(lines, x => x.l.category || 'Uncategorized').slice(0, 50), subcategories: this.group(lines, x => x.l.subcategory || null).slice(0, 50), brands: this.group(lines, x => x.l.brand || 'No brand').slice(0, 50),
      places: this.group(lines, x => x.o.ship_to.match(/\b([A-Z]{2})[ ,]+\d{5}(?:-\d{4})?\b/)?.[1] || null).slice(0, 60),
      days_to_sell: tts, sell_through: pct(t.units, t.units + inv.units), turnover: f.marketplace || f.category || f.brand || !avgInv ? null : Math.round(t.cogs / avgInv * 365 / r.days * 100) / 100,
      listed_count: this.db.get('SELECT count(*) n FROM listings WHERE listed_at>=? AND listed_at<?', r.a, r.b).n, inventory: inv, payouts: this.payouts(r, f.marketplace), goals: this.goals(), estimated_fees: new Set(lines.filter(x => x.real && x.o.fees_estimated).map(x => x.o.id)).size, missing_cost: lines.filter(x => x.real && !x.l.unit_cost).length
    };
  }
  goals() {
    const g = this.ctx.settings.get('goals'), today = localDay(), from = today.slice(0, 8) + '01'; const t = this.totals(range({ from, to: today }), {}).t; const d = dayStart(from); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const one = (target, value) => target ? { target, value, percent: Math.max(0, Math.round(value / target * 100)) } : null;
    return { month: from, day: +today.slice(8), days_in_month: last, sales: one(g.monthlySales, t.gross_revenue), profit: one(g.monthlyProfit, t.net_profit) };
  }
  /** The orders behind any number on the page, each with its own profit. */
  drill(q = {}) {
    const r = range(q), m = new Map(); for (const x of this.lines(r.a, r.b, { marketplace: q.marketplace || undefined, category: q.category || undefined, brand: q.brand || undefined })) { if (!m.has(x.o.id)) m.set(x.o.id, []); m.get(x.o.id).push(x); }
    const rows = [...m.values()].map(ls => { const o = ls[0].o, t = this.sum(ls); const amount = ls.reduce((a, x) => a + x.p.subtotal + x.p.shipping_charged, 0); return { id: o.id, marketplace: o.marketplace, external_id: o.external_id, sold_at: o.sold_at, title: ls.map(x => x.l.title).filter(Boolean).join(', '), item_id: ls[0].l.item_id ?? null, counted: ls[0].real, why_not: ls[0].real ? null : o.order_status === 'canceled' ? 'Canceled' : o.order_status === 'returned' ? 'Returned' : o.payment_status === 'refunded' ? 'Refunded' : 'Not paid yet', order_status: o.order_status, payment_status: o.payment_status, amount, refunds: t.refunds, cogs: t.cogs, fees: t.marketplace_fees + t.processing_fees, shipping_cost: t.shipping_cost, profit: ls[0].real ? t.sales_profit : -t.return_losses }; }).reverse();
    const only = q.all === '1' || q.all === true ? rows : rows.filter(x => x.counted); const limit = Math.min(+q.limit || 200, 2000), offset = +q.offset || 0; return { total: only.length, orders: only.slice(offset, offset + limit), not_counted: rows.length - rows.filter(x => x.counted).length };
  }
  inventory() {
    const rows = this.db.all('SELECT id, title, category, brand, quantity, reserved, purchase_cost, target_price, coalesce(purchase_date||\'T12:00:00\', created_at) since FROM items WHERE archived_at IS NULL AND quantity>0'); const now = Date.now();
    const B = [[0, 30, 'Under 30 days'], [30, 60, '30 to 59 days'], [60, 90, '60 to 89 days'], [90, 180, '90 to 179 days'], [180, 365, '6 to 12 months'], [365, Infinity, 'Over a year']].map(([lo, hi, label]) => ({ lo, hi, label, items: 0, units: 0, cost: 0, asking: 0 }));
    const g = key => { const m = {}; for (const x of rows) { const k = x[key] || (key === 'brand' ? 'No brand' : 'Uncategorized'); m[k] ||= { key: k, units: 0, cost: 0, asking: 0 }; m[k].units += x.quantity; m[k].cost += x.quantity * x.purchase_cost; m[k].asking += x.quantity * (x.target_price || 0); } return Object.values(m).sort((a, b) => b.cost - a.cost || b.units - a.units).slice(0, 50); };
    let age = 0, units = 0; for (const x of rows) { const d = Math.max(0, (now - new Date(x.since)) / DAY), b = B.find(v => d >= v.lo && d < v.hi); b.items++; b.units += x.quantity; b.cost += x.quantity * x.purchase_cost; b.asking += x.quantity * (x.target_price || 0); age += d * x.quantity; units += x.quantity; }
    return { ...this.onHand(), average_age: units ? Math.round(age / units) : null, aging: B.map(({ hi, ...b }) => ({ ...b, hi: hi === Infinity ? null : hi })), categories: g('category'), brands: g('brand'), missing_cost: rows.filter(x => !x.purchase_cost).length, missing_price: rows.filter(x => x.target_price == null).length };
  }
}
export { pct, normText };
