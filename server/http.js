import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { AppError, MarketError } from './lib/util.js';

const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', ico: 'image/x-icon', json: 'application/json', webmanifest: 'application/manifest+json', woff2: 'font/woff2', txt: 'text/plain; charset=utf-8' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; connect-src 'self'; font-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
export const isLocal = ip => /^(::1|127\.\d+\.\d+\.\d+|::ffff:127\.\d+\.\d+\.\d+)$/.test(ip || '');
export const lanAddresses = () => Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address).sort((a, b) => +b.startsWith('192.168.') - +a.startsWith('192.168.'));
const PRIVATE = /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)\d+(\.\d+)*$/;

/** Reject requests addressed to a name that isn't this PC. That is what stops a web page from reaching Backroom through DNS tricks. */
export function hostAllowed(host) {
  const h = String(host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, ''); const me = os.hostname().toLowerCase();
  return h === 'localhost' || h === '::1' || h === me || h === me + '.local' || PRIVATE.test(h) || lanAddresses().includes(h) || /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(h) || (process.env.BACKROOM_HOSTS || '').toLowerCase().split(',').filter(Boolean).includes(h);
}

/** What a seller login can't do. Checked here for every request, so hiding a button is never the only protection. */
const ADMIN_PATHS = [[/^(POST|PUT|DELETE|PATCH)$/, /^\/(connections|backups|automations|import|practice|auth\/users|settings\/|ext\/(code|devices)|expenses\/categories)/], [/^GET$/, /^\/(backups|ext\/devices|auth\/users|import|export|audit)/]];
const SELLER_OK = [[/^POST$/, /^\/connections\/\w+\/sync$/]];
export const adminOnly = (method, p) => ADMIN_PATHS.some(([m, r]) => m.test(method) && r.test(p)) && !SELLER_OK.some(([m, r]) => m.test(method) && r.test(p));
export class Router {
  constructor() { this.list = []; }
  add(method, pattern, fn, opts = {}) {
    const names = []; const re = new RegExp('^' + pattern.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, n) => { names.push(n); return n === 'id' ? '(\\d+)' : '([^/]+)'; }) + '$');
    this.list.push({ method, re, names, fn, opts }); return this;
  }
  match(method, p) {
    let other = false; for (const r of this.list) { const m = p.match(r.re); if (!m) continue; if (r.method !== method) { other = true; continue; } let params; try { params = Object.fromEntries(r.names.map((n, i) => [n, n === 'id' ? +m[i + 1] : decodeURIComponent(m[i + 1])])); } catch { throw new AppError('That address isn’t valid.'); } return { ...r, params }; }
    throw new AppError(other ? 'That action isn’t allowed here.' : 'Not found', other ? 405 : 404);
  }
}

/** "This computer" means a direct connection made to a loopback address. A tunnel or proxy on this PC also connects from 127.0.0.1, but it passes on the name or address the visitor used. */
const direct = req => isLocal(req.socket.remoteAddress) && /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i.test(req.headers.host || '') && !['x-forwarded-for', 'x-forwarded-host', 'forwarded', 'x-real-ip'].some(h => req.headers[h]);
/** Page sizes from the address bar: plain whole numbers within reason, or ignored. */
const paging = q => { for (const [k, max] of [['limit', 5000], ['offset', 1e9]]) if (k in q) { const n = Math.trunc(Number(q[k])); if (q[k] === '' || !Number.isFinite(n) || n < 0) delete q[k]; else q[k] = String(Math.min(n, max)); } return q; };

export function readBody(req, limit) {
  return new Promise((res, rej) => {
    const big = () => { const e = new AppError(limit < 1048576 ? 'That’s too large.' : `That’s too large. The limit is ${Math.round(limit / 1048576)} MB.`, 413); req.removeAllListeners('data'); req.resume(); rej(e); };
    if (+req.headers['content-length'] > limit) return big(); const parts = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) big(); else parts.push(c); }); req.on('end', () => res(Buffer.concat(parts))); req.on('error', rej); req.on('aborted', () => rej(new AppError('The upload was interrupted.', 400)));
  });
}
export function send(req, res, status, body, headers = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body ?? ''); const h = { ...headers };
  if (buf.length > 1400 && /gzip/.test(req.headers['accept-encoding'] || '') && /json|text|javascript|svg/.test(h['Content-Type'] || '')) { buf = zlib.gzipSync(buf, { level: 5 }); h['Content-Encoding'] = 'gzip'; h.Vary = 'Accept-Encoding'; }
  res.writeHead(status, { ...h, 'Content-Length': buf.length }); res.end(req.method === 'HEAD' ? undefined : buf);
}
export const sendJson = (req, res, status, obj) => send(req, res, status, JSON.stringify(obj ?? null), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
export const cookie = (req, name) => (req.headers.cookie || '').split(/;\s*/).map(c => c.split('=')).find(c => c[0] === name)?.[1];

function serveStatic(req, res, root, p) {
  if (!['GET', 'HEAD'].includes(req.method)) throw new AppError('Not found', 404);
  try { p = decodeURIComponent(p); } catch { throw new AppError('Not found', 404); }
  let f = path.resolve(root, '.' + path.posix.normalize('/' + p.replaceAll('\\', '/'))); if (f !== root && !f.startsWith(root + path.sep)) throw new AppError('Not found', 404);
  if (p.includes('\0')) throw new AppError('Not found', 404);
  let st = fs.statSync(f, { throwIfNoEntry: false });
  if (!st?.isFile()) { if (path.extname(p) && p !== '/') throw new AppError('Not found', 404); f = path.join(root, 'index.html'); st = fs.statSync(f, { throwIfNoEntry: false }); if (!st) throw new AppError('The app screens are missing. Run "npm run build", or download Backroom again.', 500); }
  const ext = path.extname(f).slice(1), hashed = /[\\/]assets[\\/]/.test(f), etag = `"${st.size}-${Math.round(st.mtimeMs)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
  send(req, res, 200, fs.readFileSync(f), { 'Content-Type': TYPES[ext] || 'application/octet-stream', 'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache', ETag: etag });
}

/** Builds the request handler: security checks first, then the API router, then the app's own files. */
export function makeHandler({ router, app, webRoot, log }) {
  return async (req, res) => {
    const ip = req.socket.remoteAddress; let p = '/';
    try {
      res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Content-Security-Policy', CSP); res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      if (!hostAllowed(req.headers.host)) throw new AppError('Open Backroom by its own address on this computer or your home network.', 421);
      let url; try { url = new URL(req.url, 'http://x'); } catch { throw new AppError('That address isn’t valid.'); } p = url.pathname;
      if (!p.startsWith('/api/')) return serveStatic(req, res, webRoot, p);
      p = p.slice(4); const origin = req.headers.origin, ext = /^chrome-extension:\/\/[a-p]{32}$/.test(origin || '') && (p.startsWith('/ext/') || p.startsWith('/files/'));
      if (ext) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin'); }
      if (req.method === 'OPTIONS') { if (!ext) throw new AppError('Not allowed', 403); res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Backroom, X-Space', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' }); return res.end(); }
      const write = !['GET', 'HEAD'].includes(req.method);
      if (origin && !ext) { let h; try { h = new URL(origin).host; } catch { h = null; } if (h !== req.headers.host) throw new AppError('That request came from another website, so it was refused.', 403); }
      if (write && req.headers['x-backroom'] !== '1') throw new AppError('That request didn’t come from Backroom, so it was refused.', 403);
      const r = router.match(req.method === 'HEAD' ? 'GET' : req.method, p), o = r.opts;
      const bearer = (req.headers.authorization || '').match(/^Bearer (\S+)$/)?.[1], sid = ext ? null : cookie(req, 'backroom'); /* an extension must use its own pairing, never the seller's session */ const user = app.auth.user(sid), device = !user && o.device ? app.real.ext.auth(bearer) : null;
      if (!o.public && !(user && !o.deviceOnly) && !(o.device && device)) throw new AppError('Sign in to continue.', 401, { code: 'signin' });
      if (user?.role === 'seller' && adminOnly(req.method === 'HEAD' ? 'GET' : req.method, p)) throw new AppError('Only an admin can change that.', 403, { code: 'admin' });
      const space = req.headers['x-space'] || url.searchParams.get('space'), practice = space === 'practice' && !o.public; if (o.practiceOnly && !practice) throw new AppError('That only works in practice mode.', 403);
      const ctx = practice ? app.practice() : app.real; if (ctx.paused && !o.public) throw new AppError('Backroom is restoring a backup. Try again in a moment.', 503);
      const q = paging(Object.fromEntries(url.searchParams)); delete q.space; let body = {};
      if (write && o.raw !== 'stream') {
        const buf = await readBody(req, o.limit || (o.public ? 65536 : (o.raw ? 40 : 60) * 1048576));
        if (o.raw) body = buf; else if (buf.length) { if (!/json/.test(req.headers['content-type'] || '')) throw new AppError('Send JSON.', 415); try { body = JSON.parse(buf); } catch { throw new AppError('That request was garbled. Try again.'); } if (!body || typeof body !== 'object') throw new AppError('That request was garbled. Try again.'); }
      }
      const out = await r.fn({ ctx, body, q, params: r.params, user, device, ip, local: direct(req), req, res, sid, app });
      if (!res.headersSent && !res.writableEnded) sendJson(req, res, 200, out === undefined ? { ok: true } : out);
    } catch (e) {
      const known = e instanceof AppError, market = e instanceof MarketError; if (!known && !market) log(`${req.method} ${p}`, e);
      if (res.headersSent) { res.destroy(); return; }
      const status = known ? e.status : market ? 502 : 500; if (status === 413) res.setHeader('Connection', 'close');
      sendJson(req, res, status, { error: known || market ? e.message : 'Something went wrong inside Backroom. The details were saved to backroom.log.', code: e.extra?.code || (market ? e.kind : undefined), ...(known ? e.extra : {}) });
    }
  };
}
/** Server-sent events keep every open tab and phone up to date. */
export function sse(ctx, req, res, allowed = () => true) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' }); res.write('retry: 3000\n\nevent: hello\ndata: {}\n\n');
  // Signing out, or being removed, also ends pages that are already open.
  const ok = () => { let y = true; try { y = allowed(); } catch { /* the database is being swapped by a restore */ } if (!y) { end(); res.end(); } return y; };
  const off = ctx.on((topic, data) => { if (ok()) res.write(`data: ${JSON.stringify({ topic, data: data ?? null })}\n\n`); }), beat = setInterval(() => { if (ok()) res.write(': \n\n'); }, 25000);
  const end = () => { off(); clearInterval(beat); }; req.on('close', end); res.on('close', end); return new Promise(r => res.on('close', r));
}
/** Two listeners: this PC always, and the home network only while the owner has it switched on. */
export class Listener {
  constructor(handler, port) { this.handler = handler; this.port = port; this.local = null; this.lan = null; }
  make() { const s = http.createServer({ requestTimeout: 600000, headersTimeout: 20000 }, this.handler); s.keepAliveTimeout = 5000; s.maxConnections = 300; return s; }
  listen(s, host) { return new Promise((res, rej) => { s.once('error', rej); s.listen({ port: this.port, host, exclusive: true }, () => { s.off('error', rej); this.port = s.address().port; res(s); }); }); }
  async start() { this.local = await this.listen(this.make(), process.env.BACKROOM_HOST || '127.0.0.1'); }
  async setLan(on) {
    if (on && !this.lan?.length) { const L = []; for (const a of lanAddresses()) try { L.push(await this.listen(this.make(), a)); } catch { /* adapter went away */ } if (!L.length) throw new AppError('This PC doesn’t seem to be on a network right now.'); this.lan = L; }
    if (!on && this.lan) { for (const s of this.lan) { s.close(); s.closeAllConnections(); } this.lan = null; }
  }
  /** After the PC changes networks its address changes; bind to the new one. */
  async refreshLan() { const have = (this.lan || []).map(s => s.address()?.address).sort().join(), want = lanAddresses().sort().join(); if (have !== want) { await this.setLan(false); await this.setLan(true); } }
  get lanUrl() { return this.lan?.length ? `http://${this.lan[0].address()?.address}:${this.port}` : null; }
  async close() { await this.setLan(false); if (this.local) await new Promise(r => { this.local.close(r); this.local.closeAllConnections(); }); }
}
