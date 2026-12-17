import { J, MarketError } from '../lib/util.js';
import { MARKETS } from '../core/markets.js';
import { request, accessToken, tokenFields, readCallback, pkceVerifier, pkceChallenge, c2d, d2c, originOf } from './http.js';

// Written from Depop's partner API docs and tested against a local mock. Not yet run against a live Depop shop.
// Access is by invitation. Depop fetches photos from public web addresses, which a home PC doesn't have, so the first publish is finished by hand.
const NAME = 'Depop', SCOPES = 'products_read products_write orders_read orders_write offers_read offers_write shop_read';
const CONDITION = { brand_new: 'New with tags', used_like_new: 'Like new', used_excellent: 'Like new', used_good: 'Good', used_fair: 'Fair' };
const state = s => /^STATUS_(MARKED_AS_SOLD|PURCHASED)/.test(s || '') ? 'sold' : s === 'STATUS_ONSALE' ? 'active' : /DELETED|BANNED/.test(s || '') ? 'ended' : 'unknown';

export default class DepopAdapter {
  static capabilities = { publish: 'assisted', update: 'assisted', price: 'api', quantity: 'api', end: 'api', verify: 'api', orders: 'api', payment: 'api', shipping: 'api', offers: 'manual', offer_respond: 'manual', likers: 'manual', messages: 'manual', message_send: 'manual', returns: 'manual', payouts: 'manual', fees: 'api', import: 'api', share: 'none' };
  /** Either an API key, or a client id and secret. Depop says which when it approves access. */
  static keyFields = [{ name: 'apiKey', label: 'API key', secret: true, optional: true }, { name: 'clientId', label: 'Client ID', optional: true }, { name: 'clientSecret', label: 'Client secret', secret: true, optional: true }];
  static redirect = 'https://localhost/backroom/depop';
  static host(cfg) { return cfg?.baseUrl ? originOf(cfg.baseUrl) : cfg?.sandbox ? 'https://partnerapi-staging.depop.com' : 'https://partnerapi.depop.com'; }
  static authUrl(cfg, st, redirect) { if (!cfg.clientId || !cfg.clientSecret) throw new MarketError('Add the Depop client ID and secret first.', 'fatal'); return `${cfg.baseUrl ? originOf(cfg.baseUrl) : 'https://www.depop.com'}/settings/oauth/apps/?` + new URLSearchParams({ response_type: 'code', client_id: cfg.clientId, redirect_uri: redirect || this.redirect, state: st, scope: SCOPES, code_challenge: pkceChallenge(pkceVerifier(cfg.clientSecret, st)), code_challenge_method: 'S256' }); }
  static async token(cfg, form) { return tokenFields((await request(NAME, `${this.host(cfg)}/api/v1/oauth2/access-token/`, { method: 'POST', form: { ...form, client_id: cfg.clientId, client_secret: cfg.clientSecret } })).data, NAME); }
  static async exchange(cfg, pasted, st, redirect) { if (!st) throw new MarketError('Start the Depop connection again.', 'fatal'); return { clientId: cfg.clientId, clientSecret: cfg.clientSecret, ...await this.token(cfg, { grant_type: 'authorization_code', code: readCallback(pasted, st, NAME), redirect_uri: redirect || this.redirect, code_verifier: pkceVerifier(cfg.clientSecret, st) }) }; }
  constructor(ctx, marketplace, conn) { this.ctx = ctx; this.marketplace = marketplace; this.conn = conn; this.creds = conn.creds || {}; this.config = conn.config || {}; this.name = NAME; }
  token(force) { if (this.creds.apiKey) { if (force) throw new MarketError('Depop no longer accepts this API key.', 'auth'); return this.creds.apiKey; } return accessToken(this, c => DepopAdapter.token({ ...this.config, ...c }, { grant_type: 'refresh_token', refresh_token: c.refresh_token }), { force }); }
  async call(p, o = {}, again = true) { const t = await this.token(); try { return (await request(NAME, `${DepopAdapter.host(this.config)}/api/v1${p}`, { ...o, headers: { Authorization: `Bearer ${t}`, ...o.headers } })).data; } catch (e) { if (e.kind === 'auth' && again) { await this.token(true); return this.call(p, o, false); } throw e; } }
  async pages(p, query, max = 200) { const out = []; let cursor; for (let i = 0; i < max; i++) { const d = await this.call(p, { query: { ...query, cursor } }); out.push(...(d?.data || [])); if (!d?.meta?.has_more || !d.meta.cursor || d.meta.cursor === cursor) break; cursor = d.meta.cursor; } return out; }
  async test() { await this.call('/products/', { query: { limit: 1 } }); return { account: this.config.account || 'Depop shop' }; }
  async setupOptions() { return { fields: [], missing: [], ready: true, note: 'Depop can’t load photos from your PC, so you’ll press Post yourself. Price changes, sold items and orders sync automatically.' }; }
  async publish() { return { needsYou: true, url: MARKETS.depop.sellUrl, instructions: 'Use the Backroom extension to fill in the form, check it, then press Post on Depop.' }; }
  /** Depop's actions are keyed by SKU, so find the product once by link, number or SKU and remember it. */
  async find(L) {
    const m = J(L.listing?.meta), sku = m.depopSku || L.item?.sku, ext = String(L.listing?.external_id || ''); const same = p => !ext || [p.slug, String(p.product_id)].includes(ext); let p = null;
    if (sku) try { p = await this.call(`/products/by-sku/${encodeURIComponent(sku)}/`); if (!same(p)) p = null; } catch (e) { if (e.httpStatus !== 404) throw e; }
    if (!p && (m.depopProductId || /^\d+$/.test(ext))) try { p = await this.call(`/products/by-product-id/${m.depopProductId || ext}/`); } catch (e) { if (e.httpStatus !== 404) throw e; }
    if (!p && ext) p = (await this.pages('/products/', { limit: 100 })).find(same); if (p?.sku) await L.saveMeta?.({ depopSku: p.sku, depopProductId: p.product_id }); return p || null;
  }
  manual(L, what) { return { needsYou: true, url: L.listing?.url || MARKETS.depop.listingsUrl, instructions: what }; }
  async change(L, body, check) {
    const p = await this.find(L); if (!p) throw new MarketError('Backroom can’t find this listing on Depop.', 'fatal'); if (!p.sku) return this.manual(L, 'This Depop listing has no SKU, so Depop only lets you change it yourself. Update it there, then confirm.');
    const path = `/products/by-sku/${encodeURIComponent(p.sku)}/`; await this.call(path, { method: 'PATCH', json: body }); if (!check(await this.call(path))) throw new MarketError('Depop didn’t confirm the change.', 'retry'); return { status: 'active', externalId: L.listing.external_id };
  }
  async update(L, changes = {}) {
    const keys = Object.keys(changes); if (!keys.length || keys.some(k => !['price', 'quantity'].includes(k))) return this.manual(L, `Update the description on Depop${!keys.length || 'price' in changes ? ` and set the price to $${c2d(L.price)}` : ''}, then confirm.`);
    const b = {}; if ('price' in changes) b.price_amount = c2d(L.price); if ('quantity' in changes) b.quantity = L.quantity; const r = await this.change(L, b, p => (!b.price_amount || d2c(p.price_amount) === L.price) && (b.quantity == null || p.quantity === b.quantity)); return r.needsYou ? r : { ...r, price: L.price };
  }
  async setQuantity(L, n) { if (!(n > 0)) return this.end(L); const r = await this.change(L, { quantity: n }, p => p.quantity === n); return r.needsYou ? r : { quantity: n }; }
  /** Sold elsewhere: marked as sold, as Depop asks. Anything else: deleted. Callers must still check with verify(). */
  async end(L) {
    const p = await this.find(L); if (!p) return { requested: true, missing: true }; if (state(p.status) !== 'active') return { requested: true }; if (!p.sku) return this.manual(L, 'This Depop listing has no SKU, so mark it as sold or delete it on Depop, then confirm.');
    const path = `/products/by-sku/${encodeURIComponent(p.sku)}/`, sold = /sold|sale/i.test(L.reason || L.listing?.ended_reason || ''); await this.call(sold ? `${path}mark-as-sold/` : path, { method: sold ? 'POST' : 'DELETE' }); return { requested: true };
  }
  async verify(L) { const p = await this.find(L); if (!p) return { state: L.listing?.external_id || J(L.listing?.meta).depopSku ? 'ended' : 'unknown' }; return { state: state(p.status), price: d2c(p.price_amount), quantity: p.quantity ?? null }; }
  async fetchListings() {
    return (await this.pages('/products/', { limit: 100 })).filter(p => state(p.status) === 'active').map(p => { const d = p.description || ''; return { external_id: p.slug || String(p.product_id), url: p.slug ? MARKETS.depop.listingUrl(p.slug) : MARKETS.depop.listingsUrl, title: d.split('\n')[0].slice(0, 80), description: d, price: d2c(p.price_amount), quantity: p.quantity ?? 1, sku: p.sku || '', condition: CONDITION[p.condition] || '', category: String(p.product_type || '').replace(/[-_]/g, ' '), brand: p.brand || p.brand_name || '', size: '', color: [].concat(p.colour || []).join(', '), photos: (p.pictures || []).map(x => x.url).filter(Boolean), status: 'active', listed_at: p.created_at || null }; });
  }
  async fetchOrders(since) {
    const rows = await this.pages('/orders/', { from: new Date(since).toISOString(), limit: 200 });
    return rows.map(o => {
      const fee = (...t) => (o.seller_fee_breakdown || []).filter(f => t.includes(f.fee_type)).reduce((s, f) => s + Math.abs(d2c(f.amount)), 0), a = o.buyer_address || {}, items = o.line_items || [], subtotal = items.reduce((s, l) => s + (d2c(l.sold_price) || 0), 0), full = items.reduce((s, l) => s + (d2c(l.original_price) ?? d2c(l.sold_price) ?? 0), 0); const refund = d2c(o.refund_summary?.total_refunded_amount ?? o.refund_summary?.amount), refunded = o.status === 'REFUNDED' ? refund ?? d2c(o.buyer_pays_amount) ?? subtotal : refund || 0, known = Array.isArray(o.seller_fee_breakdown);
      return { external_id: String(o.purchase_id), buyer: a.name || '', ship_to: [a.name, a.address, a.address2, [a.city, a.state, a.postal_code].filter(Boolean).join(' '), a.country_code].filter(Boolean).join('\n'), sold_at: o.created_at, paid_at: o.created_at, payment_status: o.status === 'REFUNDED' ? 'refunded' : refunded ? 'partially_refunded' : 'confirmed', order_status: { CANCELLED: 'canceled', COMPLETED: 'completed' }[o.status] || 'sold', fulfillment_status: { SHIPPED: 'shipped', COMPLETED: 'delivered' }[o.status] || 'ready', ship_by: null, carrier: '', tracking: '',
        subtotal, shipping_charged: d2c(o.buyer_shipping_price) || 0, discount: Math.max(0, full - subtotal), tax: d2c(o.buyer_tax_amount) || 0, ...(known ? { marketplace_fee: fee('DEPOP_FEE', 'BOOSTED_FEE'), processing_fee: fee('PAYMENT_FEE'), shipping_cost: fee('SHIPPING_FEE') } : {}), fees_known: known, refunded, payout_amount: d2c(o.seller_receives_amount) ?? undefined, url: MARKETS.depop.soldUrl,
        lines: items.map(l => ({ external_listing_id: l.slug || String(l.product_id), sku: l.sku || '', title: String(l.description || '').split('\n')[0].slice(0, 80), quantity: 1, unit_price: d2c(l.sold_price) || 0 })) };
    });
  }
  async ship(order, { carrier, tracking }) {
    if (!tracking || !carrier) throw new MarketError('Depop needs both a carrier and a tracking number.', 'fatal'); const p = `/orders/${encodeURIComponent(order.external_id)}/`, o = await this.call(p); if (['SHIPPED', 'COMPLETED'].includes(o.status)) return { confirmed: true };
    const parcels = [...new Set((o.line_items || []).map(l => l.parcel_id).filter(Boolean))]; if (!parcels.length) throw new MarketError('Depop hasn’t created a parcel for this order yet.', 'retry'); for (const id of parcels) await this.call(`${p}parcels/${encodeURIComponent(id)}/mark-as-shipped/`, { method: 'POST', json: { tracking_number: String(tracking), carrier } });
    if (!['SHIPPED', 'COMPLETED'].includes((await this.call(p)).status)) throw new MarketError('Depop hasn’t confirmed the shipment yet.', 'retry'); return { confirmed: true };
  }
  /** Not used by the queue: Depop needs the buyer's id, which it only shares through partner webhooks. */
  async sendOffer(productId, buyerId, amount) { const r = await this.call(`/products/by-product-id/${productId}/offer/`, { method: 'POST', json: { offer_recipient_id: buyerId, offer_value: amount / 100, offer_currency: 'USD' } }); return r; }
}
