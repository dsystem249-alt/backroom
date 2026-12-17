import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { hostAllowed } from '../server/http.js';
import { boot } from './helpers/boot.js';
/** node:http lets a test send exact Host headers and unnormalized paths, which fetch does not. */
const rawGet = (port, p, headers = {}) => new Promise((res, rej) => http.get({ host: '127.0.0.1', port, path: p, headers }, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => res({ status: r.statusCode, body: b })); }).on('error', rej));

test('requests aimed at another host name are refused', async () => {
  for (const h of ['localhost:4780', '127.0.0.1', '192.168.1.20:4780', '[::1]:4780', '10.0.0.4']) assert.ok(hostAllowed(h), h);
  for (const h of ['evil.com', '127.0.0.1.evil.com', '10.evil.com', 'localhost.evil.com', '8.8.8.8', '']) assert.ok(!hostAllowed(h), h);
  const s = await boot(); try { assert.equal((await rawGet(s.app.listener.port, '/api/status', { Host: 'evil.com' })).status, 421); } finally { await s.end(); }
});
test('other websites cannot make changes', async () => {
  const s = await boot(); try {
    await s.setup(); assert.equal((await s.call('POST', '/api/items', { title: 'x' }, { Origin: 'https://evil.com' })).status, 403); assert.equal((await s.call('POST', '/api/items', { title: 'x' }, { 'X-Backroom': '' })).status, 403);
    assert.equal((await s.call('GET', '/api/items', null, { Origin: 'null' })).status, 403); assert.equal((await s.call('POST', '/api/items', { title: 'x' }, { Origin: s.base })).status, 200);
    const id = 'a'.repeat(32), r = await s.call('GET', '/api/items', null, { Origin: `chrome-extension://${id}` }); assert.equal(r.status, 403); assert.equal(r.headers.get('access-control-allow-origin'), null);
  } finally { await s.end(); }
});
test('everything but status and sign-in needs a session', async () => {
  const s = await boot(); try {
    await s.setup(); s.clear(); for (const p of ['/api/items', '/api/settings', '/api/audit', '/api/events', '/api/export/inventory.csv', '/api/backups/export', '/api/ext/state', '/api/files/' + 'a'.repeat(40) + '.png']) assert.equal((await s.call('GET', p)).status, 401, p);
    assert.equal((await s.call('GET', '/api/status')).body.lanUrl, undefined);
    assert.equal((await s.call('POST', '/api/auth/login', { username: 'SAM', password: 'correct horse' })).status, 200); assert.equal((await s.call('GET', '/api/items')).status, 200);
    await s.call('POST', '/api/auth/logout', {}); assert.equal((await s.call('GET', '/api/items')).status, 401);
  } finally { await s.end(); }
});
test('repeated wrong passwords are locked out, even with the right one', async () => {
  const s = await boot(); try { await s.setup(); s.clear(); for (let i = 0; i < 5; i++) assert.equal((await s.call('POST', '/api/auth/login', { username: 'sam', password: 'nope' + i })).status, 401); assert.equal((await s.call('POST', '/api/auth/login', { username: 'sam', password: 'correct horse' })).status, 429); } finally { await s.end(); }
});
test('changing a password signs out other devices; secrets are stored hashed or encrypted', async () => {
  const s = await boot(); try {
    await s.setup(); const old = s.jar; await s.call('POST', '/api/auth/login', { username: 'sam', password: 'correct horse' }); assert.equal((await s.call('POST', '/api/auth/password', { current: 'wrong', password: 'new password 1' })).status, 403);
    assert.equal((await s.call('POST', '/api/auth/password', { current: 'correct horse', password: 'new password 1' })).status, 200); assert.equal((await s.call('GET', '/api/items')).status, 200); assert.equal((await s.call('GET', '/api/items', null, { Cookie: old })).status, 401);
    await s.call('POST', '/api/settings/email-password', { password: 'mail-secret-123' }); const set = await s.call('GET', '/api/settings'); assert.equal(set.body.emailPasswordSaved, true); assert.ok(!set.text.includes('mail-secret'));
    s.app.real.db.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)'); const bytes = fs.readFileSync(s.app.real.db.file).toString('latin1'); for (const x of ['mail-secret-123', 'new password 1', s.jar.split('=')[1]]) assert.ok(!bytes.includes(x));
  } finally { await s.end(); }
});
test('file paths cannot escape their folders', async () => {
  const s = await boot(); try {
    await s.setup(); const port = s.app.listener.port, h = { Cookie: s.jar };
    for (const p of ['/../data/real/secret.key', '/%2e%2e/data/real/secret.key', '/..%5cdata%5creal%5csecret.key', '/assets/..%2f..%2fdata/real/secret.key', '/api/files/..%2f..%2fsecret.key', '/api/files/secret.key', '/%00', '/%zz']) { const r = await rawGet(port, p, h); assert.ok(r.status >= 400, `${p} ${r.status}`); assert.ok(!/^[0-9a-f]{64}$/.test(r.body.trim())); }
  } finally { await s.end(); }
});
test('bad bodies are refused without crashing', async () => {
  const s = await boot(); try {
    await s.setup(); const h = { 'Content-Type': 'application/json' }; assert.equal((await s.call('POST', '/api/items', Buffer.from('{oops'), h)).status, 400); assert.equal((await s.call('POST', '/api/items', Buffer.from('null'), h)).status, 400); assert.equal((await s.call('POST', '/api/items', Buffer.from('a=1'), { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await s.call('POST', '/api/photos', Buffer.from('<script>not a photo</script>'))).status, 400); assert.equal((await s.call('POST', '/api/photos', Buffer.alloc(41 * 1048576)).catch(() => ({ status: 413 }))).status, 413); assert.equal((await s.call('GET', '/api/status')).status, 200);
  } finally { await s.end(); }
});
test('a paired extension reaches only its own routes, and can be disconnected', async () => {
  const s = await boot(); try {
    await s.setup(); const { code } = (await s.call('POST', '/api/ext/code', {})).body; assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/); const origin = { Origin: 'chrome-extension://' + 'b'.repeat(32), Cookie: '' };
    const pre = await fetch(s.base + '/api/ext/pair', { method: 'OPTIONS', headers: origin }); assert.equal(pre.status, 204); assert.equal(pre.headers.get('access-control-allow-origin'), origin.Origin);
    assert.equal((await s.call('POST', '/api/ext/pair', { code: 'WRONG222' }, origin)).status, 403); const r = await s.call('POST', '/api/ext/pair', { code, name: 'Chrome' }, origin); assert.equal(r.status, 200, r.text);
    assert.equal((await s.call('POST', '/api/ext/pair', { code }, origin)).status, 403); const d = { Cookie: '', Authorization: `Bearer ${r.body.token}` };
    for (const p of ['/api/items', '/api/settings', '/api/ext/devices']) assert.equal((await s.call('GET', p, null, d)).status, 401, p);
    assert.equal((await s.call('POST', '/api/ext/code', {}, d)).status, 401); const st = await s.call('GET', '/api/ext/state', null, d); assert.equal(st.status, 200, st.text);
    const dev = (await s.call('GET', '/api/ext/devices')).body[0]; await s.call('DELETE', `/api/ext/devices/${dev.id}`); assert.equal((await s.call('GET', '/api/ext/state', null, d)).status, 401);
  } finally { await s.end(); }
});
test('security headers are present', async () => { const s = await boot(); try { const r = await s.call('GET', '/'); assert.match(r.headers.get('content-security-policy'), /script-src 'self'/); assert.equal(r.headers.get('x-frame-options'), 'DENY'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff'); } finally { await s.end(); } });
