import fs from 'node:fs';
import path from 'node:path';
import { DB } from '../lib/db.js';
import { Vault } from '../lib/crypto.js';
import { Settings } from './settings.js';
import { Audit } from './audit.js';
import { Pricing } from './pricing.js';
import { Notify } from './notify.js';
import { Inventory } from './inventory.js';
import { Photos } from './photos.js';
import { Listings } from './listings.js';
import { Jobs } from './jobs.js';
import { Orders } from './orders.js';
import { Offers } from './offers.js';
import { Messages } from './messages.js';
import { Connections } from './connections.js';
import { Automations } from './automations.js';
import { Analytics } from './analytics.js';
import { Expenses } from './expenses.js';
import { Importer } from './importer.js';
import { Backup } from './backup.js';
import { Templates } from './templates.js';
import { Home } from './home.js';
import { Ext } from './ext.js';
import { HandsFree } from './handsfree.js';
import { Support } from './support.js';

/** Created in this order. Constructors may use ctx.db and ctx.settings; services call each other only later. */
const SERVICES = { listings: Listings, jobs: Jobs, orders: Orders, offers: Offers, messages: Messages, connections: Connections, automations: Automations, analytics: Analytics, expenses: Expenses, importer: Importer, backup: Backup, templates: Templates, home: Home, ext: Ext, handsfree: HandsFree, support: Support };

/** One complete workspace: its own database, files, queue and services. Real and practice data are two separate contexts. */
export class Context {
  constructor({ dir, practice = false }) {
    this.dir = dir; this.practice = practice; this.closed = false; this.listeners = new Set(); this.timers = [];
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DB(path.join(dir, 'backroom.db')); this.db.migrate();
    this.vault = new Vault(dir); this.settings = new Settings(this); this.audit = new Audit(this); this.pricing = new Pricing(this);
    this.notify = new Notify(this); this.inventory = new Inventory(this); this.photos = new Photos(this);
    for (const [k, Service] of Object.entries(SERVICES)) this[k] = new Service(this);
    this.orders.reconcileStock();
  }
  emit(topic, data) {
    this.db.afterCommit(() => {
      for (const f of this.listeners) try { f(topic, data); } catch { /* tab closed */ }
    });
  }
  on(f) { this.listeners.add(f); return () => this.listeners.delete(f); }
  /** Start the queue and the automation clock. Tests skip this and call jobs.tick() / automations.tick() themselves. */
  start() {
    this.running = true; this.jobs.start(); let busy = false;
    const tick = async () => { if (busy || this.closed || this.paused) return; busy = true; try { await this.automations.tick(); this.handsfree.watch(); await this.support.tick(); } catch (e) { this.onError?.(e); } finally { busy = false; } };
    this.timers = [setInterval(tick, 30000), setTimeout(tick, 3000), setInterval(() => this.heartbeat(), 300000), setTimeout(() => this.heartbeat(), 20000)]; for (const t of this.timers) t.unref?.();
  }
  /** Tells an outside service "still here". If these stop, that service raises the alarm, because a dead server can't. */
  async heartbeat() {
    if (this.practice || this.closed || this.paused) return; const u = this.settings.get('server').heartbeatUrl; if (!/^https:\/\//.test(u)) return;
    try { this.db.get('SELECT count(*) n FROM jobs'); await fetch(u, { signal: AbortSignal.timeout(15000), redirect: 'error' }); this.settings.setRaw('heartbeat', { at: new Date().toISOString() }); } catch { /* silence is the signal */ }
  }
  async stop() { for (const t of this.timers) { clearInterval(t); clearTimeout(t); } this.timers = []; if (this.running) await this.jobs.stop(); this.running = false; }
  /** Used by restore: pause background work, swap the database file, upgrade it if needed, and carry on. */
  async reopen(fn, prepare) {
    const was = this.running; this.paused = true; await this.stop();
    try { this.db.swap(fn); this.db.migrate(); prepare?.(); this.orders.reconcileStock(); } finally { this.paused = false; if (was) this.start(); }
    for (const t of ['items', 'listings', 'orders', 'offers', 'messages', 'notifications', 'jobs', 'connections', 'automations', 'expenses']) this.emit(t);
  }
  async close() { if (this.closed) return; await this.stop(); this.closed = true; this.listeners.clear(); this.db.close(); }
}
