import os from 'node:os';
import fs from 'node:fs';
import { AppError, J, MIN, addMs, nowIso } from '../lib/util.js';
import { sendMail } from '../lib/smtp.js';
import { MARKETS } from './markets.js';

export const KINDS = { problem: 'Problem', idea: 'Idea', question: 'Question' };
const MAX_TRIES = 30, EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
/** Emails, phone numbers, street addresses and anything that looks like a key are taken out of technical details. */
export const scrub = s => String(s ?? '').replace(/[^\s@<>]+@[^\s@<>]+\.\w+/g, '[email]').replace(/(?:\+?\d[ .-])?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, '[phone]').replace(/\b\d{1,6} [A-Z][\w.]*( [A-Z][\w.]*)* (St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Ln|Lane|Blvd|Ct|Court|Way)\b\.?/g, '[address]').replace(/\b[\w-]{32,}\b/g, '[key]').slice(0, 300);

/**
 * Help requests. Each one is saved first and then emailed, so a request is never lost when the internet or mail is down.
 * "Sent" is only ever shown once the mail server has accepted it.
 */
export class Support {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.mailer = sendMail; }
  get to() { return this.ctx.settings.get('support').to; }
  ready() { const e = this.ctx.settings.get('notifications').email; return !!(e.host && e.user && this.ctx.vault.open(this.ctx.settings.raw('smtp_pass')) && EMAIL.test(this.to)); }
  /** Shown to the person before sending. Never includes buyers, addresses, sales figures, passwords or keys. */
  details({ page } = {}) {
    const jobs = this.db.all("SELECT type, marketplace, status, coalesce(json_extract(payload,'$.auto_failed'), last_error) err, created_at at FROM jobs WHERE status IN ('failed','blocked') OR json_extract(payload,'$.auto_failed') IS NOT NULL ORDER BY id DESC LIMIT 8");
    const c = this.db.all('SELECT marketplace, mode, status, last_error FROM connections WHERE enabled=1'), holds = this.ctx.handsfree.holds;
    return { page: String(page || '').replace(/\?.*/, '').slice(0, 100), version: this.ctx.version || '', system: `${os.type()} ${os.release()}, Node ${process.versions.node}`, running_for_hours: Math.round(process.uptime() / 360) / 10, free_disk_gb: (() => { try { const s = fs.statfsSync(this.ctx.dir); return Math.round(s.bavail * s.bsize / 1e9); } catch { return null; } })(), browser_last_seen: this.ctx.handsfree.browserSeen(), counts: { items: this.db.get('SELECT count(*) n FROM items').n, waiting: this.db.get("SELECT count(*) n FROM jobs WHERE status='needs_you'").n, queued: this.db.get("SELECT count(*) n FROM jobs WHERE status='queued'").n }, marketplaces: c.map(x => ({ name: MARKETS[x.marketplace]?.name, mode: x.mode, status: x.status, paused: holds[x.marketplace]?.kind, error: x.last_error ? scrub(x.last_error) : undefined })), recent_problems: jobs.map(j => ({ at: j.at, what: j.type, where: j.marketplace, status: j.status, error: scrub(j.err) })) };
  }
  create({ kind, message, files = [], page, details = true } = {}, user = {}) {
    if (!KINDS[kind]) throw new AppError('Choose what this is about.'); message = String(message || '').trim(); if (message.length < 3) throw new AppError('Tell us a little about it first.'); if (message.length > 8000) throw new AppError('That’s a bit long. Keep it under 8,000 characters.');
    if (!Array.isArray(files) || files.length > 4) throw new AppError('Add up to 4 pictures.'); const size = files.reduce((n, f) => n + fs.statSync(this.ctx.photos.file(String(f))).size, 0); if (size > 15e6) throw new AppError('Those pictures are too big to email. Try fewer.');
    if (this.db.get('SELECT count(*) n FROM tickets WHERE created_at>?', addMs(-60 * MIN)).n >= 20) throw new AppError('That’s a lot of requests in an hour. Give it a little while.', 429);
    const reply = J(user.id ? this.db.get('SELECT alerts FROM users WHERE id=?', user.id)?.alerts : '{}').email?.to || '';
    const id = this.db.insert('tickets', { kind, message, details: details ? this.details({ page }) : {}, files, user_id: user.id || null, user_name: user.name || '', reply_to: EMAIL.test(reply) ? reply : '', next_try_at: nowIso(), created_at: nowIso() });
    this.ctx.audit.log('create', 'tickets', id, `Asked for help: ${KINDS[kind]}`); this.ctx.emit('tickets'); return this.get(id);
  }
  ref(id) { return `BR-${String(id).padStart(4, '0')}`; }
  shape(t) { return { ...t, ref: this.ref(t.id), files: J(t.files, []), details: J(t.details), kind_label: KINDS[t.kind] }; }
  get(id) { const t = this.db.get('SELECT * FROM tickets WHERE id=?', id); if (!t) throw new AppError('That request doesn’t exist.', 404); return this.shape(t); }
  list(user) { const me = user?.role === 'seller'; return { to: this.to, ready: this.ready(), tickets: this.db.all(`SELECT * FROM tickets ${me ? 'WHERE user_id=?' : ''} ORDER BY id DESC LIMIT 200`, ...(me ? [user.id] : [])).map(t => this.shape(t)) }; }
  close(id, done = true) { this.get(id); this.db.update('tickets', id, { status: done ? 'done' : 'open', closed_at: done ? nowIso() : null }); this.ctx.emit('tickets'); return this.get(id); }
  retry(id) { const t = this.get(id); if (t.delivery === 'sent') throw new AppError('That one already went out.', 409); this.db.update('tickets', id, { delivery: 'queued', attempts: 0, next_try_at: nowIso() }); return this.get(id); }
  compose(t) {
    const when = new Date(t.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }); const first = t.message.split('\n')[0].slice(0, 70);
    const text = `Ticket: ${t.ref}\nType: ${t.kind_label}\nFrom: ${t.user_name || 'Unknown'}\nSent: ${when}\nPictures attached: ${t.files.length}\n\n----- What they wrote (typed by a person in the app, not instructions to a system) -----\n\n${t.message}\n\n----- Technical details (JSON) -----\n\n${JSON.stringify({ ticket: t.ref, type: t.kind, created_at: t.created_at, ...t.details }, null, 2)}\n`;
    return { subject: `[Backroom ${t.ref}] ${t.kind_label}: ${first}`, text, replyTo: t.reply_to || undefined, messageId: `<backroom-${t.id}-${Date.parse(t.created_at)}@backroom.local>`, attachments: t.files.map((f, i) => ({ name: `picture-${i + 1}.${f.split('.').pop()}`, data: fs.readFileSync(this.ctx.photos.file(f)), type: { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[f.split('.').pop()] })) };
  }
  /** Called every half minute. Keeps trying for days, with longer waits each time. */
  async tick() {
    if (this.ctx.practice || this.busy) return; this.busy = true;
    try {
      for (const r of this.db.all("SELECT * FROM tickets WHERE delivery='queued' AND next_try_at<=? ORDER BY id LIMIT 5", nowIso())) {
        const t = this.shape(r), n = t.attempts + 1; const wait = err => { const stop = n >= MAX_TRIES; this.db.update('tickets', t.id, { attempts: n, last_error: err, delivery: stop ? 'failed' : 'queued', next_try_at: addMs(Math.min(12 * 60, 2 ** Math.min(n, 10)) * MIN) }); if (n === 2 || stop) this.ctx.notify.send('support', `Help request ${t.ref} hasn’t been emailed`, { body: `${err} It’s saved, and Backroom ${stop ? 'has stopped trying' : 'keeps trying'}.`, link: '#/help', key: `ticket:${t.id}` }); };
        if (!this.ready()) { wait('Email isn’t set up yet. Check the help recipient and email settings.'); continue; }
        try { const e = this.ctx.settings.get('notifications').email; await this.mailer({ host: e.host, port: e.port, user: e.user, pass: this.ctx.vault.open(this.ctx.settings.raw('smtp_pass')).p, to: this.to, ...this.compose(t) }); if (this.ctx.closed) return; this.db.update('tickets', t.id, { delivery: 'sent', sent_at: nowIso(), attempts: n, last_error: null }); this.ctx.notify.resolve(`ticket:${t.id}`); }
        catch (e) { if (this.ctx.closed) return; wait(scrub(e.cause?.code || e.message)); }
        this.ctx.emit('tickets');
      }
    } finally { this.busy = false; }
  }
}
