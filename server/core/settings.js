import { J, nowIso } from '../lib/util.js';
import { MARKETS, MARKET_IDS } from './markets.js';

export const DEFAULTS = {
  appearance: { theme: 'system', textSize: 'default', transparency: true },
  locale: { currency: 'USD', dateFormat: 'medium', hour12: true },
  business: { name: '', address: '', packingNote: 'Thank you for your order!' },
  inventory: { skuPrefix: '', staleDays: 60, askCost: true },
  listing: { defaultMarkets: [], descriptionFooter: '', handlingDays: null },
  shipping: { weightOz: null, payer: 'buyer', service: '', cost: 0 },
  profit: { minProfit: 0, minMarginPercent: 0, approveDropPercent: 25 },
  pricing: Object.fromEntries(MARKET_IDS.map(m => [m, { mode: 'same', value: 0, ending: '' }])),
  fees: Object.fromEntries(Object.entries(MARKETS).map(([k, v]) => [k, v.fee])),
  goals: { monthlyProfit: null, monthlySales: null },
  notifications: { inApp: true, desktop: false, email: { on: false, host: '', port: 465, user: '', to: '' }, push: { on: false, server: 'https://ntfy.sh', topic: '' }, quiet: { on: false, from: '22:00', to: '07:00' }, categories: {}, summary: { daily: true, weekly: true } },
  automation: { paused: false, quiet: { on: true, from: '23:00', to: '07:00' } },
  backup: { keep: 14, folder: '' },
  dashboard: null,
  mileageRate: 70,
  network: { lan: false },
  features: { messages: true, offers: true, expenses: true, etsy: true },
  handsfree: { markets: Object.fromEntries(MARKET_IDS.map(m => [m, false])), speed: 'normal', salesEvery: 15 },
  support: { to: '' },
  server: { heartbeatUrl: '', screenUrl: '' },
  onboarding: { done: false, step: 0 }
};
const isObj = o => o && typeof o === 'object' && !Array.isArray(o);
const merge = (a, b) => isObj(a) && isObj(b) ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map(k => [k, k in b ? merge(a[k], b[k]) : a[k]])) : b === undefined ? a : b;

export class Settings {
  constructor(ctx) { this.db = ctx.db; }
  get(key) { const r = this.db.get('SELECT value FROM settings WHERE key=?', key); return r ? merge(DEFAULTS[key], J(r.value, null)) : structuredClone(DEFAULTS[key]); }
  all() { return Object.fromEntries(Object.keys(DEFAULTS).map(k => [k, this.get(k)])); }
  set(key, value) {
    if (!Object.hasOwn(DEFAULTS, key)) throw new Error(`Unknown setting ${key}`);
    const v = isObj(DEFAULTS[key]) ? merge(this.get(key), value) : value;
    this.db.run('INSERT INTO settings VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', key, JSON.stringify(v), nowIso()); return v;
  }
  raw(key, d = null) { const r = this.db.get('SELECT value FROM settings WHERE key=?', '_' + key); return r ? J(r.value, d) : d; }
  setRaw(key, v) { this.db.run('INSERT INTO settings VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at', '_' + key, JSON.stringify(v), nowIso()); }
}
/** True when a HH:MM quiet window (which may cross midnight) contains the given time. */
export function inQuiet(q, d = new Date()) {
  if (!q?.on) return false; const m = s => { const [h, x] = s.split(':').map(Number); return h * 60 + x; }, n = d.getHours() * 60 + d.getMinutes(), a = m(q.from), b = m(q.to);
  return a === b ? false : a < b ? n >= a && n < b : n >= a || n < b;
}
