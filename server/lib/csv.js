/** RFC-4180 CSV with auto-detected comma, tab or semicolon delimiter. */
export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, ''); const first = text.slice(0, text.search(/\r?\n|$/));
  const delim = [',', '\t', ';'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); cell = ''; if (row.some(x => x !== '')) rows.push(row); row = []; }
    else cell += c;
  }
  row.push(cell); if (row.some(x => x !== '')) rows.push(row);
  return rows;
}
/** Cells that a spreadsheet would run as a formula are prefixed so exported files are safe to open. */
export function toCsv(headers, rows) {
  const f = v => { let s = v == null ? '' : String(v); if (/^\s*[=+@＝＋＠]/.test(s) || /^[\t\r\n]/.test(s) || /^\s*[-－]/.test(s) && !/^-[\d.]+$/.test(s)) s = `'${s}`; return /[",;\t\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + [headers, ...rows].map(r => r.map(f).join(',')).join('\r\n') + '\r\n';
}
