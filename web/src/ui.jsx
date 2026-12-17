import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as I from 'lucide-react';
import * as NAMED from 'virtual:icons';
import { api, fileUrl } from './api.js';
import { useApp, go } from './hooks.jsx';
export { api, apiUrl, fileUrl, onEvent } from './api.js';
export { useApp, useApi, useRoute, useDebounced, useLocal, go } from './hooks.jsx';

/* ---------- formatting ---------- */
let loc = { currency: 'USD', hour12: true, dateFormat: 'medium' }; export const setLocale = l => { loc = { ...loc, ...l }; };
export function money(c, { sign, short } = {}) {
  if (c == null) return '–'; const v = c / 100; const o = { style: 'currency', currency: loc.currency }; if (short) { o.maximumFractionDigits = Math.abs(v) >= 100 ? 0 : 2; o.minimumFractionDigits = 0; if (Math.abs(v) >= 1e4) { o.notation = 'compact'; o.maximumFractionDigits = 1; } } if (sign) o.signDisplay = 'exceptZero';
  return new Intl.NumberFormat(undefined, o).format(v);
}
export const currencySymbol = () => new Intl.NumberFormat(undefined, { style: 'currency', currency: loc.currency }).formatToParts(0).find(p => p.type === 'currency')?.value || '$';
export function fmtDate(iso, kind = 'short') {
  if (!iso) return '–'; const d = new Date(/^\d{4}-\d\d-\d\d$/.test(iso) ? iso + 'T12:00:00' : iso); if (isNaN(d)) return '–'; const t = { hour: 'numeric', minute: '2-digit', hour12: loc.hour12 }; const yr = d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {};
  if (loc.dateFormat === 'iso' && kind !== 'time') { const s = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, 0)}-${String(d.getDate()).padStart(2, 0)}`; return kind === 'long' ? s + ' ' + d.toLocaleTimeString(undefined, t) : s; }
  if (loc.dateFormat === 'numeric' && kind === 'short') return d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric', year: 'numeric' });
  if (kind === 'time') return d.toLocaleTimeString(undefined, t); if (kind === 'long') return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', ...t });
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...yr });
}
export function relTime(iso) {
  if (!iso) return '–'; const s = (new Date(iso) - Date.now()) / 1000, a = Math.abs(s); if (a < 45) return s > 0 ? 'in a moment' : 'just now'; const f = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  if (a < 3600) return f.format(Math.round(s / 60), 'minute'); if (a < 86400) return f.format(Math.round(s / 3600), 'hour'); if (a < 86400 * 14) return f.format(Math.round(s / 86400), 'day'); return fmtDate(iso);
}

/* ---------- basics ---------- */
const ic = (icon, size = 18) => !icon ? null : typeof icon === 'string' ? (NAMED[icon] ? <X as={NAMED[icon]} size={size} /> : null) : icon.type ? icon : <X as={icon} size={size} />;
const X = ({ as: C, size }) => <C size={size} aria-hidden="true" />;
export const Icon = ({ name, size }) => ic(name, size);
export function Button({ kind = 'soft', size, icon, busy, children, className = '', block, href, type = 'button', ...p }) {
  const c = `btn btn-${kind} ${size ? `btn-${size[0]}` : ''} ${block ? 'block' : ''} ${className}`, inner = <>{busy ? <I.LoaderCircle size={17} className="spin" aria-hidden="true" /> : ic(icon, size === 's' ? 16 : 18)}{children}</>;
  return href ? <a className={c} href={href} {...p}>{inner}</a> : <button type={type} className={c} disabled={busy || p.disabled} aria-busy={busy || undefined} {...p} {...(busy ? { disabled: true } : {})}>{inner}</button>;
}
export const IconButton = ({ icon, label, size, on, className = '', ...p }) => <button type="button" className={`iconbtn ${size === 's' ? 's' : ''} ${on ? 'on' : ''} ${className}`} aria-label={label} title={label} {...p}>{ic(icon, 19)}</button>;
export function Page({ title, actions, children, back, wide }) {
  useEffect(() => { document.title = title ? `${title} – Backroom` : 'Backroom'; }, [title]);
  return <><div className="top"><div className={`top-in ${wide ? 'wide' : ''}`}>{back && <IconButton icon={I.ChevronLeft} label="Back" onClick={() => typeof back === 'function' ? back() : typeof back === 'string' ? go(back) : history.back()} />}<h1 className="grow ellipsis">{title}</h1>{actions && <div className="inline nowrap">{actions}</div>}</div></div><main id="main" className={`page ${wide ? 'wide' : ''}`}>{children}</main></>;
}
export const Card = ({ title, action, children, pad = true, className = '', ...p }) => <section className={`card ${className}`} {...p}>{(title || action) && <header><h2>{title}</h2>{action}</header>}{pad ? <div className="pad">{children}</div> : children}</section>;
export function Row({ left, title, sub, right, onClick, href, ...p }) {
  const c = <>{left}<div className="grow"><div className="t">{title}</div>{sub && <div className="s">{sub}</div>}</div>{right != null && <div className="r">{right}</div>}</>;
  return href ? <a className="row" href={href} {...p}>{c}</a> : onClick ? <button type="button" className="row" onClick={onClick} {...p}>{c}</button> : <div className="row" {...p}>{c}</div>;
}
export const Segmented = ({ options, value, onChange, label }) => <div className="seg" role="group" aria-label={label}>{options.map(o => { const x = typeof o === 'string' ? { value: o, label: o } : o; return <button type="button" key={x.value} aria-pressed={value === x.value} onClick={() => onChange(x.value)}>{ic(x.icon, 16)}{x.label}{x.count != null && <span className="n">{x.count}</span>}</button>; })}</div>;
export function Field({ label, hint, error, children, className = '', right }) {
  const id = useId(); const one = children && !Array.isArray(children) && typeof children === 'object' && 'type' in children;
  return <div className={`field ${className}`}>{label && <div className="inline between lab"><label htmlFor={id}>{label}</label>{right}</div>}{one ? cloneElement(children, { id: children.props.id || id, 'aria-invalid': error ? true : undefined, 'aria-describedby': hint || error ? id + 'h' : undefined }) : children}{error ? <div className="err" id={id + 'h'}>{error}</div> : hint && <div className="hint" id={id + 'h'}>{hint}</div>}</div>;
}
/** onChange receives the value, not the event. */
export const Input = ({ onChange, value, className = '', size, ref, ...p }) => <input ref={ref} className={`input ${size === 's' ? 's' : ''} ${className}`} value={value ?? ''} onChange={e => onChange?.(e.target.value, e)} {...p} />;
export const TextArea = ({ onChange, value, className = '', ref, ...p }) => <textarea ref={ref} className={`input ${className}`} value={value ?? ''} onChange={e => onChange?.(e.target.value, e)} {...p} />;
export const Select = ({ options, value, onChange, size, className = '', placeholder, ...p }) => <select className={`input ${size === 's' ? 's' : ''} ${className}`} value={value ?? ''} onChange={e => onChange?.(e.target.value, e)} {...p}>{placeholder && <option value="">{placeholder}</option>}{options.map(o => { const x = typeof o === 'object' ? o : { value: o, label: o }; return <option key={x.value} value={x.value} disabled={x.disabled}>{x.label}</option>; })}</select>;
export function MoneyInput({ value, onChange, size, ...p }) {
  const f = v => v == null ? '' : (v / 100).toFixed(v % 100 ? 2 : 0); const [t, set] = useState(f(value)); const last = useRef(value);
  useEffect(() => { if (value !== last.current) { last.current = value; set(f(value)); } }, [value]);
  return <div className="money"><span aria-hidden="true">{currencySymbol()}</span><input className={`input ${size === 's' ? 's' : ''}`} inputMode="decimal" autoComplete="off" value={t} {...p} onChange={e => { const s = e.target.value.replace(/[^\d.,-]/g, ''); set(s); const n = parseFloat(s.replace(/,(?=\d{3})/g, '').replace(',', '.')); const v = s === '' || isNaN(n) ? null : Math.round(n * 100); last.current = v; onChange?.(v); }} onBlur={() => set(f(last.current))} /></div>;
}
export const Toggle = ({ checked, onChange, label, hint, disabled }) => <label className="toggle">{(label || hint) && <span className="grow"><span className="strong" style={{ fontWeight: 550 }}>{label}</span>{hint && <span className="small muted" style={{ display: 'block' }}>{hint}</span>}</span>}<span className="box"><input type="checkbox" role="switch" checked={!!checked} disabled={disabled} onChange={e => onChange(e.target.checked)} /><span className="sw" /></span></label>;
export function Checkbox({ checked, indeterminate, onChange, label, children, ...p }) { const r = useRef(); useEffect(() => { if (r.current) r.current.indeterminate = !!indeterminate; }, [indeterminate]); return <label className="check"><input ref={r} type="checkbox" checked={!!checked} onChange={e => onChange(e.target.checked, e)} {...(children ? {} : { 'aria-label': label })} {...p} />{children}</label>; }
export const Search = ({ value, onChange, placeholder = 'Search', ...p }) => <div className="search"><I.Search size={18} aria-hidden="true" /><input className="input" type="text" inputMode="search" enterKeyHint="search" aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} {...p} />{value && <IconButton icon={I.X} label="Clear search" onClick={() => onChange('')} />}</div>;

/* ---------- overlays ---------- */
let locks = 0;
function useModal(open, onClose, ref) {
  const oc = useRef(onClose); oc.current = onClose;
  useEffect(() => {
    if (!open) return; const prev = document.activeElement; locks++; document.body.style.overflow = 'hidden'; const el = ref.current; const q = () => [...el.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select,textarea,[tabindex="0"]')].filter(x => x.offsetParent);
    if (!el.contains(document.activeElement)) (el.querySelector('[autofocus],[data-autofocus]') || el).focus({ preventScroll: true });
    const k = e => { const all = document.querySelectorAll('.sheet'); if (all[all.length - 1] !== el) return; if (e.key === 'Escape' && !document.querySelector('.menu')) { e.stopPropagation(); oc.current?.(); } if (e.key === 'Tab') { const f = q(); if (!f.length) return; const a = document.activeElement; if (e.shiftKey && (a === f[0] || a === el)) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && a === f[f.length - 1]) { e.preventDefault(); f[0].focus(); } } };
    addEventListener('keydown', k); return () => { removeEventListener('keydown', k); if (!--locks) document.body.style.overflow = ''; prev?.focus?.({ preventScroll: true }); };
  }, [open]);
}
export function Sheet({ open = true, onClose, title, footer, wide, full, children }) {
  const r = useRef(), id = useId(); useModal(open, onClose, r); if (!open) return null;
  return createPortal(<div className="scrim" onMouseDown={e => e.target === e.currentTarget && onClose?.()}><div ref={r} className={`sheet ${wide ? 'wide' : ''} ${full ? 'full' : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} style={{ outline: 0 }}><header><h2 id={id}>{title}</h2>{onClose && <IconButton icon={I.X} label="Close" onClick={onClose} />}</header><div className="body">{children}</div>{footer && <footer>{footer}</footer>}</div></div>, document.body);
}
let askFn, toastFn;
export const confirm = o => new Promise(res => askFn ? askFn({ ...o, res }) : res(false));
export const toast = (msg, o = {}) => toastFn?.({ id: Math.random(), msg: msg instanceof Error ? msg.message : msg, kind: msg instanceof Error ? 'bad' : 'good', ...o });
export function Overlays() {
  const [ask, setAsk] = useState(null), [ts, setTs] = useState([]);
  useEffect(() => { askFn = setAsk; toastFn = t => { setTs(x => [...x.slice(-2), t]); setTimeout(() => setTs(x => x.filter(y => y.id !== t.id)), t.undo || t.action ? 8000 : t.kind === 'bad' ? 6500 : 3800); }; return () => { askFn = toastFn = null; }; }, []);
  const end = v => { ask.res(v); setAsk(null); }; const drop = id => setTs(x => x.filter(y => y.id !== id));
  return <>{ask && <Sheet title={ask.title} onClose={() => end(false)} footer={<><Button onClick={() => end(false)}>{ask.cancel || 'Cancel'}</Button><Button kind={ask.danger ? 'danger' : 'primary'} data-autofocus onClick={() => end(true)}>{ask.action || 'Continue'}</Button></>}><div className="muted pre">{ask.body}</div></Sheet>}
    {createPortal(<div className="toasts" role="status" aria-live="polite">{ts.map(t => <div key={t.id} className={`toast ${t.kind}`}>{t.kind === 'bad' ? <I.CircleAlert size={19} /> : t.kind === 'info' ? <I.Info size={19} /> : <I.CircleCheck size={19} />}<span>{t.msg}</span>{t.undo && <button onClick={async () => { drop(t.id); try { await api('/audit/undo', { body: { batch: t.undo } }); toast('Undone'); t.onUndo?.(); } catch (e) { toast(e); } }}>Undo</button>}{t.action && <button onClick={() => { drop(t.id); t.action.onClick(); }}>{t.action.label}</button>}</div>)}</div>, document.body)}</>;
}
export function Menu({ trigger, items, label = 'More' }) {
  const [at, set] = useState(null), box = useRef(), tr = useRef(); const list = items.filter(Boolean);
  useLayoutEffect(() => { if (!at || !box.current) return; const m = box.current, r = m.getBoundingClientRect(); m.style.left = Math.max(8, Math.min(at.right - r.width, innerWidth - r.width - 8)) + 'px'; const below = at.bottom + 6 + r.height < innerHeight - 8; m.style.top = (below ? at.bottom + 6 : Math.max(8, at.top - r.height - 6)) + 'px'; m.querySelector('button:not(:disabled)')?.focus(); }, [at]);
  useEffect(() => { if (!at) return; const c = e => { if (e.type === 'keydown') { const b = [...box.current.querySelectorAll('button:not(:disabled)')], i = b.indexOf(document.activeElement); if (e.key === 'Escape') { e.stopPropagation(); set(null); tr.current?.querySelector('button')?.focus(); } else if (e.key === 'ArrowDown') { e.preventDefault(); b[(i + 1) % b.length].focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); b[(i - 1 + b.length) % b.length].focus(); } else if (e.key === 'Tab') set(null); } else if (!box.current?.contains(e.target)) set(null); }; addEventListener('mousedown', c); addEventListener('keydown', c, true); addEventListener('scroll', c, true); addEventListener('resize', c); return () => { removeEventListener('mousedown', c); removeEventListener('keydown', c, true); removeEventListener('scroll', c, true); removeEventListener('resize', c); }; }, [at]);
  const t = trigger || <IconButton icon={I.Ellipsis} label={label} />;
  return <span ref={tr} style={{ display: 'inline-flex' }}>{cloneElement(t, { onClick: e => { e.stopPropagation(); e.preventDefault(); set(at ? null : e.currentTarget.getBoundingClientRect()); }, 'aria-haspopup': 'menu', 'aria-expanded': !!at })}{at && createPortal(<div className="menu" role="menu" ref={box} style={{ left: 0, top: -999 }}>{list.map((x, i) => x === '-' || x.divider ? <hr key={i} /> : <button key={i} role="menuitem" type="button" className={x.danger ? 'bad' : ''} disabled={x.disabled} onClick={e => { e.stopPropagation(); set(null); x.onClick(); }}>{ic(x.icon, 17)}<span className="grow">{x.label}</span>{x.checked && <I.Check size={16} />}</button>)}</div>, document.body)}</span>;
}

/* ---------- status ---------- */
const S = {
  listing: { not_listed: ['Not listed', '', 'CircleDashed'], draft: ['Draft', '', 'PencilLine'], publishing: ['Publishing', 'info', 'CloudUpload'], active: ['Active', 'good', 'CircleCheck'], update_pending: ['Update pending', 'info', 'RefreshCw'], reserved: ['Reserved', 'warn', 'Lock'], sold: ['Sold', 'info', 'BadgeDollarSign'], delisting: ['Removing', 'warn', 'CircleMinus'], delisted: ['Removed', '', 'CircleOff'], failed: ['Failed', 'bad', 'CircleX'], attention: ['Needs attention', 'bad', 'TriangleAlert'] },
  order: { new: ['New order', 'info', 'Sparkles'], sold: ['Sold', 'info', 'BadgeDollarSign'], reserved: ['Reserved', 'warn', 'Lock'], completed: ['Completed', 'good', 'CircleCheck'], canceled: ['Canceled', '', 'CircleX'], return_requested: ['Return requested', 'serious', 'Undo2'], returned: ['Returned', '', 'Undo2'], disputed: ['Disputed', 'bad', 'TriangleAlert'] },
  payment: { awaiting: ['Not paid yet', 'warn', 'Hourglass'], pending: ['Payment pending', 'warn', 'Hourglass'], confirmed: ['Paid', 'good', 'CircleCheck'], failed: ['Payment failed', 'bad', 'CircleX'], partially_refunded: ['Partly refunded', 'serious', 'Undo2'], refunded: ['Refunded', '', 'Undo2'] },
  fulfillment: { awaiting_payment: ['Wait for payment', 'warn', 'Hourglass'], ready: ['Ready to ship', 'info', 'Package'], packing: ['Packing', 'info', 'PackageOpen'], packed: ['Packed', 'info', 'PackageCheck'], label_created: ['Label created', 'info', 'Tag'], shipped: ['Shipped', 'good', 'Truck'], in_transit: ['In transit', 'good', 'Truck'], delivered: ['Delivered', 'good', 'CircleCheck'], exception: ['Delivery problem', 'bad', 'TriangleAlert'] },
  payout: { not_eligible: ['No payout yet', '', 'Clock'], pending: ['Payout pending', 'warn', 'Clock'], processing: ['Payout on its way', 'info', 'Landmark'], received: ['Payout received', 'good', 'CircleCheck'], on_hold: ['Payout on hold', 'serious', 'CirclePause'], failed: ['Payout failed', 'bad', 'CircleX'] },
  job: { queued: ['Waiting', '', 'Clock'], running: ['Working', 'info', 'LoaderCircle'], needs_you: ['Needs you', 'warn', 'Hand'], blocked: ['Sign-in needed', 'bad', 'KeyRound'], succeeded: ['Done', 'good', 'CircleCheck'], failed: ['Failed', 'bad', 'CircleX'], cancelled: ['Canceled', '', 'CircleOff'] },
  item: { unlisted: ['Not listed', 'warn', 'CircleDashed'], listed: ['Listed', 'good', 'CircleCheck'], reserved: ['Sold, to ship', 'info', 'Package'], sold: ['Sold', '', 'BadgeDollarSign'], out_of_stock: ['Out of stock', '', 'CircleOff'], archived: ['Archived', '', 'Archive'] },
  offer: { pending: ['Waiting for you', 'warn', 'Hourglass'], accepted: ['Accepted', 'good', 'CircleCheck'], declined: ['Declined', '', 'CircleX'], countered: ['Countered', 'info', 'Repeat2'], expired: ['Expired', '', 'Clock'], sent: ['Sent', 'info', 'Send'], withdrawn: ['Withdrawn', '', 'CircleOff'] },
  connection: { off: ['Not set up', '', 'CircleDashed'], ok: ['Connected', 'good', 'CircleCheck'], expired: ['Sign in again', 'bad', 'KeyRound'], error: ['Having trouble', 'serious', 'TriangleAlert'], setup: ['Finish setup', 'warn', 'Wrench'], assisted: ['With your help', 'info', 'Hand'], practice: ['Practice', 'warn', 'FlaskConical'] }
};
export const statusLabel = (k, v) => S[k]?.[v]?.[0] || String(v || '').replace(/_/g, ' ');
export const statusOptions = k => Object.entries(S[k]).map(([value, x]) => ({ value, label: x[0] }));
export function Status({ kind, value, label }) { const [t, c, i] = S[kind]?.[value] || [String(value || '–').replace(/_/g, ' '), '', 'Circle']; return <span className={`pill ${c}`}>{ic(i, 14)}{label || t}</span>; }
export const MARKETS = { ebay: ['eBay', '#0064d2', 'e'], poshmark: ['Poshmark', '#7f0353', 'P'], mercari: ['Mercari', '#4b56d2', 'M'], facebook: ['Facebook', '#0866ff', 'f'], etsy: ['Etsy', '#c84a0c', 'E'], depop: ['Depop', '#d31d1d', 'D'], vinted: ['Vinted', '#067d84', 'V'], other: ['In person', '#6b7280', '•'] };
export const marketName = id => MARKETS[id]?.[0] || id;
export function Market({ id, size, label = true, off }) { const [n, c, l] = MARKETS[id] || [id, '#6b7280', '?']; return <span className={`market ${size === 'l' ? 'l' : ''} ${off ? 'off' : ''}`} title={label ? undefined : n}><i style={{ background: c }} aria-hidden="true">{l}</i>{label ? <span>{typeof label === 'string' ? label : n}</span> : <span className="sr">{n}</span>}</span>; }

/* ---------- states ---------- */
export const Empty = ({ icon = 'Inbox', title, body, action }) => <div className="empty"><div className="ic">{ic(icon, 26)}</div><h2>{title}</h2>{body && <p>{body}</p>}{action}</div>;
export const ErrorState = ({ error, retry }) => <div className="empty" role="alert"><div className="ic" style={{ background: 'var(--bad-soft)', color: 'var(--bad-text)' }}><I.CircleAlert size={26} /></div><h2>{error?.status === 0 ? 'Can’t reach Backroom' : 'This didn’t load'}</h2><p>{error?.message}</p><div className="inline" style={{ justifyContent: 'center' }}>{retry && <Button icon={I.RefreshCw} onClick={retry}>Try again</Button>}{error?.status !== 0 && <Button kind="ghost" onClick={() => go(`/help?kind=problem&from=${encodeURIComponent(location.hash.slice(1).split('?')[0])}&about=${encodeURIComponent('I saw this error: ' + (error?.message || 'unknown'))}`)}>Report this</Button>}</div></div>;
export const Skeleton = ({ rows = 4, height = 60 }) => <div className="stack s" aria-busy="true" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className="skel" style={{ height }} />)}</div>;
export const Banner = ({ kind = 'info', title, children, action }) => <div className={`banner ${kind}`} role={kind === 'bad' ? 'alert' : undefined}>{ic({ info: 'Info', warn: 'TriangleAlert', bad: 'CircleAlert', good: 'CircleCheck' }[kind], 20)}<div className="b">{title && <strong>{title}</strong>}{children}</div>{action}</div>;
export function Photo({ file, size = 48, alt = '', fill }) { const [bad, set] = useState(false); useEffect(() => set(false), [file]); return <span className="photo" style={fill ? undefined : { width: size, height: size }}>{file && !bad ? <img src={fileUrl(file)} alt={alt} loading="lazy" decoding="async" onError={() => set(true)} /> : <I.Image size={fill ? 34 : Math.min(24, size / 2)} aria-hidden="true" />}</span>; }
export const Pager = ({ total, limit, offset, onChange }) => total <= limit ? null : <nav className="pager" aria-label="Pages"><IconButton icon={I.ChevronLeft} label="Previous page" disabled={!offset} onClick={() => onChange(Math.max(0, offset - limit))} /><span className="num muted">{(offset + 1).toLocaleString()} to {Math.min(total, offset + limit).toLocaleString()} of {total.toLocaleString()}</span><IconButton icon={I.ChevronRight} label="Next page" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)} /></nav>;
/** Run an async action with a busy flag and an error toast. const [busy, run] = useBusy(); run(async () => ...) */
export function useBusy() { const [b, set] = useState(false); return [b, async (f, ok) => { set(true); try { const r = await f(); if (ok) toast(ok); return r; } catch (e) { toast(e); return undefined; } finally { set(false); } }]; }
