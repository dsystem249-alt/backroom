import { AppError, MarketError, J, nowIso, token, addMs, MIN } from '../lib/util.js';
import { MARKETS, MARKET_IDS } from './markets.js';
import { adapterFor, API_ADAPTERS } from '../adapters/index.js';
import Assisted from '../adapters/assisted.js';

const name = m => MARKETS[m]?.short || MARKETS[m]?.name || m;
const CAPS = ['publish', 'update', 'price', 'quantity', 'end', 'verify', 'orders', 'payment', 'shipping', 'offers', 'offer_respond', 'likers', 'messages', 'message_send', 'returns', 'payouts', 'fees', 'import', 'share'];
const ALIAS = { ship: 'shipping' };

export class Connections {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; for (const m of Object.keys(MARKETS)) this.db.run('INSERT OR IGNORE INTO connections (marketplace, enabled, mode, status) VALUES (?,?,?,?)', m, m === 'other' ? 1 : 0, ctx.practice ? 'practice' : 'assisted', m === 'other' ? 'ok' : 'off'); }
  row(mp) { const r = this.db.get('SELECT * FROM connections WHERE marketplace=?', mp); if (!r) throw new AppError('Unknown marketplace', 404); return r; }
  creds(mp) { return this.ctx.vault.open(this.row(mp).credentials) || {}; }
  set(mp, p) { this.db.update('connections', mp, p, 'marketplace'); this.ctx.emit('connections'); return this.row(mp); }
  /** What an adapter is given: its keys and settings, and a way to save refreshed tokens. Nothing else can read credentials. */
  conn(mp) { const r = this.row(mp); return { creds: this.creds(mp), config: J(r.config), saveCreds: c => { this.db.update('connections', mp, { credentials: this.ctx.vault.seal(c) }, 'marketplace'); }, saveConfig: c => { this.db.update('connections', mp, { config: c }, 'marketplace'); this.ctx.emit('connections'); } }; }
  /** The adapter in charge of a marketplace. If it can't do `method`, the hand-finished version is returned instead. */
  adapter(mp, method) { const a = adapterFor(this.ctx, mp); return method && typeof a[method] !== 'function' ? new Assisted(this.ctx, mp, this.conn(mp)) : a; }
  capabilities(mp) { const C = adapterFor(this.ctx, mp).constructor.capabilities; return Object.fromEntries(CAPS.map(k => [k, C[k] || 'none'])); }
  /** True when Backroom can do this itself, without the seller finishing it by hand. */
  can(mp, cap) { const r = this.row(mp); return !!r.enabled && ['api', 'practice'].includes(this.capabilities(mp)[ALIAS[cap] || cap]); }
  shape(r) {
    const mp = r.marketplace, M = MARKETS[mp], A = API_ADAPTERS[mp], cr = this.creds(mp);
    return { marketplace: mp, name: M.name, short: M.short || M.name, color: M.color, access: M.access, enabled: !!r.enabled, mode: r.mode, practice: r.mode === 'practice', status: r.status, account: r.account, capabilities: this.capabilities(mp), last_sync_at: r.last_sync_at, last_ok_at: r.last_ok_at, last_error: r.last_error, note: M.note || '', copy_only: !!M.copyOnly, api_available: !!A, auth_pending: !!A && this.ctx.settings.raw(`auth:${mp}`)?.expires_at > nowIso(), has_keys: !!(cr.clientId || cr.apiKey), signed_in: !!(cr.access_token || cr.refresh_token || cr.apiKey), key_fields: (A?.keyFields || []).map(f => ({ ...f, saved: !!cr[f.name] })), config: J(r.config), waiting: this.db.get("SELECT count(*) n FROM jobs WHERE marketplace=? AND status='blocked'", mp).n, live: this.db.get("SELECT count(*) n FROM listings WHERE marketplace=? AND status IN ('active','update_pending','reserved','delisting','attention')", mp).n, links: { sell: M.sellUrl, sold: M.soldUrl, listings: M.listingsUrl, messages: M.messagesUrl, offers: M.offersUrl } };
  }
  get(mp) { return this.shape(this.row(mp)); }
  all() { return MARKET_IDS.map(m => this.get(m)); }
  enable(mp, { mode } = {}) {
    const r = this.row(mp); if (this.ctx.practice) mode = 'practice'; else if (mode === 'practice') throw new AppError('Practice connections only exist in practice mode.'); mode ||= r.mode === 'api' ? 'api' : 'assisted'; if (!['api', 'assisted', 'practice'].includes(mode)) throw new AppError('Unknown connection type.'); if (mode === 'api' && !API_ADAPTERS[mp]) throw new AppError(`${name(mp)} doesn’t offer sellers a way to connect apps, so you’ll finish each step there yourself.`);
    const c = this.creds(mp), ready = mode !== 'api' || !!(c.access_token || c.refresh_token || c.apiKey); this.set(mp, { enabled: 1, mode, status: ready ? 'ok' : 'setup', last_error: null, consecutive_failures: 0 }); this.ctx.notify.resolve(`connection:${mp}`); if (ready) this.ctx.jobs.unblock(mp); this.ctx.audit.log('connect', 'connections', null, `Turned on ${name(mp)}`); return this.get(mp);
  }
  disable(mp) {
    const live = this.db.get("SELECT count(*) n FROM listings WHERE marketplace=? AND status IN ('active','update_pending','reserved','delisting','attention')", mp).n, r = this.row(mp);
    this.ctx.settings.setRaw(`auth:${mp}`, null);
    this.ctx.settings.set('onboarding', {confirmed: { [mp]: null }});
    this.set(mp, { enabled: 0, status: 'off', last_ok_at: null, last_sync_at: null, credentials: null, account: '', last_error: null, consecutive_failures: 0, mode: r.mode === 'practice' ? 'practice' : 'assisted' }); for (const j of this.db.all("SELECT id, type FROM jobs WHERE marketplace=? AND status IN ('queued','blocked') AND type LIKE 'sync_%'", mp)) this.ctx.jobs.close(j.id, 'cancelled', 'Marketplace turned off'); this.ctx.notify.resolve(`connection:${mp}`); this.ctx.notify.resolve(`trouble:${mp}`); if (!this.ctx.practice) this.ctx.jobs.unblock(mp); this.ctx.audit.log('disconnect', 'connections', null, `Turned off ${name(mp)} and deleted its saved sign-in`); return { ...this.get(mp), still_live: live };
  }
  saveKeys(mp, keys) {
    const A = API_ADAPTERS[mp];
    if (!A || this.ctx.practice) throw new AppError(`${name(mp)} doesn’t use keys.`);
    const previous = this.creds(mp);
    const incoming = {};
    for (const f of A.keyFields) {
      const value = String(keys[f.name] ?? '').trim();
      if (value) incoming[f.name] = value.slice(0, 4000);
    }
    if (!Object.keys(incoming).length) throw new AppError('Paste at least one key.');
    const c = { ...previous, ...incoming };
    if (mp === 'depop') {
      if (incoming.apiKey && (incoming.clientId || incoming.clientSecret)) throw new AppError('Choose an API key or a Client ID and secret.');
      if (incoming.apiKey) { delete c.clientId; delete c.clientSecret; }
      else { delete c.apiKey; }
      if (!c.apiKey && !(c.clientId && c.clientSecret)) throw new AppError('Enter both the Depop Client ID and Client secret, or an API key.');
    }
    const miss = A.keyFields.filter(f => !f.optional && !c[f.name]);
    if (miss.length) throw new AppError(`Add your ${miss.map(f => f.label).join(' and ')}.`);
    // A new app registration cannot inherit another app's access or approval.
    const changed = A.keyFields.some(f => c[f.name] !== previous[f.name]);
    if (changed) {
      delete c.access_token; delete c.refresh_token; delete c.expires_at;
      this.ctx.settings.setRaw(`auth:${mp}`, null);
    }
    const patch = changed ? { account:'', last_ok_at:null, last_sync_at:null, last_error:null } : {};
    this.set(mp, { ...patch, credentials: this.ctx.vault.seal(c), mode:'api', enabled:1,
      status: !changed && this.row(mp).mode === 'api' ? this.row(mp).status : 'setup' });
    this.ctx.audit.log('keys', 'connections', null, `Saved ${name(mp)} keys`);
    return this.get(mp);
  }
  authStart(mp) { const A = API_ADAPTERS[mp]; if (!A?.authUrl || this.ctx.practice) throw new AppError(`${name(mp)} doesn’t have a sign-in to connect.`); const state = token(18); this.ctx.settings.setRaw(`auth:${mp}`, { state, expires_at: addMs(30 * MIN) }); const cfg = { ...J(this.row(mp).config), ...this.creds(mp) }; return { url: this.user(() => A.authUrl(cfg, state, A.redirect)) }; }
  /** Finish sign-in with the address (or code) the seller was sent to. The one-time state is checked by the adapter. */
  async authFinish(mp, pasted) {
    const A = API_ADAPTERS[mp], s = this.ctx.settings.raw(`auth:${mp}`); if (!A?.exchange) throw new AppError(`${name(mp)} doesn’t have a sign-in to connect.`); if (!s || s.expires_at < nowIso()) throw new AppError('That sign-in took too long. Start it again.', 409, { code: 'expired' }); if (!String(pasted || '').trim()) throw new AppError('Paste the address you landed on after signing in.');
    const old = this.creds(mp), next = await this.user(() => A.exchange({ ...J(this.row(mp).config), ...old }, String(pasted).trim(), s.state, A.redirect)); this.ctx.settings.setRaw(`auth:${mp}`, null); this.set(mp, { credentials: this.ctx.vault.seal({ ...old, ...next }), mode: 'api', enabled: 1, account: '', status: 'setup', last_ok_at: null }); await this.test(mp); this.ctx.audit.log('connect', 'connections', null, `Signed in to ${name(mp)}`); return this.get(mp);
  }
  /** Turn marketplace errors into messages the settings screen can show. */
  user(f) { const bad = e => { if (e instanceof MarketError) throw new AppError(e.message, e.kind === 'auth' ? 409 : 502, { code: e.kind }); throw e; }; try { const r = f(); return r?.then ? r.catch(bad) : r; } catch (e) { bad(e); } }
  async test(mp) {
    const a = adapterFor(this.ctx, mp); if (!a.test) { this.set(mp, { status: this.row(mp).enabled ? 'ok' : 'off' }); return { ...this.get(mp), tested: false }; }
    try { const r = await a.test(); this.db.update('connections', mp, { account: r.account || '' }, 'marketplace'); this.ok(mp); return { ...this.get(mp), tested: true }; } catch (e) { if (!(e instanceof MarketError)) throw e; if (e.kind === 'auth') this.expired(mp, e.message); else this.set(mp, { status: 'error', last_error: e.message }); throw new AppError(e.message, 502, { code: e.kind }); }
  }
  config(mp, patch = {}) { if (patch === null || typeof patch !== 'object') throw new AppError('Nothing to save.'); if (patch.baseUrl !== undefined && !process.env.BACKROOM_TEST) throw new AppError('That setting can’t be changed here.'); const c = { ...J(this.row(mp).config), ...patch }; for (const k in c) if (c[k] === null || c[k] === '') delete c[k]; this.set(mp, { config: c }); return this.get(mp); }
  async setupOptions(mp) { const a = adapterFor(this.ctx, mp); return a.setupOptions ? this.user(() => a.setupOptions()) : { fields: [], missing: [], ready: true }; }
  async categories(mp, q) { const a = adapterFor(this.ctx, mp); return a.suggestCategories ? this.user(() => a.suggestCategories(q)) : []; }
  expired(mp, err = 'Your sign-in expired.') { this.set(mp, { status: 'expired', last_error: err }); this.db.run("UPDATE jobs SET status='blocked', last_error=? WHERE marketplace=? AND status='queued' AND run_at<=?", `Sign in to ${name(mp)} again to continue.`, mp, nowIso()); const n = this.db.get("SELECT count(*) n FROM jobs WHERE marketplace=? AND status='blocked' AND type IN ('delist','set_quantity')", mp).n; this.ctx.notify.send('connection_expired', `Sign in to ${name(mp)} again`, { body: n ? `${n} ${n === 1 ? 'listing is' : 'listings are'} waiting to be taken down, so sign in soon to avoid selling twice.` : `Backroom can’t update ${name(mp)} until you do. Nothing is lost; waiting work will continue.`, link: `#/settings/marketplaces?connect=${mp}`, key: `connection:${mp}` }); }
  trouble(mp, err) { const r = this.row(mp), n = r.consecutive_failures + 1; if (r.status === 'expired') return; this.set(mp, { consecutive_failures: n, last_error: err, ...(n >= 3 ? { status: 'error' } : {}) }); if (n === 3) this.ctx.notify.send('sync_failed', `${name(mp)} isn’t responding`, { body: `${err} Backroom keeps trying and will catch up on its own.`, link: '#/settings/marketplaces', key: `trouble:${mp}` }); }
  ok(mp, { sync = false } = {}) { const r = this.row(mp), now = nowIso(); if (!r.enabled) return; const was = r.status; this.db.update('connections', mp, { status: 'ok', last_ok_at: now, last_error: null, consecutive_failures: 0, ...(sync ? { last_sync_at: now } : {}) }, 'marketplace'); if (was !== 'ok' || sync) this.ctx.emit('connections'); if (['expired', 'error', 'setup'].includes(was)) { this.ctx.notify.resolve(`connection:${mp}`); this.ctx.notify.resolve(`trouble:${mp}`); this.ctx.jobs.unblock(mp); } }
  /** Queue a check of orders, listings, offers and messages. `types` narrows it. Marketplaces without a connection return assisted:true. */
  sync(mp, types) {
    const r = this.row(mp); if (!r.enabled) { if (types) return { queued: 0 }; throw new AppError(`Turn on ${name(mp)} first.`, 409); } if (r.status === 'expired' && !types) throw new AppError(`Sign in to ${name(mp)} again first.`, 409, { code: 'auth' }); if (r.mode === 'api' && r.status === 'setup') { if (types) return { queued: 0 }; throw new AppError(`Finish connecting ${name(mp)} first.`, 409, { code: 'setup' }); } const a = adapterFor(this.ctx, mp), map = { sync_orders: 'fetchOrders', sync_listings: 'fetchListings', sync_offers: 'fetchOffers', sync_messages: 'fetchConversations' }; let queued = 0;
    for (const [t, f] of Object.entries(map)) if (a[f] && (!types || types.includes(t))) { this.ctx.jobs.add(t, { marketplace: mp, dedupe: `${t}:${mp}`, priority: t === 'sync_orders' ? 2 : 6, max_attempts: 3 }); queued++; } return { queued, assisted: !queued, url: queued ? undefined : MARKETS[mp].soldUrl };
  }
  syncAll(types) { let n = 0; for (const r of this.db.all('SELECT marketplace FROM connections WHERE enabled=1')) n += this.sync(r.marketplace, types || ['sync_orders', 'sync_listings', 'sync_offers', 'sync_messages']).queued; return n; }
  /** Live listings found on the marketplace that aren't in Backroom yet, from the last listing check. */
  remoteListings(mp) { return this.ctx.settings.raw(`remote_listings:${mp}`, { at: null, rows: [] }); }
  /** Work out which marketplace and listing a pasted link points to. */
  parseListing(url) {
    let u; try { u = new URL(String(url).trim()); } catch { return null; } if (!/^https?:$/.test(u.protocol)) return null; const h = u.hostname.toLowerCase(), mp = MARKET_IDS.find(m => MARKETS[m].hosts.some(x => h === x || h.endsWith('.' + x))); if (!mp) return null;
    const P = { ebay: /\/itm\/(?:[^/]+\/)?(\d{9,})/, poshmark: /\/listing\/(?:[^/?#]*-)?([a-f0-9]{24})/i, mercari: /\/item\/(m?\d+)/i, facebook: /\/marketplace\/item\/(\d+)/, etsy: /\/listing\/(\d+)/, depop: /\/products\/([\w-]+)/, vinted: /\/items\/(\d+)/ }, m = u.pathname.match(P[mp]); const practice = !m && this.ctx.practice && u.pathname.match(/(PR-[\w-]+)/); return m && m[1] !== 'create' ? { marketplace: mp, external_id: m[1] } : practice ? { marketplace: mp, external_id: practice[1] } : null;
  }
}
