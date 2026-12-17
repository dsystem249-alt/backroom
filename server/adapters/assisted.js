import { MARKETS } from '../core/markets.js';
import { money } from '../lib/util.js';

/**
 * For marketplaces without a seller API. Backroom prepares everything, the seller presses the last button on the marketplace,
 * and nothing counts as done until the seller or the browser extension confirms it.
 */
export default class Assisted {
  static capabilities = { publish: 'assisted', update: 'assisted', price: 'assisted', quantity: 'assisted', end: 'assisted', verify: 'assisted', orders: 'assisted', payment: 'manual', shipping: 'manual', offers: 'manual', offer_respond: 'assisted', likers: 'assisted', messages: 'manual', message_send: 'assisted', returns: 'manual', payouts: 'manual', fees: 'manual', import: 'assisted', share: 'assisted' };
  constructor(ctx, marketplace) { this.ctx = ctx; this.marketplace = marketplace; this.M = MARKETS[marketplace]; this.name = this.M.short || this.M.name; }
  ask(url, instructions) { return { needsYou: true, url, instructions }; }
  page(L) { return L.listing.url || (L.listing.external_id ? this.M.listingUrl(L.listing.external_id) : this.M.listingsUrl); }
  async publish() { return this.ask(this.M.sellUrl, this.M.copyOnly ? `Open ${this.name}, copy each field from Backroom, post it, then paste the link to your new listing.` : `Open ${this.name} with the Backroom extension, fill the form, check it and post it. Then confirm it here.`); }
  async update(L, ch = {}) { const w = [ch.price != null ? `price to ${money(ch.price)}` : '', ch.title != null ? 'title' : '', ch.description != null ? 'description' : ''].filter(Boolean); return this.ask(this.page(L), `Change the ${w.join(', ') || 'details'} on ${this.name}, save, then mark this done.`); }
  async setQuantity(L, n) { return this.ask(this.page(L), `Change the quantity on ${this.name} to ${n}, save, then mark this done.`); }
  async end(L) { return this.ask(this.page(L), `Delete this listing on ${this.name} or mark it not for sale, then confirm it’s gone.`); }
  async respondOffer(o, action, amount) { return this.ask(o.url || this.M.offersUrl, action === 'accept' ? `Accept the ${money(o.amount)} offer${o.buyer ? ` from ${o.buyer}` : ''} on ${this.name}, then mark this done.` : action === 'decline' ? `Decline the ${money(o.amount)} offer${o.buyer ? ` from ${o.buyer}` : ''} on ${this.name}, then mark this done.` : `Send a ${money(amount)} counteroffer${o.buyer ? ` to ${o.buyer}` : ''} on ${this.name}, then mark this done.`); }
  async sendMessage(c, body) { return this.ask(c.url || this.M.messagesUrl, `Send this on ${this.name}, then mark it done:\n\n${body}`); }
  async offersToLikers({ percent }, ls) { return this.ask(this.M.offersUrl, `Send offers to people who liked these on ${this.name} (${percent}% off):\n${ls.map(l => `${this.ctx.inventory.row(l.item_id).title}: ${money(l.offer_price)}`).join('\n')}`); }
  async ship(o, { carrier, tracking }) { return this.ask(o.url || this.M.soldUrl, `Mark this order shipped on ${this.name}${tracking ? ` with ${carrier ? carrier + ' ' : ''}tracking ${tracking}` : ''}.`); }
  async share(p = {}) { return this.ask(p.url || this.M.listingsUrl, p.instructions || `Share ${p.count ? `up to ${p.count} of ` : ''}your listings on ${this.name}. The extension keeps your place while you press Share.`); }
}
