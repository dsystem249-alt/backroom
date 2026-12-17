import { AppError, J, nowIso, token } from '../lib/util.js';
const TABLES = new Set(['items', 'expenses', 'orders', 'templates', 'listings']);
/** Every change by a person, the extension or an automation is written here; field edits can be undone. */
export class Audit {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.actor = 'you'; }
  batch() { return token(9); }
  log(action, entity, entityId, summary, { before = null, after = null, undoable = false, batch, actor } = {}) {
    return this.db.insert('audit_log', { batch: batch || this.batch(), at: nowIso(), actor: actor || this.actor, action, entity, entity_id: entityId, summary, before, after, undoable: undoable && before ? 1 : 0 });
  }
  as(actor, fn) { const p = this.actor; this.actor = actor; try { return fn(); } finally { this.actor = p; } }
  undo(batch) {
    return this.db.tx(() => {
      const rows = this.db.all('SELECT * FROM audit_log WHERE batch=? AND undoable=1 AND undone_at IS NULL ORDER BY id DESC', batch);
      if (!rows.length) throw new AppError('This change was already undone, or can’t be undone.', 409);
      const items = new Set();
      for (const r of rows) {
        if (!TABLES.has(r.entity)) throw new AppError('This change can’t be undone.');
        const b = J(r.before), a = J(r.after), cur = this.db.get(`SELECT * FROM ${r.entity} WHERE id=?`, r.entity_id);
        if (!cur) throw new AppError('That record no longer exists.');
        for (const k of Object.keys(b)) if (String(cur[k] ?? '') !== String(a[k] ?? '')) throw new AppError('This was changed again later, so undoing it would lose newer edits.', 409);
        if (r.entity === 'items') {
          if (b.quantity != null && b.quantity < cur.reserved) throw new AppError('This stock is now reserved for an order.', 409);
          b.version = cur.version + 1;
          b.updated_at = nowIso();
          items.add(r.entity_id);
        }
        this.db.update(r.entity, r.entity_id, b);
        this.db.run('UPDATE audit_log SET undone_at=? WHERE id=?', nowIso(), r.id);
      }
      this.log('undo', rows[0].entity, rows[0].entity_id, `Undid: ${rows[0].summary}${rows.length > 1 ? ` (${rows.length} records)` : ''}`);
      for (const id of items) this.ctx.listings.syncItem(id);
      return { undone: rows.length };
    });
  }
}
