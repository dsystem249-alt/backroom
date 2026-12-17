import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp } from '../../server/app.js';
/** A real server on a free port with its own temporary data folder and a cookie-keeping client. */
export async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-')), web = path.join(dir, 'web'); fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>Backroom</title>'); fs.writeFileSync(path.join(web, 'assets/a.js'), 'x'.repeat(5000));
  const app = await startApp({ dir: path.join(dir, 'data'), port: 0, background: false, webRoot: web }), base = `http://127.0.0.1:${app.listener.port}`; let jar = '';
  const call = async (method, p, body, headers = {}) => {
    const isRaw = Buffer.isBuffer(body); const r = await fetch(base + p, { method, redirect: 'manual', headers: { ...(method !== 'GET' ? { 'X-Backroom': '1' } : {}), ...(body && !isRaw ? { 'Content-Type': 'application/json' } : {}), Cookie: jar, ...headers }, body: body ? isRaw ? body : JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) jar = sc.split(';')[0]; const t = await r.text(); let json; try { json = JSON.parse(t); } catch { json = null; } return { status: r.status, body: json, text: t, headers: r.headers };
  };
  return { app, dir, base, call, setup: () => call('POST', '/api/auth/setup', { name: 'Sam', username: 'sam', password: 'correct horse' }), clear: () => { jar = ''; }, get jar() { return jar; }, async end() { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
