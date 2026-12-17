// Opens every page with practice data and saves screenshots. Usage: node tests/e2e/shots.mjs [outDir] [pages,comma] [widths,comma] [themes]
import { chromium } from 'playwright-core'; import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os';
import { startApp } from '../../server/app.js';
const AXE = fs.readFileSync('node_modules/axe-core/axe.min.js','utf8');
const [out = '/tmp/shots', pages = '', widths = '1440,390', themes = 'light,dark'] = process.argv.slice(2); fs.mkdirSync(out, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-e2e-')); const app = await startApp({ dir, port: 0, quiet: true }); const base = `http://127.0.0.1:${app.port ?? app.listener?.port}`;
const exe = process.env.CHROME || ['/opt/pw-browsers/chromium', '/usr/bin/google-chrome'].find(f => fs.existsSync(f) && fs.statSync(f).isFile()) || '/usr/bin/google-chrome'; const b = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const H = { 'X-Backroom': '1', 'Content-Type': 'application/json' }; const c0 = await b.newContext(); const post = (p, d = {}) => c0.request.post(base + '/api' + p, { headers: H, data: d });
await post('/auth/setup', { name: 'Devin', username: 'devin', password: 'correct horse battery' }); const seed = await post('/practice/seed?space=practice', {}); if (!seed.ok()) console.log('seed', seed.status(), await seed.text());
const state = await c0.storageState(); const get = async p => (await c0.request.get(base + '/api' + p + (p.includes('?') ? '&' : '?') + 'space=practice')).json();
const item = (await get('/items?limit=1')).items?.[0]?.id, order = (await get('/orders?limit=1')).orders?.[0]?.id;
const ALL = { home: 'home', inventory: 'inventory', item: `inventory/${item}`, photos: 'photos', listings: 'listings', orders: 'orders', order: `orders/${order}`, messages: 'messages', offers: 'offers', automation: 'automation', analytics: 'analytics', expenses: 'expenses', taxes: 'taxes', notifications: 'notifications', settings: 'settings', marketplaces: 'settings/marketplaces', pricing: 'settings/pricing', backups: 'settings/backups', notifs: 'settings/notifications', import: 'import', activity: 'activity', onboarding: 'onboarding' };
const want = pages ? pages.split(',') : Object.keys(ALL);
for (const w of widths.split(',').map(Number)) for (const t of themes.split(',')) {
  const c = await b.newContext({ storageState: state, viewport: { width: w, height: w < 600 ? 844 : 960 }, colorScheme: t, deviceScaleFactor: 1, hasTouch: w < 600 }); await c.addInitScript(() => localStorage.setItem('br.practice', '1')); const p = await c.newPage(); let cur = '';
  p.on('pageerror', e => console.log('PAGEERROR', cur, e.message)); p.on('console', m => m.type() === 'error' && console.log('CONSOLE', cur, m.text().slice(0, 300))); p.on('response', r => r.status() >= 400 && console.log('HTTP', cur, r.status(), r.url().replace(base, '')));
  await p.goto(base + '/#/home'); for (const k of want) { cur = `${k}-${w}-${t}`; await p.evaluate(h => { location.hash = h; }, '#/' + ALL[k]); await p.waitForTimeout(900); const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (over > 1) console.log('OVERFLOW', cur, over); { await p.screenshot({ path: `${out}/${cur}.png` }); await p.evaluate(AXE); const r = await p.evaluate(() => axe.run(document, { resultTypes: ['violations'] })); for (const v of r.violations) if (['serious','critical'].includes(v.impact)) console.log('AXE', v.id, k, t, v.nodes.length, v.nodes[0].target.join(' ').slice(0,90), (v.nodes[0].any[0]?.message||'').slice(0,130)); } } await c.close();
}
await b.close(); await app.close(); fs.rmSync(dir, { recursive: true, force: true });
