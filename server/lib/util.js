import crypto from 'node:crypto';

export class AppError extends Error {
  constructor(message, status = 400, extra = {}) { super(message); this.status = status; this.extra = extra; }
}
/** Marketplace errors. `kind` decides what the queue does: retry, pause for sign-in, or stop. */
export class MarketError extends Error {
  constructor(message, kind = 'retry', extra = {}) { super(message); this.kind = kind; Object.assign(this, extra); } // retry | auth | fatal | rate
}
export const nowIso = () => new Date().toISOString();
export const addMs = (ms, from = Date.now()) => new Date(new Date(from).getTime() + ms).toISOString();
export const DAY = 864e5, HOUR = 36e5, MIN = 6e4;
export const daysSince = (iso, now = Date.now()) => iso ? Math.floor((now - new Date(iso).getTime()) / DAY) : null;
export const token = (n = 32) => crypto.randomBytes(n).toString('base64url');
export const sha256 = v => crypto.createHash('sha256').update(v).digest('hex');
export const J = (s, d = {}) => { if (s == null || s === '') return d; if (typeof s !== 'string') return s; try { return JSON.parse(s); } catch { return d; } };
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const money = c => (c < 0 ? '-' : '') + '$' + (Math.abs(c || 0) / 100).toFixed(2);
/** "$1,234.50" -> 123450. Returns null for blank or unreadable input, never a guess. */
export function toCents(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  let s = String(v).trim(); const neg = /^\(.*\)$/.test(s) || /^-/.test(s.replace(/[^\d.,()-]/g, ''));
  s = s.replace(/[^\d.,]/g, '');
  if (/,\d{1,2}$/.test(s) && !s.includes('.')) s = s.replace(',', '.');
  s = s.replace(/,/g, '');
  if (!s || Number.isNaN(Number(s))) return null;
  return Math.round(Number(s) * 100) * (neg ? -1 : 1);
}
/** Local calendar day (this PC's time zone) as YYYY-MM-DD. */
export function localDay(d = new Date()) { d = new Date(d); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
export function parseDate(v) {
  if (!v) return null; const s = String(v).trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/); if (m) return new Date(+m[1], m[2] - 1, +m[3], 12).toISOString();
  const d = new Date(s); return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
export function cents(v, name, { nullable = true, min = 0 } = {}) {
  if (v === null || v === undefined || v === '') { if (nullable) return null; throw new AppError(`${name} is required`); }
  const n = Number(v); if (!Number.isInteger(n) || Math.abs(n) > 1e11) throw new AppError(`${name} must be a valid amount`);
  if (n < min) throw new AppError(`${name} can't be less than ${money(min)}`); return n;
}
export const pick = (o, keys) => Object.fromEntries(keys.filter(k => o[k] !== undefined).map(k => [k, o[k]]));
export const normText = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
/** Word-overlap similarity 0..1 used for duplicate detection and listing matching. */
export function similarity(a, b) {
  const A = new Set(normText(a).split(' ').filter(Boolean)), B = new Set(normText(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return (2 * n) / (A.size + B.size);
}
