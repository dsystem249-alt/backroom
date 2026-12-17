import { AppError, localDay, cents } from '../lib/util.js';
import { toCsv } from '../lib/csv.js';
import { range } from './analytics.js';
import { MARKETS } from './markets.js';

const amount = value => value == null ? '' : (value / 100).toFixed(2);
const market = key => MARKETS[key]?.name || key;
const paid = "o.payment_status IN ('confirmed','partially_refunded','refunded')";
const payment = 'coalesce(o.paid_at,o.sold_at)';

export function verifyCost(ctx, id, value) {
  return ctx.db.tx(() => {
    const line = ctx.db.get('SELECT * FROM order_items WHERE id=?', id);
    if (!line) throw new AppError('This order line is missing.', 404);
    const cost = cents(value, 'Cost per item', { nullable: false });
    if (line.unit_cost || line.cost_verified) {
      if (cost === line.unit_cost) return { ok: true };
      throw new AppError('Someone already saved the cost. Refresh the report.', 409);
    }
    ctx.db.update('order_items', id, { unit_cost: cost, cost_verified: 1 });
    ctx.orders.event(line.order_id, 'Cost confirmed', line.title);
    ctx.audit.log('edit', 'orders', line.order_id, 'Confirmed the cost of a sold item');
    ctx.emit('orders');
    return { ok: true };
  });
}

// The screen and the downloadable package use the same cents and date boundaries.
export function taxRecords(ctx, year = new Date().getFullYear()) {
  if (!/^\d{4}$/.test(String(year)) || +year < 2000 || +year > 2199) throw new AppError('Choose a year.');
  year = Number(year);
  const { from, to, a, b } = range({ from: year + '-01-01', to: year + '-12-31' });
  const db = ctx.db;
  const orders = db.all(`SELECT o.id, o.external_id, o.marketplace, o.paid_at, o.sold_at, o.order_status,
    o.payment_status, o.subtotal, o.shipping_charged, o.shipping_cost, o.other_cost, o.tax, o.marketplace_fee,
    o.processing_fee, o.fees_estimated, o.refunded
    FROM orders o WHERE ${paid} AND ${payment}>=? AND ${payment}<? ORDER BY ${payment}, o.id`, a, b);
  const lines = db.all(`SELECT l.id, l.order_id, l.title, l.quantity, l.unit_price, l.unit_cost, l.cost_verified,
    l.state, l.restocked_at, i.sku, o.external_id, o.marketplace, ${payment} AS received
    FROM order_items l JOIN orders o ON o.id=l.order_id LEFT JOIN items i ON i.id=l.item_id
    WHERE ${paid} AND ((${payment}>=? AND ${payment}<?) OR (l.restocked_at>=? AND l.restocked_at<?))
    ORDER BY received, o.id, l.id`, a, b, a, b);
  const refunds = db.all(`SELECT r.*, o.external_id, o.marketplace, o.subtotal+o.shipping_charged AS gross,
    ${payment} AS received, o.marketplace_fee + o.processing_fee AS original_fees,
    (SELECT coalesce(sum(prev.amount),0) FROM refund_entries prev
      WHERE prev.order_id=r.order_id AND (prev.at,prev.id)<(r.at,r.id)) AS prior
    FROM refund_entries r JOIN orders o ON o.id=r.order_id
    WHERE ${paid} AND r.at>=? AND r.at<? ORDER BY r.at,r.id`, a, b);
  const payouts = db.all(`SELECT marketplace, external_id, payout_amount, payout_at, payout_ref
    FROM orders WHERE payout_status='received' AND payout_at>=? AND payout_at<? ORDER BY payout_at`, a, b);
  const expenses = db.all(`SELECT * FROM expenses WHERE date BETWEEN ? AND ? AND deleted_at IS NULL
    ORDER BY date,id`, from, to);
  const categories = ctx.expenses.byCategory(from, to);
  const markets = new Map();
  function totalsFor(mp) {
    if (!markets.has(mp)) markets.set(mp, {
      marketplace: mp, name: market(mp), orders: 0, gross_receipts: 0, refunds: 0, fees: 0
    });
    return markets.get(mp);
  }
  let gross = 0, refunded = 0, fees = 0, shipping = 0, other = 0, tax = 0, cost = 0;
  const missing = [], estimated = [], noReceipt = [], dateReview = [];
  // A later full refund must not rewrite a previous year's fee total.
  // Follow Backroom's assumption that fees are credited on full reversal.
  const reversedHere = new Set();
  let priorFeeCredits = 0;
  for (const entry of refunds) {
    entry.fee_credit = 0;
    if (entry.prior < entry.gross && entry.prior + entry.amount >= entry.gross) {
      reversedHere.add(entry.order_id);
      entry.fee_credit = entry.original_fees;
      if (entry.received < a) {
        priorFeeCredits += entry.fee_credit;
        totalsFor(entry.marketplace).fees -= entry.fee_credit;
      }
    }
  }
  for (const order of orders) {
    const m = totalsFor(order.marketplace);
    const income = order.subtotal + order.shipping_charged;
    const reversed = reversedHere.has(order.id);
    order.counted_fees = reversed ? 0 : order.marketplace_fee + order.processing_fee;
    m.orders++;
    m.gross_receipts += income;
    m.fees += order.counted_fees;
    gross += income;
    fees += order.counted_fees;
    shipping += order.shipping_cost;
    other += order.other_cost;
    tax += order.tax;
    if (!reversed && order.fees_estimated && order.marketplace !== 'other') estimated.push({
      id: order.id, label: market(order.marketplace) + ' · ' + order.external_id,
      marketplace_fee: order.marketplace_fee, processing_fee: order.processing_fee
    });
  }
  for (const line of lines) {
    const inYear = line.received >= a && line.received < b;
    const returnedInYear = line.restocked_at >= a && line.restocked_at < b;
    const counted = line.state !== 'released' && (line.state !== 'returned' || line.restocked_at);
    line.units = counted ? line.quantity * (Number(inYear) - Number(returnedInYear)) : 0;
    cost += line.units * line.unit_cost;
    if (line.units && !line.unit_cost && !line.cost_verified) {
      missing.push({ id: line.id, order_id: line.order_id, label: line.title || line.external_id, quantity: line.quantity });
    }
  }
  for (const entry of refunds) {
    // A refund may include tax. Cap the cumulative business portion at receipts.
    entry.counted = Math.min(entry.gross, entry.prior + entry.amount) - Math.min(entry.gross, entry.prior);
    refunded += entry.counted;
    totalsFor(entry.marketplace).refunds += entry.counted;
    if (entry.date_source !== 'Confirmed date') dateReview.push({
      id: entry.id, label: market(entry.marketplace) + ' · ' + entry.external_id,
      date: localDay(entry.at), amount: entry.amount, source: entry.date_source
    });
  }
  for (const e of expenses) {
    if (e.receipt_file) {
      try { e.path = ctx.photos.file(e.receipt_file); }
      catch (err) { if (err.status !== 404) throw err; }
    }
    if (e.path) e.attachment = 'receipts/' + e.date + '-' + e.id + '.' + e.receipt_file.split('.').pop();
    else if (e.category !== 'mileage') noReceipt.push({ id: e.id, label: e.vendor || ctx.expenses.label(e.category), date: e.date, amount: e.amount });
  }
  const logged = ctx.expenses.forProfit(from, to, { marketplace_fees: fees, processing_fees: 0, shipping_cost: shipping });
  fees -= priorFeeCredits;
  const closing = db.get('SELECT cost FROM stock_values WHERE day<=? ORDER BY day DESC LIMIT 1', to);
  const opening = db.get('SELECT cost FROM stock_values WHERE day<? ORDER BY day DESC LIMIT 1', from);
  const first = db.get(`SELECT min(day) AS day FROM (
    SELECT min(date(sold_at,'localtime')) day FROM orders
    UNION ALL SELECT min(date) FROM expenses WHERE deleted_at IS NULL
    UNION ALL SELECT min(purchase_date) FROM items
    UNION ALL SELECT min(day) FROM stock_values
    UNION ALL SELECT min(date(at,'localtime')) FROM refund_entries)`).day;
  const summary = {
    year, first_year: Math.max(2000, Number(first?.slice(0, 4)) || year),
    gross_receipts: gross, refunds: refunded, net_receipts: gross - refunded, cogs: cost,
    gross_profit: gross - refunded - cost, marketplace_fees: fees, shipping_cost: shipping, other_order_costs: other,
    estimated_profit: gross - refunded - cost - fees - shipping - other - logged.counted,
    expenses: categories, expenses_counted: logged.counted, expenses_not_counted: logged.overlap,
    miles: expenses.reduce((n, e) => n + (e.miles || 0), 0), sales_tax_collected: tax,
    inventory_bought: db.get('SELECT coalesce(sum((quantity+sold_count)*purchase_cost),0) c FROM items WHERE purchase_date BETWEEN ? AND ?', from, to).c,
    inventory_on_hand_now: ctx.analytics.onHand().cost, opening_inventory: opening?.cost ?? null,
    closing_inventory: to < localDay() ? closing?.cost ?? null : null,
    marketplaces: [...markets.values()], missing_cost: missing.length, estimated_fee_orders: estimated.length,
    missing_receipts: noReceipt.length, review: { missing, estimated, noReceipt, dateReview },
    note: 'Payments use the paid date or, if missing, the sale date. Refunds use their recorded dates. Full refunds assume a fee credit on the refund date. Check fee credits and sales tax against your statements.'
  };
  return { summary, orders, lines, refunds, payouts, expenses };
}

export function confirmRefundDate(ctx, id, day) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || localDay(new Date(day + 'T12:00:00')) !== day || day > localDay()) {
    throw new AppError('Choose a valid refund date through today.');
  }
  return ctx.db.tx(() => {
    const entry = ctx.db.get('SELECT * FROM refund_entries WHERE id=?', id);
    if (!entry) throw new AppError('Refund not found.', 404);
    const order = ctx.orders.row(entry.order_id);
    if (day < localDay(order.sold_at)) throw new AppError('Choose a date on or after the sale.');
    ctx.db.update('refund_entries', id, { at: new Date(day + 'T12:00:00').toISOString(), date_source: 'Confirmed date' });
    ctx.orders.event(order.id, 'Refund date confirmed', day);
    ctx.emit('orders');
    return { ok: true };
  });
}

export function summaryCsv(t) {
  const rows = [
    ['Gross receipts', amount(t.gross_receipts), 'Includes shipping paid by buyers'],
    ['Refunds', amount(-t.refunds)], ['Net receipts', amount(t.net_receipts)],
    ['Cost of items sold', amount(-t.cogs)], ['Gross profit', amount(t.gross_profit)],
    ['Marketplace and payment fees', amount(-t.marketplace_fees), t.estimated_fee_orders + ' orders with estimates'],
    ['Postage on orders', amount(-t.shipping_cost)], ['Other order costs', amount(-t.other_order_costs)],
    ['Additional business expenses', amount(-t.expenses_counted)], ['Estimated profit', amount(t.estimated_profit)],
    ['Sales tax recorded', amount(t.sales_tax_collected), 'Separate from receipts'],
    ['Inventory purchases on file', amount(t.inventory_bought), 'Based on recorded purchase dates, quantities and unit costs'],
    ['Inventory at start', amount(t.opening_inventory)], ['Inventory at year end', amount(t.closing_inventory), 'Blank if unavailable'],
    ['Business miles', t.miles, 'Distance'], ['Overlapping expenses excluded', amount(t.expenses_not_counted)],
    ...t.expenses.map(e => ['Logged expense: ' + e.label, amount(e.amount), 'Before overlap adjustment']),
    ...t.marketplaces.map(m => ['Receipts: ' + m.name, amount(m.gross_receipts), m.orders + ' payments']),
    ['Missing unit costs', '', String(t.missing_cost)],
    ['Missing receipts', '', String(t.missing_receipts)],
    ['Refund dates to verify', '', String(t.review.dateReview.length)],
    ['Method', '', t.note]
  ];
  const csv = toCsv(['Year', 'Line', 'Amount or miles', 'Note'], rows.map(([key, value, note]) => [t.year, key, value, note]));
  return { csv, rows: rows.length };
}

export function taxFiles(ctx, year) {
  const { summary, orders, lines, refunds, payouts, expenses } = taxRecords(ctx, year);
  const csv = (name, headers, rows) => ({ name, data: Buffer.from(toCsv(headers, rows)) });
  const purchases = ctx.db.all(`SELECT internal_id, sku, title, source, purchase_date, purchase_cost,
    date(created_at, 'localtime') AS added, quantity, sold_count, archived_at FROM items
    WHERE coalesce(purchase_date,date(created_at,'localtime')) BETWEEN ? AND ?
    ORDER BY coalesce(purchase_date,added),id`, summary.year + '-01-01', summary.year + '-12-31');
  const files = [
    { name: 'summary.csv', data: Buffer.from(summaryCsv(summary).csv) },
    csv('payments.csv', ['Date paid or sold','Marketplace','Order','Items','Buyer shipping','Sales tax','Marketplace fee','Processing fee','Fees counted','Estimated fees','Postage','Other costs','Status'],
      orders.map(o => [localDay(o.paid_at || o.sold_at), market(o.marketplace), o.external_id, amount(o.subtotal), amount(o.shipping_charged), amount(o.tax), amount(o.marketplace_fee), amount(o.processing_fee), amount(o.counted_fees), o.fees_estimated && o.marketplace !== 'other' ? 'Yes' : 'No', amount(o.shipping_cost), amount(o.other_cost), o.payment_status])),
    csv('items.csv', ['Marketplace','Order','Item','SKU','Quantity','Unit price','Unit cost','Cost to review','Cost counted this year','State'],
      lines.map(l => [market(l.marketplace),l.external_id,l.title,l.sku,l.quantity,amount(l.unit_price),amount(l.unit_cost),l.units && !l.unit_cost && !l.cost_verified ? 'Yes' : '',amount(l.unit_cost * l.units),l.state])),
    csv('refunds.csv', ['Date','Marketplace','Order','Refund','Against receipts','Assumed fee credit','Date source'],
      refunds.map(r => [localDay(r.at),market(r.marketplace),r.external_id,amount(r.amount),amount(r.counted),amount(r.fee_credit),r.date_source])),
    csv('payouts.csv', ['Date','Marketplace','Order','Received','Reference'],
      payouts.map(p => [localDay(p.payout_at),market(p.marketplace),p.external_id,amount(p.payout_amount),p.payout_ref])),
    csv('inventory.csv', ['Purchase date on file','Date added','ID','SKU','Item','Source','Unit cost','Current quantity','Sold units','Archived'],
      purchases.map(i => [i.purchase_date,i.added,i.internal_id,i.sku,i.title,i.source,amount(i.purchase_cost),i.quantity,i.sold_count,i.archived_at ? 'Yes' : 'No'])),
    csv('expenses.csv', ['Date','Category','Vendor','Logged amount','Miles','Note','Receipt'],
      expenses.map(e => [e.date,ctx.expenses.label(e.category),e.vendor,amount(e.amount),e.miles,e.note,e.attachment || (e.category === 'mileage' ? '' : 'Missing')])),
    ...expenses.filter(e => e.path).map(e => ({ name: e.attachment, path: e.path }))
  ];
  return { year: summary.year, files };
}
