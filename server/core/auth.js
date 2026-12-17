import { AppError, J, nowIso, addMs, sha256, token, DAY, MIN } from '../lib/util.js';
import { hashPassword, checkPassword } from '../lib/crypto.js';

const LIFE = 60 * DAY;
/** Household sign-in. Only hashes of session and device tokens are stored, so the database file alone can't sign anyone in. */
export class Auth {
  constructor(ctx) { this.ctx = ctx; this.fails = new Map(); this.dummy = hashPassword(token()); }
  get db() { return this.ctx.db; }
  get needsSetup() { return !this.db.get('SELECT 1 x FROM users LIMIT 1'); }
  addUser({ name, username, password, role = 'seller' }) {
    if (!['admin', 'seller'].includes(role)) throw new AppError('Choose what this person can do.');
    name = String(name || '').trim().slice(0, 80); username = String(username || name).trim().slice(0, 80);
    if (!name || !username) throw new AppError('Enter a name.'); this.checkNew(password);
    if (this.db.get('SELECT 1 x FROM users WHERE username=?', username)) throw new AppError('Someone already uses that sign-in name.', 409);
    const id = this.db.insert('users', { name, username, password_hash: hashPassword(password), role, created_at: nowIso() }); this.ctx.audit.log('create', 'users', id, `Added ${name}`); return id;
  }
  checkNew(p) { if (typeof p !== 'string' || p.length < 8) throw new AppError('Use a password with at least 8 characters.'); if (p.length > 200) throw new AppError('That password is too long.'); }
  setup(b) { return this.db.tx(() => { if (!this.needsSetup) throw new AppError('Backroom is already set up. Sign in instead.', 409); return this.addUser({ ...b, role: 'admin' }); }); }
  /** Five wrong tries from one address lock it out for a growing time. */
  gate(ip) { const f = this.fails.get(ip); if (f && f.until > Date.now()) throw new AppError(`Too many tries. Wait ${Math.ceil((f.until - Date.now()) / MIN)} min and try again.`, 429, { code: 'locked' }); }
  miss(ip) { if (this.fails.size > 5000) this.fails.clear(); const f = this.fails.get(ip) || { n: 0, until: 0 }; f.n++; if (f.n >= 5) f.until = Date.now() + Math.min(60, 2 ** (f.n - 5)) * MIN; this.fails.set(ip, f); }
  login({ username, password }, ip) {
    this.gate(ip); const u = this.db.get('SELECT * FROM users WHERE username=?', String(username || '').trim());
    const ok = checkPassword(String(password || '').slice(0, 200), u ? u.password_hash : this.dummy);
    if (!u || !ok) { this.miss(ip); throw new AppError('That name and password don’t match.', 401); }
    this.fails.delete(ip); return u.id;
  }
  session(userId, agent = '') {
    const t = token(); this.db.run('DELETE FROM sessions WHERE expires_at<?', nowIso());
    this.db.insert('sessions', { token_hash: sha256(t), user_id: userId, created_at: nowIso(), expires_at: addMs(LIFE), agent: String(agent).slice(0, 200) }); return t;
  }
  user(t) { return t ? this.db.get('SELECT u.id, u.name, u.username, u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?', sha256(t), nowIso()) || null : null; }
  logout(t) { if (t) this.db.run('DELETE FROM sessions WHERE token_hash=?', sha256(t)); }
  changePassword(userId, { current, password }, ip, keep) {
    this.gate(ip); const u = this.db.get('SELECT * FROM users WHERE id=?', userId); if (!checkPassword(String(current || '').slice(0, 200), u.password_hash)) { this.miss(ip); throw new AppError('Your current password isn’t right.', 403); }
    this.checkNew(password); this.db.tx(() => { this.db.update('users', userId, { password_hash: hashPassword(password) }); this.db.run('DELETE FROM sessions WHERE user_id=? AND token_hash!=?', userId, sha256(keep || '')); });
    this.ctx.audit.log('password', 'users', userId, 'Changed password and signed out other devices');
  }
  users() { return this.db.all('SELECT id, name, username, role, created_at FROM users ORDER BY id'); }
  admins(except) { return this.db.get("SELECT count(*) n FROM users WHERE role='admin' AND id!=?", except).n; }
  setRole(id, role) { if (!['admin', 'seller'].includes(role)) throw new AppError('Choose what this person can do.'); if (role !== 'admin' && !this.admins(id)) throw new AppError('Someone has to look after Backroom. Make another person an admin first.'); if (!this.db.update('users', id, { role })) throw new AppError('That person doesn’t exist.', 404); this.ctx.audit.log('role', 'users', id, role === 'admin' ? 'Made an admin' : 'Made a seller'); return this.users(); }
  /** Their own alerts and look. Nobody else's settings change. */
  me(id) { const u = this.db.get('SELECT id, name, username, role, alerts, prefs FROM users WHERE id=?', id); return { ...u, alerts: J(u.alerts), prefs: J(u.prefs) }; }
  saveMe(id, { alerts, prefs } = {}) { const u = this.me(id), row = {}; if (alerts) { const p = alerts.push || {}, e = alerts.email || {}; row.alerts = { push: { on: !!p.on, topic: String(p.topic || '').replace(/[^\w-]/g, '').slice(0, 64) }, email: { on: !!e.on, to: String(e.to || '').trim().slice(0, 200) } }; if (row.alerts.push.on && row.alerts.push.topic.length < 8) throw new AppError('Use a longer topic name, so nobody can guess it.'); } if (prefs) row.prefs = { ...u.prefs, ...(prefs.appearance ? { appearance: { theme: prefs.appearance.theme, textSize: prefs.appearance.textSize, transparency: prefs.appearance.transparency } } : {}) }; this.db.update('users', id, row); return this.me(id); }
  removeUser(id, me) { if (id === me) throw new AppError('You can’t remove yourself.'); if (!this.db.run('DELETE FROM users WHERE id=?', id).changes) throw new AppError('That person doesn’t exist.', 404); this.ctx.audit.log('delete', 'users', id, 'Removed a household member'); }
}
