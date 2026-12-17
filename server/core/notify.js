import { J, nowIso, MIN } from '../lib/util.js';
import { inQuiet } from './settings.js';
import { sendMail } from '../lib/smtp.js';
/** category: [label, priority, stays until resolved or acknowledged] */
export const CATEGORIES = {
  new_sale: ['New sale', 'high'], unpaid: ['Sold but not paid', 'high'], payment_received: ['Payment received', 'normal'], ready_to_ship: ['Ready to ship', 'normal'],
  ship_soon: ['Shipping deadline approaching', 'high'], ship_overdue: ['Shipping deadline missed', 'critical', true], new_message: ['New buyer message', 'normal'], new_offer: ['New buyer offer', 'high'], offer_expiring: ['Offer expiring', 'high'],
  delist_ok: ['Removed after a sale', 'low'], delist_failed: ['Couldn’t remove a listing', 'critical', true], duplicate_risk: ['Duplicate sale risk', 'critical', true], connection_expired: ['Marketplace sign-in expired', 'critical', true],
  sync_failed: ['Sync failed', 'high'], return_requested: ['Return requested', 'high'], refund: ['Refund processed', 'normal'], dispute: ['Dispute opened', 'critical', true], payout_pending: ['Payout pending', 'low'], payout_received: ['Payout received', 'normal'],
  stale: ['Stale inventory', 'low'], automation_failed: ['Automation problem', 'high'], backup_failed: ['Backup failed', 'critical', true], needs_you: ['Waiting for you', 'normal'], summary: ['Summaries', 'low'], approval: ['Needs your approval', 'high'], support: ['Help requests', 'high']
};
/** Who hears about what. Anything not listed goes to everyone. Admins still see everything in the app. */
const ADMIN_ONLY = ['backup_failed', 'automation_failed', 'support'], SELLER_ONLY = ['new_sale', 'unpaid', 'payment_received', 'ready_to_ship', 'ship_soon', 'ship_overdue', 'new_message', 'new_offer', 'offer_expiring', 'refund', 'return_requested', 'payout_pending', 'payout_received', 'stale', 'delist_ok', 'approval'];
export const audience = c => ADMIN_ONLY.includes(c) ? 'admin' : SELLER_ONLY.includes(c) ? 'seller' : 'both';
export class Notify {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  /** Same dedupe key while still open = one notification that counts up, not a pile of copies. */
  send(category, title, { body = '', link = '', key = null, priority } = {}) {
    const [, dp] = CATEGORIES[category]; const pref = this.ctx.settings.get('notifications'), c = pref.categories[category] || {}; priority ||= dp;
    if (c.off && priority !== 'critical') return null;
    const now = nowIso();
    if (key) { const ex = this.db.get('SELECT * FROM notifications WHERE dedupe_key=? AND dismissed_at IS NULL AND resolved_at IS NULL', key); if (ex) { const same = ex.title === title && ex.body === body; this.db.update('notifications', ex.id, { title, body, link, updated_at: now, count: same ? ex.count : ex.count + 1, ...(same ? {} : { read_at: null }) }); if (!same) this.db.run('DELETE FROM notification_people WHERE notification_id=?', ex.id); this.ctx.emit('notifications'); return ex.id; } }
    const id = this.db.insert('notifications', { category, priority, title, body, link, dedupe_key: key, created_at: now, updated_at: now, delivered: 'app' });
    this.db.afterCommit(() => {
      if (!this.db.get('SELECT 1 FROM notifications WHERE id=? AND resolved_at IS NULL', id)) return;
      this.ctx.emit('notifications', { id, category, priority, title, body, link });
      this.deliver(id, pref, c, priority).catch(() => {});
    });
    return id;
  }
  resolve(key) { const r = this.db.run('UPDATE notifications SET resolved_at=? WHERE dedupe_key=? AND resolved_at IS NULL', nowIso(), key); if (r.changes) this.ctx.emit('notifications'); }
  async deliver(id, pref, c, priority) {
    if (this.ctx.practice || (inQuiet(pref.quiet) && priority !== 'critical')) return; const n = this.db.get('SELECT * FROM notifications WHERE id=?', id); const done = ['app'];
    const errors = []; const want = ['critical', 'high'].includes(priority) || n.category === 'summary';
    const people = this.db.all('SELECT id, role, alerts FROM users').map(u => ({ ...u, alerts: J(u.alerts) })), sellers = people.filter(u => u.role === 'seller'), who = audience(n.category);
    // With a seller on board, everyday alerts go to them and the admin's phone stays quiet, unless the admin asked for that category.
    const mine = !sellers.length || who !== 'seller' || c.push === true;
    if (who !== 'admin' && want) for (const u of sellers) {
      const p = u.alerts.push, e = u.alerts.email; if (p?.on && p.topic) try { await this.push({ push: { server: pref.push.server, topic: p.topic } }, n); done.push('push:' + u.id); } catch (x) { errors.push('phone: ' + x.message); }
      if (e?.on && e.to) try { await this.email({ email: { ...pref.email, to: e.to } }, n.title, n.body); done.push('email:' + u.id); } catch (x) { errors.push('email: ' + x.message); }
    }
    if (mine && pref.push.on && pref.push.topic && (c.push ?? want)) try { await this.push(pref, n); done.push('push'); } catch (e) { errors.push('phone: ' + e.message); }
    if (mine && pref.email.on && (c.email ?? want)) try { await this.email(pref, n.title, n.body); done.push('email'); } catch (e) { errors.push('email: ' + e.message); }
    if (this.ctx.closed) return; this.db.update('notifications', id, { delivered: done.join(',') + (errors.length ? ' | failed ' + errors.join('; ') : '') });
    this.ctx.settings.setRaw('delivery_error', errors.length ? { at: nowIso(), error: errors.join('; ') } : null);
  }
  async push(pref, n) {
    const r = await fetch(pref.push.server.replace(/\/$/, ''), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ topic: pref.push.topic, title: n.title, message: n.body || n.title, priority: { critical: 5, high: 4, normal: 3, low: 2 }[n.priority] || 3 }), signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`push service answered ${r.status}`);
  }
  async email(pref, subject, text) { const pass = this.ctx.vault.open(this.ctx.settings.raw('smtp_pass')); if (!pass) throw new Error('no password saved'); await sendMail({ ...pref.email, pass: pass.p, subject: `Backroom: ${subject}`, text: text || subject }); }
  /** The person's own read/dismiss/snooze marks laid over the shared notification. */
  view(user) {
    const many = user && this.db.get('SELECT count(*) n FROM users').n > 1; if (!many) return { from: 'notifications n', r: 'n.read_at', d: 'n.dismissed_at', s: 'n.snoozed_until', extra: '', many: false };
    return { from: `notifications n LEFT JOIN notification_people p ON p.notification_id=n.id AND p.user_id=${+user.id}`, r: 'p.read_at', d: 'coalesce(p.dismissed_at, n.dismissed_at)', s: 'p.snoozed_until', extra: user.role === 'seller' ? ` AND n.category NOT IN (${ADMIN_ONLY.map(c => `'${c}'`)})` : '', many: true };
  }
  list({ filter = 'open', category, limit = 100, offset = 0 } = {}, user) {
    const now = nowIso(), V = this.view(user), w = ['1=1' + V.extra], p = []; const awake = `(${V.s} IS NULL OR ${V.s}<=?)`;
    if (filter === 'open') { w.push(`${V.d} IS NULL AND n.resolved_at IS NULL AND ${awake}`); p.push(now); } if (filter === 'unread') { w.push(`${V.r} IS NULL AND ${V.d} IS NULL AND n.resolved_at IS NULL AND ${awake}`); p.push(now); } if (filter === 'snoozed') { w.push(`${V.s}>? AND ${V.d} IS NULL`); p.push(now); } if (category) { w.push('n.category=?'); p.push(category); }
    const rows = this.db.all(`SELECT n.*, ${V.r} my_read, ${V.d} my_dismissed, ${V.s} my_snoozed FROM ${V.from} WHERE ${w.join(' AND ')} ORDER BY (n.priority='critical' AND ${V.d} IS NULL AND n.resolved_at IS NULL) DESC, n.updated_at DESC LIMIT ? OFFSET ?`, ...p, limit, offset);
    return rows.map(({ my_read, my_dismissed, my_snoozed, ...r }) => ({ ...r, read_at: my_read, dismissed_at: my_dismissed, snoozed_until: my_snoozed, label: CATEGORIES[r.category]?.[0], sticky: !!CATEGORIES[r.category]?.[2] }));
  }
  counts(user) { const V = this.view(user); return this.db.get(`SELECT count(*) unread, coalesce(sum(n.priority='critical'),0) critical FROM ${V.from} WHERE ${V.r} IS NULL AND ${V.d} IS NULL AND n.resolved_at IS NULL AND (${V.s} IS NULL OR ${V.s}<=?)${V.extra}`, nowIso()); }
  act(ids, action, minutes = 60, user) {
    const now = nowIso(), V = this.view(user); const set = { read: { read_at: now }, unread: { read_at: null }, dismiss: { dismissed_at: now, read_at: now }, snooze: { snoozed_until: new Date(Date.now() + minutes * MIN).toISOString() }, restore: { dismissed_at: null } }[action];
    for (const id of ids) {
      if (!V.many) { this.db.update('notifications', id, set); continue; }
      if (!this.db.get('SELECT 1 x FROM notifications WHERE id=?', id)) continue; this.db.run('INSERT OR IGNORE INTO notification_people (notification_id, user_id) VALUES (?,?)', id, user.id); const k = Object.keys(set); this.db.run(`UPDATE notification_people SET ${k.map(x => `${x}=?`)} WHERE notification_id=? AND user_id=?`, ...k.map(x => set[x]), id, user.id);
      // Once everybody who can see it has dismissed it, it's finished for good.
      if (action === 'dismiss') { const cat = this.db.get('SELECT category c FROM notifications WHERE id=?', id).c, need = this.db.get(`SELECT count(*) n FROM users WHERE ${ADMIN_ONLY.includes(cat) ? "role='admin'" : '1=1'}`).n; if (this.db.get('SELECT count(*) n FROM notification_people WHERE notification_id=? AND dismissed_at IS NOT NULL AND user_id IN (SELECT id FROM users)', id).n >= need) this.db.update('notifications', id, { dismissed_at: now }); } if (action === 'restore') this.db.update('notifications', id, { dismissed_at: null });
    } this.ctx.emit('notifications');
  }
}
