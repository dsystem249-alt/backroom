import fs from 'node:fs';
import path from 'node:path';
import { J, MarketError, addMs, nowIso } from '../lib/util.js';
import { MARKETS } from '../core/markets.js';
import { request, accessToken, tokenFields, readCallback, c2d, d2c, originOf, mapLimit } from './http.js';
import { toXml, parseXml, arr } from './xml.js';

// Written from eBay's published docs and tested against a local mock. Not yet run against a live eBay account.
const NAME = 'eBay', S = 'https://api.ebay.com/oauth/api_scope';
const SCOPES = ['', '/sell.inventory', '/sell.account.readonly', '/sell.fulfillment', '/sell.finances', '/sell.negotiation', '/commerce.message', '/commerce.identity.readonly'].map(x => S + x).join(' ');
const COMPAT = '1395';
// eBay allows different conditions in each category, so each Backroom condition has acceptable eBay ids in order of preference.
const COND = { 1000: 'NEW', 1500: 'NEW_OTHER', 1750: 'NEW_WITH_DEFECTS', 2750: 'LIKE_NEW', 2990: 'PRE_OWNED_EXCELLENT', 3000: 'USED_EXCELLENT', 3010: 'PRE_OWNED_FAIR', 4000: 'USED_VERY_GOOD', 5000: 'USED_GOOD', 6000: 'USED_ACCEPTABLE', 7000: 'FOR_PARTS_OR_NOT_WORKING' };
const WANT = { 'New with tags': [1000], 'New without tags': [1500], 'Like new': [2750, 2990, 3000], Good: [3000, 5000, 4000], Fair: [3010, 6000, 3000], 'For parts': [7000] };
const CATALOG = new Map(); // category aspects/conditions, kept for a day

export default class EbayAdapter {
  static capabilities = { publish: 'api', update: 'api', price: 'api', quantity: 'api', end: 'api', verify: 'api', orders: 'api', payment: 'api', shipping: 'api', offers: 'api', offer_respond: 'api', likers: 'api', messages: 'api', message_send: 'api', returns: 'manual', payouts: 'api', fees: 'api', import: 'api', share: 'none' };
  static keyFields = [{ name: 'clientId', label: 'App ID (Client ID)' }, { name: 'clientSecret', label: 'Cert ID (Client Secret)', secret: true }, { name: 'ruName', label: 'RuName (eBay Redirect URL name)' }];
  static host(cfg, h) { if (cfg?.baseUrl) return originOf(cfg.baseUrl); return `https://${h}.${cfg?.sandbox ? 'sandbox.' : ''}ebay.com`; }
  /** `redirect` is ignored: eBay uses the RuName registered with the app. */
  static authUrl(cfg, state) {
    if (!cfg.clientId || !cfg.ruName) throw new MarketError('Add your eBay App ID and RuName first.', 'fatal');
    return `${this.host(cfg, 'auth')}/oauth2/authorize?` + new URLSearchParams({ client_id: cfg.clientId, redirect_uri: cfg.ruName, response_type: 'code', scope: SCOPES, state });
  }
  static async exchange(cfg, pasted, state) { const t = await this.token(cfg, { grant_type: 'authorization_code', code: readCallback(pasted, state, NAME), redirect_uri: cfg.ruName }); return { clientId: cfg.clientId, clientSecret: cfg.clientSecret, ruName: cfg.ruName, ...t }; }
  static async token(cfg, form) {
    const r = await request(NAME, `${this.host(cfg, 'api')}/identity/v1/oauth2/token`, { method: 'POST', form, headers: { Authorization: 'Basic ' + Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64') } }); return tokenFields(r.data, NAME);
  }
  constructor(ctx, marketplace, conn) { this.ctx = ctx; this.marketplace = marketplace; this.conn = conn; this.creds = conn.creds || {}; this.config = conn.config || {}; this.name = NAME; this.site = this.config.marketplaceId || 'EBAY_US'; this.currency = this.config.currency || 'USD'; }

  // --- transport ---
  token(force) { return accessToken(this, c => EbayAdapter.token({ ...this.config, ...c }, { grant_type: 'refresh_token', refresh_token: c.refresh_token, scope: SCOPES }), { force }); }
  async call(host, p, o = {}, again = true) {
    const t = await this.token();
    try { return await request(NAME, EbayAdapter.host(this.config, host) + p, { ...o, headers: { Authorization: `Bearer ${t}`, 'X-EBAY-C-MARKETPLACE-ID': this.site, 'Content-Language': 'en-US', 'Accept-Language': 'en-US', ...o.headers } }); }
    catch (e) { if (e.kind === 'auth' && again) { await this.token(true); return this.call(host, p, o, false); } throw e; }
  }
  inv(p, o) { return this.call('api', '/sell/inventory/v1' + p, o); }
  async trading(name, body, again = true) {
    const t = await this.token(); const xml = `<?xml version="1.0" encoding="utf-8"?><${name}Request xmlns="urn:ebay:apis:eBLBaseComponents">${toXml(body)}</${name}Request>`;
    const r = await request(NAME, EbayAdapter.host(this.config, 'api') + '/ws/api.dll', { method: 'POST', body: xml, headers: { Accept: 'text/xml', 'Content-Type': 'text/xml', 'X-EBAY-API-IAF-TOKEN': t, 'X-EBAY-API-CALL-NAME': name, 'X-EBAY-API-COMPATIBILITY-LEVEL': COMPAT, 'X-EBAY-API-SITEID': String(this.config.siteId ?? 0) } });
    let d; try { d = parseXml(r.text)[`${name}Response`]; } catch { d = null; } if (!d) throw new MarketError('eBay sent an answer Backroom couldn’t read.', 'retry', { uncertain: true });
    if (d.Ack === 'Success' || d.Ack === 'Warning') return d;
    const errs = arr(d.Errors).filter(e => e.SeverityCode !== 'Warning'), codes = errs.map(e => e.ErrorCode), msg = errs.map(e => e.LongMessage || e.ShortMessage).join(' ');
    if (codes.some(c => ['931', '932', '16110', '17470', '21916984', '21917053'].includes(c))) { if (again) { await this.token(true); return this.trading(name, body, false); } throw new MarketError('eBay needs you to sign in again.', 'auth', { codes }); }
    if (codes.includes('518') || codes.includes('21919144')) throw new MarketError('eBay’s call limit for now has been reached.', 'rate', { codes, retryAfterMs: 36e5 });
    throw new MarketError(`eBay: ${msg || 'the request was refused.'}`, ['10007', '10001'].includes(codes[0]) ? 'retry' : 'fatal', { codes, uncertain: codes.includes('10007') });
  }

  // --- account ---
  async test() { const r = await this.call('apiz', '/commerce/identity/v1/user/'); const account = r.data?.username; if (!account) throw new MarketError('eBay didn’t say which account this is.', 'retry'); await this.conn.saveConfig?.({ ...this.config, username: account }); this.config.username = account; return { account }; }
  async username() { return this.config.username || (await this.test()).account; }
  async policies() {
    const get = async (p, key, id) => { try { return ((await this.call('api', `/sell/account/v1/${p}`, { query: { marketplace_id: this.site } })).data?.[key] || []).map(x => ({ value: x[id], label: x.name, usable: p !== 'fulfillment_policy' || !x.categoryTypes || x.categoryTypes.some(c => c.name === 'ALL_EXCLUDING_MOTORS_VEHICLES') })).filter(x => x.usable).map(({ usable, ...x }) => x); } catch (e) { if (e.httpStatus === 400 || e.httpStatus === 404) return []; throw e; } };
    const [ship, pay, ret] = await Promise.all([get('fulfillment_policy', 'fulfillmentPolicies', 'fulfillmentPolicyId'), get('payment_policy', 'paymentPolicies', 'paymentPolicyId'), get('return_policy', 'returnPolicies', 'returnPolicyId')]); return { ship, pay, ret };
  }
  async setupOptions() {
    const [p, loc] = await Promise.all([this.policies(), this.inv('/location', { query: { limit: 100 } }).then(r => r.data?.locations || [])]); const c = this.config;
    const help = 'Create this in eBay under Account settings, Business policies, then reload.'; const f = (key, label, options) => ({ key, label, required: true, value: c[key] || (options.length === 1 ? options[0].value : null), options, help: options.length ? '' : help });
    const locations = loc.filter(l => l.merchantLocationStatus !== 'DISABLED').map(l => ({ value: l.merchantLocationKey, label: [l.name || 'Location', l.location?.address?.postalCode].filter(Boolean).join(' ') }));
    const fields = [f('fulfillmentPolicyId', 'Shipping policy', p.ship), f('paymentPolicyId', 'Payment policy', p.pay), f('returnPolicyId', 'Return policy', p.ret),
      ...(locations.length ? [f('merchantLocationKey', 'Ships from', locations)] : [{ key: 'postalCode', label: 'ZIP code you ship from', required: true, value: c.postalCode || null, type: 'text', help: 'eBay shows buyers the area, not your address.' }])];
    return { fields, missing: fields.filter(x => !x.value).map(x => x.label), ready: fields.every(x => x.value) };
  }
  async ready() {
    const c = this.config; if (c.fulfillmentPolicyId && c.paymentPolicyId && c.returnPolicyId && c.merchantLocationKey) return c;
    const o = await this.setupOptions(); if (!o.ready) throw new MarketError(`Finish eBay setup in Settings first. Missing: ${o.missing.join(', ')}.`, 'fatal', { code: 'setup' });
    const n = { ...c, ...Object.fromEntries(o.fields.map(f => [f.key, f.value])) };
    if (!n.merchantLocationKey) { try { await this.inv('/location/backroom-home', { method: 'POST', json: { location: { address: { postalCode: String(n.postalCode), country: n.country || 'US' } }, locationTypes: ['WAREHOUSE'], merchantLocationStatus: 'ENABLED', name: 'Home' } }); } catch (e) { if (!/already exists/i.test(e.message)) throw e; } n.merchantLocationKey = 'backroom-home'; }
    await this.conn.saveConfig?.(n); return this.config = n;
  }

  // --- categories ---
  async treeId() { return this.config.categoryTreeId || (await this.call('api', '/commerce/taxonomy/v1/get_default_category_tree_id', { query: { marketplace_id: this.site } })).data.categoryTreeId; }
  async suggestCategories(q) { const r = await this.call('api', `/commerce/taxonomy/v1/category_tree/${await this.treeId()}/get_category_suggestions`, { query: { q } }); return (r.data?.categorySuggestions || []).map(s => ({ id: s.category.categoryId, name: [...(s.categoryTreeNodeAncestors || []).map(a => a.categoryName).reverse(), s.category.categoryName].join(' > ') })); }
  async categoryInfo(id) {
    const key = `${this.config.baseUrl || ''}${this.site}:${id}`, hit = CATALOG.get(key); if (hit && Date.now() - hit.at < 864e5) return hit;
    const [a, c] = await Promise.all([this.call('api', `/commerce/taxonomy/v1/category_tree/${await this.treeId()}/get_item_aspects_for_category`, { query: { category_id: id } }), this.call('api', `/sell/metadata/v1/marketplace/${this.site}/get_item_condition_policies`, { query: { filter: `categoryIds:{${id}}` } })]);
    const v = { at: Date.now(), aspects: (a.data?.aspects || []).map(x => ({ name: x.localizedAspectName, required: !!x.aspectConstraint?.aspectRequired, only: x.aspectConstraint?.aspectMode === 'SELECTION_ONLY', multi: x.aspectConstraint?.itemToAspectCardinality === 'MULTI', values: (x.aspectValues || []).map(y => y.localizedValue) })), conditions: (c.data?.itemConditionPolicies?.[0]?.itemConditions || []).map(x => +x.conditionId) };
    if (CATALOG.size > 500) CATALOG.clear(); CATALOG.set(key, v); return v;
  }
  async pickCategory(L, meta) {
    const id = L.overrides?.categoryId || (/^\d+$/.test(String(L.category || '')) ? L.category : null) || meta.categoryId; if (id) return String(id);
    const s = await this.suggestCategories([L.title, L.category].filter(Boolean).join(' ').slice(0, 300)); if (!s.length) throw new MarketError('eBay couldn’t suggest a category. Choose one for this listing.', 'fatal', { field: 'category' });
    await L.saveMeta?.({ categoryId: s[0].id, categoryName: s[0].name, categoryChosenBy: 'eBay suggestion' }); return s[0].id;
  }
  aspectsFor(L, info) {
    const given = { Brand: L.item.brand, Size: L.item.size, Color: L.item.color, ...J(L.item.attributes), ...L.overrides?.aspects }; const low = Object.fromEntries(Object.entries(given).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k.toLowerCase(), v]));
    const out = {}, missing = []; for (const a of info.aspects) { let v = arr(low[a.name.toLowerCase()]).map(String); delete low[a.name.toLowerCase()];
      if (a.only) v = v.map(x => a.values.find(y => y.toLowerCase() === x.toLowerCase())).filter(Boolean); if (!a.multi) v = v.slice(0, 1); v = v.map(x => x.slice(0, 65));
      if (v.length) out[a.name] = v; else if (a.required) missing.push(a.name); }
    if (missing.length) throw new MarketError(`eBay needs more details for this category: ${missing.join(', ')}.`, 'fatal', { field: 'aspects', missing, choices: Object.fromEntries(info.aspects.filter(a => missing.includes(a.name)).map(a => [a.name, a.values.slice(0, 200)])) });
    return out;
  }
  conditionFor(L, info) { const want = WANT[L.condition]; if (!want) throw new MarketError('Choose a condition before listing on eBay.', 'fatal', { field: 'condition' }); const id = info.conditions.length ? want.find(x => info.conditions.includes(x)) : want[0]; if (!id) throw new MarketError(`eBay doesn’t accept “${L.condition}” in this category. Choose another condition or category.`, 'fatal', { field: 'condition' }); return COND[id]; }

  // --- listing ---
  meta(L) { return J(L.listing?.meta); }
  sku(L, meta) { if (meta.sku) return meta.sku; const s = String(L.item.sku || ''); const shared = s && this.ctx.db?.get('SELECT count(*) n FROM items WHERE sku=?', s)?.n > 1; return s && s.length <= 50 && !shared ? s : L.item.internal_id; }
  async uploadPhotos(L, meta) {
    const have = meta.photos || {}; const list = L.photos.slice(0, MARKETS.ebay.photoMax); if (!list.length) throw new MarketError('Add at least one photo before listing on eBay.', 'fatal', { field: 'photos' });
    for (const p of list) if (!have[p.file] || Date.now() - Date.parse(have[p.file].at) > 20 * 864e5) {
      const fd = new FormData(); fd.append('image', new Blob([fs.readFileSync(p.path)]), path.basename(p.path));
      const r = await this.call('apim', '/commerce/media/v1_beta/image/create_image_from_file', { method: 'POST', body: fd, timeout: 90000 }); let url = r.data?.imageUrl;
      if (!url) { const id = (r.headers.get('location') || '').split('/').pop(); if (!id) throw new MarketError('eBay didn’t confirm a photo upload.', 'retry'); url = (await this.call('apim', `/commerce/media/v1_beta/image/${encodeURIComponent(id)}`)).data?.imageUrl; }
      if (!url) throw new MarketError('eBay didn’t confirm a photo upload.', 'retry'); have[p.file] = { url, at: nowIso() }; await L.saveMeta?.({ photos: have });
    }
    return list.map(p => have[p.file].url);
  }
  async findOffer(sku) { try { return ((await this.inv('/offer', { query: { sku, marketplace_id: this.site } })).data?.offers || []).find(o => o.format === 'FIXED_PRICE'); } catch (e) { if (e.httpStatus === 404) return null; throw e; } }
  active(o, sku) { const id = String(o.listing.listingId); return { status: 'active', externalId: id, url: MARKETS.ebay.listingUrl(id), meta: { method: 'inventory', offerId: o.offerId, sku } }; }
  async putItem(L, sku, meta) {
    const categoryId = await this.pickCategory(L, meta), info = await this.categoryInfo(categoryId), aspects = this.aspectsFor(L, info), condition = this.conditionFor(L, info), images = await this.uploadPhotos(L, meta), i = L.item;
    const upc = String(i.upc || '').replace(/\D/g, ''); const pkg = {}; if (i.weight_oz) pkg.weight = { value: i.weight_oz, unit: 'OUNCE' }; if (i.length_in && i.width_in && i.height_in) pkg.dimensions = { length: i.length_in, width: i.width_in, height: i.height_in, unit: 'INCH' };
    await this.inv(`/inventory_item/${encodeURIComponent(sku)}`, { method: 'PUT', json: { availability: { shipToLocationAvailability: { quantity: L.quantity } }, condition, ...(L.overrides?.conditionDescription && condition !== 'NEW' ? { conditionDescription: String(L.overrides.conditionDescription).slice(0, 1000) } : {}), product: { title: L.title, description: L.description.slice(0, 4000), aspects, imageUrls: images, ...(upc.length === 12 ? { upc: [upc] } : upc.length === 13 ? { ean: [upc] } : {}) }, ...(Object.keys(pkg).length ? { packageWeightAndSize: pkg } : {}) } }); return categoryId;
  }
  offerBody(L, sku, categoryId, c) {
    const html = /<\w+[^>]*>/.test(L.description) ? L.description : L.description.split(/\n{2,}/).map(p => `<p>${p.replace(/[&<>]/g, x => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[x]).replace(/\n/g, '<br>')}</p>`).join('');
    return { sku, marketplaceId: this.site, format: 'FIXED_PRICE', availableQuantity: L.quantity, categoryId, listingDescription: html, listingDuration: 'GTC', merchantLocationKey: c.merchantLocationKey, pricingSummary: { price: { currency: this.currency, value: c2d(L.price) } }, listingPolicies: { fulfillmentPolicyId: L.overrides?.fulfillmentPolicyId || c.fulfillmentPolicyId, paymentPolicyId: c.paymentPolicyId, returnPolicyId: c.returnPolicyId, bestOfferTerms: { bestOfferEnabled: L.overrides?.acceptOffers !== false } } };
  }
  /** Safe to repeat: the SKU finds any offer an interrupted attempt already created or published. */
  async publish(L) {
    const meta = this.meta(L), c = await this.ready(), sku = this.sku(L, meta); if (!L.price) throw new MarketError('Set a price before listing on eBay.', 'fatal', { field: 'price' }); if (!(L.quantity > 0)) throw new MarketError('None of this item are available to sell.', 'fatal', { field: 'quantity' });
    await L.saveMeta?.({ sku, method: 'inventory' }); let offer = await this.findOffer(sku); if (offer?.status === 'PUBLISHED' && offer.listing?.listingId) { const v = (await this.verifyId(offer.listing.listingId)).state; if (v === 'active') return this.active(offer, sku); if (v === 'unknown') throw new MarketError('eBay hasn’t confirmed this listing yet.', 'retry'); }
    const categoryId = await this.putItem(L, sku, meta), body = this.offerBody(L, sku, categoryId, c); let id = offer?.offerId;
    if (id) await this.inv(`/offer/${id}`, { method: 'PUT', json: body }); else id = (await this.inv('/offer', { method: 'POST', json: body })).data.offerId;
    await L.saveMeta?.({ offerId: id, categoryId }); await this.inv(`/offer/${id}/publish`, { method: 'POST' });
    offer = (await this.inv(`/offer/${id}`)).data; if (offer?.status !== 'PUBLISHED' || !offer.listing?.listingId) throw new MarketError('eBay hasn’t confirmed this listing yet.', 'retry'); return this.active({ ...offer, offerId: id }, sku);
  }
  id(L) { const id = L.listing?.external_id; if (!id) throw new MarketError('This listing has no eBay item number yet.', 'fatal'); return String(id); }
  async priceQty(L, { price, quantity }) {
    const m = this.meta(L); if (m.method === 'inventory' && m.offerId) {
      const o = { offerId: m.offerId }; if (price != null) o.price = { currency: this.currency, value: c2d(price) }; if (quantity != null) o.availableQuantity = quantity;
      const r = await this.inv('/bulk_update_price_quantity', { method: 'POST', json: { requests: [{ sku: m.sku, ...(quantity != null ? { shipToLocationAvailability: { quantity } } : {}), offers: [o] }] } });
      const rs = r.data?.responses || []; const bad = rs.find(x => x.statusCode >= 300 || x.errors?.length); if (!rs.length || bad) throw new MarketError(`eBay didn’t accept the change${bad?.errors?.[0]?.message ? `: ${bad.errors[0].message}` : '.'}`, bad && bad.statusCode < 500 ? 'fatal' : 'retry');
    } else await this.trading('ReviseInventoryStatus', { InventoryStatus: { ItemID: this.id(L), ...(price != null ? { StartPrice: c2d(price) } : {}), ...(quantity != null ? { Quantity: quantity } : {}) } });
  }
  async update(L, changes = {}) {
    const m = this.meta(L), keys = Object.keys(changes), text = !keys.length || keys.some(k => !['price', 'quantity'].includes(k));
    if (text && m.method === 'inventory' && m.offerId) { const c = await this.ready(), categoryId = await this.putItem(L, m.sku, m); await this.inv(`/offer/${m.offerId}`, { method: 'PUT', json: this.offerBody(L, m.sku, categoryId, c) }); }
    else {
      if (text) { const Item = { ItemID: this.id(L) }; if (!keys.length || 'title' in changes) Item.Title = L.title; if (!keys.length || 'description' in changes) Item.Description = L.description; if (Item.Title || Item.Description) await this.trading('ReviseFixedPriceItem', { Item }); }
      const pq = { price: !keys.length || 'price' in changes ? L.price : null, quantity: 'quantity' in changes ? L.quantity : null }; if (pq.price != null || pq.quantity != null) await this.priceQty(L, pq);
    }
    return { status: 'active', externalId: L.listing.external_id, price: L.price, quantity: L.quantity };
  }
  async setQuantity(L, n) { if (!(n > 0)) return this.end(L); await this.priceQty(L, { quantity: n }); return { quantity: n }; }
  /** Asks eBay to end the listing. Callers must still check with verify(). */
  async end(L) {
    const m = this.meta(L);
    if (m.method === 'inventory' && m.offerId) { try { await this.inv(`/offer/${m.offerId}/withdraw`, { method: 'POST' }); } catch (e) { if (e.kind !== 'fatal' || (await this.verify(L)).state === 'active') throw e; } return { requested: true }; }
    try { await this.trading('EndFixedPriceItem', { ItemID: this.id(L), EndingReason: 'NotAvailable' }); } catch (e) { if (!e.codes?.includes('1047')) throw e; } return { requested: true }; // 1047: already closed
  }
  async verifyId(id) {
    let d; try { d = await this.trading('GetItem', { ItemID: id, DetailLevel: 'ReturnAll' }); } catch (e) { if (e.codes?.includes('17')) return { state: 'unknown' }; throw e; }
    const i = d.Item || {}, st = i.SellingStatus || {}, total = +i.Quantity || 0, sold = +st.QuantitySold || 0; const state = st.ListingStatus === 'Active' ? 'active' : ['Completed', 'Ended'].includes(st.ListingStatus) ? (total > 0 && sold >= total ? 'sold' : 'ended') : 'unknown';
    return { state, price: d2c(st.CurrentPrice), quantity: Math.max(0, total - sold) };
  }
  verify(L) { return this.verifyId(this.id(L)); }

  // --- import ---
  async fetchListings({ details = 500 } = {}) {
    const out = []; let page = 1, pages = 1; do {
      const d = await this.trading('GetMyeBaySelling', { ActiveList: { Include: true, Pagination: { EntriesPerPage: 200, PageNumber: page } }, DetailLevel: 'ReturnAll' }); pages = +d.ActiveList?.PaginationResult?.TotalNumberOfPages || 0;
      for (const i of arr(d.ActiveList?.ItemArray?.Item)) if (i.ListingType !== 'Chinese') out.push({ external_id: i.ItemID, url: i.ListingDetails?.ViewItemURL || MARKETS.ebay.listingUrl(i.ItemID), title: i.Title || '', description: '', price: d2c(i.SellingStatus?.CurrentPrice ?? i.BuyItNowPrice), quantity: +(i.QuantityAvailable ?? i.Quantity) || 0, sku: i.SKU || '', condition: '', category: '', brand: '', size: '', color: '', photos: arr(i.PictureDetails?.GalleryURL), status: 'active', listed_at: i.ListingDetails?.StartTime || null });
    } while (++page <= pages && page < 200);
    await mapLimit(out.slice(0, details), 4, async o => { let i; try { i = (await this.trading('GetItem', { ItemID: o.external_id, IncludeItemSpecifics: true, DetailLevel: 'ItemReturnDescription' })).Item; } catch (e) { if (e.kind === 'fatal') { o.incomplete = true; return; } throw e; }
      const s = Object.fromEntries(arr(i.ItemSpecifics?.NameValueList).map(x => [x.Name.toLowerCase(), arr(x.Value).join(', ')]));
      Object.assign(o, { description: String(i.Description || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim(), condition: fromEbay(i.ConditionID), condition_label: i.ConditionDisplayName || '', category: (i.PrimaryCategory?.CategoryName || '').split(':').pop(), brand: s.brand || '', size: s.size || '', color: s.color || '', photos: arr(i.PictureDetails?.PictureURL) }); if (!o.photos.length) delete o.photos; });
    return out.map(o => ({ photos: [], ...o }));
  }

  // --- orders ---
  /** eBay's Fulfillment API returns orders once checkout is complete, so some unpaid commitments never appear here. */
  async fetchOrders(since) {
    const raw = []; for (let offset = 0; offset < 10000; offset += 200) { const d = (await this.call('api', '/sell/fulfillment/v1/order', { query: { filter: `lastmodifieddate:[${new Date(since).toISOString()}..]`, limit: 200, offset } })).data; raw.push(...(d?.orders || [])); if (!d?.next && raw.length >= (d?.total || 0)) break; }
    const money = raw.length ? await this.finances(raw) : {};
    return mapLimit(raw, 4, async o => { let t = {}; if (o.orderFulfillmentStatus !== 'NOT_STARTED') t = (await this.call('api', `/sell/fulfillment/v1/order/${encodeURIComponent(o.orderId)}/shipping_fulfillment`)).data?.fulfillments?.at(-1) || {}; return normOrder(o, t, money[o.orderId]); });
  }
  /** Payouts and label costs are a bonus: if Finances is unavailable the order still imports, with payout left unknown. */
  async finances(orders) {
    const out = {}, from = addMs(-864e5, orders.map(o => o.creationDate).sort()[0]), payouts = new Map();
    const page = async type => { const all = []; for (let offset = 0; offset < 5000; offset += 1000) { const d = (await this.call('apiz', '/sell/finances/v1/transaction', { query: { filter: `transactionDate:[${from}..],transactionType:{${type}}`, limit: 1000, offset } })).data; all.push(...(d?.transactions || [])); if (!d || all.length >= (d.total || 0)) break; } return all; };
    try {
      for (const t of await page('SALE')) if (t.orderId) { const m = out[t.orderId] ||= {}; m.payout_amount = (m.payout_amount || 0) + d2c(t.amount); m.payout_status = { PAYOUT: 'processing', FUNDS_PROCESSING: 'pending', FUNDS_AVAILABLE_FOR_PAYOUT: 'pending', FUNDS_ON_HOLD: 'on_hold' }[t.transactionStatus] || 'pending'; m.payoutId = t.payoutId; }
      for (const t of await page('SHIPPING_LABEL')) { const id = t.orderId || t.references?.find(r => r.referenceType === 'ORDER_ID')?.referenceId; if (id) { const m = out[id] ||= {}; m.shipping_cost = (m.shipping_cost || 0) + Math.abs(d2c(t.amount)) * (t.bookingEntry === 'CREDIT' ? -1 : 1); } }
      for (const m of Object.values(out)) if (m.payoutId) { if (!payouts.has(m.payoutId)) payouts.set(m.payoutId, (await this.call('apiz', `/sell/finances/v1/payout/${m.payoutId}`)).data); const p = payouts.get(m.payoutId); if (p?.payoutStatus === 'SUCCEEDED') { m.payout_status = 'received'; m.payout_at = p.payoutDate; } else if (/FAILED|REVERSED/.test(p?.payoutStatus || '')) m.payout_status = 'failed'; }
    } catch (e) { if (e.kind === 'rate') throw e; this.financesError = e.message; } return out;
  }
  async ship(order, { carrier, tracking }) {
    const id = encodeURIComponent(order.external_id), base = `/sell/fulfillment/v1/order/${id}`, num = String(tracking || '').replace(/[^a-z0-9]/gi, ''); if (!num) throw new MarketError('Add a tracking number before telling eBay this shipped.', 'fatal');
    const there = async () => ((await this.call('api', `${base}/shipping_fulfillment`)).data?.fulfillments || []).some(f => f.shipmentTrackingNumber === num); if (await there()) return { confirmed: true };
    const o = (await this.call('api', base)).data; await this.call('api', `${base}/shipping_fulfillment`, { method: 'POST', json: { lineItems: o.lineItems.map(l => ({ lineItemId: l.lineItemId, quantity: l.quantity })), shippedDate: nowIso(), shippingCarrierCode: carrier || 'Other', trackingNumber: num } });
    if (!await there()) throw new MarketError('eBay hasn’t confirmed the tracking number yet.', 'retry'); return { confirmed: true };
  }

  // --- offers ---
  async fetchOffers() {
    const out = []; let page = 1, pages = 1; do { let d; try { d = await this.trading('GetBestOffers', { BestOfferStatus: 'Active', DetailLevel: 'ReturnAll', Pagination: { EntriesPerPage: 100, PageNumber: page } }); } catch (e) { if (e.codes?.includes('20140')) return out; throw e; } // 20140: no best offers
      pages = +d.PaginationResult?.TotalNumberOfPages || 1;
      for (const g of [...arr(d.ItemBestOffersArray?.ItemBestOffers), ...(d.BestOfferArray ? [{ Item: d.Item, BestOfferArray: d.BestOfferArray }] : [])]) for (const b of arr(g.BestOfferArray?.BestOffer)) if (!/Seller/.test(b.BestOfferCodeType || '')) out.push({ external_id: b.BestOfferID, external_listing_id: g.Item?.ItemID, buyer: b.Buyer?.UserID || '', amount: d2c(b.Price), quantity: +b.Quantity || 1, message: b.BuyerMessage || '', expires_at: b.ExpirationTime || null, url: MARKETS.ebay.listingUrl(g.Item?.ItemID), status: { Accepted: 'accepted', Declined: 'declined', AdminEnded: 'withdrawn', Expired: 'expired', Retracted: 'withdrawn', Countered: 'countered' }[b.Status] || 'pending' });
    } while (++page <= pages); return out;
  }
  async respondOffer(offer, action, amount) {
    const itemId = offer.external_listing_id || J(offer.meta).external_listing_id || (offer.listing_id && this.ctx.db.get('SELECT external_id FROM listings WHERE id=?', offer.listing_id)?.external_id); if (!itemId) throw new MarketError('Backroom can’t tell which eBay listing this offer is for.', 'fatal');
    const Action = { accept: 'Accept', decline: 'Decline', counter: 'Counter' }[action]; if (!Action) throw new MarketError('Unknown answer to this offer.', 'fatal'); if (action === 'counter' && !amount) throw new MarketError('Enter your counteroffer.', 'fatal');
    const d = await this.trading('RespondToBestOffer', { ItemID: itemId, BestOfferID: offer.external_id, Action, ...(action === 'counter' ? { CounterOfferPrice: c2d(amount), CounterOfferQuantity: offer.quantity || 1 } : {}) });
    const r = arr(d.RespondToBestOffer?.BestOffer)[0]; if (r?.CallStatus !== 'Success') throw new MarketError('eBay didn’t confirm your answer to this offer.', 'fatal', { uncertain: true }); return { status: { accept: 'accepted', decline: 'declined', counter: 'countered' }[action] };
  }
  /** eBay picks the interested buyers; Backroom only offers on listings eBay says are eligible. `sent` counts listings. */
  async offersToLikers({ percent, price, message }, listings) {
    if (price == null && !(percent >= 5)) throw new MarketError('eBay offers must be at least 5% off.', 'fatal'); const ok = new Set(); for (let offset = 0; offset < 10000; offset += 200) { const d = (await this.call('api', '/sell/negotiation/v1/find_eligible_items', { query: { limit: 200, offset } })).data; for (const x of d?.eligibleItems || []) ok.add(String(x.listingId)); if (!d?.next) break; }
    const skipped = [], sent_ids = []; for (const l of listings) { if (!ok.has(String(l.external_id))) { skipped.push({ listing_id: l.id, reason: 'eBay has no interested buyers to offer to right now' }); continue; }
      try { const r = await this.call('api', '/sell/negotiation/v1/send_offer_to_interested_buyers', { method: 'POST', json: { allowCounterOffer: false, message: String(message || '').slice(0, 2000) || undefined, offerDuration: { unit: 'DAY', value: 2 }, offeredItems: [{ listingId: String(l.external_id), quantity: 1, ...(price != null ? { price: { currency: this.currency, value: c2d(price) } } : { discountPercentage: String(percent) }) }] } }); if (r.data?.offers?.length) sent_ids.push(l.id); else skipped.push({ listing_id: l.id, reason: 'eBay didn’t confirm the offer was sent' }); }
      catch (e) { if (e.kind !== 'fatal' && !e.uncertain) { if (!sent_ids.length) throw e; } skipped.push({ listing_id: l.id, reason: e.message }); if (e.kind === 'auth' || e.kind === 'rate') { for (const r of listings.slice(listings.indexOf(l) + 1)) skipped.push({ listing_id: r.id, reason: 'Not tried' }); break; } } }
    return { sent: sent_ids.length, sent_ids, skipped };
  }

  // --- messages ---
  async fetchConversations() {
    const me = (await this.username()).toLowerCase(); const d = (await this.call('api', '/commerce/message/v1/conversation', { query: { conversation_type: 'FROM_MEMBERS', limit: 50 } })).data;
    return mapLimit(d?.conversations || [], 3, async c => { const r = (await this.call('api', `/commerce/message/v1/conversation/${encodeURIComponent(c.conversationId)}`, { query: { conversation_type: 'FROM_MEMBERS', limit: 50 } })).data, msgs = r?.messages || []; const other = msgs.map(m => m.senderUsername?.toLowerCase() === me ? m.recipientUsername : m.senderUsername).find(Boolean) || '';
      return { external_id: String(c.conversationId), buyer: other, external_listing_id: c.referenceType === 'LISTING' ? c.referenceId : null, url: MARKETS.ebay.messagesUrl, unread: c.unreadCount || 0, last_at: c.latestMessage?.createdDate || c.createdDate, messages: msgs.map(m => ({ external_id: String(m.messageId), direction: m.senderUsername?.toLowerCase() === me ? 'out' : 'in', body: m.messageBody || '', at: m.createdDate })) }; });
  }
  async sendMessage(conv, body) { const r = await this.call('api', '/commerce/message/v1/send_message', { method: 'POST', json: { conversationId: conv.external_id, messageText: body } }); if (!r.data?.messageId) throw new MarketError('eBay didn’t confirm the message was sent.', 'fatal', { uncertain: true }); return { external_id: String(r.data.messageId), at: r.data.createdDate || nowIso() }; }
}
function fromEbay(id) { return { 1000: 'New with tags', 1500: 'New without tags', 1750: 'New without tags', 2750: 'Like new', 2990: 'Like new', 3000: 'Good', 3010: 'Fair', 4000: 'Good', 5000: 'Good', 6000: 'Fair', 7000: 'For parts' }[id] || ''; }
function normOrder(o, f, fin = {}) {
  const p = o.pricingSummary || {}, pay = o.paymentSummary?.payments || [], to = o.fulfillmentStartInstructions?.[0]?.shippingStep?.shipTo, a = to?.contactAddress || {};
  const refunded = (o.paymentSummary?.refunds || []).filter(r => r.refundStatus !== 'FAILED' && r.refundStatus !== 'PENDING').reduce((s, r) => s + d2c(r.amount), 0), canceled = o.cancelStatus?.cancelState === 'CANCELED';
  const payment_status = { PAID: 'confirmed', PENDING: 'pending', FAILED: 'failed', PARTIALLY_REFUNDED: 'partially_refunded', FULLY_REFUNDED: 'refunded' }[o.orderPaymentStatus] || 'awaiting'; const shipped = o.orderFulfillmentStatus === 'FULFILLED', { payoutId, ...money } = fin;
  const gross = (o.lineItems || []).reduce((s, l) => s + d2c(l.lineItemCost), 0), lines = (o.lineItems || []).map(l => ({ external_listing_id: l.legacyItemId, sku: l.sku || '', title: l.title, quantity: l.quantity, unit_price: Math.round((d2c(l.discountedLineItemCost) ?? d2c(l.lineItemCost)) / l.quantity) })), subtotal = (o.lineItems || []).reduce((s, l) => s + (d2c(l.discountedLineItemCost) ?? d2c(l.lineItemCost)), 0);
  return { external_id: o.orderId, buyer: o.buyer?.username || '', ship_to: [to?.fullName, a.addressLine1, a.addressLine2, [[a.city, a.stateOrProvince].filter(Boolean).join(', '), a.postalCode].filter(Boolean).join(' '), a.countryCode].filter(Boolean).join('\n'), sold_at: o.creationDate, paid_at: pay.find(x => x.paymentDate)?.paymentDate || null, payment_status, order_status: canceled ? 'canceled' : 'sold',
    fulfillment_status: shipped ? 'shipped' : payment_status === 'confirmed' || payment_status === 'partially_refunded' ? 'ready' : 'awaiting_payment', shipped_at: shipped ? f.shippedDate || null : null, ship_by: (o.lineItems || []).map(l => l.lineItemFulfillmentInstructions?.shipByDate).filter(Boolean).sort()[0] || null, carrier: f.shippingCarrierCode || '', tracking: f.shipmentTrackingNumber || '',
    subtotal, shipping_charged: d2c(p.deliveryCost) || 0, discount: Math.max(0, gross - subtotal), tax: d2c(p.tax) || 0, ...(o.totalMarketplaceFee ? { marketplace_fee: d2c(o.totalMarketplaceFee), processing_fee: 0 } : {}), fees_known: !!o.totalMarketplaceFee, refunded, ...money, url: `https://www.ebay.com/mesh/ord/details?orderid=${encodeURIComponent(o.orderId)}`, lines };
}
