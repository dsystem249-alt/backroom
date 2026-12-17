const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export const unesc = s => s.replace(/&(#x?[\da-f]+|\w+);/gi, (m, e) => e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m);
// eslint-disable-next-line no-control-regex
export const esc = s => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
/** Object -> XML. Arrays repeat the tag; undefined and null are left out. */
export function toXml(o) { return Object.entries(o).map(([k, v]) => v === undefined || v === null ? '' : Array.isArray(v) ? v.map(x => toXml({ [k]: x })).join('') : `<${k}>${typeof v === 'object' ? toXml(v) : esc(v)}</${k}>`).join(''); }
/** Small reader for eBay's attribute-light XML: leaf -> string, repeated tag -> array. Attributes are dropped; no DTD/entity expansion. */
export function parseXml(src) {
  const root = {}, stack = [{ o: root, t: '' }]; const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<![^>]*>|<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g; let m;
  const put = (p, k, v) => { if (k in p) { if (Array.isArray(p[k])) p[k].push(v); else p[k] = [p[k], v]; } else p[k] = v; };
  while ((m = re.exec(src))) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.t += m[1]; else if (m[6] !== undefined) top.t += unesc(m[6]);
    else if (m[3]) { const k = m[3].replace(/^.*:/, '');
      if (m[2]) { if (stack.length < 2) throw new Error('Unexpected XML'); const d = stack.pop(); if (d.k !== k) throw new Error('Unexpected XML'); put(stack[stack.length - 1].o, k, Object.keys(d.o).length ? d.o : d.t.trim()); }
      else if (m[5]) put(top.o, k, ''); else stack.push({ k, o: {}, t: '' }); }
  }
  if (stack.length !== 1) throw new Error('Incomplete XML'); return root;
}
export const arr = v => v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v];
