import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Router, sse, send } from './http.js';
import { AppError, J, localDay } from './lib/util.js';
import { MARKETS, CONDITIONS } from './core/markets.js';
import { CATEGORIES } from './core/notify.js';
import { MIME } from './core/photos.js';
import * as practice from './adapters/practice.js';
import { autofill } from './core/autofill.js';
import { writeZip } from './lib/zip.js';
import { confirmRefundDate, taxFiles, verifyCost } from './core/tax.js';
import { DEFAULTS } from './core/settings.js';

const ids = b => { const l = b.ids ?? b.id; const a = (Array.isArray(l) ? l : [l]).map(Number); if (!a.length || a.some(n => !Number.isInteger(n) || n < 1) || a.length > 20000) throw new AppError('Choose at least one thing first.'); return a; };
const setCookie = (req, res, t, age = 60 * 86400) => res.setHeader('Set-Cookie', `backroom=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}`);
const download = (req, res, name, type, body) => send(req, res, 200, body, { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });

export function makeRouter(app) {
  const r = new Router(), g = (p, f, o) => r.add('GET', p, f, o), P = (p, f, o) => r.add('POST', p, f, o);
  const raw = { raw: true };

  // Sign-in and household
  g('/status', ({ user, local, q }) => ({ app: 'backroom', setup: app.auth.needsSetup, canSetup: local || !!process.env.BACKROOM_REMOTE_SETUP, user, version: app.version, practice: !!app.practiceCtx, ...(user ? { lanUrl: app.listener.lanUrl, hostname: os.hostname(), port: app.listener.port } : {}) }), { public: true });
  P('/auth/setup', ({ body, local, req, res }) => { if (!local && !process.env.BACKROOM_REMOTE_SETUP) throw new AppError('Set up Backroom on the computer it’s installed on first.', 403); const id = app.auth.setup(body); setCookie(req, res, app.auth.session(id, req.headers['user-agent'])); }, { public: true });
  P('/auth/login', ({ body, ip, req, res }) => { const id = app.auth.login(body, ip); setCookie(req, res, app.auth.session(id, req.headers['user-agent'])); }, { public: true });
  P('/auth/logout', ({ sid, req, res }) => { app.auth.logout(sid); setCookie(req, res, '', 0); }, { public: true });
  P('/auth/password', ({ body, user, ip, sid }) => app.auth.changePassword(user.id, body, ip, sid));
  g('/me', ({ user }) => app.auth.me(user.id)); r.add('PUT', '/me', ({ user, body }) => app.auth.saveMe(user.id, body)); P('/auth/users/:id/role', ({ params, body }) => app.auth.setRole(params.id, body.role));
  P('/me/test', async ({ user }) => { const a = app.auth.me(user.id).alerts, pref = app.real.settings.get('notifications'), n = { title: 'Backroom test', body: 'Alerts are working.', priority: 'normal' }; if (!a.push?.on && !a.email?.on) throw new AppError('Turn on phone or email alerts first.'); try { if (a.push?.on) await app.real.notify.push({ push: { server: pref.push.server, topic: a.push.topic } }, n); if (a.email?.on) await app.real.notify.email({ email: { ...pref.email, to: a.email.to } }, n.title, n.body); } catch (e) { throw new AppError(`The test didn’t go through: ${e.cause?.code || e.message}`, 502); } });
  g('/auth/users', () => app.auth.users()); P('/auth/users', ({ body }) => { app.auth.addUser(body); return app.auth.users(); });
  r.add('DELETE', '/auth/users/:id', ({ params, user }) => app.auth.removeUser(params.id, user.id));
  r.add('DELETE', '/auth/users', ({ body, user }) => app.auth.removeUser(+body.id, user.id));
  g('/events', ({ ctx, req, res, sid }) => sse(ctx, req, res, () => !!app.auth.user(sid)));
  g('/files/:name', ({ ctx, params, req, res }) => {
    const f = ctx.photos.file(params.name), ext = params.name.split('.').pop(), tag = `"${params.name}"`; if (req.headers['if-none-match'] === tag) { res.writeHead(304); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[ext], 'Content-Length': fs.statSync(f).size, 'Cache-Control': 'private, max-age=31536000, immutable', ETag: tag, ...(ext === 'pdf' ? { 'Content-Security-Policy': "sandbox; default-src 'none'", 'Content-Disposition': 'inline' } : {}) });
    if (req.method === 'HEAD') return res.end(); return pipeline(fs.createReadStream(f), res).catch(() => {});
  }, { device: true });
  g('/meta', () => ({ markets: Object.fromEntries(Object.entries(MARKETS).map(([k, { listingUrl, ...m }]) => [k, m])), conditions: CONDITIONS, notifications: CATEGORIES }));

  // Home and settings
  g('/home', ({ ctx }) => ctx.home.get());
  const view = (ctx, user, more = {}) => { const s = ctx.settings.all(), look = user && app.auth.me(user.id).prefs.appearance, out = { ...s, ...(look ? { appearance: { ...s.appearance, ...look } } : {}), emailPasswordSaved: !!ctx.settings.raw('smtp_pass'), ...more }; if (user?.role === 'seller') { out.notifications = { desktop: s.notifications.desktop, quiet: s.notifications.quiet, summary: s.notifications.summary }; delete out.backup; delete out.server.heartbeatUrl; } else out.deliveryError = ctx.settings.raw('delivery_error'); return out; };
  g('/settings', ({ ctx, user }) => view(ctx, user));
  r.add('PUT', '/settings', async ({ ctx, body, user }) => {
    if (body.appearance && app.auth.users().length > 1) { const cur = view(ctx, user).appearance; app.auth.saveMe(user.id, { prefs: { appearance: { ...cur, ...body.appearance } } }); delete body.appearance; } // each person has their own look
    if (user.role === 'seller' && Object.keys(body).length) throw new AppError('Only an admin can change that.', 403, { code: 'admin' });
    for (const k of Object.keys(body)) if (!Object.hasOwn(DEFAULTS, k)) throw new AppError(`There’s no setting called ${k}.`);
    if (body.network && !ctx.practice) await app.listener.setLan(!!body.network.lan); // fails before saving if there is no network
    ctx.db.tx(() => { for (const [k, v] of Object.entries(body)) { const b = ctx.settings.get(k), a = ctx.settings.set(k, v); if (!['dashboard', 'onboarding', 'appearance'].includes(k) && JSON.stringify(a) !== JSON.stringify(b)) ctx.audit.log('settings', 'settings', null, `Changed ${k} settings`, { before: b, after: a }); } });
    return view(ctx, user, { lanUrl: app.listener.lanUrl });
  });
  P('/settings/email-password', ({ ctx, body }) => { ctx.settings.setRaw('smtp_pass', body.password ? ctx.vault.seal({ p: String(body.password) }) : null); });
  P('/settings/test', async ({ ctx, body }) => {
    const p = ctx.settings.get('notifications'), n = { title: 'Backroom test', body: 'Notifications are working.', priority: 'normal' };
    try { if (body.channel === 'email') await ctx.notify.email(p, n.title, n.body); else if (body.channel === 'push') { if (!p.push.topic) throw new Error('choose a topic name first'); await ctx.notify.push(p, n); } else ctx.notify.send('summary', n.title, { body: n.body }); }
    catch (e) { throw new AppError(`The test didn’t go through: ${e.cause?.code || e.message}`, 502); }
  });

  // Inventory
  g('/items', ({ ctx, q }) => ctx.inventory.query(q)); P('/items', ({ ctx, body }) => ctx.inventory.create(body));
  g('/items/facets', ({ ctx }) => ctx.inventory.facets()); g('/items/duplicates', ({ ctx }) => ctx.inventory.duplicates());
  P('/items/merge', ({ ctx, body }) => ctx.inventory.merge(+body.keep || +body.a, +body.merge || +body.b, { addQuantity: !!body.addQuantity }));
  P('/items/bulk', ({ ctx, body }) => ctx.inventory.bulk(body.query ? ctx.inventory.query({ ...body.query, idsOnly: true }).ids : ids(body), body.action || {}));
  P('/items/archive', ({ ctx, body }) => ctx.inventory.archive(ids(body), body.on !== false));
  P('/items/autofill', ({ ctx, body }) => autofill(ctx, body));
  g('/items/:id', ({ ctx, params }) => ctx.inventory.get(params.id)); r.add('PATCH', '/items/:id', ({ ctx, params, body }) => ctx.inventory.patch(params.id, body));
  P('/items/:id/duplicate', ({ ctx, params }) => ctx.inventory.duplicate(params.id)); g('/items/:id/history', ({ ctx, params }) => ctx.inventory.history(params.id));
  P('/items/:id/photos', ({ ctx, params, body, q }) => ctx.photos.add(params.id, body, q), raw); r.add('PUT', '/items/:id/photos/order', ({ ctx, params, body }) => ctx.photos.order(params.id, ids(body)));
  g('/photos', ({ ctx, q }) => ctx.photos.library(q)); P('/photos', ({ ctx, body, q }) => ctx.photos.add(null, body, q), raw);
  P('/photos/assign', ({ ctx, body }) => ctx.photos.assign(ids(body), body.item_id || null)); P('/photos/:id/edit', ({ ctx, params, body, q }) => ctx.photos.edit(params.id, body, q), raw);
  P('/photos/:id/revert', ({ ctx, params }) => ctx.photos.revert(params.id)); r.add('DELETE', '/photos/:id', ({ ctx, params }) => ctx.photos.remove(params.id));

  // Listings
  g('/listings', ({ ctx, q }) => ctx.listings.query(q)); P('/listings', ({ ctx, body }) => { const { item_id, marketplace, ...b } = body; return ctx.listings.create(+item_id, marketplace, b); });
  P('/listings/publish', ({ ctx, body }) => ctx.listings.publish(body)); P('/listings/end', ({ ctx, body }) => ctx.listings.end(ids(body), body.reason || 'you')); P('/listings/relist', ({ ctx, body }) => ctx.listings.relist(ids(body))); P('/listings/restore', ({ ctx, body }) => ctx.listings.restore(ids(body)));
  g('/listings/ready', ({ ctx }) => ctx.listings.ready());
  g('/listings/duplicates', ({ ctx }) => ctx.listings.query({ view: 'duplicates' })); g('/listings/preview', ({ ctx, q }) => ctx.listings.preview(+q.item_id, q.marketplace));
  g('/listings/:id', ({ ctx, params }) => ctx.listings.get(params.id)); r.add('PATCH', '/listings/:id', ({ ctx, params, body }) => ctx.listings.patch(params.id, body)); P('/listings/:id/confirm', ({ ctx, params, body }) => ctx.listings.confirm(params.id, { ...body, by: 'you' }));

  // Orders
  g('/orders', ({ ctx, q }) => ctx.orders.query(q)); P('/orders', ({ ctx, body }) => ctx.orders.create(body)); P('/orders/bulk', ({ ctx, body }) => ctx.orders.bulk(ids(body), body.action, body.data || {}));
  P('/orders/cases/:id/close', ({ ctx, params, body }) => ctx.orders.closeCase(params.id, body)); P('/orders/lines/:id/match', ({ ctx, params, body }) => ctx.orders.matchLine(params.id, +body.item_id));
  g('/orders/:id', ({ ctx, params }) => ctx.orders.get(params.id)); r.add('PATCH', '/orders/:id', ({ ctx, params, body }) => ctx.orders.patch(params.id, body));
  for (const [p, m] of [['pay', 'pay'], ['ship', 'ship'], ['deliver', 'deliver'], ['cancel', 'cancel'], ['refund', 'refund'], ['payout', 'payout'], ['case', 'openCase']]) P(`/orders/:id/${p}`, ({ ctx, params, body }) => ctx.orders[m](params.id, body));
  P('/orders/:id/label', ({ ctx, params, body }) => { ctx.orders.get(params.id); ctx.db.update('orders', params.id, { label_file: ctx.photos.store(body, { pdf: true }) }); ctx.emit('orders'); return ctx.orders.get(params.id); }, raw);

  // Offers, messages, templates
  g('/offers', ({ ctx, q }) => ctx.offers.list(q)); P('/offers', ({ ctx, body }) => { const { marketplace, ...n } = body; if (!Object.hasOwn(MARKETS, marketplace)) throw new AppError('Choose a marketplace.'); if (!Number.isInteger(n.amount) || n.amount <= 0) throw new AppError('Enter the offer amount.'); const id = ctx.offers.ingest(marketplace, { external_id: null, status: 'pending', quantity: 1, buyer: '', ...n }); return typeof id === 'number' ? ctx.offers.get(id) : id; }); P('/offers/likers', ({ ctx, body }) => ctx.offers.sendToLikers(body));
  P('/offers/:id/respond', ({ ctx, params, body }) => ctx.offers.respond(params.id, body.action, body.amount, { override: !!body.override }));
  g('/messages', ({ ctx, q }) => ctx.messages.list(q)); P('/messages', ({ ctx, body }) => ctx.messages.log(body)); g('/messages/:id', ({ ctx, params }) => ctx.messages.get(params.id));
  P('/messages/:id/reply', ({ ctx, params, body }) => ctx.messages.reply(params.id, body.body)); P('/messages/:id/read', ({ ctx, params, body }) => ctx.messages.markRead(params.id, body.read !== false));
  g('/templates', ({ ctx, q }) => ctx.templates.list(q)); P('/templates', ({ ctx, body }) => ctx.templates.create(body)); r.add('PUT', '/templates/:id', ({ ctx, params, body }) => ctx.templates.update(params.id, body)); P('/templates/:id/render', ({ ctx, params, body }) => ctx.templates.render(params.id, body)); r.add('DELETE', '/templates/:id', ({ ctx, params }) => ctx.templates.remove(params.id));

  // Queue, automations, approvals, notifications
  g('/jobs', ({ ctx, q }) => ctx.jobs.list(q)); g('/jobs/:id', ({ ctx, params }) => ctx.jobs.get(params.id));
  P('/jobs/:id/retry', ({ ctx, params }) => ctx.jobs.retry(params.id)); P('/jobs/:id/cancel', ({ ctx, params }) => ctx.jobs.cancel(params.id)); P('/jobs/:id/complete', ({ ctx, params, body }) => ctx.jobs.complete(params.id, { ...body, by: 'you' }));
  g('/automations', ({ ctx }) => ctx.automations.all()); g('/automations/history', ({ ctx, q }) => ctx.automations.history(q)); P('/automations/pause', ({ ctx, body }) => ctx.automations.pauseAll(!!body.paused));
  r.add('PATCH', '/automations/:key', ({ ctx, params, body }) => ctx.automations.patch(params.key, body)); P('/automations/:key/run', ({ ctx, params }) => ctx.automations.run(params.key, 'manual'));
  g('/approvals', ({ ctx, q }) => ctx.automations.approvals(q)); P('/approvals/:id', ({ ctx, params, body }) => ctx.automations.decide(params.id, !!body.approve));
  g('/notifications', ({ ctx, q, user }) => ctx.notify.list({ ...q, limit: Math.min(+q.limit || 100, 500), offset: +q.offset || 0 }, user)); g('/notifications/counts', ({ ctx, user }) => ctx.notify.counts(user));
  P('/notifications/act', ({ ctx, body, user }) => { if (!['read', 'unread', 'dismiss', 'snooze', 'restore'].includes(body.action)) throw new AppError('Unknown action'); ctx.notify.act(ids(body), body.action, Math.max(1, +body.minutes || 60), user); });

  // Analytics and expenses
  g('/analytics', ({ ctx, q }) => ctx.analytics.report(q)); g('/analytics/drill', ({ ctx, q }) => ctx.analytics.drill(q)); g('/analytics/inventory', ({ ctx, q }) => ctx.analytics.inventory(q));
  g('/expenses', ({ ctx, q }) => ctx.expenses.list(q)); P('/expenses', ({ ctx, body }) => ctx.expenses.create(body));
  g('/expenses/report', ({ ctx, q }) => ctx.expenses.report(q)); g('/expenses/tax', ({ ctx, q }) => ctx.expenses.taxSummary(q.year)); g('/expenses/reconcile', ({ ctx, q }) => ctx.expenses.reconcile(q));
  P('/expenses/tax/cost/:id', ({ ctx, params, body }) => verifyCost(ctx, params.id, body.unit_cost));
  P('/expenses/tax/refund/:id', ({ ctx, params, body }) => confirmRefundDate(ctx, params.id, body.date));
  g('/expenses/tax/summary.csv', ({ ctx, q, req, res }) => {
    const report = ctx.importer.exportCsv('tax', q);
    download(req, res, (ctx.practice ? 'practice-' : '') + report.filename, 'text/csv; charset=utf-8', report.csv);
  });
  g('/export/tax.zip', async ({ ctx, q, req, res }) => {
    const { year, files } = taxFiles(ctx, q.year);
    const name = `backroom-${ctx.practice ? 'practice-' : ''}tax-${year}.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'HEAD') await writeZip(res, files);
    res.end();
  });
  g('/expenses/recurring', ({ ctx }) => ctx.expenses.recurring()); P('/expenses/recurring', ({ ctx, body }) => ctx.expenses.saveRecurring(body)); r.add('PATCH', '/expenses/recurring/:id', ({ ctx, params, body }) => ctx.expenses.saveRecurring(body, params.id)); r.add('DELETE', '/expenses/recurring/:id', ({ ctx, params }) => ctx.expenses.removeRecurring(params.id));
  g('/expenses/categories', ({ ctx }) => ctx.expenses.categories()); P('/expenses/categories', ({ ctx, body }) => ctx.expenses.addCategory(body.label)); r.add('DELETE', '/expenses/categories/:key', ({ ctx, params }) => ctx.expenses.removeCategory(params.key));
  g('/expenses/:id', ({ ctx, params }) => ctx.expenses.get(params.id)); r.add('PATCH', '/expenses/:id', ({ ctx, params, body }) => ctx.expenses.patch(params.id, body)); r.add('DELETE', '/expenses/:id', ({ ctx, params }) => ctx.expenses.remove(params.id)); P('/expenses/:id/receipt', ({ ctx, params, body, q }) => ctx.expenses.receipt(params.id, body, q.name, q.missing === '1'), raw); r.add('DELETE', '/expenses/:id/receipt', ({ ctx, params }) => ctx.expenses.receipt(params.id, null));

  // Marketplace connections
  const C = f => a => { if (!Object.hasOwn(MARKETS, a.params.mp)) throw new AppError('Unknown marketplace', 404); return f(a.ctx.connections, a.params.mp, a.body, a); };
  g('/connections', ({ ctx }) => ctx.connections.all()); g('/connections/:mp', C((c, m) => c.get(m))); g('/connections/:mp/options', C((c, m) => c.setupOptions(m))); g('/connections/:mp/categories', C((c, m, _, a) => c.categories(m, a.q.q || a.q.search || '')));
  P('/connections/:mp/enable', C((c, m, b) => c.enable(m, b))); P('/connections/:mp/disable', C((c, m) => c.disable(m))); P('/connections/:mp/keys', C((c, m, b) => c.saveKeys(m, b))); P('/connections/:mp/config', C((c, m, b) => c.config(m, b)));
  P('/connections/:mp/auth/start', C((c, m, b) => c.authStart(m, b))); P('/connections/:mp/auth/finish', C((c, m, b) => c.authFinish(m, b.value ?? b.url ?? b.code))); P('/connections/:mp/test', C((c, m) => c.test(m))); P('/connections/:mp/sync', C((c, m) => c.sync(m)));

  // Import, export, backup, activity
  P('/import/preview', ({ ctx, body }) => ctx.importer.preview(body)); P('/import/commit', ({ ctx, body }) => ctx.importer.commit(body)); g('/import', ({ ctx, q }) => ctx.importer.list()); g('/import/:id', ({ ctx, params }) => { const i = ctx.importer.list().find(x => x.id === params.id); if (!i) throw new AppError('That import doesn’t exist.', 404); return i; }); P('/import/:id/rollback', ({ ctx, params, body }) => ctx.importer.rollback(params.id, { keepUsed: !!body.keepUsed }));
  g('/export/:file', async ({ ctx, params, q, req, res }) => { const k = params.file.match(/^(inventory|sales|expenses|listings|analytics|facebook|tax)\.csv$/)?.[1]; if (!k) throw new AppError('Unknown report', 404); const out = await ctx.importer.exportCsv(k, q); download(req, res, `backroom-${ctx.practice ? 'practice-' : ''}${k}-${localDay()}.csv`, 'text/csv; charset=utf-8', typeof out === 'string' ? out : out.csv); });
  g('/backups', ({ ctx }) => ctx.backup.list()); P('/backups', ({ ctx }) => ctx.backup.create({ reason: 'manual' })); g('/backups/check', ({ ctx }) => ctx.backup.check()); P('/backups/check', ({ ctx }) => ctx.backup.check());
  g('/backups/export', async ({ ctx, req, res }) => { if (req.method === 'HEAD') return; res.writeHead(200, { 'Content-Type': 'application/x-tar', 'Content-Disposition': `attachment; filename="backroom-${ctx.practice ? 'practice-' : ''}backup-${localDay()}.tar"`, 'Cache-Control': 'no-store' }); await ctx.backup.exportTar(res); res.end(); });
  P('/backups/import', async ({ ctx, req }) => {
    const tmp = path.join(ctx.dir, `upload-${process.pid}-${Date.now()}.tar`); let n = 0;
    try { await pipeline(req, async function* (src) { for await (const c of src) { n += c.length; if (n > 50e9) throw new AppError('That backup is too large.', 413); yield c; } }, fs.createWriteStream(tmp, { mode: 0o600 })); if (!n) throw new AppError('Choose a backup file first.'); return await ctx.backup.restoreTar(tmp); } finally { fs.rmSync(tmp, { force: true }); }
  }, { raw: 'stream' });
  g('/backups/:name', ({ ctx, params }) => { const b = ctx.backup.list().backups.find(x => x.name === params.name); if (!b) throw new AppError('Backup not found.', 404); return b; }); r.add('DELETE', '/backups/:name', ({ ctx, params }) => ctx.backup.remove(params.name)); P('/backups/:name/restore', ({ ctx, params }) => ctx.backup.restore(params.name));
  g('/audit', ({ ctx, q }) => { const w = q.entity ? 'WHERE entity=?' : '', p = q.entity ? [q.entity] : [], limit = Math.min(+q.limit || 100, 500); return { total: ctx.db.get(`SELECT count(*) n FROM audit_log ${w}`, ...p).n, entries: ctx.db.all(`SELECT * FROM audit_log ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, ...p, limit, +q.offset || 0).map(e => ({ ...e, before: J(e.before, null), after: J(e.after, null) })) }; });
  P('/audit/undo', ({ ctx, body }) => ctx.audit.undo(String(body.batch || '')));

  // Practice mode: simulated marketplaces in a separate workspace
  const prac = f => a => f(practice, a);
  for (const k of ['seed', 'sale', 'offer', 'message', 'outage', 'expire', 'reset', 'orderUpdate']) P(`/practice/${k}`, prac((m, { ctx, body }) => { return m[k](ctx, body); }), { practiceOnly: true });

  // Companion browser extension. A paired device can reach only these routes and photo files.
  // Pairing lives in the real workspace; which workspace a request works in is chosen per request.
  const D = { device: true }, E = () => app.real.ext;
  P('/ext/pair', ({ body }) => E().pair(body.code, body.name), { public: true }); P('/ext/code', () => E().pairCode()); g('/ext/devices', () => E().devices()); r.add('DELETE', '/ext/devices/:id', ({ params }) => E().removeDevice(params.id));
  g('/ext/state', ({ ctx }) => ({ version: app.version, ...ctx.ext.state(), orders: ctx.orders.query({ limit: 1 }).counts, unread: ctx.notify.counts() }), D);
  g('/ext/task/:id', ({ ctx, params }) => ctx.ext.task(params.id), D); P('/ext/task/:id/complete', ({ ctx, params, body }) => ctx.audit.as('browser extension', () => ctx.ext.complete(params.id, body)), D);
  P('/ext/task/:id/attempt', ({ ctx, params, body }) => ctx.handsfree.attempt(params.id, body), D); P('/ext/sales', ({ ctx, body }) => ctx.handsfree.sales(body), D); P('/ext/resume', ({ ctx, body }) => ctx.handsfree.resume(String(body.marketplace || 'none')) && { ok: true }, D); P('/ext/hold', ({ ctx, body }) => ctx.handsfree.hold(body.marketplace, body.kind === 'login' ? 'login' : 'captcha'), D);
  // Help requests always use the real workspace, even while someone is practising.
  g('/support', ({ user }) => app.real.support.list(user)); g('/support/details', ({ q }) => app.real.support.details(q)); P('/support', ({ body, user }) => app.real.support.create(body, user)); P('/support/photo', ({ body }) => ({ file: app.real.photos.store(body) }), raw); g('/support/photo/:name', ({ params, res }) => { const f = app.real.photos.file(params.name); res.writeHead(200, { 'Content-Type': MIME[params.name.split('.').pop()], 'Cache-Control': 'private, max-age=86400' }); return pipeline(fs.createReadStream(f), res).catch(() => {}); });
  P('/support/:id/close', ({ params, body }) => app.real.support.close(params.id, body.done !== false)); P('/support/:id/retry', ({ params }) => app.real.support.retry(params.id));
  P('/jobs/:id/by-hand', ({ ctx, params, body }) => ctx.handsfree.byHand(params.id, body.on !== false));
  g('/handsfree', ({ ctx }) => ctx.handsfree.status()); P('/handsfree/resume', ({ ctx, body }) => ctx.handsfree.resume(body.marketplace)); P('/handsfree/check-sales', ({ ctx }) => ctx.handsfree.checkSales()); P('/jobs/:id/handsfree', ({ ctx, params }) => ctx.handsfree.again(params.id));
  P('/ext/import', ({ ctx, body }) => ctx.ext.importRows(body), D); P('/ext/seen', ({ ctx, body }) => ctx.ext.seen(body), D);
  return r;
}
