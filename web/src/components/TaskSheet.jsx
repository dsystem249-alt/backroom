import React, { useState } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import { api, useApi, Sheet, Button, IconButton, Field, Input, Photo, Banner, Skeleton, ErrorState, toast, useBusy, money, Market, marketName, fileUrl } from '../ui.jsx';

export async function copyText(text, what = 'Copied') {
  try { await navigator.clipboard.writeText(text); } catch { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; (document.querySelector('.sheet') || document.body).append(t); t.select(); document.execCommand('copy'); t.remove(); }
  toast(what);
}
export const CopyRow = ({ k, v, raw }) => v == null || v === '' ? null : <div className="bx-copy"><div className="grow"><div className="k">{k}</div><div className="v">{v}</div></div><IconButton icon={Copy} label={`Copy ${k.toLowerCase()}`} onClick={() => copyText(String(raw ?? v), `${k} copied`)} /></div>;

/** One hand-finished marketplace step. Nothing is marked done until the seller says so here. */
export default function TaskSheet({ task: t, onClose }) {
  const needItem = t.type === 'publish' || t.type === 'update', mk = marketName(t.marketplace);
  const pv = useApi(needItem && t.item_id ? '/listings/preview' : null, { item_id: t.item_id, marketplace: t.marketplace }), it = useApi(needItem && t.item_id ? `/items/${t.item_id}` : null);
  const [url, setUrl] = useState(''), [count, setCount] = useState(''), [err, setErr] = useState(''), [busy, run] = useBusy();
  const done = (body, msg) => run(async () => { setErr(''); try { await api(`/jobs/${t.id}/complete`, { body }); toast(msg); onClose(); } catch (e) { setErr(e.message); } });
  const open = t.url && <Button kind="primary" icon={ExternalLink} href={t.url} target="_blank" rel="noreferrer">Open {mk}</Button>;
  const p = pv.data, i = it.data; let body, foot;
  if (t.type === 'publish') {
    body = pv.error ? <ErrorState error={pv.error} retry={pv.reload} /> : !p || !i ? <Skeleton rows={5} /> : <ol className="bx-steps">
      <li><div><h3>Open the new listing page</h3><div className="inline">{open}</div><p className="muted small" style={{ marginTop: 8 }}>With the Backroom extension installed, the form can be filled in for you. Otherwise copy each field below.</p></div></li>
      <li><div><h3>Add the photos</h3><div className="bx-thumbs">{p.photos.map((f, n) => <a key={f} href={fileUrl(f)} download={`photo-${n + 1}.${f.split('.').pop()}`} title="Save this photo"><Photo file={f} alt={`Photo ${n + 1}, select to save`} /></a>)}</div></div></li>
      <li><div><h3>Fill in the details</h3><CopyRow k="Title" v={p.title} /><CopyRow k="Description" v={p.description} /><CopyRow k="Price" v={money(p.price)} raw={(p.price / 100).toFixed(p.price % 100 ? 2 : 0)} /><CopyRow k="Category" v={p.category} /><CopyRow k="Brand" v={i.brand} /><CopyRow k="Size" v={i.size} /><CopyRow k="Condition" v={p.condition} /><CopyRow k="Color" v={i.color} /><CopyRow k="Quantity" v={p.quantity > 1 ? p.quantity : null} /></div></li>
      <li><div><h3>Post it on {mk}, then paste its link</h3><Field label="Listing link" hint="The link lets Backroom find this listing again when the item sells." error={err}><Input value={url} onChange={setUrl} type="url" inputMode="url" placeholder="https://" autoComplete="off" /></Field></div></li>
    </ol>;
    foot = <><Button onClick={() => { onClose(); location.hash = `#/by-hand/${t.listing_id}`; }}>Phone steps</Button><Button onClick={onClose}>Not yet</Button><Button kind="primary" busy={busy} disabled={!url.trim()} onClick={() => done({ url: url.trim(), state: 'active' }, `Marked as live on ${mk}`)}>It’s live</Button></>;
  } else if (t.type === 'delist') {
    body = <><ol className="bx-steps"><li><div><h3>Open the listing</h3><div className="inline">{open || <span className="muted">No link is saved for this listing. Find it on {mk} by its title.</span>}</div></div></li><li><div><h3>Delete it, or mark it as no longer available</h3><p className="muted">{t.instructions}</p></div></li><li><div><h3>Tell Backroom it’s gone</h3><p className="muted">Only confirm once you can see it’s no longer for sale.</p></div></li></ol>{err && <p className="bx-err">{err}</p>}</>;
    foot = <><Button busy={busy} onClick={() => done({ state: 'sold' }, 'Marked as sold there')}>It sold there</Button><Button kind="primary" busy={busy} onClick={() => done({ state: 'ended' }, `Removed from ${mk}`)}>It’s removed</Button></>;
  } else if (t.type === 'verify') {
    body = <><p className="muted">{t.instructions || `Open the listing and check whether it’s still for sale on ${mk}.`}</p><div style={{ marginTop: 14 }}>{open}</div>{err && <p className="bx-err">{err}</p>}</>;
    foot = <><Button busy={busy} onClick={() => done({ state: 'sold' }, 'Marked as sold')}>It sold</Button><Button busy={busy} onClick={() => done({ state: 'ended' }, 'Marked as removed')}>It’s gone</Button><Button kind="primary" busy={busy} onClick={() => done({ state: 'active' }, 'Still live')}>Still for sale</Button></>;
  } else {
    const pl = t.payload || {}; const counted = t.type === 'offers_to_likers' || t.type === 'share_session';
    body = <div className="stack"><p className="pre">{t.instructions}</p><div>{open}</div>
      {t.type === 'update' && p && <div><CopyRow k="Price" v={money(pl.price ?? p.price)} raw={((pl.price ?? p.price) / 100).toFixed(2)} /><CopyRow k="Title" v={p.title} /><CopyRow k="Description" v={p.description} /></div>}
      {pl.quantity != null && <CopyRow k="Quantity" v={String(pl.quantity)} />}{pl.tracking && <CopyRow k="Tracking number" v={pl.tracking} />}{pl.carrier && <CopyRow k="Carrier" v={pl.carrier} />}{pl.body && <CopyRow k="Message" v={pl.body} />}{pl.amount != null && <CopyRow k="Amount" v={money(pl.amount)} />}{pl.percent != null && <CopyRow k="Discount" v={`${pl.percent}%`} />}
      {counted && <Field label={t.type === 'share_session' ? 'How many did you share?' : 'How many offers did you send?'} hint="Optional. Keeps your activity history accurate."><Input value={count} onChange={setCount} inputMode="numeric" /></Field>}{err && <p className="bx-err">{err}</p>}</div>;
    foot = <><Button onClick={onClose}>Not yet</Button><Button kind="primary" busy={busy} onClick={() => done(counted && count ? { sent: +count || 0 } : {}, 'Marked as done')}>I’ve done this</Button></>;
  }
  return <Sheet open onClose={onClose} wide={t.type === 'publish'} title={t.item_title ? `${t.label} on ${mk}` : t.label} footer={foot}>
    {t.item_title && <div className="inline nowrap" style={{ marginBottom: 18 }}><Photo file={t.photo} size={52} /><div className="grow"><div className="strong">{t.item_title}</div><Market id={t.marketplace} /></div></div>}
    {(t.payload?.auto_failed || t.payload?.auto_started) && <div style={{ marginBottom: 18 }}><Banner kind="warn" title={t.payload.restore_review ? 'Check the marketplace first' : 'Hands-free mode stopped here'} action={<Button size="s" busy={busy} onClick={() => run(async () => { await api(`/jobs/${t.id}/handsfree`, { method: 'POST' }); onClose(); }, 'Retry requested')}>{t.payload.restore_review ? 'I checked, try again' : 'Let it try again'}</Button>}>{t.payload.auto_failed || 'Your browser pressed the final button and is checking the result.'}</Banner></div>}
    {t.payload?.sale && t.type === 'delist' && <div style={{ marginBottom: 18 }}><Banner kind="bad" title="This already sold somewhere else">Until it’s removed, another buyer could purchase it here too.</Banner></div>}{body}</Sheet>;
}
