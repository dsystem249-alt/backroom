import { AppError, J, nowIso, money } from '../lib/util.js';
const KINDS = ['reply', 'description', 'listing'];
export class Templates {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; }
  shape(r) { return { ...r, data: J(r.data) }; }
  row(id) { const r = this.db.get('SELECT * FROM templates WHERE id=?', id); if (!r) throw new AppError('That template doesn’t exist.', 404); return r; }
  list(kind) { if (kind && typeof kind === 'object') kind = kind.kind; return this.db.all(`SELECT * FROM templates ${kind ? 'WHERE kind=?' : ''} ORDER BY name COLLATE NOCASE`, ...(kind ? [kind] : [])).map(r => this.shape(r)); }
  clean(b) { const o = {}; if (b.kind !== undefined) { if (!KINDS.includes(b.kind)) throw new AppError('Choose a template type.'); o.kind = b.kind; } if (b.name !== undefined) { o.name = String(b.name).trim().slice(0, 120); if (!o.name) throw new AppError('Give the template a name.'); } if (b.body !== undefined) o.body = String(b.body).slice(0, 60000); if (b.data !== undefined) o.data = b.data || {}; return o; }
  create(b) { const o = this.clean({ kind: b.kind, name: b.name ?? '', body: b.body ?? '', data: b.data ?? {} }); if (!o.kind) throw new AppError('Choose a template type.'); const id = this.db.insert('templates', { ...o, created_at: nowIso() }); return this.shape(this.row(id)); }
  update(id, b) { this.row(id); this.db.update('templates', id, this.clean(b)); return this.shape(this.row(id)); }
  remove(id) { const r = this.row(id); this.db.run('DELETE FROM templates WHERE id=?', id); this.ctx.audit.log('delete', 'templates', id, `Deleted template ${r.name}`, { before: r }); return { ok: true }; }
  /** Fill {title}, {brand}, {size}, {color}, {condition}, {price}, {buyer}... Unknown words are left as typed; empty lines caused by blanks are dropped. */
  render(id, { item_id, buyer, amount } = {}) {
    const t = this.row(id), it = item_id ? this.ctx.inventory.row(item_id) : {}, v = { ...J(it.attributes), title: it.title, brand: it.brand, size: it.size, color: it.color, condition: it.condition, category: it.category, sku: it.sku, description: it.description, price: it.target_price != null ? money(it.target_price) : '', buyer: buyer || '', amount: amount != null ? money(amount) : '' };
    const text = t.body.split('\n').map(line => { let had = false, filled = false; const s = line.replace(/\{(\w+)\}/g, (m, k) => { if (!(k in v)) return m; had = true; if (v[k]) filled = true; return v[k] ?? ''; }); return had && !filled && /^[\s\w]*:?\s*$/.test(s.trim()) ? null : s; }).filter(x => x !== null).join('\n').replace(/\n{3,}/g, '\n\n').trim(); return { text, data: J(t.data), kind: t.kind };
  }
}
