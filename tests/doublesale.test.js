// Regression tests for ways a sold item could stay for sale, or a backup could be lost, without anyone being told.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, dropCtx, open } from './helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const POSH = '0123456789abcdef01234567', LINK = `https://poshmark.com/listing/Coat-${POSH}`;
const now = () => new Date().toISOString();

function setup(t, { practice = false } = {}) {
  const c = makeCtx({ practice });
  t.after(() => dropCtx(c));
  if (practice) return c;
  for (const m of ['poshmark', 'mercari']) c.connections.enable(m);
  c.settings.set('handsfree', { markets: { poshmark: true } });
  c.db.insert('devices', { name: 'x', token_hash: 'x', created_at: now(), last_seen_at: now() });
  return c;
}
function item(c, o = {}) {
  const i = c.inventory.create({ title: 'Red Plaid Scarf', description: 'Warm.', brand: 'Pendleton', condition: 'Good', size: 'M', color: 'Red', category: 'Women', subcategory: 'Accessories', target_price: 4500, purchase_cost: 800, ...o });
  c.photos.add(i.id, PNG);
  return i;
}
const live = (c, i, mp, external_id) => c.listings.create(i.id, mp, { status: 'active', external_id, price: 4500 });
const on = (c, i, mp) => c.db.get('SELECT * FROM listings WHERE item_id=? AND marketplace=? ORDER BY id DESC', i.id, mp);
const sell = (c, i) => c.orders.create({ item_id: i.id, price: 4500, marketplace: 'mercari', external_id: 'X1' });
const jobsFor = (c, l, type) => c.db.all("SELECT * FROM jobs WHERE listing_id=? AND type=? AND status IN ('queued','needs_you')", l.id, type);
async function posting(c, { started = true } = {}) {
  const i = item(c);
  live(c, i, 'mercari', 'm11111111111');
  c.listings.publish({ item_ids: [i.id], marketplaces: ['poshmark'] });
  await c.jobs.tick();
  const task = c.ext.state().tasks.find(x => x.type === 'publish');
  if (started) c.handsfree.attempt(task.id, { phase: 'submitting' });
  return { i, task };
}

/* ---------- a listing that was being posted when its item sold ---------- */
test('a listing confirmed after its item sold is saved and taken down', async t => {
  const c = setup(t), { i, task } = await posting(c);
  const order = sell(c, i);
  assert.equal(on(c, i, 'poshmark').status, 'publishing', 'it may be up, so it isn’t called removed');
  await c.ext.complete(task.id, { url: LINK, external_id: POSH, by: 'extension' });
  const l = on(c, i, 'poshmark'), [job] = jobsFor(c, l, 'delist');
  assert.deepEqual([l.status, l.external_id], ['delisting', POSH]);
  assert.equal(JSON.parse(job.payload).sale, true);
  assert.equal(job.priority, 1);
  assert.equal(job.order_id, order.id);
});
test('if the browser never reports back, the seller is asked and can say it never went up', async t => {
  const c = setup(t), { i, task } = await posting(c);
  const order = sell(c, i);
  c.handsfree.attempt(task.id, { reason: 'The tab closed.' });
  assert.match(open(c, 'duplicate_risk')[0].title, /went up on Poshmark/);
  assert.throws(() => c.handsfree.again(task.id), /won’t be posted again/);
  c.jobs.cancel(task.id);
  const l = on(c, i, 'poshmark');
  assert.deepEqual([l.status, l.ended_reason], ['delisted', 'Never posted']);
  assert.equal(JSON.parse(l.meta).ended_for_order, order.id);
  assert.equal(open(c, 'duplicate_risk').length, 0);
});
test('removing a listing while it is being posted waits for the answer too', async t => {
  const c = setup(t), { i, task } = await posting(c);
  c.listings.end([on(c, i, 'poshmark').id]);
  await c.ext.complete(task.id, { url: LINK, external_id: POSH, by: 'extension' });
  assert.equal(on(c, i, 'poshmark').status, 'delisting');
});
test('if the order is canceled before the answer arrives, the listing stays up', async t => {
  const c = setup(t), { i, task } = await posting(c), order = sell(c, i);
  c.orders.cancel(order.id);
  await c.ext.complete(task.id, { url: LINK, external_id: POSH, by: 'extension' });
  assert.equal(on(c, i, 'poshmark').status, 'active');
});
test('a posting nobody started closes at once, but a late link is still acted on', async t => {
  for (const way of ['extension', 'task', 'link']) {
    const c = setup(t), { i, task } = await posting(c, { started: false });
    sell(c, i);
    const l = on(c, i, 'poshmark');
    assert.equal(l.status, 'delisted');
    if (way === 'extension') await c.ext.complete(task.id, { url: LINK, by: 'extension' });
    if (way === 'task') c.jobs.complete(task.id, { url: LINK });
    if (way === 'link') c.listings.confirm(l.id, { state: 'active', url: LINK });
    const after = on(c, i, 'poshmark');
    assert.deepEqual([after.status, after.external_id], ['delisting', POSH], way);
    assert.equal(jobsFor(c, after, 'delist').length, 1, way);
  }
});

/* ---------- new sales the extension couldn't match ---------- */
function unclear(c, row = {}) {
  const a = item(c), b = item(c);
  live(c, a, 'poshmark', POSH); live(c, b, 'poshmark', POSH.replace('0', '9')); live(c, a, 'mercari', 'm11111111111');
  c.handsfree.sales({ marketplace: 'poshmark', rows: [{ external_id: 'OLD', title: 'Old', price: 100, status_text: 'Delivered' }] });
  const r = c.handsfree.sales({ marketplace: 'poshmark', rows: [{ external_id: 'S1', title: 'Red Plaid Scarf', price: 4500, status_text: 'Sold', ...row }] });
  assert.equal(r.review, 1);
  return { a, b, ...waiting(c) };
}
function waiting(c) {
  const w = c.importer.list().find(x => x.status === 'waiting');
  return { w, src: w && { kind: 'sales', rows: w.summary.rows, marketplace: 'poshmark', cents: true, waiting_id: w.id } };
}
test('a reviewed new sale takes the item out of stock and off other marketplaces', t => {
  const c = setup(t), { a, src } = unclear(c), p = c.importer.preview(src).rows[0];
  assert.equal(p.action, 'skip', 'two items share the title, so neither is guessed');
  assert.deepEqual(p.problems, []);
  c.importer.commit({ ...src, decisions: { 1: { action: 'link', item_id: a.id } } });
  const o = c.db.get("SELECT * FROM orders WHERE external_id='S1'");
  assert.deepEqual([o.subtotal, o.payment_status, o.fulfillment_status], [4500, 'confirmed', 'ready']);
  assert.equal(c.inventory.row(a.id).reserved, 1);
  assert.equal(on(c, a, 'poshmark').status, 'sold');
  assert.equal(on(c, a, 'mercari').status, 'delisting');
  assert.equal(waiting(c).w, undefined);
  assert.equal(open(c, 'needs_you').length, 0);
});
test('an unmatched new sale keeps waiting when the rest are imported', t => {
  const c = setup(t), { a } = unclear(c);
  c.handsfree.sales({ marketplace: 'poshmark', rows: [{ external_id: 'S2', title: 'Red Plaid Scarf', price: 4500, status_text: 'Sold' }] });
  const { src } = waiting(c);
  c.importer.commit({ ...src, decisions: { 1: { action: 'link', item_id: a.id } } });
  assert.deepEqual(waiting(c).w.summary.rows.map(r => r.external_id), ['S2']);
});
test('a new sale with no price on the page uses the listed price and says so', t => {
  const c = setup(t), { a, src } = unclear(c, { price: null });
  const decisions = { 1: { action: 'link', item_id: a.id } };
  assert.match(c.importer.preview({ ...src, decisions }).rows[0].problems[0].message, /listed price/);
  c.importer.commit({ ...src, decisions });
  const o = c.db.get("SELECT * FROM orders WHERE external_id='S1'");
  assert.equal(o.subtotal, 4500);
  assert.match(o.notes, /listed price/);
});
test('a sale already recorded by hand is recognized in review', t => {
  const c = setup(t), i = item(c);
  live(c, i, 'poshmark', POSH);
  c.handsfree.sales({ marketplace: 'poshmark', rows: [{ external_id: 'OLD', title: 'Old', price: 100, status_text: 'Delivered' }] });
  c.orders.create({ item_id: i.id, price: 4500, marketplace: 'poshmark' });
  c.handsfree.sales({ marketplace: 'poshmark', rows: [{ external_id: 'S1', title: 'Red Plaid Scarf', price: 4500, status_text: 'Sold', listing_external_id: POSH }] });
  c.importer.commit(waiting(c).src);
  assert.deepEqual(c.db.all('SELECT external_id FROM orders').map(o => o.external_id), ['S1']);
  assert.equal(c.inventory.row(i.id).reserved, 1);
});
test('old sales sent from the sold page import as history and leave stock alone', t => {
  const c = setup(t), i = item(c);
  live(c, i, 'poshmark', POSH);
  c.ext.importRows({ marketplace: 'poshmark', kind: 'sales', rows: [{ external_id: 'H1', title: 'Red Plaid Scarf', price: 4500, sold_at: '2025-01-02', fresh: true }] });
  const { src } = waiting(c);
  assert.equal(c.importer.commit(src).sales, 1);
  assert.equal(c.db.get("SELECT subtotal FROM orders WHERE external_id='H1'").subtotal, 4500);
  assert.equal(c.inventory.row(i.id).reserved, 0);
  assert.equal(on(c, i, 'poshmark').status, 'active');
  assert.equal(waiting(c).w, undefined);
});

/* ---------- backups ---------- */
test('the oldest safety backup can be restored and is still there afterwards', async t => {
  const c = setup(t);
  c.inventory.create({ title: 'Original' });
  for (let n = 0; n < 5; n++) c.backup.create({ reason: 'before-restore' });
  const oldest = c.backup.list().backups.at(-1).name;
  c.inventory.create({ title: 'Later' });
  assert.equal((await c.backup.restore(oldest)).ok, true);
  assert.deepEqual(c.db.all('SELECT title FROM items').map(i => i.title), ['Original']);
  assert.ok(c.backup.list().backups.some(b => b.name === oldest));
});
test('practice and real backups can’t replace each other', async t => {
  const real = setup(t), practice = setup(t, { practice: true });
  real.inventory.create({ title: 'Real' }); practice.inventory.create({ title: 'Sample' });
  const save = async (c, file) => { const out = fs.createWriteStream(file); await c.backup.exportTar(out); await new Promise(r => out.end(r)); return file; };
  await assert.rejects(real.backup.restoreTar(await save(practice, path.join(practice.dir, 'p.tar'))), /practice data/);
  await assert.rejects(practice.backup.restoreTar(await save(real, path.join(real.dir, 'r.tar'))), /real data/);
  assert.equal(real.db.get('SELECT title FROM items').title, 'Real');
  // Files from before the manifest recorded it.
  const db = path.join(real.dir, 'old.db');
  practice.backup.snapshot(db); assert.throws(() => real.backup.sameSpace({}, db), /practice data/);
  real.backup.snapshot(db); real.backup.sameSpace({}, db);
});
