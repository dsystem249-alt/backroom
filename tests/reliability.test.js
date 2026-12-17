import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, dropCtx } from './helpers.js';
import { boot } from './helpers/boot.js';
import { localDay } from '../server/lib/util.js';
import { taxFiles, verifyCost, confirmRefundDate } from '../server/core/tax.js';

function setup(t) {
  const ctx = makeCtx({ practice: false });
  t.after(() => dropCtx(ctx));
  return ctx;
}
const line = item => ({ item_id: item.id, unit_price: 1000 });
const sale = item => ({ external_id: 'A', payment_status: 'confirmed', lines: [line(item)] });

test('a different buyer, quantity or bundle cannot absorb a manual order', t => {
  const c = setup(t);
  const coat = c.inventory.create({ title: 'Coat', quantity: 6 });
  const first = c.orders.create({ ...line(coat), marketplace: 'ebay', buyer: 'Alice' });
  const next = c.orders.ingest('ebay', { ...sale(coat), buyer: 'Bob', lines: [{ ...line(coat), quantity: 2 }] });
  assert.equal(next.created, true);
  assert.equal(c.orders.get(first.id).buyer, 'Alice');
  assert.equal(c.inventory.row(coat.id).reserved, 3);
  const lamp = c.inventory.create({ title: 'Lamp' });
  const bundle = c.orders.ingest('ebay', { external_id: 'B', lines: [line(coat), line(lamp)] });
  assert.equal(bundle.created, true);
  assert.equal(c.inventory.row(lamp.id).reserved, 1);
});

test('a failed handoff rolls back the order, stock, jobs and outward notifications', t => {
  const c = setup(t);
  const item = c.inventory.create({ title: 'Hat' });
  const emitted = [];
  c.on(topic => emitted.push(topic));
  c.notify.deliver = async () => emitted.push('delivery');
  c.orders.deliver = () => { throw new Error('handoff failed'); };
  assert.throws(() => c.orders.create({ ...line(item), marketplace: 'ebay', handed_over: true }), /handoff failed/);
  assert.equal(c.inventory.row(item.id).reserved, 0);
  assert.equal(c.orders.query().total, 0);
  assert.equal(c.notify.list().length, 0);
  assert.deepEqual(emitted, []);
  assert.throws(() => c.orders.create({ ...line(item), paid: false, shipped: true }), /payment/);
  assert.equal(c.orders.query().total, 0);
});

test('repeated lines use their combined stock and a failed override leaves no sale', t => {
  const c = setup(t), item = c.inventory.create({ title: 'Book' });
  const lines = [line(item), { ...line(item), item_id: String(item.id) }];
  assert.throws(() => c.orders.create({ lines }), /available/);
  for (let i = 0; i < 2; i++) {
    assert.throws(() => c.orders.create({ lines, allow_oversell: true, handed_over: true }), /missing stock/);
  }
  assert.equal(c.orders.query().total, 0);
  assert.equal(c.inventory.row(item.id).reserved, 0);
});

test('resending a sale after a lost phone response returns its original order across restarts', async t => {
  const c = setup(t), item = c.inventory.create({ title: 'Shoe' });
  const body = { ...line(item), request_id: '0000000000000001', handed_over: true };
  const first = c.orders.create(body);
  await c.close();
  const fresh = makeCtx({ dir: c.dir, practice: false });
  try {
    assert.equal(fresh.orders.create(body).id, first.id);
    assert.equal(fresh.inventory.row(item.id).sold_count, 1);
    assert.throws(() => fresh.orders.create({ ...body, unit_price: 1500 }), /earlier sale/);
  } finally { await fresh.close(); }
});

test('shipped oversells consume stock once, and stale stock edits conflict after returns', t => {
  const c = setup(t), item = c.inventory.create({ title: 'Mug', quantity: 0 });
  const { order } = c.orders.ingest('ebay', { ...sale(item), fulfillment_status: 'shipped' });
  c.inventory.patch(item.id, { quantity: 1 });
  assert.equal(c.orders.ship(order.id).lines[0].state, 'shipped');
  const current = c.inventory.row(item.id);
  assert.deepEqual([current.reserved, current.quantity, current.sold_count], [0, 0, 1]);
  c.orders.refund(order.id, { restock: true });
  assert.throws(() => c.inventory.patch(item.id, { version: current.version, quantity: 5 }), /changed/);
  assert.equal(c.inventory.get(item.id).available, 1);
});

test('shipping invalidates stock edits made after reservation', t => {
  const c = setup(t), item = c.inventory.create({ title: 'Bag', quantity: 2 });
  const order = c.orders.create(line(item));
  const reserved = c.inventory.row(item.id);
  c.orders.ship(order.id);
  assert.throws(() => c.inventory.patch(item.id, { version: reserved.version, quantity: 3 }), /changed/);
  assert.equal(c.inventory.get(item.id).quantity, 1);
});

test('a paid cancellation replay cannot block subsequent orders or double the refund', async t => {
  const c = setup(t), item = c.inventory.create({ title: 'Belt', quantity: 3 });
  const shipped = { ...sale(item), fulfillment_status: 'shipped' };
  c.orders.ingest('ebay', shipped);
  const canceled = { ...shipped, order_status: 'canceled' };
  c.orders.ingest('ebay', canceled);
  const next = { ...sale(item), external_id: 'B' };
  let rows = [canceled, { lines: [] }, next];
  c.jobs.ad = () => ({ fetchOrders: async () => rows });
  const job = { marketplace: 'ebay' };
  await assert.rejects(c.jobs.do_sync_orders(job), /1 of 3/);
  assert.equal(c.orders.query().total, 2);
  assert.equal(c.settings.raw('orders_since:ebay'), null);
  rows = [canceled, next];
  await c.jobs.do_sync_orders(job);
  assert.ok(c.settings.raw('orders_since:ebay'));
  assert.equal(c.db.get('SELECT count(*) n FROM refund_entries').n, 1);
  assert.equal(c.inventory.row(item.id).reserved, 1);
});

test('a first sync containing a fully refunded unshipped sale does not reserve, delist or ask to ship', t => {
  const c = setup(t), item = c.inventory.create({ title: 'Shirt' });
  const row = { ...sale(item), payment_status: 'refunded', refunded: 1000, fulfillment_status: 'ready' };
  c.orders.ingest('etsy', row);
  const result = c.orders.ingest('etsy', row);
  assert.equal(result.order.lines[0].state, 'released');
  assert.equal(result.order.order_status, 'canceled');
  assert.equal(c.inventory.get(item.id).available, 1);
  assert.equal(c.notify.list().length, 0);
  assert.equal(c.jobs.list({ view: 'needs_you' }).total, 0);
});

test('restored work requires review and only one browser can claim the final click', async t => {
  const c = setup(t);
  c.connections.enable('poshmark', {});
  c.settings.set('handsfree', { markets: { poshmark: true } });
  const item = c.inventory.create({ title: 'Coat', description: 'Warm', size: 'M', category: 'Women', condition: 'Good', target_price: 4500 });
  c.photos.add(item.id, Buffer.from('89504e470d0a1a0a0000000d49484452','hex'));
  c.listings.publish({ item_ids: [item.id], marketplaces: ['poshmark'] });
  await c.jobs.tick();
  const job = c.ext.state().tasks[0];
  const claim = () => c.handsfree.attempt(job.id, { phase: 'submitting' });
  const backup = c.backup.create();
  assert.equal(claim().ok, true);
  assert.throws(claim, /underway/);
  c.jobs.complete(job.id, { state: 'active', url: 'https://poshmark.com/listing/x-' + 'a'.repeat(24) });
  assert.throws(claim, /complete/);
  await c.backup.restore(backup.name);
  assert.equal(c.ext.state().tasks[0].auto, false);
  assert.throws(claim, /by hand/);
  assert.match(c.jobs.row(job.id).last_error, /Check the marketplace/);
  c.handsfree.again(job.id);
  assert.equal(claim().ok, true);
  // A restored API listing must go back to the queue, not a browser that will never claim it.
  await c.backup.restore(backup.name);
  c.db.run("UPDATE connections SET mode='api' WHERE marketplace='poshmark'");
  assert.equal(c.jobs.row(job.id).status, 'needs_you');
  c.handsfree.again(job.id);
  assert.equal(c.jobs.row(job.id).status, 'queued');
  assert.equal(c.jobs.get(job.id).payload.interrupted, true);
});

test('tax years follow payments, individual refund dates and physical returns', t => {
  const c = setup(t), item = c.inventory.create({ title: 'Shoes', purchase_cost: 200 });
  const last = new Date().getFullYear() - 1;
  const o = c.orders.create({ ...line(item), sold_at: last + '-12-28', handed_over: true, tax: 75 });
  c.orders.refund(o.id, { amount: 200 });
  c.orders.refund(o.id, { amount: 875, restock: true });
  const before = c.expenses.taxSummary(last), after = c.expenses.taxSummary(last + 1);
  assert.deepEqual([before.gross_receipts, before.cogs, before.refunds, before.sales_tax_collected], [1000, 200, 0, 75]);
  assert.deepEqual([after.gross_receipts, after.cogs, after.refunds], [0, -200, 1000]);
  assert.equal(before.estimated_profit + after.estimated_profit, 0);
  assert.equal(after.review.dateReview.length, 2);
  confirmRefundDate(c, after.review.dateReview[0].id, last + '-12-30');
  assert.equal(c.expenses.taxSummary(last).refunds, 200);
  assert.equal(c.expenses.taxSummary(last + 1).refunds, 800);
});

test('tax folder separates overlapping expenses, missing costs, private buyer data and receipt files', t => {
  const c = setup(t), item = c.inventory.create({ title: '=SUM(1)', quantity: 2 });
  const o = c.orders.create({ ...line(item), buyer: 'PrivateBuyer', ship_to: 'PrivateAddress', shipping_cost: 350 });
  c.expenses.create({ category: 'postage', amount: 350 });
  c.expenses.create({ category: 'inventory', amount: 1400 });
  const e = c.expenses.create({ category: 'supplies', amount: 100 });
  const pdf = Buffer.from('%PDF-1.4 receipt');
  c.expenses.receipt(e.id, pdf);
  assert.throws(() => c.expenses.receipt(e.id, pdf, 'second.pdf', true), /already attached/);
  assert.equal(c.expenses.taxSummary().missing_cost, 1);
  verifyCost(c, o.lines[0].id, 0);
  const { files } = taxFiles(c, new Date().getFullYear());
  assert.match(files.find(f => f.name === 'inventory.csv').data.toString(), /'=SUM/);
  const all = files.map(f => f.data?.toString()).join('');
  assert.equal(c.expenses.taxSummary().missing_cost, 0);
  assert.equal(c.expenses.taxSummary().estimated_profit, 550);
  assert.doesNotMatch(all, /PrivateBuyer|PrivateAddress/);
  assert.match(all, /'=SUM/);
  assert.equal(files.at(-1).name, 'receipts/' + localDay() + '-' + e.id + '.pdf');
  assert.throws(() => c.expenses.taxSummary('2025.1'), /year/);
});

test('stock value moves with purchases, sales, archive and undo', t => {
  const c = setup(t), item = c.inventory.create({ title: 'Hat', quantity: 2, purchase_cost: 500 });
  const value = () => c.db.get('SELECT cost FROM stock_values ORDER BY day DESC LIMIT 1').cost;
  assert.equal(value(), 1000);
  c.orders.create({ ...line(item), handed_over: true });
  assert.equal(value(), 500);
  const { batch } = c.inventory.archive([item.id]);
  assert.equal(value(), 0);
  c.audit.undo(batch);
  assert.equal(value(), 500);
});

test('annual package requires admin access while the seller can save a summary', async t => {
  const s = await boot();
  t.after(() => s.end());
  await s.setup();
  const c = s.app.real;
  c.orders.create({ title: 'Book', price: 500 });
  const zip = await fetch(s.base + '/api/export/tax.zip', { headers: { Cookie: s.jar } });
  assert.equal(zip.status, 200);
  const data = Buffer.from(await zip.arrayBuffer());
  assert.equal(data.readUInt32LE(), 0x04034b50);
  assert.equal(data.readUInt32LE(data.length - 22), 0x06054b50);
  assert.ok(data.includes(Buffer.from('payments.csv')));
  await s.call('POST','/api/auth/users',{name:'Seller',username:'seller',password:'only a test',role:'seller'});
  s.clear();
  await s.call('POST','/api/auth/login',{username:'seller',password:'only a test'});
  assert.equal((await s.call('GET','/api/export/tax.zip')).status, 403);
  assert.equal((await s.call('GET','/api/expenses/tax/summary.csv')).status, 200);
  assert.equal((await s.call('GET','/api/expenses/tax?year=no')).status, 400);
});

test('multi-unit sales count cost per unit and an in-person sale has no estimated fee', t => {
  const c = setup(t);
  const shirt = c.inventory.create({ title: 'Linen', quantity: 2 });
  const order = c.orders.create({ item_id: shirt.id, price: 2400, quantity: 2, handed_over: true });
  verifyCost(c, order.lines[0].id, 500);
  const report = c.expenses.taxSummary();
  assert.equal(report.gross_receipts, 4800);
  assert.equal(report.cogs, 1000);
  assert.equal(report.estimated_fee_orders, 0);
});

test('editing trip notes preserves the recorded mileage amount after a rate change', t => {
  const c = setup(t);
  c.settings.set('mileageRate', 60);
  const e = c.expenses.create({ category: 'mileage', miles: 10 });
  c.settings.set('mileageRate', 70);
  assert.equal(c.expenses.patch(e.id, { miles: 10, note: 'Supply run' }).amount, 600);
  assert.equal(c.expenses.patch(e.id, { miles: 12 }).amount, 840);
  assert.throws(() => c.expenses.create({ date: '2025-02-31', amount: 500 }), /valid date/);
});

test('a later full refund keeps prior-year fees and applies the assumed credit only once', t => {
  const c = setup(t);
  const last = new Date().getFullYear() - 1;
  const item = c.inventory.create({ title: 'Gloves', purchase_cost: 200 });
  const o = c.orders.create({ ...line(item), marketplace: 'ebay', marketplace_fee: 125, tax: 75,
    sold_at: last + '-12-20', handed_over: true });
  c.orders.refund(o.id, { amount: 200 });
  c.orders.refund(o.id, { amount: 875, restock: true });
  assert.equal(c.expenses.taxSummary(last).marketplace_fees, 125);
  const next = c.expenses.taxSummary(last + 1);
  assert.equal(next.marketplace_fees, -125);
  assert.equal(next.estimated_profit + c.expenses.taxSummary(last).estimated_profit, 0);
  confirmRefundDate(c, next.review.dateReview[1].id, last + '-12-29');
  assert.equal(c.expenses.taxSummary(last).refunds, 875);
  assert.equal(c.expenses.taxSummary(last + 1).refunds, 125);
  assert.equal(c.expenses.taxSummary(last + 1).marketplace_fees, -125);
});
