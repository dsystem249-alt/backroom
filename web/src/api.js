let practice = false; try { practice = localStorage.getItem('br.practice') === '1'; } catch {}
export const isPractice = () => practice;
export function setPracticeFlag(v) { practice = v; try { localStorage.setItem('br.practice', v ? '1' : '0'); } catch {} }
export function apiUrl(path, query) {
  const u = new URLSearchParams(); for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== null && v !== '') u.set(k, v);
  if (practice) u.set('space', 'practice'); const s = u.toString(); return '/api' + path + (s ? (path.includes('?') ? '&' : '?') + s : '');
}
export const fileUrl = name => name ? apiUrl('/files/' + name) : '';
/** raw: a Blob/ArrayBuffer sent as-is. Throws Error with .status and .code; status 0 means the PC running Backroom can't be reached. */
export async function api(path, { method, body, raw, query, signal } = {}) {
  method ||= body !== undefined || raw ? 'POST' : 'GET'; let r;
  try {
    r = await fetch(apiUrl(path, query), { method, signal, credentials: 'same-origin', headers: { 'X-Backroom': '1', ...(raw ? { 'Content-Type': raw.type || 'application/octet-stream' } : body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
  } catch (e) { if (e.name === 'AbortError') throw e; window.dispatchEvent(new CustomEvent('br:net', { detail: false })); throw Object.assign(new Error('Backroom can’t be reached. Check that it’s running on your PC.'), { status: 0, code: 'offline' }); }
  window.dispatchEvent(new CustomEvent('br:net', { detail: true }));
  const text = await r.text(); let d = null; try { d = text ? JSON.parse(text) : null; } catch { d = text; }
  if (!r.ok) { if (r.status === 401 && !path.startsWith('/auth')) window.dispatchEvent(new Event('br:signedout')); throw Object.assign(new Error(d?.error || `Something went wrong (${r.status}).`), { ...(d && typeof d === 'object' ? d : {}), status: r.status, code: d?.code }); }
  return d;
}
/** Live updates from the server. Handlers get (topic, data). */
const subs = new Set(); let es = null, stopped = true;
const TOPICS = ['items', 'listings', 'orders', 'offers', 'messages', 'notifications', 'jobs', 'connections', 'automations', 'expenses', 'settings', 'approvals'];
export const onEvent = f => { subs.add(f); return () => subs.delete(f); };
const fire = (t, d) => subs.forEach(f => f(t, d));
export function startEvents() {
  stopped = false; es?.close(); es = new EventSource(apiUrl('/events'));
  const parse = s => { try { return JSON.parse(s); } catch { return null; } };
  es.onmessage = e => { const d = parse(e.data); if (d?.topic) fire(d.topic, d.data); };
  for (const t of TOPICS) es.addEventListener(t, e => fire(t, parse(e.data)));
  let first = true; es.onopen = () => { window.dispatchEvent(new CustomEvent('br:net', { detail: true })); if (!first) fire('*'); first = false; };
  es.onerror = () => { if (!stopped) fetch('/api/status').then(() => {}, () => window.dispatchEvent(new CustomEvent('br:net', { detail: false }))); };
}
export function stopEvents() { stopped = true; es?.close(); es = null; }
