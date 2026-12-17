import { AppError, J, cents, nowIso, addMs, normText, parseDate, similarity, money, token, sha256, DAY } from '../lib/util.js';
import { MARKETS } from './markets.js';
import { fees } from './pricing.js';

const name = m => MARKETS[m]?.short || MARKETS[m]?.name || m;
const RANK = { awaiting_payment: 0, ready: 1, packing: 2, packed: 3, label_created: 4, shipped: 5, in_transit: 6, exception: 6, delivered: 7 };
const PRESHIP = ['ready', 'packing', 'packed', 'label_created'];
const DEAD = "('canceled','returned')";
export const QUEUES = {
  ship: `o.payment_status IN ('confirmed','partially_refunded') AND o.fulfillment_status IN ('ready','packing','packed','label_created') AND o.order_status NOT IN ${DEAD}`,
  unpaid: "o.payment_status IN ('awaiting','pending','failed') AND o.order_status NOT IN ('canceled','returned','completed')",
  returns: "(o.order_status IN ('return_requested','disputed') OR EXISTS (SELECT 1 FROM cases c WHERE c.order_id=o.id AND c.status='open'))",
  payouts: `o.payout_status IN ('pending','processing','on_hold','failed') AND o.payment_status IN ('confirmed','partially_refunded') AND o.order_status NOT IN ${DEAD}`,
  transit: `o.fulfillment_status IN ('shipped','in_transit','exception') AND o.order_status NOT IN ${DEAD}`,
  problems: `o.order_status NOT IN ${DEAD} AND (o.fulfillment_status='exception' OR o.payment_status='failed' OR EXISTS (SELECT 1 FROM order_items x WHERE x.order_id=o.id AND x.state IN ('oversold','unmatched')))`,
  all: '1=1'
};
const overdue = () => `${QUEUES.ship} AND o.ship_by IS NOT NULL AND o.ship_by<'${nowIso()}'`;

/**
 * Orders, payment, shipping and payout are four separate tracks. A sale is never treated as paid, and paid is never treated as paid out.
 * Stock: quantity = physically on hand, reserved = sold but not shipped yet.
 */
export class Orders {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  row(id) { const r = this.db.get('SELECT * FROM orders WHERE id=?', id); if (!r) throw new AppError('That order doesn’t exist.', 404); return r; }
  lines(id) { return this.db.all('SELECT * FROM order_items WHERE order_id=? ORDER BY id', id); }
  event(id, event, detail = '') { this.db.insert('order_events', { order_id: id, at: nowIso(), event, detail }); }
  set(id, patch, event, detail) { this.db.update('orders', id, { ...patch, updated_at: nowIso() }); if (event) this.event(id, event, detail); this.ctx.emit('orders'); return this.row(id); }
  label(o) { const l = this.lines(o.id); return l[0]?.title ? l[0].title + (l.length > 1 ? ` and ${l.length - 1} more` : '') : `Order ${o.external_id}`; }
  link(id) { return `#/orders/${id}`; }
  static expected(o) { return o.subtotal + o.shipping_charged - o.marketplace_fee - o.processing_fee - o.refunded; }
  shape(o) {
    const live = !['canceled', 'returned'].includes(o.order_status), ship = live && ['confirmed', 'partially_refunded'].includes(o.payment_status) && PRESHIP.includes(o.fulfillment_status);
    return { ...o, meta: J(o.meta), market: name(o.marketplace), expected_payout: Orders.expected(o), paid: ['confirmed', 'partially_refunded'].includes(o.payment_status), to_ship: ship, overdue: !!(ship && o.ship_by && o.ship_by < nowIso()) };
  }
  withLines(o) { return this.db.all('SELECT oi.*, i.internal_id, i.sku, i.location, i.size, i.color, coalesce(i.title, oi.title) item_title, (SELECT file FROM photos WHERE item_id=oi.item_id ORDER BY position, id LIMIT 1) photo FROM order_items oi LEFT JOIN items i ON i.id=oi.item_id WHERE oi.order_id=? ORDER BY oi.id', o.id); }
  get(id) {
    const r = this.shape(this.row(id)); r.lines = this.withLines(r); r.cogs = r.lines.filter(l => !['released', 'returned'].includes(l.state)).reduce((t, l) => t + l.unit_cost * l.quantity, 0);
    r.profit = r.subtotal + r.shipping_charged - r.refunded - r.marketplace_fee - r.processing_fee - r.shipping_cost - r.other_cost - r.cogs; r.events = this.db.all('SELECT at, event, detail FROM order_events WHERE order_id=? ORDER BY id DESC', id); r.cases = this.db.all('SELECT * FROM cases WHERE order_id=? ORDER BY id DESC', id);
    r.restorable = this.db.all("SELECT id, marketplace, item_id, status FROM listings WHERE json_extract(meta,'$.restorable')=1 AND (json_extract(meta,'$.ended_for_order')=? OR json_extract(meta,'$.sold_order')=?)", id, id); r.jobs = this.db.all("SELECT id, type, marketplace, status, last_error, url, instructions FROM jobs WHERE order_id=? ORDER BY id DESC LIMIT 20", id); return r;
  }

  /* ---------- stock ---------- */
  updateStock(item, changes) {
    this.db.update('items', item.id, { ...changes, version: item.version + 1, updated_at: nowIso() });
  }
  claim(line) {
    if (!line.item_id) {
      this.db.update('order_items', line.id, { state: 'unmatched' });
      return 'unmatched';
    }
    const item = this.ctx.inventory.row(line.item_id);
    const enough = item.quantity - item.reserved >= line.quantity;
    if (enough) this.updateStock(item, { reserved: item.reserved + line.quantity });
    const state = enough ? 'reserved' : 'oversold';
    this.db.update('order_items', line.id, { state, unit_cost: line.cost_verified ? line.unit_cost : line.unit_cost || item.purchase_cost });
    return state;
  }
  shipLine(line) {
    const item = this.ctx.inventory.row(line.item_id);
    this.updateStock(item, {
      quantity: item.quantity - line.quantity,
      reserved: item.reserved - line.quantity,
      sold_count: item.sold_count + line.quantity
    });
    this.db.update('order_items', line.id, { state: 'shipped' });
  }
  releaseLine(line) {
    if (line.state === 'reserved') {
      const item = this.ctx.inventory.row(line.item_id);
      this.updateStock(item, { reserved: item.reserved - line.quantity });
    }
    this.db.update('order_items', line.id, { state: 'released' });
  }
  /** An order may already have shipped elsewhere while stock was missing here. */
  reallocate(itemId) {
    const waiting = this.db.all(`SELECT oi.*, o.fulfillment_status FROM order_items oi
      JOIN orders o ON o.id=oi.order_id WHERE oi.item_id=? AND oi.state='oversold'
      AND o.order_status NOT IN ${DEAD} ORDER BY o.sold_at, oi.id`, itemId);
    for (const line of waiting) {
      if (this.claim(line) !== 'reserved') continue;
      const shipped = RANK[line.fulfillment_status] >= 5;
      if (shipped) this.shipLine(line);
      this.event(line.order_id, 'Stock found', shipped ? 'Counted against the earlier shipment' : 'Reserved for this order');
      if (!this.lines(line.order_id).some(l => l.state === 'oversold')) {
        this.ctx.notify.resolve(`oversold:${line.order_id}`);
      }
      this.ctx.emit('orders');
    }
  }
  /** Repair inconsistent v3 reservations once, including after an old backup is restored. */
  reconcileStock() {
    if (this.ctx.settings.raw('stock_reconciled_v3')) return;
    this.db.tx(() => {
      const affected = this.db.all(`SELECT DISTINCT o.* FROM orders o JOIN order_items oi ON oi.order_id=o.id
        WHERE (oi.state='reserved' AND o.fulfillment_status IN ('shipped','in_transit','delivered','exception'))
        OR (oi.state IN ('reserved','oversold','unmatched') AND o.payment_status='refunded'
            AND o.fulfillment_status IN ('awaiting_payment','ready','packing','packed','label_created'))`);
      const items = new Set();
      for (const order of affected) {
        const shipped = RANK[order.fulfillment_status] >= 5;
        for (const line of this.lines(order.id)) {
          if (!['reserved', 'oversold', 'unmatched'].includes(line.state)) continue;
          if (shipped && line.state === 'reserved') this.shipLine(line);
          if (!shipped) this.releaseLine(line);
          if (line.item_id) items.add(line.item_id);
        }
        if (!shipped) {
          this.set(order.id, { order_status: 'canceled', payout_status: 'not_eligible', ship_by: null });
          this.ctx.listings.markRestorable(order.id);
          this.settleNotes(order.id);
        }
        this.event(order.id, 'Reconciled stock', shipped ? 'Shipment counted' : 'Refund released the reservation');
      }
      for (const item of items) this.reallocate(item);
      this.ctx.settings.setRaw('stock_reconciled_v3', true);
    });
  }
  findItem(mp, line) {
    if (line.item_id) return { item_id: line.item_id, listing: line.listing_id ? this.db.get('SELECT * FROM listings WHERE id=?', line.listing_id) : this.ctx.listings.open(line.item_id, mp) };
    if (line.external_listing_id) { const l = this.db.get("SELECT * FROM listings WHERE marketplace=? AND external_id=? ORDER BY status IN ('delisted','sold'), id DESC LIMIT 1", mp, String(line.external_listing_id)); if (l) return { item_id: l.item_id, listing: l }; }
    if (line.sku) { const r = this.db.all('SELECT id FROM items WHERE sku=? COLLATE NOCASE OR internal_id=? COLLATE NOCASE ORDER BY archived_at IS NOT NULL, quantity-reserved DESC', line.sku, line.sku); if (r.length) return { item_id: r[0].id, listing: this.ctx.listings.open(r[0].id, mp) }; } return { item_id: null, listing: null };
  }

  /* ---------- new and changed orders ---------- */
  ingest(mp, n, { importId = null, history = false, quiet = false, manual = false } = {}) {
    if (!MARKETS[mp]) throw new AppError('Unknown marketplace'); if (!n.external_id) throw new AppError('An order needs an order number.');
    return this.db.tx(() => {
      const ext = String(n.external_id), ex = this.db.get('SELECT * FROM orders WHERE marketplace=? AND external_id=?', mp, ext); if (ex) return { order: this.merge(ex, n), created: false };
      const found = (n.lines || []).map(line => {
        const quantity = Number(line.quantity ?? 1);
        if (!Number.isSafeInteger(quantity) || quantity < 1) throw new AppError('Quantity must be a positive whole number.');
        return { ...line, ...this.findItem(mp, line), quantity, unit_price: line.unit_price ?? 0 };
      });
      const twin = !manual && !history && this.manualTwin(mp, n, found);
      if (twin) { this.set(twin.id, { external_id: ext, url: n.url || twin.url }, 'Matched to the marketplace order', ext); return { order: this.merge(this.row(twin.id), n), created: false, matched: true }; }
      const now = nowIso(), sold = parseDate(n.sold_at) || now, pay = n.payment_status || (n.paid_at ? 'confirmed' : 'awaiting'), paid = ['confirmed', 'partially_refunded', 'refunded'].includes(pay);
      const subtotal = n.subtotal ?? found.reduce((t, l) => t + l.unit_price * l.quantity, 0), f = fees(this.ctx.pricing.rule(mp), subtotal, n.shipping_charged || 0, { local: n.local }), est = !n.fees_known && mp !== 'other'; let ful = n.fulfillment_status || (paid ? 'ready' : 'awaiting_payment'); if (paid && ful === 'awaiting_payment') ful = 'ready'; if (!paid && RANK[ful] < 5) ful = 'awaiting_payment';
      const days = this.ctx.settings.get('listing').handlingDays ?? MARKETS[mp].handlingDays;
      const shipped = RANK[ful] >= 5;
      const fullyRefunded = pay === 'refunded' || (n.refunded > 0 && n.refunded >= subtotal + (n.shipping_charged || 0));
      const canceled = n.order_status === 'canceled' || (fullyRefunded && !shipped);
      const returned = !canceled && (n.order_status === 'returned' || fullyRefunded);
      const skipStock = history || canceled || (returned && !shipped);
      let status = 'new';
      if (canceled) status = 'canceled';
      else if (returned) status = 'returned';
      else if (['return_requested', 'disputed', 'completed'].includes(n.order_status)) status = n.order_status;
      else if (history || ful === 'delivered') status = 'completed';
      else if (!paid) status = 'reserved';
      else if (shipped) status = 'sold';
      const id = this.db.insert('orders', {
        marketplace: mp, external_id: ext, buyer: n.buyer || '', ship_to: n.ship_to || '', order_status: status, payment_status: fullyRefunded ? 'refunded' : pay, fulfillment_status: ful, payout_status: canceled || returned || !paid ? 'not_eligible' : n.payout_status || (n.payout_at ? 'received' : 'pending'), sold_at: sold, paid_at: paid ? parseDate(n.paid_at) || sold : null,
        ship_by: canceled || returned ? null : parseDate(n.ship_by) || (shipped || !days ? null : addMs(days * DAY, paid ? parseDate(n.paid_at) || sold : sold)), shipped_at: shipped ? parseDate(n.shipped_at) || sold : null, delivered_at: ful === 'delivered' ? parseDate(n.delivered_at) || sold : null, completed_at: status === 'completed' ? now : null, canceled_at: canceled ? now : null, carrier: n.carrier || '', tracking: n.tracking || '', subtotal, shipping_charged: n.shipping_charged || 0, discount: n.discount || 0, tax: n.tax || 0,
        marketplace_fee: n.marketplace_fee ?? (est ? f.marketplace : 0), processing_fee: n.processing_fee ?? (est && n.marketplace_fee == null ? f.processing : 0), fees_estimated: est && n.marketplace_fee == null ? 1 : 0, shipping_cost: n.shipping_cost || 0, other_cost: n.other_cost || 0, refunded: fullyRefunded ? Math.max(n.refunded || 0, subtotal + (n.shipping_charged || 0)) : n.refunded || 0, payout_amount: n.payout_amount ?? null, payout_at: parseDate(n.payout_at), notes: n.notes || '', url: n.url || null, meta: n.meta || {}, import_id: importId, created_at: now, updated_at: now
      });
      this.event(id, history ? 'Added from past sales' : 'Sale recorded', paid ? 'Payment confirmed' : 'Not paid yet'); let over = false, un = false; const touched = new Set();
      for (const l of found) {
        const it = l.item_id && this.ctx.inventory.row(l.item_id), lid = this.db.insert('order_items', { order_id: id, item_id: l.item_id, listing_id: l.listing?.id || null, title: l.title || it?.title || '', quantity: l.quantity, unit_price: l.unit_price, unit_cost: l.unit_cost ?? it?.purchase_cost ?? 0, state: canceled || (returned && !shipped) ? 'released' : 'history' });
        if (skipStock) continue;
        const st = this.claim(this.db.get('SELECT * FROM order_items WHERE id=?', lid)); if (st === 'oversold') over = true; if (st === 'unmatched') un = true; if (st === 'reserved' && shipped) this.shipLine(this.db.get('SELECT * FROM order_items WHERE id=?', lid)); if (l.item_id) touched.add(l.item_id); if (l.listing) this.soldHere(l.listing, l.quantity, id, paid);
      }
      this.ctx.audit.log('sale', 'orders', id, `${history ? 'Added past sale' : 'New sale'} on ${name(mp)}`, { actor: importId ? 'import' : ext.startsWith('M-') ? 'you' : name(mp) }); if (!skipStock) { for (const i of touched) this.ctx.listings.syncItem(i, { orderId: id, sale: true }); if (!quiet && !returned) this.announce(this.row(id), { over, un }); } this.ctx.emit('orders'); this.ctx.emit('items'); return { order: this.get(id), created: true, oversold: over, unmatched: un };
    });
  }
  /** Without an order number, only reconcile the exact listing the seller closed.
   * A shared SKU, title, or one matching line in a bundle cannot identify a sale. */
  manualTwin(mp, n, found) {
    if (found.length !== 1 || !found[0].external_listing_id) return null;
    const line = found[0], listing = line.listing;
    if (!listing || !['sold', 'reserved'].includes(listing.status)) return null;
    const orderId = J(listing.meta).sold_order;
    if (!orderId) return null;
    const order = this.db.get(`SELECT * FROM orders WHERE id=? AND marketplace=?
      AND external_id GLOB 'M-*' AND order_status NOT IN ${DEAD}`, orderId, mp);
    if (!order || order.subtotal !== (n.subtotal ?? line.quantity * line.unit_price)) return null;
    if (order.buyer && n.buyer && order.buyer.trim().toLowerCase() !== String(n.buyer).trim().toLowerCase()) return null;
    const sold = parseDate(n.sold_at) || nowIso();
    if (Math.abs(Date.parse(sold) - Date.parse(order.sold_at)) > DAY) return null;
    const lines = this.lines(order.id);
    if (lines.length !== 1 || lines[0].listing_id !== listing.id || lines[0].item_id !== line.item_id ||
        lines[0].quantity !== line.quantity || lines[0].unit_price !== line.unit_price) return null;
    return order;
  }
  /** The marketplace already lowered its own count when it sold there. */
  soldHere(l0, n, orderId, paid) {
    const LS = this.ctx.listings, l = LS.row(l0.id); if (['sold', 'draft'].includes(l.status)) return; const left = Math.max(0, (l.live_quantity ?? 1) - n); LS.meta(l.id, { sold_order: orderId });
    if (left > 0 && l.status !== 'delisted') { LS.set(l.id, { live_quantity: left }, 'Sold', `${left} left on this listing`); return; } this.ctx.jobs.cancelFor(l.id, null, 'Sold here'); LS.resolve(l.id); LS.dropApproval(l.id);
    LS.set(l.id, { status: paid ? 'sold' : 'reserved', live_quantity: 0, ended_at: paid ? nowIso() : null, verified_at: nowIso(), verified_by: 'marketplace', error: null }, paid ? 'Sold' : 'Sold, waiting for payment');
  }
  announce(o, { over, un }) {
    const N = this.ctx.notify, t = this.label(o), link = this.link(o.id), m = name(o.marketplace);
    if (over) N.send('duplicate_risk', `${t} sold more times than you have`, { body: `This ${m} order can’t be filled from stock. Cancel it on ${m}, or add stock if you have another.`, link, key: `oversold:${o.id}` });
    if (un) N.send('sync_failed', `Which item sold on ${m}?`, { body: `“${t}” isn’t linked to your inventory, so stock and other listings were not updated. Match it now.`, link, key: `unmatched:${o.id}` });
    if (RANK[o.fulfillment_status] >= 5) return; N.send('new_sale', `${t} sold on ${m}`, { body: `${money(o.subtotal)}${o.payment_status === 'confirmed' ? ', paid' : ', not paid yet. Don’t ship until payment is confirmed'}.`, link, key: `sale:${o.id}` });
    if (['awaiting', 'pending', 'failed'].includes(o.payment_status)) this.unpaidNote(o); else this.readyNote(o);
  }
  unpaidNote(o) { this.ctx.notify.send('unpaid', `Waiting for payment: ${this.label(o)}`, { body: `${money(o.subtotal)} on ${name(o.marketplace)}. Don’t ship yet.`, link: this.link(o.id), key: `unpaid:${o.id}` }); }
  readyNote(o) { this.ctx.notify.send('ready_to_ship', `Ready to ship: ${this.label(o)}`, { body: o.ship_by ? `Ship by ${new Date(o.ship_by).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}.` : '', link: this.link(o.id), key: `ship:${o.id}` }); }
  settleNotes(id, keys = ['unpaid', 'ship', 'ship_soon', 'ship_overdue', 'oversold', 'unmatched', 'sale']) { for (const k of keys) this.ctx.notify.resolve(`${k}:${id}`); }
  /** Newer facts from the marketplace. Status only moves forward, and the seller's own notes and costs are never overwritten. */
  merge(o, n) {
    const id = o.id, p = {}; if (o.order_status === 'canceled') return this.get(id); for (const k of ['buyer', 'ship_to', 'url']) if (n[k] && n[k] !== o[k]) p[k] = n[k]; if (n.tracking && !o.tracking) { p.tracking = n.tracking; p.carrier = n.carrier || o.carrier; }
    if (n.fees_known) { if (n.marketplace_fee != null) p.marketplace_fee = n.marketplace_fee; if (n.processing_fee != null) p.processing_fee = n.processing_fee; else if (o.fees_estimated) p.processing_fee = 0; p.fees_estimated = 0; } for (const k of ['subtotal', 'shipping_charged', 'discount', 'tax']) if (n[k] != null && n[k] !== o[k]) p[k] = n[k]; if (n.shipping_cost && !o.shipping_cost) p.shipping_cost = n.shipping_cost; if (n.ship_by && RANK[o.fulfillment_status] < 5) p.ship_by = parseDate(n.ship_by);
    const ch = Object.keys(p).filter(k => String(p[k]) !== String(o[k] ?? '')); if (ch.length) this.set(id, Object.fromEntries(ch.map(k => [k, p[k]])));
    if (n.order_status === 'canceled') {
      if (RANK[o.fulfillment_status] < 5) return this.cancel(id, { by: name(o.marketplace) });
      const current = this.row(id);
      const remaining = current.subtotal + current.shipping_charged - current.refunded;
      if (remaining > 0 && current.payment_status !== 'refunded') {
        this.refund(id, { amount: remaining, by: name(o.marketplace) });
      }
      return this.get(id);
    }
    if (['confirmed', 'partially_refunded', 'refunded'].includes(n.payment_status) && ['awaiting', 'pending', 'failed'].includes(o.payment_status)) this.pay(id, { at: n.paid_at, by: name(o.marketplace) }); else if (['pending', 'failed'].includes(n.payment_status) && ['awaiting', 'pending', 'failed'].includes(o.payment_status) && n.payment_status !== o.payment_status) this.set(id, { payment_status: n.payment_status }, n.payment_status === 'failed' ? 'Payment failed' : 'Payment is processing');
    const c = this.row(id), r = RANK[n.fulfillment_status] ?? 0; if (r >= 5 && RANK[c.fulfillment_status] < 5) { if (c.payment_status === 'confirmed' || c.payment_status === 'partially_refunded') this.ship(id, { carrier: n.carrier, tracking: n.tracking, at: n.shipped_at, push: false, force: true, by: name(o.marketplace) }); }
    if (r === 7 && RANK[this.row(id).fulfillment_status] !== 7 && RANK[this.row(id).fulfillment_status] >= 5) this.deliver(id, { at: n.delivered_at }); else if (r === 6 && this.row(id).fulfillment_status !== n.fulfillment_status && RANK[this.row(id).fulfillment_status] < 7 && RANK[this.row(id).fulfillment_status] >= 5) this.set(id, { fulfillment_status: n.fulfillment_status }, n.fulfillment_status === 'exception' ? 'Delivery problem' : 'In transit');
    const current = this.row(id);
    const refunded = n.payment_status === 'refunded'
      ? Math.max(n.refunded || 0, current.subtotal + current.shipping_charged)
      : n.refunded || 0;
    if (refunded > current.refunded) this.refund(id, { amount: refunded - current.refunded, by: name(o.marketplace) });
    if (['return_requested', 'disputed'].includes(n.order_status) && !this.db.get("SELECT 1 x FROM cases WHERE order_id=? AND status='open'", id) && !this.db.get('SELECT 1 x FROM cases WHERE order_id=? AND kind=?', id, n.order_status === 'disputed' ? 'dispute' : 'return')) this.openCase(id, { kind: n.order_status === 'disputed' ? 'dispute' : 'return', reason: n.case_reason || '' });
    if (n.payout_status && n.payout_status !== this.row(id).payout_status && this.row(id).payout_status !== 'received' && this.row(id).payout_status !== 'not_eligible') this.payout(id, { status: n.payout_status, amount: n.payout_amount, at: n.payout_at }); return this.get(id);
  }
  /** A sale entered by hand: in person, or on a marketplace Backroom can't read. */
  create(b) {
    return this.db.tx(() => {
      const requestId = b.request_id;
      let fingerprint;
      if (requestId != null) {
        if (typeof requestId !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(requestId)) {
          throw new AppError('Invalid sale request number.');
        }
        fingerprint = sha256(JSON.stringify(b));
        const saved = this.db.get('SELECT * FROM sale_requests WHERE request_id=?', requestId);
        if (saved) {
          if (saved.fingerprint !== fingerprint) {
            throw new AppError('The earlier sale was saved. Open it to make changes.', 409, { code: 'exists', order_id: saved.order_id });
          }
          return this.get(saved.order_id);
        }
      }
      const mp = b.marketplace || 'other', paid = b.paid !== false;
      const externalId = String(b.external_id || '').trim();
      if (externalId) {
        const existing = this.db.get('SELECT id FROM orders WHERE marketplace=? AND external_id=?', mp, externalId);
        if (existing) throw new AppError('That order number is already recorded.', 409, { code: 'exists', order_id: existing.id });
      }
      if ((b.handed_over || b.shipped) && !paid) {
        throw new AppError('Confirm payment before marking the order as handed over.', 409, { code: 'unpaid' });
      }

      const input = b.lines?.length ? b.lines : [{
        item_id: b.item_id, title: b.title, quantity: b.quantity, unit_price: b.price ?? b.unit_price
      }];
      const totals = new Map();
      const lines = input.map(line => {
        const quantity = Number(line.quantity ?? 1);
        if (!Number.isSafeInteger(quantity) || quantity < 1) throw new AppError('Quantity must be a positive whole number.');
        const unit_price = cents(line.unit_price, 'Sale price', { nullable: false });
        const item_id = line.item_id == null ? null : Number(line.item_id);
        if (item_id != null) {
          if (!Number.isSafeInteger(item_id) || item_id < 1) throw new AppError('Choose an inventory item.');
          totals.set(item_id, (totals.get(item_id) || 0) + quantity);
        }
        return { ...line, item_id, unit_price, quantity };
      });
      for (const [id, quantity] of totals) {
        const item = this.ctx.inventory.row(id), available = item.quantity - item.reserved;
        if (quantity <= available) continue;
        if (!b.allow_oversell) {
          throw new AppError(`Only ${available} of ${item.title} ${available === 1 ? 'is' : 'are'} available.`, 409, { code: 'unavailable' });
        }
        if (b.handed_over || b.shipped) {
          throw new AppError('Add the missing stock first, or turn off “Already handed over” to save this as an unfilled order.', 409, { code: 'oversold' });
        }
      }

      const amounts = {};
      for (const key of ['shipping_charged', 'shipping_cost', 'discount', 'tax', 'other_cost']) {
        amounts[key] = cents(b[key], 'Amount') ?? 0;
      }
      const fee = cents(b.marketplace_fee, 'Fee'), processing = cents(b.processing_fee, 'Fee');
      const sold = b.sold_at || nowIso();
      const { order } = this.ingest(mp, {
        ...amounts, external_id: externalId || `M-${token(6)}`, buyer: b.buyer, ship_to: b.ship_to,
        sold_at: sold, paid_at: paid ? b.paid_at || sold : null, payment_status: paid ? 'confirmed' : 'awaiting',
        ship_by: b.ship_by, notes: b.notes, url: b.url, local: b.local,
        marketplace_fee: fee ?? undefined, processing_fee: processing ?? (fee != null ? 0 : undefined), lines
      }, { quiet: mp === 'other', manual: true });
      if (b.handed_over || b.shipped) {
        this.ship(order.id, { push: false, shipping_cost: amounts.shipping_cost, carrier: b.carrier, tracking: b.tracking, at: b.sold_at });
        if (b.handed_over) {
          this.deliver(order.id);
          if (mp === 'other') this.payout(order.id, { status: 'received', at: b.sold_at, quiet: true });
        }
      }
      if (requestId) this.db.insert('sale_requests', { request_id: requestId, fingerprint, order_id: order.id });
      return this.get(order.id);
    });
  }
  patch(id, b) {
    return this.db.tx(() => {
      const o = this.row(id), p = {};
      if (b.confirm_estimate && !o.fees_estimated) throw new AppError('The fees have already been updated. Refresh the report.', 409);
      for (const k of ['notes', 'carrier', 'tracking', 'buyer', 'ship_to', 'label_url', 'label_file', 'url']) if (b[k] !== undefined) p[k] = String(b[k] ?? '').slice(0, 10000); for (const k of ['label_url', 'url']) if (p[k] && !/^https?:\/\//i.test(p[k])) throw new AppError('Use a full web address that starts with https://');
      for (const k of ['shipping_cost', 'marketplace_fee', 'processing_fee', 'other_cost', 'shipping_charged', 'tax', 'discount', 'subtotal']) if (b[k] !== undefined) p[k] = cents(b[k], 'Amount') ?? 0; if (p.marketplace_fee !== undefined || p.processing_fee !== undefined) p.fees_estimated = 0; if (b.ship_by !== undefined) p.ship_by = b.ship_by ? parseDate(b.ship_by) : null;
      if (b.fulfillment_status !== undefined && b.fulfillment_status !== o.fulfillment_status) { const s = b.fulfillment_status; if (!(s in RANK) || s === 'awaiting_payment') throw new AppError('Choose a valid shipping step.'); if (o.order_status === 'canceled') throw new AppError('This order was canceled.'); if (RANK[o.fulfillment_status] < 1) throw new AppError('This order isn’t paid yet. Confirm payment before packing it.', 409, { code: 'unpaid' }); if (s === 'shipped') return this.ship(id, b); if (s === 'delivered') return this.deliver(id); const was = RANK[o.fulfillment_status] >= 5, is = RANK[s] >= 5; if (was !== is) throw new AppError(is ? 'Mark it shipped first.' : 'It already shipped, so it can’t go back to packing.'); p.fulfillment_status = s; if (!is && o.order_status === 'new') p.order_status = 'sold'; }
      const ch = Object.keys(p).filter(k => String(p[k] ?? '') !== String(o[k] ?? '')); if (!ch.length) return this.get(id); const after = Object.fromEntries(ch.map(k => [k, p[k]])), before = Object.fromEntries(ch.map(k => [k, o[k]])); this.set(id, after, after.fulfillment_status ? { ready: 'Back to ready', packing: 'Packing', packed: 'Packed', label_created: 'Label created', in_transit: 'In transit', exception: 'Delivery problem' }[after.fulfillment_status] : 'Details edited', ch.filter(k => !k.includes('status')).join(', ').replace(/_/g, ' ')); this.ctx.audit.log('edit', 'orders', id, `Edited order ${o.external_id}`, { before, after, undoable: true }); if (after.ship_by !== undefined) this.settleNotes(id, ['ship_soon', 'ship_overdue']); return this.get(id);
    });
  }

  /* ---------- payment ---------- */
  pay(id, { at, status, by = 'you' } = {}) {
    return this.db.tx(() => {
      const o = this.row(id); if (['canceled', 'returned'].includes(o.order_status)) throw new AppError('This order is closed.', 409); if (status && ['pending', 'failed', 'awaiting'].includes(status)) { if (o.paid_at) throw new AppError('Payment was already confirmed.', 409); this.set(id, { payment_status: status }, status === 'failed' ? 'Payment failed' : status === 'pending' ? 'Payment is processing' : 'Waiting for payment'); return this.get(id); } if (!['awaiting', 'pending', 'failed'].includes(o.payment_status)) return this.get(id); const when = parseDate(at) || nowIso(), days = this.ctx.settings.get('listing').handlingDays ?? MARKETS[o.marketplace].handlingDays;
      this.set(id, { payment_status: 'confirmed', paid_at: when, payout_status: o.payout_status === 'not_eligible' ? 'pending' : o.payout_status, ...(o.order_status === 'reserved' ? { order_status: 'new' } : {}), ...(o.fulfillment_status === 'awaiting_payment' ? { fulfillment_status: 'ready', ship_by: days ? addMs(days * DAY, when) : o.ship_by } : {}) }, 'Payment confirmed', by === 'you' ? 'You confirmed it' : `Reported by ${by}`);
      for (const l of this.db.all("SELECT l.id FROM listings l JOIN order_items oi ON oi.listing_id=l.id WHERE oi.order_id=? AND l.status='reserved'", id)) this.ctx.listings.set(l.id, { status: 'sold', ended_at: nowIso() }, 'Sold', 'Payment confirmed'); this.ctx.notify.resolve(`unpaid:${id}`); const n = this.row(id); this.ctx.notify.send('payment_received', `Payment received: ${this.label(n)}`, { body: `${money(n.subtotal + n.shipping_charged)} on ${name(n.marketplace)}.`, link: this.link(id), key: `paid:${id}` }); if (PRESHIP.includes(n.fulfillment_status)) this.readyNote(n); return this.get(id);
    });
  }

  /* ---------- shipping ---------- */
  ship(id, { carrier, tracking, shipping_cost, at, push = true, force = false, by = 'you' } = {}) {
    return this.db.tx(() => {
      const o = this.row(id); if (o.order_status === 'canceled') throw new AppError('This order was canceled, so don’t ship it.', 409); if (RANK[o.fulfillment_status] >= 5) { if (tracking !== undefined || carrier !== undefined || shipping_cost !== undefined) return this.patch(id, { tracking, carrier, shipping_cost }); return this.get(id); }
      if (!['confirmed', 'partially_refunded'].includes(o.payment_status) && !force) throw new AppError('This order isn’t paid yet. Confirm payment before you ship it.', 409, { code: 'unpaid' }); const lines = this.lines(id); if (lines.some(l => l.state === 'oversold') && !force) throw new AppError('You don’t have stock for everything in this order. Add stock or cancel it.', 409, { code: 'oversold' }); for (const l of lines) if (l.state === 'reserved') this.shipLine(l);
      const p = { fulfillment_status: 'shipped', shipped_at: parseDate(at) || nowIso(), ...(['new', 'reserved'].includes(o.order_status) ? { order_status: 'sold' } : {}) }; if (carrier) p.carrier = String(carrier).slice(0, 80); if (tracking) p.tracking = String(tracking).trim().slice(0, 120); if (shipping_cost !== undefined && shipping_cost !== null && shipping_cost !== '') p.shipping_cost = cents(shipping_cost, 'Shipping cost');
      this.set(id, p, 'Shipped', [p.carrier || o.carrier, p.tracking || o.tracking].filter(Boolean).join(' ')); this.settleNotes(id); this.ctx.emit('items'); if (by === 'you') this.ctx.audit.log('ship', 'orders', id, `Shipped ${this.label(o)}`); if (push && !o.external_id.startsWith('M-') && this.ctx.connections.can(o.marketplace, 'ship')) this.ctx.jobs.add('ship', { marketplace: o.marketplace, order_id: id, dedupe: `ship:${id}`, priority: 3, payload: { carrier: p.carrier || o.carrier, tracking: p.tracking || o.tracking } }); return this.get(id);
    });
  }
  deliver(id, { at } = {}) { const o = this.row(id); if (RANK[o.fulfillment_status] < 5) throw new AppError('Mark it shipped first.', 409); if (o.fulfillment_status === 'delivered') return this.get(id); this.set(id, { fulfillment_status: 'delivered', delivered_at: parseDate(at) || nowIso(), ...(o.order_status === 'sold' ? { order_status: 'completed', completed_at: nowIso() } : {}) }, 'Delivered'); return this.get(id); }

  /* ---------- cancel, refund, returns ---------- */
  cancel(id, { restoreListings = false, reason = '', by = 'you' } = {}) {
    const r = this.db.tx(() => {
      const o = this.row(id); if (o.order_status === 'canceled') return { items: [], ids: this.ctx.listings.markRestorable(id) }; if (RANK[o.fulfillment_status] >= 5) throw new AppError('This already shipped. Record a refund or return instead.', 409, { code: 'shipped' }); const lines = this.lines(id), items = new Set(lines.filter(l => l.item_id).map(l => l.item_id)); for (const l of lines) if (l.state !== 'released') this.releaseLine(l);
      const paid = ['confirmed', 'partially_refunded'].includes(o.payment_status); this.set(id, { order_status: 'canceled', canceled_at: nowIso(), payout_status: 'not_eligible', ...(paid ? { payment_status: 'refunded', refunded: o.subtotal + o.shipping_charged } : {}) }, 'Canceled', reason || (by === 'you' ? 'You canceled it' : `Canceled on ${by}`)); this.settleNotes(id); this.ctx.jobs; for (const j of this.db.all("SELECT id FROM jobs WHERE order_id=? AND type='ship' AND status IN ('queued','needs_you','blocked')", id)) this.ctx.jobs.close(j.id, 'cancelled', 'Order canceled'); for (const l of this.db.all("SELECT l.id FROM listings l JOIN order_items oi ON oi.listing_id=l.id WHERE oi.order_id=? AND l.status='reserved'", id)) this.ctx.listings.set(l.id, { status: 'sold', ended_at: nowIso() }, 'Sale canceled');
      const ids = this.ctx.listings.markRestorable(id); for (const i of items) this.ctx.listings.syncItem(i); this.ctx.audit.log('cancel', 'orders', id, `Canceled order for ${this.label(o)}`, { actor: by }); if (ids.length && !restoreListings) this.ctx.notify.send('needs_you', `${this.label(o)} is available again`, { body: `The order was canceled. Put back ${ids.length} listing${ids.length > 1 ? 's' : ''}?`, link: this.link(id), key: `restore:${id}` }); this.ctx.emit('items'); return { ids };
    }); const out = this.get(id); if (restoreListings && r.ids?.length) out.restored = this.ctx.listings.restore(r.ids); return out;
  }
  refund(id, { amount, restock = false, by = 'you', reason = '' } = {}) {
    return this.db.tx(() => {
      const o = this.row(id); if (['awaiting', 'pending', 'failed'].includes(o.payment_status)) throw new AppError('This order was never paid, so there’s nothing to refund. Cancel it instead.', 409); const max = o.subtotal + o.shipping_charged + o.tax - o.refunded, a = amount == null || amount === '' ? Math.max(0, o.subtotal + o.shipping_charged - o.refunded) : cents(amount, 'Refund', { nullable: false }); if (a > max) throw new AppError(`The most you can refund is ${money(max)}.`); if (a === 0 && !restock) throw new AppError('Enter a refund amount.'); const total = o.refunded + a, full = total >= o.subtotal + o.shipping_charged, shipped = RANK[o.fulfillment_status] >= 5;
      this.set(id, { refunded: total, payment_status: full ? 'refunded' : total ? 'partially_refunded' : o.payment_status, ...(full && o.payout_status !== 'received' ? { payout_status: 'not_eligible' } : {}), ...(full && (shipped || restock) ? { order_status: 'returned' } : full ? { order_status: 'canceled', canceled_at: nowIso() } : {}) }, full ? 'Refunded in full' : a ? 'Partly refunded' : 'Returned to stock', [a ? money(a) : '', reason].filter(Boolean).join('. '));
      const items = new Set(); if (restock) for (const l of this.lines(id)) if (l.item_id && l.state === 'shipped') { const it = this.ctx.inventory.row(l.item_id); this.updateStock(it, { quantity: it.quantity + l.quantity, sold_count: Math.max(0, it.sold_count - l.quantity) }); this.db.update('order_items', l.id, { state: 'returned', restocked_at: nowIso() }); items.add(l.item_id); } if (full && !shipped) for (const l of this.lines(id)) if (['reserved', 'oversold', 'unmatched'].includes(l.state)) { if (l.item_id) items.add(l.item_id); this.releaseLine(l); }
      this.ctx.notify.resolve(`return-review:${id}`);
      if (full || restock) { this.settleNotes(id); this.ctx.listings.markRestorable(id); } for (const i of items) this.ctx.listings.syncItem(i); if (a) this.ctx.notify.send('refund', `Refunded ${money(a)}`, { body: `${this.label(o)} on ${name(o.marketplace)}.`, link: this.link(id), key: `refund:${id}:${total}` }); this.ctx.audit.log('refund', 'orders', id, `Refunded ${money(a)} on ${this.label(o)}`, { actor: by }); this.ctx.emit('items'); return this.get(id);
    });
  }
  payout(id, { status = 'received', amount, at, ref, quiet = false } = {}) {
    const o = this.row(id); if (!['not_eligible', 'pending', 'processing', 'received', 'on_hold', 'failed'].includes(status)) throw new AppError('Choose a valid payout status.'); if (['awaiting', 'pending', 'failed'].includes(o.payment_status) && status !== 'not_eligible') throw new AppError('This order isn’t paid yet, so it can’t have a payout.', 409, { code: 'unpaid' }); const a = amount == null || amount === '' ? null : cents(amount, 'Payout', { min: -1e9 }), p = { payout_status: status }; if (status === 'received') { p.payout_amount = a ?? o.payout_amount ?? Orders.expected(o); p.payout_at = parseDate(at) || nowIso(); } else { if (a != null) p.payout_amount = a; if (o.payout_status === 'received') p.payout_at = null; } if (ref !== undefined) p.payout_ref = String(ref || '').slice(0, 200);
    this.set(id, p, { received: 'Payout received', processing: 'Payout on its way', on_hold: 'Payout on hold', failed: 'Payout failed', pending: 'Payout pending', not_eligible: 'No payout due' }[status], p.payout_amount != null ? money(p.payout_amount) : ''); if (status === 'received' && !quiet) this.ctx.notify.send('payout_received', `Payout received: ${money(p.payout_amount)}`, { body: `${this.label(o)} on ${name(o.marketplace)}.`, link: this.link(id), key: `payout:${id}` }); else if (['on_hold', 'failed'].includes(status)) this.ctx.notify.send('payout_pending', status === 'failed' ? 'A payout failed' : 'A payout is on hold', { body: `${this.label(o)} on ${name(o.marketplace)}.`, link: this.link(id), key: `payout:${id}`, priority: 'high' }); return this.get(id);
  }
  openCase(id, { kind = 'return', reason = '', amount = 0, respond_by } = {}) {
    if (!['return', 'dispute'].includes(kind)) throw new AppError('Choose return or dispute.'); const o = this.row(id); if (this.db.get("SELECT 1 x FROM cases WHERE order_id=? AND kind=? AND status='open'", id, kind)) throw new AppError(`This order already has an open ${kind}.`, 409); if (o.order_status === 'canceled') throw new AppError('This order was canceled.', 409); this.db.insert('cases', { order_id: id, kind, reason: String(reason).slice(0, 2000), amount: cents(amount, 'Amount') ?? 0, respond_by: parseDate(respond_by), opened_at: nowIso() }); this.set(id, { order_status: kind === 'dispute' ? 'disputed' : 'return_requested', meta: { ...J(o.meta), before_case: ['return_requested', 'disputed'].includes(o.order_status) ? J(o.meta).before_case : o.order_status }, ...(kind === 'dispute' && o.payout_status !== 'received' ? { payout_status: 'on_hold' } : {}) }, kind === 'dispute' ? 'Dispute opened' : 'Return requested', reason);
    this.ctx.notify.send(kind === 'dispute' ? 'dispute' : 'return_requested', `${kind === 'dispute' ? 'Dispute opened' : 'Return requested'}: ${this.label(o)}`, { body: reason || `On ${name(o.marketplace)}.`, link: this.link(id), key: `case:${kind}:${id}` }); return this.get(id);
  }
  closeCase(caseId, { outcome = '', refund, restock = false } = {}) {
    return this.db.tx(() => { const c = this.db.get('SELECT * FROM cases WHERE id=?', caseId); if (!c) throw new AppError('That case doesn’t exist.', 404); if (c.status !== 'open') throw new AppError('That case is already closed.', 409); this.db.update('cases', caseId, { status: 'closed', closed_at: nowIso(), outcome: String(outcome).slice(0, 500) }); this.ctx.notify.resolve(`case:${c.kind}:${c.order_id}`); this.event(c.order_id, c.kind === 'dispute' ? 'Dispute closed' : 'Return closed', outcome); const still = this.db.get("SELECT kind FROM cases WHERE order_id=? AND status='open'", c.order_id); if (refund || restock) this.refund(c.order_id, { amount: refund || 0, restock }); const o = this.row(c.order_id); if (['return_requested', 'disputed'].includes(o.order_status)) this.set(o.id, { order_status: still ? (still.kind === 'dispute' ? 'disputed' : 'return_requested') : restock ? 'returned' : J(o.meta).before_case || 'completed', ...(c.kind === 'dispute' && o.payout_status === 'on_hold' && !still ? { payout_status: 'pending' } : {}) }); return this.get(c.order_id); });
  }
  bulk(ids, action, data = {}) {
    if (!ids?.length) throw new AppError('Choose at least one order.'); const f = { pay: i => this.pay(i, data), ship: i => this.ship(i, data[i] || data.byId?.[i] || data), deliver: i => this.deliver(i), packing: i => this.patch(i, { fulfillment_status: 'packing' }), packed: i => this.patch(i, { fulfillment_status: 'packed' }), ready: i => this.patch(i, { fulfillment_status: 'ready' }), label_created: i => this.patch(i, { fulfillment_status: 'label_created' }), payout: i => this.payout(i, { status: 'received', ...data }), cancel: i => this.cancel(i, data) }[action]; if (!f) throw new AppError('Unknown action.'); const out = { done: 0, skipped: [] };
    for (const i of ids) try { f(i); out.done++; } catch (e) { if (!(e instanceof AppError)) throw e; out.skipped.push({ id: i, title: this.db.get('SELECT id FROM orders WHERE id=?', i) ? this.label(this.row(i)) : '', reason: e.message }); } return out;
  }
  matchLine(lineId, itemId) {
    return this.db.tx(() => { const l = this.db.get('SELECT * FROM order_items WHERE id=?', lineId); if (!l) throw new AppError('That order line doesn’t exist.', 404); const o = this.row(l.order_id), it = this.ctx.inventory.row(itemId); if (['reserved', 'shipped'].includes(l.state)) throw new AppError('This is already linked to an item.', 409); const list = this.ctx.listings.open(itemId, o.marketplace); this.db.update('order_items', lineId, { item_id: itemId, listing_id: l.listing_id || list?.id || null, unit_cost: l.cost_verified ? l.unit_cost : it.purchase_cost, title: l.title || it.title }); this.event(o.id, 'Matched to inventory', it.title); if (['history', 'released', 'returned'].includes(l.state)) { this.ctx.emit('orders'); return this.get(o.id); }
      const st = this.claim(this.db.get('SELECT * FROM order_items WHERE id=?', lineId)); if (st === 'reserved' && RANK[o.fulfillment_status] >= 5) this.shipLine(this.db.get('SELECT * FROM order_items WHERE id=?', lineId)); if (list) this.soldHere(list, l.quantity, o.id, !!o.paid_at); if (!this.lines(o.id).some(x => x.state === 'unmatched')) this.ctx.notify.resolve(`unmatched:${o.id}`); if (st === 'oversold') this.announce({ ...o, fulfillment_status: 'shipped' }, { over: true }); this.ctx.listings.syncItem(itemId, { orderId: o.id, sale: true }); this.ctx.emit('orders'); this.ctx.emit('items'); return this.get(o.id); });
  }
  /** Best guesses for an unmatched line, for the "Which item sold?" picker. */
  suggestMatch(lineId) { const l = this.db.get('SELECT * FROM order_items WHERE id=?', lineId); if (!l) throw new AppError('That order line doesn’t exist.', 404); return this.db.all('SELECT id, title, sku, quantity-reserved available, (SELECT file FROM photos WHERE item_id=items.id ORDER BY position LIMIT 1) photo FROM items WHERE archived_at IS NULL').map(i => ({ ...i, score: similarity(i.title, l.title) })).filter(i => i.score > 0.3).sort((a, b) => b.score - a.score).slice(0, 8); }
  query({ queue = 'all', search, marketplace, from, to, sort, order_status, payment_status, fulfillment_status, payout_status, item_id, limit = 50, offset = 0 } = {}) {
    const w = [], p = []; if (marketplace) { w.push('o.marketplace=?'); p.push(marketplace); } const base = w.length ? w.join(' AND ') : '1=1', bp = [...p]; const Q = { ...QUEUES, overdue: overdue() }; if (!Q[queue]) throw new AppError('Unknown order view'); w.push(`(${Q[queue]})`);
    if (from) { w.push('o.sold_at>=?'); p.push(from.length === 10 ? new Date(`${from}T00:00:00`).toISOString() : from); } if (to) { w.push('o.sold_at<=?'); p.push(to.length === 10 ? new Date(`${to}T23:59:59.999`).toISOString() : to); } for (const [k, v] of Object.entries({ order_status, payment_status, fulfillment_status, payout_status })) if (v) { w.push(`o.${k}=?`); p.push(v); } if (item_id) { w.push('EXISTS (SELECT 1 FROM order_items x WHERE x.order_id=o.id AND x.item_id=?)'); p.push(+item_id); }
    for (const t of normText(search).split(' ').filter(Boolean)) { w.push("(lower(o.external_id)||' '||lower(o.buyer)||' '||lower(o.tracking)||' '||lower(o.ship_to)||' '||lower(o.notes)||' '||coalesce((SELECT group_concat(lower(x.title)||' '||lower(coalesce(i.sku,''))||' '||lower(coalesce(i.title,''))||' '||lower(coalesce(i.internal_id,'')),' ') FROM order_items x LEFT JOIN items i ON i.id=x.item_id WHERE x.order_id=o.id),'')) LIKE ?"); p.push(`%${t}%`); }
    const W = w.join(' AND '), S = { newest: 'o.sold_at DESC, o.id DESC', oldest: 'o.sold_at, o.id', ship_by: 'o.ship_by IS NULL, o.ship_by, o.id', amount: 'o.subtotal DESC' }[sort] || (['ship', 'overdue'].includes(queue) ? 'o.ship_by IS NULL, o.ship_by, o.id' : 'o.sold_at DESC, o.id DESC'), one = this.db.get(`SELECT count(*) n ${['ship', 'unpaid', 'overdue', 'returns', 'payouts', 'transit', 'problems'].map(k => `, coalesce(sum(CASE WHEN ${Q[k]} THEN 1 ELSE 0 END),0) ${k}`).join('')} FROM orders o WHERE ${base}`, ...bp), { n, ...counts } = one;
    return { total: this.db.get(`SELECT count(*) n FROM orders o WHERE ${W}`, ...p).n, counts: { ...counts, all: n }, orders: this.db.all(`SELECT o.* FROM orders o WHERE ${W} ORDER BY ${S} LIMIT ? OFFSET ?`, ...p, Math.min(+limit || 50, 500), +offset || 0).map(o => ({ ...this.shape(o), title: this.label(o), lines: this.withLines(o) })) };
  }
  /** Called by the deadline automations. Resolves itself once the order ships. */
  remindDeadlines({ hours = 24 } = {}) {
    let n = 0; for (const o of this.db.all(`SELECT o.* FROM orders o WHERE ${QUEUES.ship} AND o.ship_by IS NOT NULL AND o.ship_by<?`, addMs(hours * 36e5))) { const late = o.ship_by < nowIso(), t = this.label(o); n++; if (late) { this.ctx.notify.resolve(`ship_soon:${o.id}`); this.ctx.notify.send('ship_overdue', `Overdue: ${t}`, { body: `It should have shipped by ${new Date(o.ship_by).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })} on ${name(o.marketplace)}.`, link: this.link(o.id), key: `ship_overdue:${o.id}` }); } else this.ctx.notify.send('ship_soon', `Ship soon: ${t}`, { body: `Due ${new Date(o.ship_by).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })} on ${name(o.marketplace)}.`, link: this.link(o.id), key: `ship_soon:${o.id}` }); } return n;
  }
  remindUnpaid({ hours = 0 } = {}) { const r = this.db.all(`SELECT o.* FROM orders o WHERE ${QUEUES.unpaid} AND o.sold_at<?`, addMs(-hours * 36e5)); for (const o of r) this.unpaidNote(o); return r.length; }
}
