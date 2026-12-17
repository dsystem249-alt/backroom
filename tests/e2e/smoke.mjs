// One seller's journey in the real (not practice) workspace, through the real screens. Usage: node tests/e2e/smoke.mjs
import { chromium } from 'playwright-core'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import assert from 'node:assert/strict'; import { startApp } from '../../server/app.js';
const app = await startApp({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'br-smoke-')), port: 0 }), base = `http://127.0.0.1:${app.listener.port}`, ok = m => console.log('ok  ' + m);
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] }), c = await b.newContext({ viewport: { width: 1280, height: 900 } }), p = await c.newPage(); p.setDefaultTimeout(8000); const bad = []; p.on('pageerror', e => bad.push(e.message)); p.on('console', m => m.type() === 'error' && !/401/.test(m.text()) && bad.push(m.text()));
const api = async (u, d, method) => { const r = await c.request.fetch(base + '/api' + u, { method: method || (d ? 'POST' : 'GET'), headers: { 'X-Backroom': '1' }, data: d }); const j = await r.json().catch(() => null); if (!r.ok()) throw new Error(`${u}: ${j?.error}`); return j; }; const go = async h => { await p.goto(base + '/#' + h); await p.waitForTimeout(600); }; const btn = (n, o = {}) => p.getByRole('button', { name: n, ...o });
try {
  await p.goto(base); await p.getByLabel(/name/i).first().fill('Devin'); for (const i of await p.locator('input').all()) { const t = await i.getAttribute('type'), a = await i.getAttribute('autocomplete'); if (t === 'password') await i.fill('a long test password'); else if (a === 'username') await i.fill('devin'); } await p.locator('form button[type=submit], form .btn-primary').first().click(); await p.getByRole('heading', { name: 'Where do you sell?' }).waitFor(); ok('first-run login created');
  await btn('Skip setup').click(); await p.waitForTimeout(700); const c2 = btn(/skip/i).last(); if (await c2.isVisible().catch(() => false)) await c2.click(); await p.getByRole('heading', { name: 'Home' }).waitFor(); ok('setup skipped to Home');
  // Exercise the same UI against a disposable server. The pairing client
  // below represents an extension, with no external sign-in or marketplace traffic.
  await btn('Resume setup').click();
  await btn(/^Etsy Direct or browser/).click();
  await btn(/^Vinted Copy and paste/).click();
  await btn('Continue', { exact: true }).click();
  await p.getByLabel('Keystring').waitFor();
  await btn('Skip for now').click();
  await btn('Get a pairing code').waitFor();
  await btn('Save for later').click();
  await btn('Resume setup').waitFor();
  await p.reload();
  await btn('Resume setup').click();
  await p.getByText('Account 2 of 2').waitFor();
  await btn('Get a pairing code').click();
  const code = await p.locator('.setup-code').innerText();
  await api('/ext/pair', { code, name: 'Fixture browser' });
  const confirm = btn('Enable Vinted with the helper');
  await confirm.waitFor();
  assert.equal(await confirm.isEnabled(), false);
  await p.getByRole('checkbox', { name: /I can see my seller account/ }).check();
  await confirm.click();
  await btn('Review setup').click();
  await btn('Etsy Finish later').waitFor();
  await btn('Vinted Copy and paste').waitFor();
  assert.equal((await api('/connections/etsy')).enabled, false);
  await btn('Open Home').click();
  await p.getByRole('heading', { name: 'Home' }).waitFor();
  await api('/connections/vinted/disable', {});
  ok('setup resumes, checks the paired device and distinguishes skipped accounts');
  await btn('Add item').first().click(); await p.getByLabel('What is it?').fill('Vintage denim jacket'); await p.getByLabel('What you paid').fill('12'); await p.getByLabel('Asking price').fill('60'); const png = await (await c.request.get(base + '/icon-512.png')).body(); await p.locator('.sheet input[type=file]').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: png }); await btn('Save', { exact: true }).click(); await p.waitForURL(/inventory\/\d+/); const id = +p.url().match(/inventory\/(\d+)/)[1]; const it = await api('/items/' + id); assert.deepEqual([it.purchase_cost, it.target_price, it.photos.length], [1200, 6000, 1]); ok('item and photo saved from quick add');
  await api('/items/' + id, { description: 'Soft broken-in denim.', category: 'Clothing', subcategory: 'Jackets', condition: 'Good', size: 'M' }, 'PATCH');
  for (const m of ['poshmark', 'mercari']) { await go('/settings/marketplaces'); await p.locator('.card', { hasText: m === 'mercari' ? 'Mercari' : 'Poshmark' }).first().getByRole('button', { name: 'Turn on' }).click(); await p.waitForTimeout(500); } ok('two marketplaces turned on');
  await go('/inventory/' + id); await btn('List for sale').click(); await p.waitForTimeout(800); await p.screenshot({ path: '/tmp/smoke-publish.png' }); await p.locator('.sheet .btn-primary').last().click(); await p.waitForTimeout(1500); await app.real.jobs.tick(); const tasks = (await api('/jobs?view=needs_you')).jobs; assert.equal(tasks.length, 2); ok('publishing without an API becomes two tasks, nothing claimed live');
  assert.ok((await api('/items/' + id)).listings.every(l => l.status !== 'active')); await go('/listings'); await p.screenshot({ path: '/tmp/smoke-tasks.png' });
  for (const t of tasks) await api(`/jobs/${t.id}/complete`, { url: t.marketplace === 'poshmark' ? 'https://poshmark.com/listing/Vintage-denim-65a1b2c3d4e5f60718293a4b' : 'https://www.mercari.com/us/item/m12345678901/', state: 'active' }); assert.ok((await api('/items/' + id)).listings.every(l => l.status === 'active')); ok('both confirmed live with links');
  const o = await api('/orders', { marketplace: 'poshmark', item_id: id, price: 6000, paid: true }); await app.real.jobs.tick(); const rm = (await api('/jobs?view=needs_you')).jobs; assert.equal(rm.length, 1); assert.equal(rm[0].type, 'delist'); assert.equal(rm[0].marketplace, 'mercari'); ok('sale on Poshmark asks for the Mercari listing to come down'); assert.notEqual((await api('/items/' + id)).listings.find(l => l.marketplace === 'mercari').status, 'delisted');
  await api(`/jobs/${rm[0].id}/complete`, { state: 'ended' }); assert.equal((await api('/items/' + id)).listings.find(l => l.marketplace === 'mercari').status, 'delisted'); ok('only marked removed after confirmation');
  const oid = o.id ?? o.order?.id; await go('/orders'); await p.getByText('Vintage denim jacket').first().waitFor(); await p.screenshot({ path: '/tmp/smoke-orders.png' }); await api(`/orders/${oid}/ship`, { carrier: 'USPS', tracking: '9400100000000000000000', shipping_cost: 0 }); const done = await api('/items/' + id); assert.deepEqual([done.quantity, done.reserved, done.sold_count, done.status], [0, 0, 1, 'sold']); ok('shipped: stock is right');
  const a = await api('/analytics'); assert.equal(a.totals.gross_revenue, 6000); assert.equal(a.totals.sales_profit, 6000 - 1200 - 1200); ok('profit is $36.00 after the 20% fee and cost');
  await api('/backups', {}); await api('/backups/check'); const hl = await btn('x').count(); ok('backup made and checked');
  await go('/settings/appearance'); for (const s of ['look', 'extension', 'pricing', 'listing', 'inventory', 'notifications', 'goals', 'region', 'phone', 'security', 'backups', 'data', 'features']) await go('/settings/' + s); await go('/settings/goals'); await p.getByLabel('Sales').fill('500'); await btn('Save changes').click(); await p.waitForTimeout(500); assert.equal((await api('/settings')).goals.monthlySales, 50000); ok('every settings section opens, and a change is kept');
  await go('/settings/look'); await btn('Largest').click(); await p.waitForTimeout(300); assert.equal(await p.evaluate(() => document.documentElement.dataset.size), 'larger'); await btn('Dark', { exact: true }).click(); await p.waitForTimeout(300); assert.equal(await p.evaluate(() => document.documentElement.dataset.theme), 'dark'); ok('theme and text size change');
  await go('/home'); await p.addScriptTag({ content: '' }).catch(() => {}); assert.deepEqual(bad, []); ok('no errors on any screen'); console.log('\nAll good.');
} catch (e) { await p.screenshot({ path: '/tmp/smoke-fail.png' }); console.error('FAILED', e.message.slice(0, 900), '\n', p.url(), bad); process.exitCode = 1; }
await b.close(); await app.close(); process.exit();
