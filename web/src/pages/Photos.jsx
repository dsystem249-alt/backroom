import { useState } from 'react';
import { Images, Wand2 } from 'lucide-react';
import { api, Button, Checkbox, Empty, ErrorState, go, Page, Photo, Search, Segmented, Sheet, Skeleton, toast, useApi, useDebounced, Row } from '../ui.jsx';
import { uploadPhotos } from '../lib/image.js';
import PhotoEditor from '../components/PhotoEditor.jsx';
export default function Photos() {
  const [view, setView] = useState('all'), [n, setN] = useState(120), [sel, setSel] = useState(new Set()), [edit, setEdit] = useState(null), [put, setPut] = useState(false), [prog, setProg] = useState(null); const { data, error, reload } = useApi('/photos', { limit: n, item: view === 'none' ? 'none' : undefined }, ['items']);
  const add = async l => { l = [...l]; if (!l.length) return; setProg(l.length); const bad = await uploadPhotos(null, l); setProg(null); bad.length ? toast(bad[0], { kind: 'bad' }) : toast(`${l.length} added`); reload(); }; const flip = id => setSel(s => { const x = new Set(s); x.has(id) ? x.delete(id) : x.add(id); return x; });
  const rows = data || [], picked = rows.filter(p => sel.has(p.id));
  return <Page title="Photo library" wide back="/inventory" actions={<label className="btn btn-primary" style={{ cursor: 'pointer' }}><Images size={18} />{prog ? `Adding ${prog}` : 'Add photos'}<input className="sr" type="file" accept="image/*" multiple disabled={!!prog} onChange={e => { const f = [...e.target.files]; e.target.value = ''; add(f); }} /></label>}>
    <div className="toolbar"><Segmented label="Show" value={view} onChange={v => { setView(v); setSel(new Set()); }} options={[{ value: 'all', label: 'All photos' }, { value: 'none', label: 'Not on an item' }]} /></div>
    <div onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={e => { e.preventDefault(); add(e.dataTransfer.files); }}>
    {error ? <ErrorState error={error} retry={reload} /> : !data ? <Skeleton /> : !rows.length ? <Empty icon="Images" title={view === 'none' ? 'Every photo is on an item' : 'No photos yet'} body="Shoot a batch, drop it here, then sort the photos onto items." /> : <div className="items" style={{ gap: 14 }}>{rows.map(p => <div key={p.id} className={`item ${sel.has(p.id) ? 'sel' : ''}`}><Checkbox checked={sel.has(p.id)} onChange={() => flip(p.id)} label={`Select photo ${p.name || p.id}`} /><button className="open" onClick={() => sel.size ? flip(p.id) : setEdit([p])} aria-label={`Edit ${p.item_title || p.name || 'photo'}`}><Photo file={p.file} fill /></button>{p.item_id ? <button className="link small ellipsis" style={{ width: '100%', paddingTop: 6 }} onClick={() => go(`/inventory/${p.item_id}`)}>{p.item_title || 'Untitled item'}</button> : <div className="small muted" style={{ paddingTop: 6 }}>Not on an item</div>}</div>)}</div>}</div>
    {rows.length >= n && <div className="pager"><Button onClick={() => setN(n + 120)}>Show more</Button></div>}
    {sel.size > 0 && <div className="bulk"><span className="strong num">{sel.size} selected</span><Button size="s" icon={Wand2} onClick={() => setEdit(picked)}>Edit</Button><Button size="s" onClick={() => setPut(true)}>Put on an item</Button><Button size="s" kind="ghost" onClick={() => setSel(new Set())}>Clear</Button></div>}
    {edit && <PhotoEditor photos={edit} onClose={() => setEdit(null)} onSaved={() => { reload(); setSel(new Set()); }} />}
    {put && <ItemPicker title="Choose an item" onClose={() => setPut(false)} onPick={async it => { try { await api('/photos/assign', { body: { ids: [...sel], item_id: it.id } }); toast(`Added to ${it.title || it.internal_id}`); setSel(new Set()); setPut(false); reload(); } catch (e) { toast(e); } }} onNew={async title => { try { const it = await api('/items', { body: { title } }); await api('/photos/assign', { body: { ids: [...sel], item_id: it.id } }); go(`/inventory/${it.id}`); } catch (e) { toast(e); } }} />}
  </Page>;
}
/** Reusable "which item?" sheet. onNew is optional. */
export function ItemPicker({ title, onClose, onPick, onNew, status = 'all' }) {
  const [q, setQ] = useState(''), d = useDebounced(q), { data } = useApi('/items', { search: d, status, limit: 25 });
  return <Sheet title={title} onClose={onClose}><div className="stack"><Search value={q} onChange={setQ} placeholder="Search inventory" data-autofocus />{onNew && q.trim() && <Button icon="Plus" onClick={() => onNew(q.trim())}>Create “{q.trim()}”</Button>}<div style={{ margin: '0 -18px' }}>{data?.items.map(it => <Row key={it.id} left={<Photo file={it.photo} size={46} />} title={it.title || 'Untitled item'} sub={[it.sku, it.size].filter(Boolean).join(', ')} onClick={() => onPick(it)} />)}{data && !data.items.length && <p className="muted" style={{ padding: 18 }}>Nothing matches.</p>}</div></div></Sheet>;
}
