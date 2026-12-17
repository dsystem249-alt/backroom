import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, onEvent } from './api.js';
export const AppContext = createContext(null);
export const useApp = () => useContext(AppContext);
export const go = h => { location.hash = h.startsWith('#') ? h : '#' + h; };
export function parseRoute(h = location.hash) { const [p, q] = h.replace(/^#\/?/, '').split('?'); return { parts: p.split('/').filter(Boolean).map(decodeURIComponent), query: Object.fromEntries(new URLSearchParams(q || '')) }; }
export function useRoute() { const [r, set] = useState(parseRoute); useEffect(() => { const f = () => set(parseRoute()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []); return r; }
/** Fetch + refetch when a live topic changes. Keeps old data on screen while refreshing. path=null skips. */
export function useApi(path, query, topics = []) {
  const [s, set] = useState({ data: null, error: null, loading: !!path }); const key = path ? path + JSON.stringify(query || {}) : null; const cur = useRef(key); const ac = useRef(null);
  const load = useCallback(async () => {
    if (!key) return; cur.current = key; ac.current?.abort(); ac.current = new AbortController(); set(x => ({ ...x, loading: true }));
    try { const data = await api(path, { query, signal: ac.current.signal }); if (cur.current === key) set({ data, error: null, loading: false }); }
    catch (e) { if (e.name !== 'AbortError' && cur.current === key) set(x => ({ ...x, error: e, loading: false })); }
  }, [key]);
  useEffect(() => { if (!key) set({ data: null, error: null, loading: false }); load(); return () => ac.current?.abort(); }, [load]);
  const tk = topics.join();
  useEffect(() => { if (!tk) return; let t; const off = onEvent(x => { if (x === '*' || topics.includes(x)) { clearTimeout(t); t = setTimeout(load, 180); } }); return () => { off(); clearTimeout(t); }; }, [load, tk]);
  return { ...s, reload: load, setData: d => set(x => ({ ...x, data: typeof d === 'function' ? d(x.data) : d })) };
}
export function useDebounced(v, ms = 250) { const [d, set] = useState(v); useEffect(() => { const t = setTimeout(() => set(v), ms); return () => clearTimeout(t); }, [v, ms]); return d; }
export function useLocal(key, init) { const [v, set] = useState(() => { try { const s = localStorage.getItem(key); return s ? JSON.parse(s) : init; } catch { return init; } }); return [v, x => { set(x); try { localStorage.setItem(key, JSON.stringify(x)); } catch {} }]; }
