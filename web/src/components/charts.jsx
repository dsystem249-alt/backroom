import React, { useEffect, useId, useRef, useState } from 'react';

/** Custom SVG charts: one axis, thin marks, hover + keyboard readout, and a table view for every chart. */
function useWidth() {
  const ref = useRef(null), [w, setW] = useState(0);
  useEffect(() => { const el = ref.current; if (!el) return; const ro = new ResizeObserver(e => setW(Math.floor(e[0].contentRect.width))); ro.observe(el); return () => ro.disconnect(); }, []);
  return [ref, w];
}
function ticks(min, max, n = 4) {
  if (min === max) max = min + 1; const raw = (max - min) / n, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(x => x * mag).find(x => x >= raw);
  const out = []; for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) out.push(Math.round(v * 100) / 100); return out;
}
export function ChartFrame({ title, hint, legend, table, children }) {
  const [tab, setTab] = useState(false);
  return <figure className="bx-chart">
    <figcaption className="bx-chart-head"><div><h3>{title}</h3>{hint && <p>{hint}</p>}</div>
      {table && <button type="button" className="bx-link" aria-pressed={tab} onClick={() => setTab(!tab)}>{tab ? 'Show chart' : 'Show table'}</button>}</figcaption>
    {legend && !tab && <ul className="bx-legend">{legend.map(l => <li key={l.name}><i className={l.dash ? 'dash' : ''} style={{ '--c': l.color }} />{l.name}</li>)}</ul>}
    {tab ? <DataTable {...table} /> : children}
  </figure>;
}
export function DataTable({ head, rows, foot }) {
  return <div className="bx-table-wrap" tabIndex={0} role="region" aria-label="Data table"><table className="bx-table"><thead><tr>{head.map((h, i) => <th key={i} scope="col" className={i ? 'n' : ''}>{h}</th>)}</tr></thead>
    <tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => j ? <td key={j} className="n">{c}</td> : <th key={j} scope="row">{c}</th>)}</tr>)}</tbody>{foot && <tfoot><tr>{foot.map((c, j) => <td key={j} className={j ? 'n' : ''}>{c}</td>)}</tr></tfoot>}</table></div>;
}
/** type "line" or "bar" (grouped). series: [{name,color,values,dash}] */
export function TimeChart({ title, hint, labels, full, series, type = 'line', format, axisFormat, height = 240, onPick }) {
  const [ref, w] = useWidth(), [at, setAt] = useState(null), id = useId(); const n = labels.length;
  const all = series.flatMap(s => s.values.map(v => v || 0)); const tk = ticks(Math.min(0, ...all), Math.max(0, ...all, 1)); const lo = tk[0], hi = tk.at(-1);
  const L = 52, R = 10, T = 10, B = 26, iw = Math.max(w - L - R, 10), ih = height - T - B; const band = iw / Math.max(n, 1);
  const x = i => type === 'bar' || n === 1 ? L + band * (i + 0.5) : L + iw * i / (n - 1), y = v => T + ih * (1 - ((v || 0) - lo) / (hi - lo)); const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 64))));
  const pick = e => { const r = e.currentTarget.getBoundingClientRect(); const px = (e.clientX ?? 0) - r.left - L; const i = type === 'bar' || n === 1 ? Math.floor(px / band) : Math.round(px / iw * (n - 1)); setAt(Math.max(0, Math.min(n - 1, i))); };
  const key = e => { if (['ArrowLeft', 'ArrowRight'].includes(e.key)) { e.preventDefault(); setAt(a => Math.max(0, Math.min(n - 1, (a ?? (e.key === 'ArrowRight' ? -1 : n)) + (e.key === 'ArrowRight' ? 1 : -1)))); } if (e.key === 'Enter' && at != null) onPick?.(at); if (e.key === 'Escape') setAt(null); };
  const names = full || labels;
  return <ChartFrame title={title} hint={hint} legend={series.length > 1 ? series : null} table={{ head: ['Period', ...series.map(s => s.name)], rows: labels.map((l, i) => [names[i], ...series.map(s => format(s.values[i] || 0))]) }}>
    <div className="bx-plot" ref={ref} style={{ height }}>
      {w > 0 && <svg width={w} height={height} tabIndex={0} role="img" aria-label={`${title}. Use the left and right arrow keys to read values${onPick ? ', Enter to see the orders' : ''}.`} aria-describedby={id} onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)} onClick={() => at != null && onPick?.(at)} style={{ cursor: onPick ? 'pointer' : 'default' }}>
        {tk.map(t => <g key={t}><line x1={L} x2={w - R} y1={y(t)} y2={y(t)} className={t === 0 ? 'bx-base' : 'bx-grid'} /><text x={L - 8} y={y(t) + 4} textAnchor="end" className="bx-tick">{(axisFormat || format)(t)}</text></g>)}
        {labels.map((l, i) => i % every === 0 && <text key={i} x={x(i)} y={height - 6} textAnchor={type === 'line' && n > 1 ? (i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle') : 'middle'} className="bx-tick">{l}</text>)}
        {at != null && type === 'line' && <line x1={x(at)} x2={x(at)} y1={T} y2={T + ih} className="bx-cross" />}
        {at != null && type === 'bar' && <rect x={L + band * at} y={T} width={band} height={ih} className="bx-hover" />}
        {type === 'bar' ? series.map((s, k) => { const g = Math.min(band * 0.72, 22 * series.length + 2), bw = (g - 2 * (series.length - 1)) / series.length; return s.values.map((v, i) => { if (!v) return null; const bx = x(i) - g / 2 + k * (bw + 2), top = y(Math.max(v, 0)), h = Math.abs(y(v) - y(0)), r = Math.min(4, bw / 2, h), up = v > 0; const d = up ? `M${bx},${top + h}V${top + r}Q${bx},${top} ${bx + r},${top}H${bx + bw - r}Q${bx + bw},${top} ${bx + bw},${top + r}V${top + h}Z` : `M${bx},${top}V${top + h - r}Q${bx},${top + h} ${bx + r},${top + h}H${bx + bw - r}Q${bx + bw},${top + h} ${bx + bw},${top + h - r}V${top}Z`; return <path key={s.name + i} d={d} fill={s.color} />; }); })
          : series.map(s => <g key={s.name}><polyline points={s.values.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dash ? '5 5' : undefined} />{n === 1 && <circle cx={x(0)} cy={y(s.values[0])} r="4" fill={s.color} />}{at != null && <circle cx={x(at)} cy={y(s.values[at])} r="5" fill={s.color} className="bx-ring" />}</g>)}
      </svg>}
      {at != null && w > 0 && <div className="bx-tip" style={{ left: Math.min(Math.max(x(at), 90), w - 90) }}><strong>{names[at]}</strong>{series.map(s => <div key={s.name}><span><i style={{ '--c': s.color }} />{s.name}</span><b>{format(s.values[at] || 0)}</b></div>)}</div>}
      <span id={id} className="bx-sr" aria-live="polite">{at != null ? `${names[at]}: ${series.map(s => `${s.name} ${format(s.values[at] || 0)}`).join(', ')}` : ''}</span>
    </div>
  </ChartFrame>;
}
/** Ranked horizontal bars; every row is a real button so it can be opened by keyboard. */
export function Bars({ title, hint, rows, format, onPick, head = ['Name', 'Amount'], color = 'var(--viz-1)', limit = 8, empty = 'Nothing to show for these dates.' }) {
  const [more, setMore] = useState(false); const show = more ? rows : rows.slice(0, limit), max = Math.max(1, ...rows.map(r => Math.abs(r.value)));
  return <ChartFrame title={title} hint={hint} table={rows.length ? { head: [...head, ...(rows[0].extra ? rows[0].extra.map(e => e[0]) : [])], rows: rows.map(r => [r.label, format(r.value), ...(r.extra || []).map(e => e[1])]) } : null}>
    {!rows.length ? <p className="bx-none">{empty}</p> : <ol className="bx-bars">{show.map(r => { const T = onPick ? 'button' : 'div'; return <li key={r.key ?? r.label}><T type={onPick ? 'button' : undefined} onClick={onPick ? () => onPick(r) : undefined}>
      <span className="l">{r.label}</span><span className="v">{format(r.value)}</span><span className="t"><i style={{ width: `${Math.max(Math.abs(r.value) / max * 100, r.value ? 1 : 0)}%`, background: r.value < 0 ? 'var(--viz-neg)' : color }} /></span>{r.sub && <span className="s">{r.sub}</span>}</T></li>; })}</ol>}
    {rows.length > limit && <button type="button" className="bx-link" onClick={() => setMore(!more)}>{more ? 'Show fewer' : `Show all ${rows.length}`}</button>}
  </ChartFrame>;
}
/** Where each dollar went, as a labeled statement with proportional bars. */
export function Waterfall({ title, hint, lines, format }) {
  const max = Math.max(1, ...lines.map(l => Math.abs(l.value)));
  return <ChartFrame title={title} hint={hint}><dl className="bx-fall">{lines.map(l => <div key={l.label} className={l.total ? 'total' : ''}><dt>{l.label}{l.note && <small>{l.note}</small>}</dt><dd className="t" aria-hidden="true"><i style={{ width: `${Math.abs(l.value) / max * 100}%`, background: l.total ? (l.value < 0 ? 'var(--viz-neg)' : 'var(--viz-1)') : 'var(--viz-muted)' }} /></dd><dd>{format(l.value)}</dd></div>)}</dl></ChartFrame>;
}
