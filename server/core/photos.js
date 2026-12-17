import fs from 'node:fs';
import path from 'node:path';
import { AppError, nowIso, sha256 } from '../lib/util.js';
const SIG = [['jpg', b => b[0] === 0xff && b[1] === 0xd8], ['png', b => b.toString('latin1', 1, 4) === 'PNG'], ['webp', b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'], ['gif', b => b.toString('latin1', 0, 3) === 'GIF'], ['pdf', b => b.toString('latin1', 0, 4) === '%PDF']];
export const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', pdf: 'application/pdf' };
/** Files are stored under a hash of their contents, so originals are never overwritten and copies cost nothing. */
export class Photos {
  constructor(ctx) { this.ctx = ctx; this.db = ctx.db; this.dir = path.join(ctx.dir, 'files'); fs.mkdirSync(this.dir, { recursive: true }); }
  store(buf, { pdf = false } = {}) {
    const t = SIG.find(([e, f]) => buf.length > 12 && f(buf))?.[0]; if (!t || (t === 'pdf' && !pdf)) throw new AppError(pdf ? 'Use a JPG, PNG, WebP or PDF file.' : 'That file isn’t a photo Backroom can use. Try JPG, PNG or WebP.');
    const name = `${sha256(buf).slice(0, 40)}.${t}`, f = path.join(this.dir, name); if (!fs.existsSync(f)) { fs.writeFileSync(f + '.tmp', buf); fs.renameSync(f + '.tmp', f); } return name;
  }
  file(name) { if (!/^[a-f0-9]{40}\.(jpg|png|webp|gif|pdf)$/.test(name)) throw new AppError('Not found', 404); const f = path.join(this.dir, name); if (!fs.existsSync(f)) throw new AppError('That file is missing from disk.', 404); return f; }
  list(itemId) { return this.db.all('SELECT * FROM photos WHERE item_id=? ORDER BY position, id', itemId); }
  add(itemId, buf, { width, height, name = '' } = {}) {
    const file = this.store(buf); if (itemId) this.ctx.inventory.row(itemId); const pos = this.db.get('SELECT coalesce(max(position),-1)+1 n FROM photos WHERE item_id IS ?', itemId || null).n;
    const id = this.db.insert('photos', { item_id: itemId || null, position: pos, original_file: file, file, width: +width || null, height: +height || null, name: String(name).slice(0, 200), created_at: nowIso() }); this.ctx.emit('items'); return this.db.get('SELECT * FROM photos WHERE id=?', id);
  }
  edit(id, buf, { width, height }) { const file = this.store(buf); this.row(id); this.db.update('photos', id, { file, width: +width || null, height: +height || null }); this.ctx.emit('items'); return this.row(id); }
  row(id) { const r = this.db.get('SELECT * FROM photos WHERE id=?', id); if (!r) throw new AppError('Photo not found', 404); return r; }
  revert(id) { const r = this.row(id); this.db.update('photos', id, { file: r.original_file, width: null, height: null }); this.ctx.emit('items'); return this.row(id); }
  order(itemId, ids) { this.db.tx(() => ids.forEach((id, i) => this.db.run('UPDATE photos SET position=? WHERE id=? AND item_id=?', i, id, itemId))); this.ctx.emit('items'); }
  assign(ids, itemId) { if (itemId) this.ctx.inventory.row(itemId); this.db.tx(() => { for (const id of ids) { const pos = this.db.get('SELECT coalesce(max(position),-1)+1 n FROM photos WHERE item_id IS ?', itemId || null).n; this.db.update('photos', id, { item_id: itemId || null, position: pos }); } }); this.ctx.emit('items'); }
  copy(a, b) { for (const p of this.list(a)) { const { id, ...r } = p; this.db.insert('photos', { ...r, item_id: b, created_at: nowIso() }); } }
  library({ item, limit = 120, offset = 0 } = {}) { return this.db.all(`SELECT p.*, i.title item_title FROM photos p LEFT JOIN items i ON i.id=p.item_id ${item === 'none' ? 'WHERE p.item_id IS NULL' : ''} ORDER BY p.id DESC LIMIT ? OFFSET ?`, +limit, +offset); }
  /** Detach only: the file stays on disk and in backups. */
  remove(id) { const r = this.row(id); if (r.item_id) this.db.update('photos', id, { item_id: null }); else this.db.run('DELETE FROM photos WHERE id=?', id); this.ctx.emit('items'); }
}
