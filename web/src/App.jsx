import './setup.css';
import { Component, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Calculator, Archive, Bell, Camera, ChartColumn, FileDown, HandCoins, House, MessageCircle, Package, Plus, Receipt, Settings as Gear, Tags, Wand, Ellipsis, History, LifeBuoy } from 'lucide-react';
import { api, isPractice, onEvent, setPracticeFlag, startEvents, stopEvents } from './api.js';
import { AppContext, go, useRoute } from './hooks.jsx';
import { Button, ErrorState, Field, Input, MoneyInput, Overlays, Sheet, Skeleton, TextArea, setLocale, toast } from './ui.jsx';
import { uploadPhotos } from './lib/image.js';
import Gate from './pages/Gate.jsx';

const L = { taxes: lazy(() => import('./pages/Taxes.jsx')), home: lazy(() => import('./pages/Home.jsx')), inventory: lazy(() => import('./pages/Inventory.jsx')), item: lazy(() => import('./pages/Item.jsx')), listings: lazy(() => import('./pages/Listings.jsx')), orders: lazy(() => import('./pages/Orders.jsx')), order: lazy(() => import('./pages/Order.jsx')), messages: lazy(() => import('./pages/Messages.jsx')), offers: lazy(() => import('./pages/Offers.jsx')), automation: lazy(() => import('./pages/Automation.jsx')), analytics: lazy(() => import('./pages/Analytics.jsx')), expenses: lazy(() => import('./pages/Expenses.jsx')), notifications: lazy(() => import('./pages/Notifications.jsx')), settings: lazy(() => import('./pages/Settings.jsx')), onboarding: lazy(() => import('./pages/Onboarding.jsx')), import: lazy(() => import('./pages/Import.jsx')), photos: lazy(() => import('./pages/Photos.jsx')), activity: lazy(() => import('./pages/Activity.jsx')), help: lazy(() => import('./pages/Help.jsx')), 'by-hand': lazy(() => import('./pages/ByHand.jsx')), simple: lazy(() => import('./pages/SellerHome.jsx')) };
const NAV = [['home', 'Home', House], ['inventory', 'Inventory', Archive], ['listings', 'Listings', Tags], ['orders', 'Orders', Package], ['messages', 'Messages', MessageCircle], ['offers', 'Offers', HandCoins], ['automation', 'Automation', Wand], ['analytics', 'Analytics', ChartColumn], ['expenses', 'Expenses', Receipt], ['taxes', 'Taxes', Calculator], ['notifications', 'Notifications', Bell], ['help', 'Help', LifeBuoy], ['settings', 'Settings', Gear]];
/** What a seller sees. Everything else is still reachable by an admin. */
const SELLER = ['home', 'inventory', 'orders', 'messages', 'offers', 'taxes', 'notifications', 'help', 'settings'];
const EXTRA = [['photos', 'Photo library', Camera], ['import', 'Import', FileDown], ['activity', 'Activity', History]];

class Boundary extends Component { state = {}; static getDerivedStateFromError(e) { return { e }; } componentDidUpdate(p) { if (p.k !== this.props.k && this.state.e) this.setState({ e: null }); } render() { return this.state.e ? <main className="page"><ErrorState error={this.state.e} retry={() => location.reload()} /></main> : this.props.children; } }

export default function App() {
  const route = useRoute(); const [status, setStatus] = useState(null), [settings, setSettings] = useState(null), [connections, setConn] = useState([]), [counts, setCounts] = useState({}), [err, setErr] = useState(null), [online, setOnline] = useState(true), [practice, setP] = useState(isPractice()), [more, setMore] = useState(false), [adding, setAdding] = useState(false);
  const loadStatus = useCallback(async () => { try { setErr(null); setStatus(await api('/status')); } catch (e) { setErr(e); } }, []);
  const loadCounts = useCallback(async () => {
    const get = (p, q) => api(p, { query: q }).catch(() => null); const [n, o, of, m, j] = await Promise.all([get('/notifications/counts'), get('/orders', { limit: 1 }), get('/offers', { status: 'pending', limit: 1 }), get('/messages', { limit: 1 }), get('/jobs', { view: 'needs_you', limit: 1 })]);
    setCounts({ notifications: n?.unread || 0, critical: n?.critical || 0, ...(o?.counts ? { ship: o.counts.ship, overdue: o.counts.overdue, unpaid: o.counts.unpaid } : {}), orders: (o?.counts?.ship || 0) + (o?.counts?.unpaid || 0), offers: of?.counts?.pending ?? of?.total ?? 0, messages: m?.unread ?? m?.counts?.unread ?? 0, listings: j?.total ?? j?.counts?.needs_you ?? 0 });
  }, []);
  const load = useCallback(async () => { try { const [s, c] = await Promise.all([api('/settings'), api('/connections').catch(() => [])]); setSettings(s); setConn(Array.isArray(c) ? c : c.connections || []); loadCounts(); } catch (e) { if (e.status !== 401) setErr(e); } }, [loadCounts]);
  useEffect(() => { loadStatus(); }, []);
  useEffect(() => { const net = e => setOnline(e.detail), out = () => { setStatus(s => s && { ...s, user: null }); }; addEventListener('br:net', net); addEventListener('br:signedout', out); return () => { removeEventListener('br:net', net); removeEventListener('br:signedout', out); }; }, []);
  useEffect(() => { if (online) return; const t = setInterval(() => fetch('/api/status').then(r => r.ok && setOnline(true), () => {}), 4000); return () => clearInterval(t); }, [online]);
  const user = status?.user;
  useEffect(() => { if (!user) return; setSettings(null); load(); startEvents(); let t; const off = onEvent((x, d) => { if (x === 'connections' || x === '*') api('/connections').then(c => setConn(Array.isArray(c) ? c : c.connections || [])).catch(() => {}); clearTimeout(t); t = setTimeout(loadCounts, 400); if (x === 'notifications' && d?.title && window.Notification?.permission === 'granted' && desktop.on && document.hidden) { const n = new Notification(d.title, { body: d.body, icon: '/icon-192.png', tag: String(d.id) }); n.onclick = () => { focus(); if (d.link) go(d.link); n.close(); }; } }); return () => { off(); clearTimeout(t); stopEvents(); }; }, [user?.id, practice]);
  useEffect(() => { const a = settings?.appearance || cached(); const r = document.documentElement, mq = matchMedia('(prefers-color-scheme: dark)'); if (settings) { try { localStorage.setItem('br.look', JSON.stringify(a)); } catch {} setLocale(settings.locale || {}); desktop.on = !!settings.notifications?.desktop; } const f = () => { r.dataset.theme = a.theme === 'system' || !a.theme ? (mq.matches ? 'dark' : 'light') : a.theme; }; f(); r.dataset.size = a.textSize || 'default'; r.dataset.glass = a.transparency === false ? 'off' : 'on'; mq.addEventListener('change', f); return () => mq.removeEventListener('change', f); }, [settings]);
  if (settings?.locale) setLocale(settings.locale);
  const ctx = useMemo(() => ({
    status, settings, connections, counts, practice, online, go, seller: user?.role === 'seller', reloadStatus: loadStatus, reloadCounts: loadCounts, addItem: () => setAdding(true), features: settings?.features || {},
    saveSettings: async patch => { const r = await api('/settings', { method: 'PUT', body: patch }); setSettings(s => ({ ...s, ...r })); if (r?.lanUrl !== undefined) setStatus(s => ({ ...s, lanUrl: r.lanUrl })); return r; },
    setPractice: v => { setPracticeFlag(v); setP(v); go('/home'); }
  }), [status, settings, connections, counts, practice, online]);

  if (err && !status) return <div className="gate"><ErrorState error={err} retry={loadStatus} /></div>;
  if (!status) return <div className="gate"><div className="gate-card"><Skeleton rows={2} /></div></div>;
  if (!user) return <><Gate status={status} onDone={loadStatus} /><Overlays /></>;
  if (!settings) return <div className="page" style={{ paddingTop: 40 }}>{err ? <ErrorState error={err} retry={load} /> : <Skeleton />}</div>;
  const seller = user.role === 'seller'; const name = route.parts[0] || 'home', hasId = route.parts[1]; const view = name === 'inventory' && hasId ? 'item' : name === 'orders' && hasId ? 'order' : (name === 'home' || name === 'onboarding') && seller ? 'simple' : L[name] ? name : 'home', V = L[view];
  const onboard = !seller && (view === 'onboarding' || (!practice && !settings.onboarding?.done && !hasId && view === 'home')); const f = settings.features || {};
  const nav = NAV.filter(([k]) => f[k] !== false && (!seller || SELLER.includes(k))); const active = name === 'item' ? 'inventory' : name;
  const link = ([k, label, C], cls = 'nav') => <a key={k} className={cls} href={`#/${k}`} title={label} aria-current={active === k ? 'page' : undefined} onClick={() => setMore(false)}><C size={cls === 'tab' ? 23 : 19} aria-hidden="true" /><span className="lbl">{label}</span>{counts[k] > 0 && <span className={`badge ${(k === 'orders' && counts.overdue) || (k === 'notifications' && counts.critical) ? 'hot' : ''}`}>{counts[k] > 99 ? '99+' : counts[k]}<span className="sr"> waiting</span></span>}</a>;
  const strips = <>{!seller && !onboard && name === 'home' && settings.onboarding?.paused &&
    <div className="setup-resume">Your account setup is saved.<button onClick={() => go('/onboarding')}>Resume setup</button></div>}{!online && <div className="strip off" role="alert">Backroom can’t be reached. What you type is kept on this device until it’s back.</div>}{practice && <div className="strip"><span>Practice mode<span className="hide-n">. Everything here is pretend and nothing reaches a real marketplace.</span><span className="show-n">: nothing here is real</span></span><button onClick={() => ctx.setPractice(false)}>Leave<span className="hide-n"> practice</span></button></div>}</>;
  if (onboard) return <AppContext.Provider value={ctx}>{strips}<Boundary k={location.hash}><Suspense fallback={<div className="gate" />}><L.onboarding /></Suspense></Boundary><Overlays /></AppContext.Provider>;
  return <AppContext.Provider value={ctx}><a href="#main" className="sr" onClick={e => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
    <div className="shell">
      <nav className="side" aria-label="Main"><div className="brand"><img src="/icon.svg" alt="" /><span>Backroom</span></div>{nav.slice(0, -3).map(x => link(x))}<div className="nav-gap" />{nav.slice(-3).map(x => link(x))}</nav>
      <div className="main">{strips}<Boundary k={location.hash}><Suspense fallback={<main className="page" style={{ paddingTop: 72 }}><Skeleton /></main>}><V key={view + (hasId && ['item', 'order', 'by-hand'].includes(view) ? hasId : '')} id={hasId ? route.parts[1] : undefined} /></Suspense></Boundary></div>
    </div>
    <nav className="tabs" aria-label="Main">{link(NAV[0], 'tab')}{link(NAV[1], 'tab')}<button className="tab add" onClick={() => setAdding(true)} aria-label="Add an item"><span className="plus"><Plus size={24} /></span></button>{link(NAV[3], 'tab')}<button className="tab" onClick={() => setMore(true)} aria-current={!['home', 'inventory', 'orders'].includes(active) ? 'page' : undefined}><Ellipsis size={23} /><span>More</span>{counts.messages + counts.offers + counts.notifications > 0 && <span className={`badge ${counts.critical ? 'hot' : ''}`}>{Math.min(99, counts.messages + counts.offers + counts.notifications)}</span>}</button></nav>
    {more && <Sheet title="More" onClose={() => setMore(false)}><div style={{ margin: '0 -10px' }}>{nav.filter(([k]) => !['home', 'inventory', 'orders'].includes(k)).concat(seller ? [] : EXTRA).map(x => link(x))}</div></Sheet>}
    {adding && <QuickAdd onClose={() => setAdding(false)} />}<Overlays /></AppContext.Provider>;
}
const desktop = { on: false }; const cached = () => { try { return JSON.parse(localStorage.getItem('br.look')) || {}; } catch { return {}; } };

/** Photos first, then just what's needed to save. Everything else can wait for the item page. */
function QuickAdd({ onClose }) {
  const [f, set] = useState({ title: '', description: '', purchase_cost: null, target_price: null, quantity: 1 }), [files, setFiles] = useState([]), [busy, setBusy] = useState(false), [n, setN] = useState(0); const up = k => v => set(x => ({ ...x, [k]: v }));
  const urls = useMemo(() => files.map(x => URL.createObjectURL(x)), [files]); useEffect(() => () => urls.forEach(u => URL.revokeObjectURL(u)), [urls]);
  const { connections, settings } = useContext(AppContext), on = connections.filter(c => c.enabled && (c.mode !== 'api' || (c.status === 'ok' && c.signed_in && c.last_ok_at)) && c.marketplace !== 'other').map(c => c.marketplace), def = settings.listing.defaultMarkets.filter(m => on.includes(m)), to = def.length ? def : on;
  const list = async () => {
    if (!f.title.trim() || !files.length || !f.target_price) return toast('Add a photo, a name and a price to list it.', { kind: 'bad' }); setBusy(true);
    try {
      const t = { ...f, purchase_cost: f.purchase_cost || 0, description: f.description || f.title }, x = await api('/items/autofill', { body: { title: f.title, description: f.description || '' } }); const it = await api('/items', { body: { ...t, ...x.fields, purchase_date: new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10) } }); const bad = await uploadPhotos(it.id, files);
      const r = bad.length ? { queued: 0, skipped: [{ reason: `A photo couldn’t be added: ${bad[0]}` }] } : await api('/listings/publish', { body: { item_ids: [it.id], marketplaces: to } }); onClose(); go(`/inventory/${it.id}`);
      if (r.queued) toast(`Listing on ${r.queued} ${r.queued === 1 ? 'marketplace' : 'marketplaces'}${r.skipped?.length ? `. ${r.skipped.length} ${r.skipped.length === 1 ? 'needs' : 'need'} more details first` : ''}`, { kind: r.skipped?.length ? 'info' : 'good' }); else toast(`Saved, but not listed yet. ${r.skipped?.[0]?.reason || ''}`, { kind: 'bad' });
    } catch (e) { toast(e); } setBusy(false);
  };
  const save = async again => {
    if (!f.title.trim() && !files.length) return toast('Add a name or a photo first.', { kind: 'bad' }); setBusy(true);
    try { const it = await api('/items', { body: { ...f, purchase_cost: f.purchase_cost || 0, purchase_date: new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10) } }); const bad = await uploadPhotos(it.id, files); if (bad.length) toast(`Saved, but ${bad.length} ${bad.length === 1 ? 'photo' : 'photos'} couldn’t be added: ${bad[0]}`, { kind: 'bad' }); else toast('Item added'); if (again) { set({ title: '', description: '', purchase_cost: null, target_price: null, quantity: 1 }); setFiles([]); setN(n + 1); } else { onClose(); go(`/inventory/${it.id}`); } }
    catch (e) { toast(e); } setBusy(false);
  };
  return <Sheet title="Add an item" onClose={onClose} footer={<><Button onClick={() => save(true)} disabled={busy}><span className="hide-n">Save and add another</span><span className="show-n">Add more</span></Button><Button kind={to.length ? 'soft' : 'primary'} busy={busy} onClick={() => save(false)}>Save</Button>{to.length > 0 && <Button kind="primary" busy={busy} onClick={list}>List it</Button>}</>}>
    <form className="stack" key={n} onSubmit={e => { e.preventDefault(); save(false); }}>
      <div className="inline">{urls.map((u, i) => <span key={u} className="photo" style={{ width: 74, height: 74 }}><img src={u} alt={`Photo ${i + 1}`} /></span>)}<label className="drop" style={{ width: files.length ? 74 : '100%', height: files.length ? 74 : 104 }}><Camera size={22} />{files.length ? <span className="sr">Add more photos</span> : 'Take or choose photos'}<input className="sr" type="file" accept="image/*" multiple onChange={e => { const l = [...e.target.files]; e.target.value = ''; setFiles(x => [...x, ...l]); }} /></label></div>
      <Field label="What is it?"><Input value={f.title} onChange={up('title')} placeholder="Nike Air Max 90, men’s 10" autoFocus maxLength={300} /></Field>
      <div className="grid2"><Field label="What you paid"><MoneyInput value={f.purchase_cost} onChange={up('purchase_cost')} /></Field><Field label="Asking price"><MoneyInput value={f.target_price} onChange={up('target_price')} /></Field></div>
      <Field label="Description" hint="Condition, flaws, measurements. Brand, size and color are picked out for you."><TextArea rows={3} value={f.description} onChange={up('description')} /></Field>
      <button type="submit" hidden />
    </form></Sheet>;
}
