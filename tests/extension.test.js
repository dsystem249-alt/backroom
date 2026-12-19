// Runs the real extension in Chromium against practice pages in tests/fixtures. No live marketplace is contacted.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { DB } from '../server/lib/db.js';
import { Vault } from '../server/lib/crypto.js';
import { Settings } from '../server/core/settings.js';
import { Audit } from '../server/core/audit.js';
import { Notify } from '../server/core/notify.js';
import { Pricing } from '../server/core/pricing.js';
import { Inventory } from '../server/core/inventory.js';
import { Photos } from '../server/core/photos.js';
import { Ext } from '../server/core/ext.js';
import { J, nowIso } from '../server/lib/util.js';

const HERE = path.dirname(fileURLToPath(import.meta.url)), EXT = path.join(HERE, '../extension');
const fixture = (f, v = {}) => fs.readFileSync(path.join(HERE, 'fixtures', f), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, k) => v[k] ?? '');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Real database and services, with only the queue and listing sync stubbed. */
function makeCtx() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-ext-')), ctx = { dir, practice: false, emit() {}, closed: false, done: [], confirmed: [] };
  ctx.db = new DB(path.join(dir, 't.db')); ctx.db.migrate(); ctx.vault = new Vault(dir); ctx.settings = new Settings(ctx); ctx.audit = new Audit(ctx); ctx.notify = new Notify(ctx); ctx.pricing = new Pricing(ctx); ctx.inventory = new Inventory(ctx); ctx.photos = new Photos(ctx);
  ctx.listings = { forItem: () => [], syncItem() {}, confirm: (id, b) => ctx.confirmed.push({ id, ...b }) };
  ctx.jobs = { late: () => null, complete: (id, b) => { ctx.done.push({ id, ...b }); ctx.db.update('jobs', id, { status: 'succeeded' }); return { ok: true }; } };
  ctx.ext = new Ext(ctx);
  ctx.make = (type, mp = 'poshmark', o = {}) => {
    const item = ctx.inventory.create({ title: 'Blue Wool Coat', description: 'Warm wool coat.\nNo stains.', brand: 'Pendleton', condition: 'Good', size: 'M', color: 'Blue', category: 'Women', subcategory: 'Jackets & Coats', target_price: 4500, purchase_cost: 800, ...o.item }); ctx.photos.add(item.id, PNG); ctx.photos.add(item.id, PNG);
    const listing = ctx.db.insert('listings', { item_id: item.id, marketplace: mp, status: type === 'publish' ? 'publishing' : type === 'delist' ? 'delisting' : 'active', price: 4500, created_at: nowIso(), updated_at: nowIso(), ...o.listing });
    const job = ctx.db.insert('jobs', { type, marketplace: mp, listing_id: listing, item_id: item.id, status: 'needs_you', run_at: nowIso(), created_at: nowIso(), payload: o.payload || {}, url: o.url || null }); return { item, listing, job };
  }; return ctx;
}

describe('extension service', () => {
  test('pairing codes work once, expire and lock after wrong guesses', () => {
    const c = makeCtx(), { code } = c.ext.pairCode(); assert.throws(() => c.ext.pair('AAAA-AAAA', 'x'), /isn’t right/);
    const { token } = c.ext.pair(code.toLowerCase(), 'Chrome'); assert.equal(c.ext.auth(token).name, 'Chrome'); assert.throws(() => c.ext.pair(code, 'again')); assert.equal(c.ext.auth('nope'), null);
    assert.ok(!JSON.stringify(c.db.all('SELECT * FROM devices')).includes(token), 'token is stored hashed'); c.ext.removeDevice(c.ext.devices()[0].id); assert.equal(c.ext.auth(token), null);
    const n = c.ext.pairCode(); for (let i = 0; i < 8; i++) assert.throws(() => c.ext.pair('ZZZZZZZZ')); assert.throws(() => c.ext.pair(n.code), /expired/);
  });
  test('tasks carry everything needed, and never complete without evidence', async () => {
    const c = makeCtx(), p = c.make('publish'), d = c.make('delist', 'poshmark', { listing: { external_id: 'x1' } }); const s = c.ext.state();
    assert.equal(s.tasks[0].type, 'delist', 'removals come first'); assert.equal(s.counts.poshmark, 2); const t = c.ext.task(p.job); assert.equal(t.fields.price, 4500); assert.equal(t.photos.length, 2); assert.match(t.url, /create-listing/);
    await assert.rejects(c.ext.complete(p.job, {}), /paste its link/); await assert.rejects(c.ext.complete(p.job, { url: 'https://evil.com/listing/1' }), /isn’t on Poshmark/); await assert.rejects(c.ext.complete(p.job, { url: 'https://notposhmark.com/listing/1' }), /isn’t on/); await assert.rejects(c.ext.complete(p.job, { url: 'https://poshmark.com/listing/x', external_id: 'x1' }), /already belongs/);
    await assert.rejects(c.ext.complete(d.job, {}), /needs to see/); await c.ext.complete(d.job, { state: 'ended', by: 'extension' }); assert.deepEqual(c.done[0], { id: d.job, by: 'extension', state: 'ended' }); await assert.rejects(c.ext.complete(d.job, { state: 'ended' }), /already finished/);
  });
  test('imports wait for review, merge repeats and drop unsafe values', () => {
    const c = makeCtx(); const a = c.ext.importRows({ marketplace: 'depop', kind: 'listings', rows: [{ external_id: 'coat', title: 'Coat', price: 4500, photos: ['javascript:alert(1)', 'https://x.com/1.jpg'], url: 'https://evil.com/' }, { external_id: '"><script>' }] }); assert.equal(a.received, 1); assert.equal(a.skipped, 1);
    const b = c.ext.importRows({ marketplace: 'depop', kind: 'listings', rows: [{ external_id: 'coat', description: 'More', price: null }] }); assert.equal(b.id, a.id); const [r] = J(c.db.get('SELECT summary FROM imports').summary).rows; assert.deepEqual([r.title, r.description, r.price, r.photos, r.url], ['Coat', 'More', 4500, ['https://x.com/1.jpg'], null]); assert.equal(c.db.get('SELECT count(*) n FROM items').n, 0);
  });
  test('a page that looks sold is flagged, not booked; a page still live after removal raises an alarm', async () => {
    const c = makeCtx(); c.make('update', 'mercari', { listing: { external_id: 'm1' } }); const r = await c.ext.seen({ marketplace: 'mercari', external_id: 'm1', url: 'https://www.mercari.com/us/item/m1/', state: 'sold' }); assert.equal(r.needs_review, true); assert.equal(c.confirmed.length, 0); assert.equal(c.db.get('SELECT reserved FROM items').reserved, 0);
    c.db.run("UPDATE listings SET status='delisted'"); assert.equal((await c.ext.seen({ marketplace: 'mercari', external_id: 'm1', state: 'active' })).still_live, true); assert.ok(c.db.get("SELECT 1 x FROM notifications WHERE category='duplicate_risk'")); assert.deepEqual(await c.ext.seen({ marketplace: 'mercari', external_id: 'zz', state: 'active' }), { known: false });
  });
});

describe('page reading', () => {
  before(async () => { await import('../extension/lib/read.js'); await import('../extension/lib/match.js'); });
  test('marketplaces, listing numbers and sell pages', () => {
    const R = globalThis.BackroomRead, id = u => R.listingId(R.market(u), u);
    assert.equal(R.market('https://notebay.com/itm/1'), null); assert.equal(id('https://www.ebay.com/itm/Nice-Coat/123456789012?x=1'), '123456789012'); assert.equal(id('https://poshmark.com/listing/Blue-Coat-0123456789abcdef01234567'), '0123456789abcdef01234567'); assert.equal(id('https://www.mercari.com/us/item/m123456/'), 'm123456'); assert.equal(id('https://www.facebook.com/marketplace/item/998877/'), '998877'); assert.equal(id('https://www.depop.com/products/create/'), null); assert.equal(id('https://www.depop.com/products/me-blue-coat/'), 'me-blue-coat'); assert.equal(id('https://www.vinted.com/items/12345-coat'), '12345'); assert.equal(id('https://www.vinted.com/items/12345/edit'), null); assert.equal(id('https://www.etsy.com/listing/123456789/coat'), '123456789');
    assert.ok(R.isSellPage('poshmark', 'https://poshmark.com/create-listing')); assert.ok(!R.isSellPage('vinted', 'https://www.vinted.com/items/12345-coat')); assert.equal(R.toCents('$1,120'), 112000); assert.equal(R.toCents('12,50'), 1250); assert.equal(R.toCents('free'), null);
    assert.equal(R.soldDate('Sold Dec 30', new Date('2027-01-04')).slice(0, 4), '2026');
  });
  test('field matching avoids look-alike fields', () => {
    const M = globalThis.BackroomMatch; assert.equal(M.score('price', { label: 'Original price' }), 0); assert.equal(M.score('price', { label: 'Shipping price' }), 0); assert.ok(M.score('price', { label: 'Listing price *' }) >= 90); assert.equal(M.score('title', { placeholder: 'Search title' }), 0); assert.ok(M.score('description', { placeholder: 'Describe your item in detail' }) > 35); assert.equal(M.score('size', { label: 'Package size' }), 0);
    assert.equal(M.pickOption('condition', 'Good', ['Select', 'New', 'Used - Good']), 2); assert.equal(M.pickOption('size', 'M', ['Small', 'Medium']), 1); assert.equal(M.pickOption('size', 'M', ['S', 'XM']), -1); assert.equal(M.text('price', { price: 4450 }, true), '45');
  });
});

const chromium = await import('playwright-core').then(m => m.chromium).catch(() => null);
const exe = process.env.CHROME_PATH || ['/opt/pw-browsers/chromium-1243/chrome-linux64/chrome', '/opt/pw-browsers/chromium-1243/chrome-linux/chrome'].find(f => fs.existsSync(f));
describe('extension in a real browser', { skip: !chromium && 'playwright-core is not installed' }, () => {
  let ctx, srv, base, br, sw, popup, pages = {};
  const posh = 'https://poshmark.com', LIST = '/listing/Blue-Wool-Coat-0123456789abcdef01234567';
  const panel = p => p.locator('#backroom-helper'); const seen = [];
  const clear = () => { ctx.db.run("UPDATE jobs SET status='cancelled' WHERE status='needs_you'"); ctx.done.length = 0; };
  const openTask = async () => { popup = await br.newPage(); await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`); const [p] = await Promise.all([br.waitForEvent('page'), popup.locator('.task').first().click()]); await p.waitForURL(/^https/); await panel(p).getByText('Backroom', { exact: true }).waitFor(); return p; };
  const tool = async (p, action) => { const url = p.url(); await sw.evaluate(async ([url, action]) => { const t = (await chrome.tabs.query({})).find(t => t.url === url); await chrome.tabs.sendMessage(t.id, { tool: action }); }, [url, action]); };
  before(async () => {
    ctx = makeCtx(); srv = http.createServer(async (q, r) => {
      const out = (c, b, t = 'application/json') => { r.writeHead(c, { 'Content-Type': t }); r.end(t === 'application/json' ? JSON.stringify(b) : b); };
      try { const bs = []; for await (const c of q) bs.push(c); const b = bs.length ? JSON.parse(Buffer.concat(bs)) : {}, u = q.url; if (u === '/api/ext/pair') return out(200, ctx.ext.pair(b.code, b.name)); if (!ctx.ext.auth((q.headers.authorization || '').slice(7))) return out(401, { error: 'no' }); if (u.startsWith('/api/files/')) return out(200, fs.readFileSync(ctx.photos.file(u.split('/').pop())), 'image/png'); if (u === '/api/ext/state') return out(200, ctx.ext.state()); if (u === '/api/ext/import') return out(200, ctx.ext.importRows(b)); if (u === '/api/ext/seen') return out(200, await ctx.ext.seen(b)); const m = u.match(/task\/(\d+)(\/complete)?/); out(200, m[2] ? await ctx.ext.complete(+m[1], b) : ctx.ext.task(+m[1])); } catch (e) { out(e.status || 500, { error: e.message, code: e.extra?.code }); }
    }); await new Promise(r => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`;
    br = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'br-prof-')), { ...(exe ? { executablePath: exe } : { channel: 'chromium' }), headless: true, args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
    await br.route(u => /^https?:$/.test(u.protocol) && u.hostname !== '127.0.0.1', route => { const u = new URL(route.request().url()); seen.push(u.href); const f = pages[u.hostname.replace('www.', '') + u.pathname] || pages[u.pathname]; return f ? route.fulfill({ contentType: 'text/html', body: f }) : route.fulfill({ status: 404, contentType: 'text/html', body: '<title>Not found</title>' }); });
    sw = br.serviceWorkers()[0] || await br.waitForEvent('serviceworker'); br.setDefaultTimeout(6000); popup = await br.newPage(); await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
  });
  after(async () => { await br?.close(); srv?.close(); ctx?.db.close(); });

  test('pairs from the popup', async () => {
    await popup.getByLabel('Backroom address').fill(base); await popup.getByLabel('Pairing code').fill('WRONG222'); await popup.getByRole('button', { name: 'Connect' }).click(); await popup.getByText('isn’t right').waitFor();
    await popup.getByLabel('Pairing code').fill(ctx.ext.pairCode().code); await popup.getByRole('button', { name: 'Connect' }).click(); await popup.getByText('Nothing is waiting').waitFor();
  });
  test('fills the form, leaves existing values and the publish button alone, then reports the new listing', async () => {
    clear(); const { job } = ctx.make('publish'); pages['/create-listing'] = fixture('sell-labels.html'); pages[LIST] = fixture('listing.html', { title: 'Blue Wool Coat', price: '45.00', availability: 'InStock', url: posh + LIST });
    const p = await openTask(job); assert.equal(await p.inputValue('#a2'), '', 'nothing is filled before the seller asks');
    await p.evaluate(() => [...document.querySelector('#backroom-helper').shadowRoot.querySelectorAll('button')].find(b => b.textContent === 'Fill this form').click()); await p.waitForTimeout(200); assert.equal(await p.inputValue('#a2'), '', 'a page script can’t press Backroom’s buttons');
    await panel(p).getByRole('button', { name: 'Fill this form' }).click(); await panel(p).getByText('Check every field').waitFor();
    assert.deepEqual(await p.evaluate(() => [a2.value, a3.value, a4.value, a5.value, a6.value, a7.value]), ['Blue Wool Coat', 'Warm wool coat.\nNo stains.', '', '45', '2', 'Kept by seller']);
    const st = k => panel(p).locator(`[data-field=${k}]`).getAttribute('data-state'); assert.equal(await st('title'), 'filled'); assert.equal(await st('brand'), 'kept'); assert.equal(await st('size'), 'yours'); assert.equal(await st('category'), 'missing');
    await panel(p).getByRole('button', { name: 'Add photos' }).click(); await panel(p).getByText('2 photos handed').waitFor(); assert.equal(await p.textContent('#thumbs'), '2'); assert.equal(await p.evaluate(() => submits), 0); assert.equal(ctx.done.length, 0);
    if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
    await p.click('#publish'); await panel(p).getByText('Your listing is live').waitFor(); assert.equal(ctx.done[0].external_id, '0123456789abcdef01234567'); assert.equal(ctx.done[0].by, 'extension'); await p.close();
  });
  test('works with framework-controlled inputs, rich text and radio buttons', async () => {
    clear(); const { job } = ctx.make('publish', 'mercari'); pages['/sell/'] = fixture('sell-controlled.html'); const p = await openTask(job); await panel(p).getByRole('button', { name: 'Fill this form' }).click(); await panel(p).getByText('Check every field').waitFor();
    assert.deepEqual(await p.evaluate(() => [state.t, state.p, d.innerText.includes('Warm wool coat.'), document.querySelector('[name=itemCondition]:checked')?.value, document.querySelector('[name=promoCode]').value, clicks]), ['Blue Wool Coat', '45', true, '3', '', 0]); await p.close();
  });
  test('asks when the page after publishing isn’t a clear match', async () => {
    clear(); const { job } = ctx.make('publish'); pages['/create-listing'] = fixture('sell-labels.html'); pages[LIST] = fixture('listing.html', { title: 'Blue Coat', price: '99.00', availability: 'InStock', url: posh + LIST }); const p = await openTask(job); await panel(p).getByRole('button', { name: 'Fill this form' }).click(); await panel(p).getByText('Check every field').waitFor(); await p.click('#publish');
    await panel(p).getByText('Is this your new listing?').waitFor(); assert.equal(ctx.done.length, 0); await panel(p).getByRole('button', { name: 'Yes, it’s live' }).click(); await panel(p).getByText('Saved in Backroom').waitFor(); assert.equal(ctx.done[0].by, 'you'); await p.close();
  });
  test('stops at human checks and sign-in pages', async () => {
    clear(); const { job } = ctx.make('publish'); pages['/create-listing'] = fixture('captcha.html'); let p = await openTask(job); await panel(p).getByText('Finish the site’s check').waitFor(); assert.equal(await panel(p).getByRole('button', { name: 'Fill this form' }).count(), 0); await p.close();
    pages['/create-listing'] = fixture('login.html'); p = await openTask(job); await panel(p).getByText('Sign in first', { exact: true }).waitFor(); assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('input')].map(i => i.value)), ['', '']); await p.close();
  });
  test('Vinted is copy-only', async () => { clear(); const { job } = ctx.make('publish', 'vinted'); pages['/items/new'] = fixture('sell-labels.html'); const p = await openTask(job); await panel(p).getByText('copy each part across').waitFor(); assert.equal(await panel(p).getByRole('button', { name: /Fill|Add photos/ }).count(), 0); assert.ok(await panel(p).getByRole('button', { name: 'Copy' }).count() >= 6); await p.close(); });
  test('removal is confirmed only by the page or by the seller', async () => {
    clear(); const ext = '0123456789abcdef01234567', o = { listing: { external_id: ext, url: posh + LIST } }, page = (availability, extra) => fixture('listing.html', { title: 'Blue Wool Coat', price: '45', availability, extra, url: posh + LIST });
    let t = ctx.make('delist', 'poshmark', o); pages[LIST] = page('InStock'); let p = await openTask(t.job); await panel(p).getByRole('button', { name: 'Check this page' }).click(); await panel(p).getByText('It’s still for sale').waitFor(); await panel(p).getByRole('button', { name: 'Confirm' }).click(); await panel(p).getByText('Tick the box first').waitFor(); assert.equal(ctx.done.length, 0);
    pages[LIST] = page('InStock', '<h2>This listing has ended</h2>'); await p.reload(); await panel(p).getByText('no longer for sale. Saved').waitFor(); assert.deepEqual([ctx.done[0].state, ctx.done[0].by], ['ended', 'extension']); await p.close();
    clear(); t = ctx.make('delist', 'poshmark', o); delete pages[LIST]; p = await openTask(t.job); assert.equal(ctx.done.length, 0, 'a missing page is not proof'); await panel(p).getByRole('checkbox').check(); await panel(p).getByRole('button', { name: 'Confirm' }).click(); await panel(p).getByText('Marked as removed').waitFor(); assert.equal(ctx.done[0].by, 'you'); await p.close();
  });
  test('imports visible listings, one listing and visible sales for review', async () => {
    clear(); pages['/closet/me'] = fixture('closet.html'); pages['/order/sales'] = fixture('sales.html'); pages[LIST] = fixture('listing.html', { title: 'Blue Wool Coat', price: '45.00', availability: 'SoldOut', url: posh + LIST }); const p = await br.newPage(), rows = k => J(ctx.db.get("SELECT summary FROM imports WHERE kind=? AND status='waiting'", k).summary).rows;
    await p.goto(posh + '/closet/me'); assert.equal(await panel(p).count(), 0, 'pages with no task stay untouched'); await tool(p, 'listings'); await panel(p).getByText('3 listings on this page').waitFor(); await panel(p).getByRole('button', { name: 'Send to Backroom' }).click(); await panel(p).getByText('Sent 3').waitFor(); assert.deepEqual(rows('listings').map(r => [r.title, r.price, r.status]), [['Blue Wool Coat', 4500, 'active'], ['Red Plaid Scarf', 112000, 'active'], ['Old Felt Hat', 1200, 'sold']]);
    await p.goto(posh + LIST); await tool(p, 'import'); await panel(p).getByRole('button', { name: 'Send to Backroom' }).click(); await panel(p).getByText('Sent 1').waitFor(); const l = rows('listings')[3]; assert.deepEqual([l.brand, l.condition, l.status, l.photos.length], ['Pendleton', 'Good', 'sold', 1]);
    await p.goto(posh + '/order/sales'); await tool(p, 'sales'); await panel(p).getByRole('button', { name: 'Send to Backroom' }).click(); await panel(p).getByText('Sent 2').waitFor(); const s = rows('sales'); assert.deepEqual([s[0].title, s[0].price, s[0].buyer, s[0].status_text, s[0].sold_at.slice(0, 10)], ['Blue Wool Coat', 4500, 'coatfan22', 'Awaiting shipment', '2026-12-12']); await p.close();
  });
  test('share helper highlights, the seller clicks, and it stops at the limit', async () => {
    clear(); pages['/closet/me'] = fixture('closet.html'); const p = await br.newPage(); await p.goto(posh + '/closet/me'); await tool(p, 'share'); await panel(p).getByLabel('Stop after this many').fill('1'); await panel(p).getByRole('button', { name: 'Start' }).click(); const next = panel(p).getByRole('button', { name: 'Shared, next' }); await next.waitFor().catch(async e => { throw new Error(await panel(p).evaluate(x => x.shadowRoot.textContent.slice(-600))); }); assert.ok(await next.isDisabled()); assert.deepEqual(await p.evaluate(() => shares), []); assert.match(await p.evaluate(() => document.querySelector('.card button').style.outline), /4px/);
    await p.locator('.card button').first().click(); assert.ok(await next.isEnabled()); await next.click(); await panel(p).getByText('reached your limit').waitFor(); assert.deepEqual(await p.evaluate(() => shares), [[0, true]]); await p.close();
  });
  test('only pages the seller opened were requested', () => { const known = /^https:\/\/(www\.)?(poshmark|mercari|vinted)\.com\/(create-listing|sell\/|items\/new|listing\/|closet\/me|order\/sales|favicon)/; assert.deepEqual(seen.filter(u => !known.test(u)), []); });
});
