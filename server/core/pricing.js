import { MARKETS } from './markets.js';

/** Fee math for one marketplace, in cents. */
export function fees(rule, price, shipping = 0, { local = false } = {}) {
  rule ||= {}; if (local && rule.localFree) return { marketplace: 0, processing: 0, total: 0 };
  const base = price + (rule.onShipping ? shipping : 0); let m;
  if (rule.below && price < rule.below) m = rule.belowFixed || 0; else m = Math.round(base * (rule.percent || 0) / 100) + (rule.fixed || 0);
  if (rule.min) m = Math.max(m, rule.min); if (price <= 0) m = 0;
  const p = price <= 0 ? 0 : Math.round((price + shipping) * (rule.processingPercent || 0) / 100) + (rule.processingFixed || 0);
  return { marketplace: m, processing: p, total: m + p };
}
/** Lowest whole-cent price whose proceeds after fees are at least `net`. */
export function priceForNet(rule, net) {
  if (net <= 0) return 0; let lo = net, hi = net * 3 + 2000;
  // Fees can step down at a threshold (Poshmark under $15), so confirm the answer by walking from the low side.
  const ok = p => p - fees(rule, p).total >= net;
  while (!ok(hi)) { hi *= 2; if (hi > 1e10) return hi; }
  if (rule.below) { const b = net + (rule.belowFixed || 0); if (b < rule.below && ok(b)) return b; lo = Math.max(lo, rule.below); if (ok(lo)) return lo; }
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ok(mid)) hi = mid; else lo = mid + 1; } return lo;
}
export class Pricing {
  constructor(ctx) { this.s = ctx.settings; }
  rule(m) { return this.s.get('fees')[m] || {}; }
  round(p, m, ending) {
    if (MARKETS[m]?.wholeDollars || ending === '00') return Math.ceil(p / 100) * 100;
    if (ending === '99' || ending === '95') { const e = +ending; const d = Math.floor(p / 100) * 100 + e; return d >= p ? d : d + 100; }
    return Math.round(p);
  }
  /** The price an item should have on a marketplace: base price, then that marketplace's adjustment, then rounding. */
  suggest(m, base) {
    if (base == null) return null; const r = this.s.get('pricing')[m] || {}; let p = base;
    if (r.mode === 'percent') p = base * (1 + r.value / 100); else if (r.mode === 'fixed') p = base + r.value; else if (r.mode === 'net') p = priceForNet(this.rule(m), base);
    return Math.max(this.round(p, m, r.ending), MARKETS[m]?.minPrice || 0, 0);
  }
  minProfit(item) { return item.min_profit ?? this.s.get('profit').minProfit ?? 0; }
  /** Lowest price allowed by the item's minimum price and minimum profit, whichever is higher. */
  floor(m, item) {
    const margin = this.s.get('profit').minMarginPercent || 0, need = this.minProfit(item); const ship = this.s.get('shipping').payer === 'seller' ? this.s.get('shipping').cost || 0 : 0;
    const guard = need > 0 || margin > 0; let f = item.min_price || 0;
    if (guard) { const byProfit = priceForNet(this.rule(m), (item.purchase_cost || 0) + ship + need); f = Math.max(f, byProfit); }
    if (margin > 0) { let p = Math.max(f, 100); for (let i = 0; i < 400 && p - fees(this.rule(m), p).total - (item.purchase_cost || 0) - ship < p * margin / 100; i++) p = Math.ceil(p * 1.02) + 1; f = Math.max(f, p); }
    return f;
  }
  profit(m, item, price, shipping = {}) { const f = fees(this.rule(m), price); const ship = this.s.get('shipping').payer === 'seller' ? this.s.get('shipping').cost || 0 : 0; return { price, fees: f.total, cost: item.purchase_cost || 0, shipping: ship, profit: price - f.total - (item.purchase_cost || 0) - ship }; }
}
