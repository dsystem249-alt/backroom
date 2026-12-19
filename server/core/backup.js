import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { AppError, J, nowIso, sha256, token } from '../lib/util.js';
import { readTar, writeTar } from '../lib/tar.js';

const MIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const NAME = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_(auto|manual|before-restore|before-update)(_\d+)?$/, FILE = /^[a-f0-9]{40}\.(jpg|png|webp|gif|pdf)$/;
/**
 * A backup is a verified copy of the database. Photos and receipts are stored once under a hash of their
 * contents and never changed, so local backups only need the database; the optional second folder and the
 * downloadable file carry the photos too. Every sign-in (marketplaces, email, household passwords, paired browsers) is removed from every copy.
 */
export class Backup {
  constructor(ctx) { this.ctx = ctx; }
  get dir() { const d = path.join(this.ctx.dir, 'backups'); fs.mkdirSync(d, { recursive: true }); return d; }
  get files() { return path.join(this.ctx.dir, 'files'); }
  snapshot(target) {
    fs.rmSync(target, { force: true }); this.ctx.db.raw.prepare('VACUUM INTO ?').run(target); const d = new DatabaseSync(target);
    try { d.exec("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; UPDATE connections SET credentials=NULL; DELETE FROM settings WHERE key IN ('_smtp_pass','_ext_pair') OR substr(key,1,6)='_auth:'; DELETE FROM sessions; DELETE FROM devices; DELETE FROM users; VACUUM;"); const n = t => d.prepare(`SELECT count(*) n FROM ${t}`).get().n; return { items: n('items'), listings: n('listings'), orders: n('orders'), expenses: n('expenses'), photos: n('photos') }; } finally { d.close(); }
  }
  /** Opens a copy read-only and proves it is sound and not from a newer version. */
  verify(file) {
    let d; try {
      d = new DatabaseSync(file, { readOnly: true }); if (d.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || d.prepare('PRAGMA foreign_key_check').all().length) throw 0; const known = fs.readdirSync(MIG), m = d.prepare('SELECT name FROM schema_migrations').all(); d.prepare('SELECT count(*) FROM items').get();
      // A backup may come from anywhere, so it can't bring its own database code or point at files outside the photo folder.
      const code = "SELECT type, name, sql FROM sqlite_master WHERE type IN ('trigger','view')", ours = new Set(this.ctx.db.all(code).map(r => r.sql)); if (d.prepare(code).all().some(r => !ours.has(r.sql))) throw 0;
      if (d.prepare("SELECT 1 x FROM (SELECT file f FROM photos UNION ALL SELECT original_file FROM photos UNION ALL SELECT receipt_file FROM expenses UNION ALL SELECT label_file FROM orders) WHERE f LIKE '%/%' OR f LIKE '%\\%' LIMIT 1").get()) throw 0;
      if (m.some(r => !known.includes(r.name))) throw new AppError('This backup was made by a newer version of Backroom. Update Backroom, then try again.'); return true;
    } catch (e) { if (e instanceof AppError) throw e; throw new AppError('This backup is damaged and can’t be used. Your current data hasn’t been touched.'); } finally { d?.close(); }
  }
  /** `protect` names a backup that pruning must leave alone, because it is about to be restored. */
  create({ reason = 'manual', protect = null } = {}) {
    if (!['auto', 'manual', 'before-restore', 'before-update'].includes(reason)) reason = 'manual'; const d = new Date(), p = n => String(n).padStart(2, '0'); const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}_${reason}`; let name = base; for (let i = 2; fs.existsSync(path.join(this.dir, name)); i++) name = `${base}_${i}`;
    const tmp = path.join(this.dir, '.tmp-' + token(6)); fs.mkdirSync(tmp); let man;
    try { const counts = this.snapshot(path.join(tmp, 'backroom.db')); this.verify(path.join(tmp, 'backroom.db')); man = { app: 'backroom', format: 1, name, reason, created_at: nowIso(), counts, size: fs.statSync(path.join(tmp, 'backroom.db')).size, sha256: sha256(fs.readFileSync(path.join(tmp, 'backroom.db'))) }; fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(man, null, 2)); fs.renameSync(tmp, path.join(this.dir, name)); }
    catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e.code === 'ENOSPC' || e.code === 'ERR_SQLITE_ERROR' && /full/.test(e.message) ? new AppError('There isn’t enough free disk space to make a backup.') : e; }
    let second = null; const folder = this.ctx.settings.get('backup').folder; if (folder && reason !== 'before-restore') { try { second = { ok: true, ...this.mirror(folder, name) }; } catch (e) { second = { ok: false, error: e.message }; } this.ctx.settings.setRaw('backup_folder_status', { at: nowIso(), ...second }); }
    this.prune(this.dir, protect); if (reason !== 'before-restore') this.ctx.settings.setRaw('last_backup', { at: man.created_at, name }); return { ...man, second };
  }
  mirror(folder, name) {
    if (!path.isAbsolute(folder)) throw new AppError('Use the full path of the second backup folder, like D:\\Backups.'); if (!fs.existsSync(folder)) throw new AppError('The second backup folder isn’t available. Is the drive plugged in?');
    const root = path.join(folder, this.ctx.practice ? 'Backroom practice backups' : 'Backroom backups'), fdir = path.join(root, 'files'); fs.mkdirSync(fdir, { recursive: true }); fs.cpSync(path.join(this.dir, name), path.join(root, name), { recursive: true }); let copied = 0;
    for (const f of this.localFiles()) { const t = path.join(fdir, f); if (!fs.existsSync(t)) { fs.copyFileSync(path.join(this.files, f), t + '.tmp'); fs.renameSync(t + '.tmp', t); copied++; } } this.prune(root); return { folder: root, copied };
  }
  localFiles() { return fs.existsSync(this.files) ? fs.readdirSync(this.files).filter(f => FILE.test(f)) : []; }
  prune(root, protect = null) { const keep = Math.max(1, this.ctx.settings.get('backup').keep || 14); const all = fs.readdirSync(root).filter(n => NAME.test(n)).sort().reverse(); for (const [r, k] of [['auto', keep], ['before-restore', 5], ['before-update', 5]]) for (const n of all.filter(x => NAME.exec(x)[1] === r).slice(k)) if (n !== protect) fs.rmSync(path.join(root, n), { recursive: true, force: true }); }
  list() { const out = []; for (const n of fs.readdirSync(this.dir).filter(n => NAME.test(n)).sort().reverse()) try { out.push(JSON.parse(fs.readFileSync(path.join(this.dir, n, 'manifest.json'), 'utf8'))); } catch { out.push({ name: n, damaged: true }); } return { backups: out, last: this.ctx.settings.raw('last_backup'), second: this.ctx.settings.raw('backup_folder_status') }; }
  remove(name) { if (!NAME.test(name)) throw new AppError('Backup not found.', 404); fs.rmSync(path.join(this.dir, name), { recursive: true, force: true }); }
  async restore(name) { if (!NAME.test(name) || !fs.existsSync(path.join(this.dir, name))) throw new AppError('Backup not found.', 404); return this.restoreDb(path.join(this.dir, name, 'backroom.db'), name); }
  /** Saves the current data first, swaps the database, and puts the old one back if anything goes wrong. */
  async restoreDb(file, name = null) {
    if (this.ctx.paused) throw new AppError('A restore is already in progress.', 409);
    this.verify(file); const db = this.ctx.db, live = db.file; const keep = { conn: db.all('SELECT marketplace, credentials, account, config, mode, enabled, status FROM connections WHERE credentials IS NOT NULL'), smtp: db.get("SELECT * FROM settings WHERE key='_smtp_pass'"), users: db.all('SELECT * FROM users'), sessions: db.all('SELECT * FROM sessions'), devices: db.all('SELECT * FROM devices'), network: this.ctx.settings.get('network'), email: this.ctx.settings.get('notifications').email };
    const safety = this.create({ reason: 'before-restore', protect: name }), old = live + '.old'; const wipe = f => { for (const s of ['', '-wal', '-shm']) fs.rmSync(f + s, { force: true }); }; const copy = src => () => { wipe(live); fs.copyFileSync(src, live); };
    const put = d => d.tx(() => { // Sign-ins on this PC carry over, since backups never contain them.
      for (const c of keep.conn) d.run('INSERT INTO connections (marketplace,credentials,account,config,mode,enabled,status) VALUES (?,?,?,?,?,?,?) ON CONFLICT(marketplace) DO UPDATE SET credentials=excluded.credentials, account=excluded.account', c.marketplace, c.credentials, c.account, c.config, c.mode, c.enabled, c.status); d.run("UPDATE connections SET status='expired' WHERE mode='api' AND enabled=1 AND credentials IS NULL");
      if (keep.smtp) d.run('INSERT OR REPLACE INTO settings VALUES (?,?,?)', keep.smtp.key, keep.smtp.value, keep.smtp.updated_at);
      const review = 'Check the marketplace first. This task may have finished after the backup was made.';
      for (const job of d.all("SELECT * FROM jobs WHERE status IN ('queued','running','blocked','needs_you')")) {
        if (job.status === 'needs_you' || (job.listing_id && ['publish','update','set_quantity','delist'].includes(job.type))) {
          const payload = { ...J(job.payload), by_hand: nowIso(), auto_failed: review, restore_review: true };
          d.update('jobs', job.id, { status: 'needs_you', payload, last_error: review, instructions: review });
          this.ctx.jobs.log(job.id, review);
          this.ctx.notify.resolve(`job:${job.id}`);
          this.ctx.notify.send('needs_you', 'Check a restored marketplace task', {
            body: review, key: `job:${job.id}`, link: `#/listings?view=tasks&task=${job.id}`
          });
        } else {
          this.ctx.jobs.close(job.id, 'cancelled', 'Stopped because a backup was restored');
        }
      }
      // Who may sign in, phone access and where saved sign-ins are sent stay as they are here: a backup file can't change them.
      for (const t of ['sessions', 'devices', 'users']) d.run(`DELETE FROM ${t}`); for (const t of ['users', 'sessions', 'devices']) for (const r of keep[t]) d.insert(t, r);
      d.run("DELETE FROM settings WHERE key='_ext_pair' OR substr(key,1,6)='_auth:'"); d.run("UPDATE connections SET config=json_remove(config,'$.baseUrl') WHERE json_valid(config)"); this.ctx.settings.set('network', keep.network); if (keep.smtp) this.ctx.settings.set('notifications', { email: keep.email });
    });
    try { await this.ctx.reopen(() => { db.file && fs.existsSync(live) && fs.copyFileSync(live, old); copy(file)(); }, () => {
      put(this.ctx.db);
      const c = this.ctx.db.check();
      if (!c.ok) throw new Error(c.problems[0]);
    }); }
    catch (e) { if (fs.existsSync(old)) await this.ctx.reopen(copy(old)); wipe(old); throw e instanceof AppError ? e : new AppError('The restore didn’t work, so your data was put back as it was. ' + e.message); }
    wipe(old); this.ctx.audit.log('restore_backup', 'backup', null, 'Restored a backup'); for (const t of ['items', 'listings', 'orders', 'offers', 'messages', 'notifications', 'jobs', 'connections', 'automations', 'expenses']) this.ctx.emit(t); const missing = this.missingFiles(); return { ok: true, safety: safety.name, missing_files: missing.length, check_listings: this.ctx.db.get("SELECT count(*) n FROM listings WHERE status IN ('active','update_pending','publishing','delisting')").n };
  }
  async exportTar(out) { const tmp = path.join(this.ctx.dir, '.export-' + token(6) + '.db'); try { const counts = this.snapshot(tmp); const man = { app: 'backroom', format: 1, reason: 'export', practice: !!this.ctx.practice, created_at: nowIso(), counts, sha256: sha256(fs.readFileSync(tmp)) }; await writeTar(out, [{ name: 'manifest.json', data: Buffer.from(JSON.stringify(man, null, 2)) }, { name: 'backroom.db', path: tmp }, ...this.localFiles().map(f => ({ name: 'files/' + f, path: path.join(this.files, f) }))]); return man; } finally { fs.rmSync(tmp, { force: true }); } }
  /** Practice and real data never mix. Files made before the manifest said which is which are told apart by their connections. */
  sameSpace(man, file) {
    let practice = man.practice;
    if (typeof practice !== 'boolean') {
      const d = new DatabaseSync(file, { readOnly: true });
      try { practice = !!d.prepare("SELECT 1 x FROM connections WHERE mode='practice' LIMIT 1").get(); } finally { d.close(); }
    }
    if (practice === !!this.ctx.practice) return;
    throw new AppError(practice
      ? 'This backup holds practice data, so it can’t replace your real data. Turn on practice mode to restore it there.'
      : 'This backup holds real data, so it can’t be restored in practice mode. Leave practice mode first.', 409, { code: 'wrong_space' });
  }
  async restoreTar(file) {
    let es; try { es = readTar(file); } catch { throw new AppError('This file isn’t a Backroom backup, or it’s damaged.'); } const get = n => es.find(e => e.name === n); let man; try { man = JSON.parse(get('manifest.json').read()); } catch { man = {}; } if (man.app !== 'backroom' || !get('backroom.db')) throw new AppError('This file isn’t a Backroom backup, or it’s damaged.');
    const tmp = path.join(this.ctx.dir, '.import-' + token(6) + '.db'); try { const b = get('backroom.db').read(); if (sha256(b) !== man.sha256) throw new AppError('This backup file is damaged. Try downloading or copying it again.'); fs.writeFileSync(tmp, b); this.verify(tmp); this.sameSpace(man, tmp); fs.mkdirSync(this.files, { recursive: true }); let files = 0;
      for (const e of es) { if (!e.name.startsWith('files/')) continue; const n = e.name.slice(6); if (!FILE.test(n)) continue; const t = path.join(this.files, n); if (fs.existsSync(t)) continue; const d = e.read(); if (sha256(d).slice(0, 40) !== n.slice(0, 40)) throw new AppError('A photo in this backup is damaged, so nothing was restored.'); fs.writeFileSync(t, d); files++; } return { ...await this.restoreDb(tmp), files }; } finally { fs.rmSync(tmp, { force: true }); }
  }
  missingFiles() { return this.ctx.db.all('SELECT original_file f FROM photos UNION SELECT file FROM photos UNION SELECT receipt_file FROM expenses WHERE receipt_file IS NOT NULL UNION SELECT label_file FROM orders WHERE label_file IS NOT NULL').map(r => r.f).filter(f => !fs.existsSync(path.join(this.files, f))); }
  check() { const c = this.ctx.db.check(), m = this.missingFiles(); return { ok: c.ok && !m.length, problems: [...c.problems, ...(m.length ? [`${m.length} photo or receipt file${m.length > 1 ? 's are' : ' is'} missing from disk`] : [])], missing_files: m, checked_at: nowIso() }; }
}
