import { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, RotateCcw, Share2 } from 'lucide-react';
import { api, useApi, go, Page, Button, Card, Field, Input, Banner, ErrorState, Skeleton, Photo, Market, marketName, toast, useBusy, money, fileUrl } from '../ui.jsx';
import { copyText } from '../components/TaskSheet.jsx';
import '../styles-b.css';
/** Listing something yourself, made for a phone: photos, copy buttons, open the site, paste the link. */
export default function ByHand({ id }) {
  const r = useApi(`/listings/${id}`, {}, ['listings', 'jobs']), l = r.data, it = useApi(l ? `/items/${l.item_id}` : null), meta = useApi('/meta'), i = it.data; const [url, setUrl] = useState(''), [done, setDone] = useState({}), [busy, run] = useBusy(), [held, setHeld] = useState(false), [wait, setWait] = useState('');
  // Keep the browser's hands off while a person is doing it, so it can't go up twice.
  useEffect(() => { if (!l?.job?.id || held || l.status === 'active') return; api(`/jobs/${l.job.id}/by-hand`, { body: { on: true } }).then(() => { setHeld(true); setWait(''); }, e => { if (e.code === 'busy') { setWait(e.message); } else setHeld(true); }); }, [l?.job?.id, held]);
  if (r.error) return <Page title="List it yourself" back="/inventory"><ErrorState error={r.error} retry={r.reload} /></Page>; if (!l || !i) return <Page title="List it yourself"><Skeleton rows={5} /></Page>;
  const mk = marketName(l.marketplace), p = l.preview, M = meta.data?.markets?.[l.marketplace]; const photos = (p.photos || []).filter(Boolean);
  if (['active', 'update_pending'].includes(l.status)) return <Page title={i.title} back={`/inventory/${i.id}`}><Card><div className="empty"><div className="ic" style={{ background: 'var(--good-soft)', color: 'var(--good-text)' }}><Check size={26} /></div><h2>It’s live on {mk}</h2><p>Backroom will take it down if it sells somewhere else.</p><Button kind="primary" onClick={() => go('/home')}>Done</Button></div></Card></Page>;
  // Removal was asked for while it was being posted, and only the seller can see whether it went up.
  const ending = l.meta?.end_requested;
  if (ending && l.job?.status === 'needs_you') return <Page title={`Is it on ${mk}?`} back={`/inventory/${i.id}`}><div className="byhand stack">
    <div className="inline nowrap"><Photo file={i.photos?.[0]?.file} size={60} /><div className="grow"><div className="strong">{i.title}</div><Market id={l.marketplace} /></div></div>
    <Banner kind={ending.sale ? 'bad' : 'warn'} title={ending.sale ? 'This already sold somewhere else' : 'You removed this while it was being posted'}>It may have gone up on {mk}. Check your listings there, then tell Backroom.</Banner>
    <div><Button icon={ExternalLink} href={M?.listingsUrl || l.url} target="_blank" rel="noreferrer">Open my {mk} listings</Button></div>
    <Card title="Yes, it’s there"><div className="stack"><Field label={`${mk} link`} hint="Backroom saves the link and starts taking it down."><Input type="url" inputMode="url" value={url} onChange={setUrl} placeholder="https://" autoComplete="off" /></Field><Button kind="primary" busy={busy} disabled={!url.trim()} onClick={() => run(async () => { await api(`/listings/${id}/confirm`, { body: { state: 'active', url: url.trim() } }); go('#/listings?view=tasks'); }, 'Taking it down')} block>Take it down</Button></div></Card>
    <Card title="No, it isn’t there"><Button busy={busy} onClick={() => run(async () => { await api(`/jobs/${l.job.id}/cancel`, { method: 'POST' }); go(`/inventory/${i.id}`); }, 'Closed')} block>It never went up</Button></Card>
  </div></Page>;
  const price = String(p.price % 100 ? (p.price / 100).toFixed(2) : p.price / 100), F = [['Title', p.title], ['Description', p.description], ['Price', money(p.price), price], ['Category', p.category], ['Brand', i.brand], ['Size', i.size], ['Condition', p.condition], ['Color', i.color], ['Quantity', p.quantity > 1 ? String(p.quantity) : '']].filter(x => x[1]);
  const save = () => run(async () => {
    const files = []; for (const [n, f] of photos.entries()) { const b = await (await fetch(fileUrl(f))).blob(); files.push(new File([b], `${(i.title || 'photo').replace(/[^\w]+/g, '-').slice(0, 30)}-${n + 1}.${f.split('.').pop()}`, { type: b.type })); }
    if (navigator.canShare?.({ files })) { try { await navigator.share({ files }); setDone(d => ({ ...d, photos: true })); return; } catch (e) { if (e.name === 'AbortError') return; } }
    for (const f of files) { const u = URL.createObjectURL(f), a = document.createElement('a'); a.href = u; a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000); await new Promise(x => setTimeout(x, 350)); } setDone(d => ({ ...d, photos: true })); toast(`${files.length} ${files.length === 1 ? 'photo' : 'photos'} saved`);
  });
  const finish = () => run(async () => { await api(`/listings/${id}/confirm`, { body: { state: 'active', url: url.trim() } }); r.reload(); });
  const again = () => run(async () => { if (l.job?.status === 'needs_you') await api(`/jobs/${l.job.id}/handsfree`, { method: 'POST' }); else if (l.job?.status === 'failed') await api(`/jobs/${l.job.id}/retry`, { method: 'POST' }); else await api('/listings/publish', { body: { item_ids: [i.id], marketplaces: [l.marketplace] } }); go(`/inventory/${i.id}`); }, 'Trying again');
  const why = l.job?.payload?.auto_failed || l.job?.last_error || l.error;
  return <Page title="List it yourself" back={`/inventory/${i.id}`}><div className="byhand stack">
    <div className="inline nowrap"><Photo file={i.photos?.[0]?.file} size={60} /><div className="grow"><div className="strong">{i.title}</div><Market id={l.marketplace} /></div></div>
    {wait ? <Banner kind="warn" title="Hold on a minute" action={<Button size="s" onClick={() => { setHeld(false); r.reload(); }}>Check again</Button>}>{wait}</Banner> : why && <Banner kind="warn" title={l.job?.payload?.restore_review ? `Check ${mk} before posting` : `It didn’t post to ${mk}`} action={<Button size="s" icon={RotateCcw} busy={busy} onClick={again}>{l.job?.payload?.restore_review ? 'I checked, try again' : 'Try again'}</Button>}>{why}</Banner>}
    <Card title="1. Save the photos"><div className="stack"><div className="bx-thumbs">{photos.map((f, n) => <Photo key={f} file={f} fill alt={`Photo ${n + 1}`} />)}</div><Button icon={done.photos ? Check : navigator.canShare ? Share2 : Download} busy={busy} onClick={save} block>{done.photos ? 'Save them again' : `Save ${photos.length === 1 ? 'the photo' : `all ${photos.length} photos`}`}</Button></div></Card>
    <Card title={`2. Copy into ${mk}`} pad={false}><div className="pad"><Button kind="primary" icon={ExternalLink} href={M?.sellUrl || l.url} target="_blank" rel="noreferrer" block>Open {mk}</Button></div>{F.map(([k, v, raw]) => <button key={k} type="button" className="copyline" onClick={async () => { await copyText(raw || v, `${k} copied`); setDone(d => ({ ...d, [k]: true })); }}><span className="grow"><span className="small muted">{k}</span><span className="v">{v}</span></span><span className={done[k] ? 'good' : 'muted'}>{done[k] ? <Check size={20} /> : <Copy size={20} />}</span></button>)}</Card>
    <Card title="3. Paste the link"><div className="stack"><p className="muted small">On the new listing, tap Share, then Copy link. Backroom needs it to take this down when it sells somewhere else.</p><Field label={`${mk} link`}><Input type="url" inputMode="url" value={url} onChange={setUrl} placeholder="https://" autoComplete="off" /></Field><Button kind="primary" size="l" busy={busy} disabled={!url.trim()} onClick={finish} block>It’s live</Button></div></Card>
  </div></Page>;
}
