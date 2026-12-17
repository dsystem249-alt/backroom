import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../server/app.js';
import { Context } from '../server/core/context.js';
import { boot } from './helpers/boot.js';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('setup, items, photos, undo and persistence across a restart', async () => {
  const s = await boot(); try {
    let r = await s.call('GET', '/api/status'); assert.equal(r.body.setup, true); assert.equal(r.body.canSetup, true); assert.equal(r.body.user, null);
    r = await s.setup(); assert.equal(r.status, 200); assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    assert.equal((await s.setup()).status, 409); assert.equal((await s.call('GET', '/api/status')).body.user.name, 'Sam');
    r = await s.call('POST', '/api/items', { title: 'Denim jacket', purchase_cost: 800, target_price: 4500 }); assert.equal(r.status, 200, r.text); const id = r.body.id;
    const ph = await s.call('POST', `/api/items/${id}/photos?name=a.png&width=1&height=1`, PNG); assert.equal(ph.status, 200, ph.text);
    const f = await s.call('GET', `/api/files/${ph.body.file}`); assert.equal(f.headers.get('content-type'), 'image/png');
    r = await s.call('PATCH', `/api/items/${id}`, { target_price: 4000 }); assert.equal(r.body.target_price, 4000);
    const a = (await s.call('GET', '/api/audit')).body.entries.find(e => e.undoable); assert.equal((await s.call('POST', '/api/audit/undo', { batch: a.batch })).status, 200);
    assert.equal((await s.call('GET', `/api/items/${id}`)).body.target_price, 4500);
    assert.equal((await s.call('GET', '/api/items/99999')).status, 404); assert.equal((await s.call('GET', '/api/nope')).status, 404); assert.equal((await s.call('DELETE', '/api/items')).status, 405);
    const data = s.app.dir; await s.app.close(); const again = new Context({ dir: path.join(data, 'real') }); assert.equal(again.inventory.get(id).title, 'Denim jacket'); await again.close();
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('practice workspace never shares records with real data', async () => {
  const s = await boot(); try {
    await s.setup(); await s.call('POST', '/api/items', { title: 'Practice thing' }, { 'X-Space': 'practice' });
    assert.equal((await s.call('GET', '/api/items')).body.total, 0); assert.equal((await s.call('GET', '/api/items?space=practice')).body.total, 1);
    assert.equal((await s.call('POST', '/api/practice/reset', {})).status, 403); assert.equal((await s.call('POST', '/api/practice/reset', {}, { 'X-Space': 'practice' })).status, 200);
    assert.equal((await s.call('GET', '/api/items?space=practice')).body.total, 0);
  } finally { await s.end(); }
});

test('a second copy refuses to open the same data; a stale lock is cleared', async () => {
  const s = await boot(); try {
    const lock = path.join(s.app.dir, 'running.lock'); assert.equal(fs.readFileSync(lock, 'utf8'), String(process.pid));
    // Opening a different port must never create a second marketplace worker.
    await assert.rejects(startApp({ dir: s.app.dir, port: 0, background: false }), { code: 'RUNNING' });
    fs.writeFileSync(lock, String(process.ppid)); await assert.rejects(startApp({ dir: s.app.dir, port: s.app.listener.port, background: false }), { code: 'RUNNING' });
    fs.writeFileSync(lock, String(process.pid));
  } finally { await s.end(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-')); fs.writeFileSync(path.join(dir, 'running.lock'), '999999999');
  const a = await startApp({ dir, port: 0, background: false }); await a.close(); assert.equal(fs.existsSync(path.join(dir, 'running.lock')), false); fs.rmSync(dir, { recursive: true });
});

test('live updates reach an open page', async () => {
  const s = await boot(); try {
    await s.setup(); const ac = new AbortController(), r = await fetch(s.base + '/api/events', { headers: { Cookie: s.jar }, signal: ac.signal }), rd = r.body.getReader(); let t = '';
    const until = async w => { while (!t.includes(w)) t += Buffer.from((await rd.read()).value).toString(); };
    await until('hello'); await s.call('POST', '/api/items', { title: 'x' }); await until('"topic":"items"'); ac.abort();
  } finally { await s.end(); }
});

test('app screens, deep links, caching and compression', async () => {
  const s = await boot(); try {
    assert.match((await s.call('GET', '/')).text, /Backroom/); assert.match((await s.call('GET', '/some/page')).text, /Backroom/); assert.equal((await s.call('GET', '/missing.js')).status, 404);
    const r = await s.call('GET', '/assets/a.js'); assert.match(r.headers.get('cache-control'), /immutable/); assert.equal(r.headers.get('content-encoding'), 'gzip'); assert.equal(r.text.length, 5000);
  } finally { await s.end(); }
});

test('phone access switches on and off without a restart', async t => {
  const { lanAddresses } = await import('../server/http.js'); if (!lanAddresses().length) return t.skip('no network adapter');
  const s = await boot(); try {
    await s.setup(); const r = await s.call('PUT', '/api/settings', { network: { lan: true } }); assert.equal(r.status, 200, r.text); assert.ok(r.body.lanUrl);
    const st = await (await fetch(r.body.lanUrl + '/api/status')).json(); assert.equal(st.canSetup, false, JSON.stringify(st)); assert.equal(st.user, null);
    await s.call('PUT', '/api/settings', { network: { lan: false } }); await assert.rejects(fetch(r.body.lanUrl + '/api/status'));
  } finally { await s.end(); }
});

test('reopen swaps the database under running services', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-')), c = new Context({ dir }); c.inventory.create({ title: 'one' });
  const snap = path.join(dir, 'snap.db'); c.db.raw.exec(`VACUUM INTO '${snap}'`); c.inventory.create({ title: 'two' }); assert.equal(c.inventory.query().total, 2);
  await c.reopen(() => { for (const x of ['', '-wal', '-shm']) fs.rmSync(c.db.file + x, { force: true }); fs.copyFileSync(snap, c.db.file); });
  assert.equal(c.inventory.query().total, 1); await c.close(); fs.rmSync(dir, { recursive: true });
});

test('every read route answers on an empty workspace and on sample data', async () => {
  const s = await boot(); try {
    await s.setup(); assert.equal((await s.call('POST', '/api/practice/seed', {})).status, 403); const seed = await s.call('POST', '/api/practice/seed', {}, { 'X-Space': 'practice' }); assert.equal(seed.status, 200, seed.text);
    const paths = ['home', 'settings', 'meta', 'items', 'items/facets', 'items/duplicates', 'photos', 'listings', 'listings/duplicates', 'orders', 'offers', 'messages', 'templates', 'jobs', 'jobs?view=needs_you', 'automations', 'automations/history', 'approvals', 'notifications', 'notifications/counts', 'analytics', 'analytics/drill', 'analytics/inventory', 'expenses', 'expenses/report', 'expenses/tax', 'expenses/reconcile', 'expenses/recurring', 'expenses/categories', 'connections', 'connections/ebay', 'import', 'backups', 'backups/check', 'audit', 'auth/users', 'ext/devices', ...['inventory', 'sales', 'expenses', 'listings', 'analytics', 'facebook', 'tax'].map(k => `export/${k}.csv`)];
    for (const space of ['', 'practice']) for (const p of paths) { const r = await s.call('GET', '/api/' + p, null, space ? { 'X-Space': space } : {}); assert.equal(r.status, 200, `${space} ${p}: ${r.text.slice(0, 200)}`); }
    const x = { 'X-Space': 'practice' }, { items } = (await s.call('GET', '/api/items', null, x)).body; assert.ok(items.length); for (const p of [`items/${items[0].id}`, `items/${items[0].id}/history`, `listings/preview?item_id=${items[0].id}&marketplace=ebay`]) assert.equal((await s.call('GET', '/api/' + p, null, x)).status, 200, p);
  } finally { await s.end(); }
});

test('a full backup downloads and restores through the app', async () => {
  const s = await boot(); try {
    await s.setup(); await s.call('POST', '/api/items', { title: 'Keep me' }); const r = await fetch(s.base + '/api/backups/export', { headers: { Cookie: s.jar } }); assert.equal(r.status, 200); const tar = Buffer.from(await r.arrayBuffer()); assert.ok(tar.length > 1024);
    await s.call('POST', '/api/items', { title: 'Added later' }); const b = await s.call('POST', '/api/backups/import', tar); assert.equal(b.status, 200, b.text);
    const q = await s.call('GET', '/api/items'); assert.equal(q.status, 200, 'still signed in'); assert.deepEqual(q.body.items.map(i => i.title), ['Keep me']); assert.equal((await s.call('POST', '/api/backups/import', Buffer.from('junk'.repeat(400)))).status, 400);
  } finally { await s.end(); }
});
