import fs from 'node:fs';
import path from 'node:path';
import { J, MarketError, normText } from '../lib/util.js';
import { MARKETS } from '../core/markets.js';
import { request, accessToken, tokenFields, readCallback, pkceVerifier, pkceChallenge, similarity, d2c, originOf, mapLimit } from './http.js';

// Written from Etsy's published Open API v3 docs and tested against a local mock. Not yet run against a live Etsy shop.
const NAME = 'Etsy', SCOPES = 'listings_r listings_w listings_d transactions_r transactions_w shops_r';
const cash = m => m == null ? null : typeof m === 'object' ? Math.round(m.amount * 100 / (m.divisor || 100)) : d2c(m);
const when = s => s ? new Date(s * 1000).toISOString() : null; const list = d => d?.results || [];
const decode = s => String(s || '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
export const WHO = { i_did: 'I made it', someone_else: 'Someone else made it', collective: 'A member of my shop made it' };
export const WHEN = () => { const y = new Date().getFullYear(); return ['made_to_order', `2020_${y}`, '2010_2019', `${y - 19}_2009`, `before_${y - 19}`, `2000_${y - 20}`, '1990s', '1980s', '1970s', '1960s', '1950s', '1940s', '1930s', '1920s', '1910s', '1900s', '1800s', '1700s', 'before_1700']; };
/** Etsy's vintage rule: every year in the range is at least 20 years ago. */
export const isVintage = (w, year = new Date().getFullYear()) => { if (!w || w === 'made_to_order') return false; let m; if ((m = w.match(/^before_(\d{4})$/))) return +m[1] - 1 <= year - 20; if ((m = w.match(/^(\d{4})s$/))) return +m[1] + (/00s$/.test(w) ? 99 : 9) <= year - 20 || /^1\d00s$/.test(w); if ((m = w.match(/^\d{4}_(\d{4})$/))) return +m[1] <= year - 20; return false; };
const TAX = new Map();

export default class EtsyAdapter {
  static capabilities = { publish: 'api', update: 'api', price: 'api', quantity: 'api', end: 'api', verify: 'api', orders: 'api', payment: 'api', shipping: 'api', offers: 'none', offer_respond: 'none', likers: 'none', messages: 'manual', message_send: 'manual', returns: 'manual', payouts: 'manual', fees: 'manual', import: 'api', share: 'none' };
  static keyFields = [{ name: 'clientId', label: 'Keystring' }, { name: 'clientSecret', label: 'Shared secret', secret: true }];
  /** Etsy requires an https address. Nothing has to answer there: the seller copies the address bar back into Backroom. */
  static redirect = 'https://localhost/backroom/etsy';
  static host(cfg, h) { return cfg?.baseUrl ? originOf(cfg.baseUrl) : h === 'www' ? 'https://www.etsy.com' : 'https://api.etsy.com'; }
  static authUrl(cfg, state, redirect) {
    if (!cfg.clientId || !cfg.clientSecret) throw new MarketError('Add your Etsy keystring and shared secret first.', 'fatal');
    return `${this.host(cfg, 'www')}/oauth/connect?response_type=code&client_id=${encodeURIComponent(cfg.clientId)}&redirect_uri=${encodeURIComponent(redirect || this.redirect)}&scope=${encodeURIComponent(SCOPES)}&state=${encodeURIComponent(state)}&code_challenge=${pkceChallenge(pkceVerifier(cfg.clientSecret, state))}&code_challenge_method=S256`;
  }
  static async exchange(cfg, pasted, state, redirect) {
    if (!state) throw new MarketError('Start the Etsy connection again.', 'fatal'); const r = await request(NAME, `${this.host(cfg)}/v3/public/oauth/token`, { method: 'POST', form: { grant_type: 'authorization_code', client_id: cfg.clientId, redirect_uri: redirect || this.redirect, code: readCallback(pasted, state, NAME), code_verifier: pkceVerifier(cfg.clientSecret, state) } });
    return { clientId: cfg.clientId, clientSecret: cfg.clientSecret, ...tokenFields(r.data, NAME) };
  }
  constructor(ctx, marketplace, conn) { this.ctx = ctx; this.marketplace = marketplace; this.conn = conn; this.creds = conn.creds || {}; this.config = conn.config || {}; this.name = NAME; }
  token(force) { return accessToken(this, async c => tokenFields((await request(NAME, `${EtsyAdapter.host(this.config)}/v3/public/oauth/token`, { method: 'POST', form: { grant_type: 'refresh_token', client_id: c.clientId, refresh_token: c.refresh_token } })).data, NAME), { force }); }
  async call(p, o = {}, again = true) {
    const t = await this.token();
    try { return (await request(NAME, `${EtsyAdapter.host(this.config)}/v3/application${p}`, { ...o, headers: { Authorization: `Bearer ${t}`, 'x-api-key': `${this.creds.clientId}:${this.creds.clientSecret}`, ...o.headers } })).data; }
    catch (e) { if (e.kind === 'auth' && again) { await this.token(true); return this.call(p, o, false); } throw e; }
  }
  async shop() { if (this.config.shopId) return this.config.shopId; await this.test(); return this.config.shopId; }
  async test() {
    const me = await this.call('/users/me'); if (!me?.shop_id) throw new MarketError('This Etsy account doesn’t have a shop yet.', 'fatal'); const s = await this.call(`/shops/${me.shop_id}`);
    this.config = { ...this.config, shopId: me.shop_id, shopName: s?.shop_name || '' }; await this.conn.saveConfig?.(this.config); return { account: s?.shop_name || String(me.shop_id) };
  }
  async pages(p, query = {}, max = 10000) { const out = []; for (let offset = 0; offset < max; offset += 100) { const d = await this.call(p, { query: { ...query, limit: 100, offset } }); out.push(...list(d)); if (list(d).length < 100) break; } return out; }
  async setupOptions() {
    const s = await this.shop(), c = this.config; const [ship, ret, ready] = await Promise.all([this.call(`/shops/${s}/shipping-profiles`), this.call(`/shops/${s}/policies/return`), this.call(`/shops/${s}/readiness-state-definitions`, { query: { limit: 100 } })]);
    const f = (key, label, options, where) => ({ key, label, required: true, value: c[key] || (options.length === 1 ? options[0].value : null), options, help: options.length ? '' : `Create one in Etsy under ${where}, then reload.` });
    const fields = [f('shippingProfileId', 'Shipping profile', list(ship).map(x => ({ value: x.shipping_profile_id, label: x.title })), 'Settings, Shipping settings'),
      f('returnPolicyId', 'Return policy', list(ret).map(x => ({ value: x.return_policy_id, label: x.accepts_returns || x.accepts_exchanges ? `${[x.accepts_returns && 'Returns', x.accepts_exchanges && 'exchanges'].filter(Boolean).join(' and ')} within ${x.return_deadline} days` : 'No returns or exchanges' })), 'Settings, Policy settings'),
      f('readinessStateId', 'Processing time', list(ready).map(x => ({ value: x.readiness_state_id, label: `${x.readiness_state === 'made_to_order' ? 'Made to order' : 'Ready to ship'}, ${x.processing_days_display_label || `${x.min_processing_days} to ${x.max_processing_days} days`}` })), 'Settings, Shipping settings, Processing profiles')];
    return { fields, missing: fields.filter(x => !x.value).map(x => x.label), ready: fields.every(x => x.value), listing: { who_made: Object.entries(WHO).map(([value, label]) => ({ value, label })), when_made: WHEN().map(value => ({ value, label: value === 'made_to_order' ? 'Made to order' : value.replace('before_', 'Before ').replace('_', ' to ') })) } };
  }
  async ready() { const c = this.config; if (c.shippingProfileId && c.returnPolicyId && c.readinessStateId) return c; const o = await this.setupOptions(); if (!o.ready) throw new MarketError(`Finish Etsy setup in Settings first. Missing: ${o.missing.join(', ')}.`, 'fatal', { code: 'setup' }); this.config = { ...this.config, ...Object.fromEntries(o.fields.map(f => [f.key, f.value])) }; await this.conn.saveConfig?.(this.config); return this.config; }

  async taxonomy() {
    const key = this.config.baseUrl || 'live', hit = TAX.get(key); if (hit && Date.now() - hit.at < 864e5) return hit.nodes;
    const nodes = []; const walk = (ns, up) => { for (const n of ns || []) { const names = [...up, n.name]; if (!n.children?.length) nodes.push({ id: n.id, name: names.join(' > ') }); walk(n.children, names); } }; walk(list(await this.call('/seller-taxonomy/nodes')), []); TAX.set(key, { at: Date.now(), nodes }); return nodes;
  }
  async suggestCategories(q) { const words = new Set(normText(q).split(' ')); return (await this.taxonomy()).map(n => { const leaf = normText(n.name.split(' > ').pop()).split(' '); const hit = leaf.filter(w => words.has(w) || words.has(w.replace(/s$/, '')) || words.has(w + 's')).length / leaf.length; return { ...n, score: hit * 2 + similarity(q, n.name) }; }).filter(n => n.score > 0.3).sort((a, b) => b.score - a.score).slice(0, 12); }
  async pickCategory(L) {
    const id = L.overrides?.categoryId || (/^\d+$/.test(String(L.category || '')) ? L.category : null) || J(L.listing?.meta).categoryId; if (id) return id;
    const s = await this.suggestCategories([L.category, L.title].filter(Boolean).join(' ')); if (!s.length || s[0].score < 1) throw new MarketError('Choose an Etsy category for this listing.', 'fatal', { field: 'category', choices: s }); await L.saveMeta?.({ categoryId: s[0].id, categoryName: s[0].name, categoryChosenBy: 'Closest match' }); return s[0].id;
  }
  rules(L) {
    const o = { ...J(L.item?.attributes), ...L.overrides }, supply = o.is_supply === true || o.is_supply === 'true'; if (!WHO[o.who_made] || !o.when_made) throw new MarketError('Etsy needs to know who made this and when. Add both to the Etsy listing.', 'fatal', { field: 'when_made' });
    if (o.who_made === 'someone_else' && !supply && !isVintage(o.when_made)) throw new MarketError(MARKETS.etsy.note + ' This item doesn’t qualify as entered.', 'fatal', { field: 'when_made' }); return { who_made: o.who_made, when_made: o.when_made, is_supply: supply };
  }
  row(id) { return this.call(`/listings/${id}`); }
  id(L) { const id = L.listing?.external_id || J(L.listing?.meta).etsyListingId; if (!id) throw new MarketError('This listing has no Etsy listing number yet.', 'fatal'); return id; }
  async photos(L, shop, id) {
    const have = J(L.listing?.meta).photos || {}, there = new Set(list(await this.call(`/listings/${id}/images`)).map(i => String(i.listing_image_id))); let rank = 0; if (!L.photos?.length) throw new MarketError('Add at least one photo before listing on Etsy.', 'fatal', { field: 'photos' });
    for (const p of L.photos.slice(0, MARKETS.etsy.photoMax)) { rank++; if (have[p.file] && there.has(String(have[p.file]))) continue;
      const fd = new FormData(); fd.append('image', new Blob([fs.readFileSync(p.path)]), path.basename(p.path)); fd.append('rank', String(rank)); const r = await this.call(`/shops/${shop}/listings/${id}/images`, { method: 'POST', body: fd, timeout: 90000 });
      if (!r?.listing_image_id) throw new MarketError('Etsy didn’t confirm a photo upload.', 'retry'); have[p.file] = r.listing_image_id; await L.saveMeta?.({ photos: have }); }
  }
  /**
   * Draft, photos, then activate. Etsy charges its listing fee when a listing becomes active, so activation happens once and is checked first on a retry.
   * If the app stops between Etsy creating a draft and Backroom saving its number, an extra unpublished draft (no fee) can be left in the shop.
   */
  async publish(L) {
    const rules = this.rules(L); if (!(L.price >= 20)) throw new MarketError('Etsy prices start at $0.20.', 'fatal', { field: 'price' }); if (!(L.quantity > 0)) throw new MarketError('None of this item are available to sell.', 'fatal', { field: 'quantity' }); if (!L.photos?.length) throw new MarketError('Add at least one photo before listing on Etsy.', 'fatal', { field: 'photos' });
    const shop = await this.shop(); let id = J(L.listing?.meta).etsyListingId || L.listing?.external_id, cur = null; if (id) try { cur = await this.row(id); } catch (e) { if (e.httpStatus !== 404) throw e; id = null; await L.saveMeta?.({ etsyListingId: null, photos: {} }); L = { ...L, listing: { ...L.listing, meta: {} } }; }
    const done = () => ({ status: 'active', externalId: String(id), url: cur.url || MARKETS.etsy.listingUrl(id), meta: { etsyListingId: id } }); if (cur?.state === 'active') return done();
    const c = await this.ready(), o = L.overrides || {}; const body = { title: L.title, description: L.description, ...rules, taxonomy_id: await this.pickCategory(L), shipping_profile_id: o.shippingProfileId || c.shippingProfileId, return_policy_id: c.returnPolicyId };
    if (!id) { const r = await this.call(`/shops/${shop}/listings`, { method: 'POST', form: { ...body, quantity: L.quantity, price: (L.price / 100).toFixed(2), readiness_state_id: c.readinessStateId, type: 'physical', should_auto_renew: false, ...(L.item.weight_oz ? { item_weight: L.item.weight_oz, item_weight_unit: 'oz' } : {}) } }); id = r?.listing_id; if (!id) throw new MarketError('Etsy didn’t confirm the draft listing.', 'retry', { uncertain: true }); await L.saveMeta?.({ etsyListingId: id }); await this.inventory(id, { sku: L.item.sku, price: L.price, quantity: L.quantity, readiness: c.readinessStateId }); }
    else { await this.call(`/shops/${shop}/listings/${id}`, { method: 'PATCH', form: body }); await this.inventory(id, { sku: L.item.sku, price: L.price, quantity: L.quantity, readiness: c.readinessStateId }); }
    await this.photos(L, shop, id); await this.call(`/shops/${shop}/listings/${id}`, { method: 'PATCH', form: { state: 'active' } }); cur = await this.row(id); if (cur?.state !== 'active') throw new MarketError('Etsy hasn’t confirmed this listing is live yet.', 'retry'); return done();
  }
  /** Etsy replaces the whole inventory record, so read it, change only what's needed, then check what came back. */
  async inventory(id, { price, quantity, sku, readiness }) {
    const inv = await this.call(`/listings/${id}/inventory`), ps = (inv.products || []).filter(p => !p.is_deleted); const offers = ps.flatMap(p => (p.offerings || []).filter(o => !o.is_deleted));
    if (offers.length !== 1) throw new MarketError('This Etsy listing has variations, so change its price or quantity on Etsy.', 'fatal', { code: 'variations' });
    const body = { products: ps.map(p => ({ sku: sku ?? p.sku ?? '', property_values: (p.property_values || []).map(v => ({ property_id: v.property_id, property_name: v.property_name, scale_id: v.scale_id, value_ids: v.value_ids, values: v.values })), offerings: p.offerings.filter(o => !o.is_deleted).map(o => ({ price: (price ?? cash(o.price)) / 100, quantity: quantity ?? o.quantity, is_enabled: o.is_enabled !== false, readiness_state_id: o.readiness_state_id || readiness || this.config.readinessStateId })) })), price_on_property: inv.price_on_property || [], quantity_on_property: inv.quantity_on_property || [], sku_on_property: inv.sku_on_property || [], readiness_state_on_property: inv.readiness_state_on_property || [] };
    const r = await this.call(`/listings/${id}/inventory`, { method: 'PUT', json: body }), o = r?.products?.[0]?.offerings?.[0]; if (!o || (price != null && cash(o.price) !== price) || (quantity != null && o.quantity !== quantity)) throw new MarketError('Etsy didn’t confirm the new price or quantity.', 'retry'); return o;
  }
  async update(L, changes = {}) {
    const id = this.id(L), keys = Object.keys(changes), has = k => !keys.length || k in changes; const form = {}; if (has('title')) form.title = L.title; if (has('description')) form.description = L.description;
    if (Object.keys(form).length) { const r = await this.call(`/shops/${await this.shop()}/listings/${id}`, { method: 'PATCH', form }); if (form.title && r?.title && decode(r.title) !== form.title) throw new MarketError('Etsy didn’t confirm the new title.', 'retry'); }
    if (has('price') || 'quantity' in changes) await this.inventory(id, { price: has('price') ? L.price : undefined, quantity: 'quantity' in changes ? L.quantity : undefined }); return { status: 'active', externalId: String(id), price: L.price, quantity: L.quantity };
  }
  async setQuantity(L, n) { if (!(n > 0)) return this.end(L); await this.inventory(this.id(L), { quantity: n }); return { quantity: n }; }
  /** Deactivates rather than deletes, so the listing can be brought back. Callers must still check with verify(). */
  async end(L) { const id = this.id(L), shop = await this.shop(); try { await this.call(`/shops/${shop}/listings/${id}`, { method: 'PATCH', form: { state: 'inactive' } }); } catch (e) { if (e.kind !== 'fatal' || (await this.verify(L)).state === 'active') throw e; } return { requested: true }; }
  async verify(L) { let r; try { r = await this.row(this.id(L)); } catch (e) { if (e.httpStatus === 404) return { state: 'ended' }; throw e; } const state = { active: 'active', sold_out: 'sold', inactive: 'ended', expired: 'ended', draft: 'ended', removed: 'ended', edit: 'ended', private: 'ended', unavailable: 'ended', is_removed: 'ended', is_sold_out: 'sold' }[r?.state] || 'unknown'; return { state, price: cash(r?.price), quantity: r?.quantity ?? null }; }

  async fetchListings() {
    const rows = await this.pages(`/shops/${await this.shop()}/listings`, { state: 'active', includes: 'Images,Inventory' }); const names = rows.length ? new Map((await this.taxonomy()).map(n => [n.id, n.name.split(' > ').pop()])) : new Map();
    return rows.map(r => ({ external_id: String(r.listing_id), url: r.url || MARKETS.etsy.listingUrl(r.listing_id), title: decode(r.title), description: decode(r.description), price: cash(r.price), quantity: r.quantity, sku: r.skus?.[0] || r.inventory?.products?.[0]?.sku || '', condition: '', category: names.get(r.taxonomy_id) || '', brand: '', size: '', color: '', photos: (r.images || []).map(i => i.url_fullxfull).filter(Boolean), status: 'active', listed_at: when(r.original_creation_timestamp || r.creation_timestamp) }));
  }
  async fetchOrders(since) {
    const shop = await this.shop(), rows = await this.pages(`/shops/${shop}/receipts`, { min_last_modified: Math.floor(new Date(since) / 1000) });
    return mapLimit(rows, 3, async r => {
      const pay = r.is_paid ? list(await this.call(`/shops/${shop}/receipts/${r.receipt_id}/payments`).catch(e => { if (e.kind === 'fatal') return null; throw e; }))[0] : null; const st = String(r.status || '').toLowerCase(), total = cash(r.grandtotal) || 0, refunded = st === 'fully refunded' ? total : (r.refunds || []).reduce((s, x) => s + (cash(x.amount) || 0), 0), canceled = /cancel/.test(st), ship = (r.shipments || []).at(-1);
      const tr = r.transactions || [], gross = tr.reduce((s, t) => s + cash(t.price) * t.quantity, 0), discount = cash(r.discount_amt) || 0, subtotal = cash(r.subtotal) ?? gross - discount; let left = subtotal;
      const lines = tr.map((t, i) => { const share = i === tr.length - 1 ? left : Math.round(gross ? subtotal * cash(t.price) * t.quantity / gross : 0); left -= share; return { external_listing_id: String(t.listing_id), sku: t.sku || '', title: decode(t.title), quantity: t.quantity, unit_price: Math.round(share / t.quantity) }; });
      return { external_id: String(r.receipt_id), buyer: r.name || '', ship_to: r.formatted_address ? decode(r.formatted_address) : [r.name, r.first_line, r.second_line, [r.city, r.state, r.zip].filter(Boolean).join(' '), r.country_iso].filter(Boolean).join('\n'), sold_at: when(r.created_timestamp || r.create_timestamp), paid_at: r.is_paid ? when(Math.min(...tr.map(t => t.paid_timestamp).filter(Boolean), r.updated_timestamp || r.update_timestamp || Infinity)) : null,
        payment_status: refunded && refunded >= total ? 'refunded' : refunded ? 'partially_refunded' : r.is_paid ? 'confirmed' : /processing/.test(st) ? 'pending' : 'awaiting', order_status: canceled ? 'canceled' : 'sold', fulfillment_status: r.is_shipped ? 'shipped' : r.is_paid ? 'ready' : 'awaiting_payment', shipped_at: r.is_shipped ? when(ship?.shipment_notification_timestamp) : null, ship_by: when(tr.map(t => t.expected_ship_date).filter(Boolean).sort((a, b) => a - b)[0]), carrier: ship?.carrier_name || '', tracking: ship?.tracking_code || '',
        subtotal, shipping_charged: cash(r.total_shipping_cost) || 0, discount, tax: (cash(r.total_tax_cost) || 0) + (cash(r.total_vat_cost) || 0), ...(pay?.amount_fees != null ? { processing_fee: cash(typeof pay.amount_fees === 'object' ? pay.amount_fees : { amount: pay.amount_fees, divisor: 100 }) } : {}), fees_known: false, refunded, url: `https://www.etsy.com/your/orders/sold?order_id=${r.receipt_id}`, lines };
    });
  }
  async ship(order, { carrier, tracking }) {
    if (!tracking) throw new MarketError('Add a tracking number before telling Etsy this shipped.', 'fatal'); const p = `/shops/${await this.shop()}/receipts/${order.external_id}`, there = r => (r?.shipments || []).some(s => s.tracking_code === tracking); if (there(await this.call(p))) return { confirmed: true };
    const r = await this.call(`${p}/tracking`, { method: 'POST', form: { tracking_code: tracking, carrier_name: String(carrier || 'other').toLowerCase() } }); if (!there(r) && !there(await this.call(p))) throw new MarketError('Etsy hasn’t confirmed the tracking number yet.', 'retry'); return { confirmed: true };
  }
}
