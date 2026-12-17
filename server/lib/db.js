import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '../migrations');
const val = v => v === undefined ? null : typeof v === 'boolean' ? +v : (v !== null && typeof v === 'object' && !(v instanceof Uint8Array)) ? JSON.stringify(v) : v;

/** Links come from marketplaces and web pages, and people click them. Only ordinary web links and in-app links are ever stored. */
const LINK = new Set(['url', 'label_url', 'link']);
// eslint-disable-next-line no-control-regex
const safe = (k, v) => LINK.has(k) && typeof v === 'string' && /^[a-z][\w+.-]*:/i.test(v.replace(/[\x00-\x20]/g, '')) && !/^https?:\/\//i.test(v) ? '' : v;
const cols = row => { const k = Object.keys(row); for (const x of k) if (!/^\w+$/.test(x)) throw new Error('Bad column name'); return k; };

/** Small wrapper over Node's built-in SQLite: prepared-statement cache, safe inserts/updates and nested transactions. */
export class DB {
  constructor(file) {
    this.file = file; this.cache = new Map(); this.depth = 0; this.pending = []; this.open();
  }
  open() {
    this.raw = new DatabaseSync(this.file);
    this.raw.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;');
  }
  /** Close the file, let `fn` replace it on disk, then open it again. This object stays valid, so nothing holding it needs to change. */
  swap(fn) { if (this.depth) throw new Error('Cannot swap the database inside a transaction'); this.close(); try { return fn(); } finally { this.open(); } }
  st(sql) { let s = this.cache.get(sql); if (!s) { s = this.raw.prepare(sql); if (this.cache.size > 400) this.cache.clear(); this.cache.set(sql, s); } return s; }
  all(sql, ...p) { return this.st(sql).all(...p.map(val)); }
  get(sql, ...p) { return this.st(sql).get(...p.map(val)); }
  run(sql, ...p) { return this.st(sql).run(...p.map(val)); }
  insert(table, row) {
    const k = cols(row); const r = this.run(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...k.map(x => safe(x, row[x])));
    return Number(r.lastInsertRowid);
  }
  update(table, id, row, key = 'id') {
    const k = cols(row); if (!k.length) return 0;
    return Number(this.run(`UPDATE ${table} SET ${k.map(x => `${x}=?`).join(',')} WHERE ${key}=?`, ...k.map(x => safe(x, row[x])), id).changes);
  }
  // Savepoints share the outer transaction's delivery queue. Discard only the
  // callbacks added inside a failed savepoint, even if its caller recovers.
  afterCommit(fn) {
    if (this.depth) this.pending.push(fn);
    else fn();
  }
  tx(fn) {
    const top = this.depth === 0, name = `sp${this.depth}`, start = this.pending.length;
    this.raw.exec(top ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${name}`);
    this.depth++;
    let result;
    try {
      result = fn();
      if (result instanceof Promise) throw new Error('Transactions must be synchronous');
      this.raw.exec(top ? 'COMMIT' : `RELEASE ${name}`);
    } catch (error) {
      this.pending.length = start;
      this.raw.exec(top ? 'ROLLBACK' : `ROLLBACK TO ${name}; RELEASE ${name}`);
      throw error;
    } finally {
      this.depth--;
    }
    if (top) {
      for (const callback of this.pending.splice(0)) {
        try { callback(); } catch (error) { console.error('After commit', error); }
      }
    }
    return result;
  }
  /** Apply numbered .sql files once each, in order, each inside its own transaction. */
  migrate(dir = MIG) {
    this.raw.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const done = new Set(this.all('SELECT name FROM schema_migrations').map(r => r.name));
    const files = fs.readdirSync(dir).filter(f => /^\d+.*\.sql$/.test(f)).sort();
    const unknown = [...done].filter(n => !files.includes(n));
    if (unknown.length) throw new Error(`This data was saved by a newer version of Backroom (${unknown.join(', ')}). Update Backroom before opening it.`);
    for (const f of files) if (!done.has(f)) this.tx(() => { this.raw.exec(fs.readFileSync(path.join(dir, f), 'utf8')); this.run('INSERT INTO schema_migrations VALUES (?,?)', f, new Date().toISOString()); });
  }
  check() {
    const a = this.raw.prepare('PRAGMA integrity_check').all().map(r => r.integrity_check), b = this.raw.prepare('PRAGMA foreign_key_check').all();
    return { ok: a.length === 1 && a[0] === 'ok' && !b.length, problems: [...a.filter(x => x !== 'ok'), ...b.map(x => `Broken link in ${x.table} row ${x.rowid}`)] };
  }
  close() { this.cache.clear(); this.raw.close(); }
}
