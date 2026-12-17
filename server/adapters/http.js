import { MarketError, sha256, similarity } from '../lib/util.js';
import crypto from 'node:crypto';

/**
 * Shared plumbing for the official-API adapters (eBay, Etsy, Depop).
 * NOTE: these adapters were written from the marketplaces' published documentation and tested against local
 * mock servers only. None of them has been run against a live seller account.
 *
 * Every failure becomes a MarketError whose `kind` tells the queue what to do:
 *   auth = pause until the seller signs in again, rate = wait `retryAfterMs`, retry = try again later, fatal = needs a person.
 * `uncertain: true` means the request may have reached the marketplace, so callers must look before repeating it.
 */
export async function request(market, url, { method = 'GET', headers = {}, json, form, body, query, timeout = 30000, describe } = {}) {
  const u = new URL(url); for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  const h = { Accept: 'application/json', ...headers }; let payload = body;
  if (json !== undefined) { payload = JSON.stringify(json); h['Content-Type'] ||= 'application/json'; }
  if (form !== undefined) { payload = new URLSearchParams(Object.entries(form).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString(); h['Content-Type'] ||= 'application/x-www-form-urlencoded'; }
  let r, text;
  try { r = await fetch(u, { method, headers: h, body: payload, signal: AbortSignal.timeout(timeout), redirect: 'manual' /* keys must never follow a redirect to another site */ }); text = await r.text(); }
  catch (e) { throw new MarketError(e.name === 'TimeoutError' ? `${market} took too long to answer.` : `Couldn’t reach ${market}. Check your internet connection.`, 'retry', { uncertain: method !== 'GET', cause: e }); }
  let data = null; if (text) { try { data = JSON.parse(text); } catch { data = null; } }
  if (!r.ok) throw httpError(market, r, data, text, describe, method);
  return { status: r.status, headers: r.headers, data, text };
}
function httpError(market, r, data, text, describe, method) {
  const detail = String(describe?.(data) || pickMessage(data) || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400); const extra = { httpStatus: r.status, data, detail };
  if (r.status === 401) return new MarketError(`${market} needs you to sign in again.`, 'auth', extra);
  if (r.status === 429) return new MarketError(`${market} asked Backroom to slow down.`, 'rate', { ...extra, retryAfterMs: retryAfter(r.headers) });
  if (r.status >= 500 || r.status === 408) return new MarketError(`${market} is having trouble right now (error ${r.status}).`, 'retry', { ...extra, uncertain: method !== 'GET' });
  if (r.status === 403) return new MarketError(`${market} didn’t allow this${detail ? `: ${detail}` : '. Your key may not have permission for it.'}`, 'fatal', extra);
  if (r.status === 404) return new MarketError(detail ? `${market}: ${detail}` : `${market} couldn’t find that.`, 'fatal', extra);
  return new MarketError(detail ? `${market}: ${detail}` : `${market} refused the request (error ${r.status}).`, 'fatal', extra);
}
function pickMessage(d) {
  if (!d) return ''; if (Array.isArray(d.errors)) return d.errors.map(e => typeof e === 'string' ? e : e.longMessage || e.message || e.detail).filter(Boolean).join(' ');
  if (typeof d.error_description === 'string') return d.error_description; if (typeof d.error === 'string') return d.error; return d.error?.message || d.message || d.detail || '';
}
function retryAfter(h) { const v = h.get('retry-after'); const n = Number(v); if (v && Number.isFinite(n)) return Math.min(Math.max(n, 1) * 1000, 864e5); const t = v && Date.parse(v); return t ? Math.max(1000, t - Date.now()) : 60000; }

// --- OAuth tokens -----------------------------------------------------------------------------------------------
const tokens = new WeakMap(); // ctx -> Map(marketplace -> {creds, pending})
/**
 * Returns a valid access token, refreshing at most once at a time per marketplace. Refresh tokens can be single-use,
 * so the newest credentials are shared by every adapter object in the process rather than trusted per object.
 */
export async function accessToken(adapter, refresh, { force = false } = {}) {
  let m = tokens.get(adapter.ctx); if (!m) tokens.set(adapter.ctx, m = new Map()); let slot = m.get(adapter.marketplace); if (!slot) m.set(adapter.marketplace, slot = {});
  const newest = () => { if (slot.creds && slot.creds.clientId === adapter.creds.clientId && (slot.creds.issued_at || '') > (adapter.creds.issued_at || '')) adapter.creds = slot.creds; return adapter.creds; };
  const bad = newest().access_token; if (slot.pending) await slot.pending.catch(() => {}); const c = newest();
  if (!c.access_token && !c.refresh_token) throw new MarketError(`Connect ${adapter.name} in Settings first.`, 'auth');
  const fresh = c.access_token && (!c.expires_at || Date.parse(c.expires_at) - Date.now() > 120000);
  if (fresh && !(force && c.access_token === bad)) return c.access_token;
  if (!c.refresh_token) throw new MarketError(`${adapter.name} needs you to sign in again.`, 'auth');
  slot.pending = (async () => {
    let t; try { t = await refresh(c); } catch (e) { if (e.httpStatus === 400 || e.httpStatus === 401) throw new MarketError(`${adapter.name} needs you to sign in again.`, 'auth', { detail: e.detail }); throw e; }
    const n = { ...c, ...t }; slot.creds = adapter.creds = n; await adapter.conn.saveCreds(n); return n;
  })();
  try { return (await slot.pending).access_token; } finally { slot.pending = null; }
}
export function tokenFields(d, market) {
  if (!d?.access_token) throw new MarketError(`${market} didn’t return a sign-in token.`, 'auth'); const now = Date.now();
  return { access_token: d.access_token, ...(d.refresh_token ? { refresh_token: d.refresh_token } : {}), expires_at: new Date(now + (Number(d.expires_in) || 3600) * 1000).toISOString(), ...(d.refresh_token_expires_in ? { refresh_expires_at: new Date(now + d.refresh_token_expires_in * 1000).toISOString() } : {}), issued_at: new Date(now).toISOString() };
}
/** PKCE verifier derived from the app secret and the one-time state, so nothing extra has to be stored between steps. */
export const pkceVerifier = (secret, state) => crypto.createHmac('sha256', String(secret)).update(`backroom-pkce:${state}`).digest('base64url');
export const pkceChallenge = v => crypto.createHash('sha256').update(v).digest('base64url');
/** Accepts the whole address the seller copied after signing in, or just the code. */
export function readCallback(pasted, state, market) {
  const s = String(pasted || '').trim(); let code = s;
  if (/^https?:|[?&]code=|[?&]error=/i.test(s)) {
    const q = new URLSearchParams(s.includes('?') ? s.slice(s.indexOf('?') + 1).split('#')[0] : s);
    if (q.get('error')) throw new MarketError(`${market} didn’t finish the sign-in: ${q.get('error_description') || q.get('error')}.`, 'fatal');
    code = q.get('code'); if (!code) throw new MarketError('That address doesn’t contain a sign-in code. Copy the whole address from the page you landed on.', 'fatal');
    if (state && q.get('state') !== state) throw new MarketError('That address is from a different sign-in attempt. Start the connection again.', 'fatal');
  }
  if (!code) throw new MarketError('Paste the address of the page you landed on.', 'fatal'); return code;
}
export const c2d = c => (Math.round(c) / 100).toFixed(2);
export const d2c = v => v == null || v === '' ? null : Math.round(Number(typeof v === 'object' ? v.value : v) * 100);
export const originOf = u => u.replace(/\/$/, '');
export async function mapLimit(list, n, fn) { const out = new Array(list.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); } })); return out; }
export { sha256, similarity };
