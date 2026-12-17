import React, { useEffect, useState } from 'react';
import { CircleCheck, Hand, CircleMinus, ExternalLink, RefreshCw } from 'lucide-react';
import { api, useApi, Button, Card, Field, Input, Select, Segmented, Sheet, Status, Market, Banner, Skeleton, ErrorState, confirm, toast, relTime, useBusy } from '../ui.jsx';
import { CopyRow } from './TaskSheet.jsx';
import '../styles-b.css';
const CAP = { publish: 'List items', update: 'Edit listings', price: 'Change prices', quantity: 'Change quantities', end: 'Remove listings', verify: 'Check listings are live', orders: 'Find new sales', payment: 'See payment status', shipping: 'Send tracking numbers', offers: 'See buyer offers', offer_respond: 'Answer offers', likers: 'Offer to likers', messages: 'See messages', message_send: 'Send messages', returns: 'See returns and refunds', payouts: 'See payouts', fees: 'See exact fees', import: 'Bring in existing listings', share: 'Share listings' };
const HOW = {
  ebay: { link: 'https://developer.ebay.com/my/keys', redirect:'https://localhost/backroom/ebay', steps: [
    'In the eBay Developers Program, find your Production keyset. Copy the App ID and Cert ID.',
    'Under User Tokens, set up an OAuth redirect and use an accepted URL you control.',
    'Copy the Production RuName that eBay generates. This goes in the RuName field below.'
  ] },
  etsy: { link: 'https://www.etsy.com/developers/your-apps', redirect:'https://localhost/backroom/etsy', steps: [
    'Open your approved Etsy app for this shop. Register an app first if you need one.',
    'Add the callback address below exactly as shown.',
    'Copy its Keystring and Shared secret into the matching fields.'
  ] },
  depop: { link: 'https://partnerapi.depop.com/api-docs/', redirect:'https://localhost/backroom/depop', steps: [
    'Use direct access only if Depop has approved your integration. Otherwise, choose the browser helper.',
    'Enter either the API key alone or both the Client ID and Client secret.',
    'For a Client ID, register the callback address below with Depop.'
  ] }
};
export function Capabilities({ c }) {
  const g = { y: [], h: [], n: [] }; for (const [k, v] of Object.entries(c.capabilities)) if (CAP[k]) g[['api', 'practice'].includes(v) ? 'y' : ['assisted', 'manual'].includes(v) ? 'h' : 'n'].push(CAP[k]);
  const col = (k, I, t, none) => <div className={k}><h4><I size={17} />{t}</h4>{g[k].length ? <ul>{g[k].map(x => <li key={x}>{x}</li>)}</ul> : <p className="small muted">{none}</p>}</div>;
  return <div className="bx-caps">{col('y', CircleCheck, 'Works automatically', 'Nothing yet')}{col('h', Hand, 'Needs your click', 'Nothing')}{col('n', CircleMinus, 'Not available', 'Nothing')}</div>;
}
export default function MarketConnect({ m, open, onOpen }) {
  const [busy, run] = useBusy(); const st = !m.enabled ? 'off' : m.status === 'ok' ? (m.practice ? 'practice' : m.mode === 'assisted' ? 'assisted' : 'ok') : m.status;
  const off = async () => { const ok = await confirm({ title: `Turn off ${m.name}?`, body: m.live ? `${m.live} ${m.live === 1 ? 'listing is' : 'listings are'} still live there. Backroom will stop removing them after a sale, so take them down first or watch them yourself.` : 'Saved sign-in details are deleted. Your items and past orders stay.', action: 'Turn off', danger: true }); if (ok) run(() => api(`/connections/${m.marketplace}/disable`, { method: 'POST' }), `${m.short} is off`); };
  return <Card pad={false}><div className="row bx-mprow"><Market id={m.marketplace} size="l" label={m.name} /><div className="grow" /><div className="r"><Status kind="connection" value={st} />{m.enabled ? <Button size="s" onClick={() => onOpen(open ? null : m.marketplace)} aria-expanded={open}>{open ? 'Close' : 'Manage'}</Button> : <Button size="s" kind="primary" busy={busy} onClick={() => run(async () => { await api(`/connections/${m.marketplace}/enable`, { body: {} }); onOpen(m.marketplace); })}>Turn on</Button>}</div></div>
    {open && m.enabled && <div className="pad stack l" style={{ borderTop: '1px solid var(--line)', paddingTop: 18 }}>{m.status === 'expired' && <Banner kind="bad" title="Your sign-in expired">{m.waiting ? `${m.waiting} changes are waiting and will continue once you sign in.` : 'Sign in again to keep things in sync.'}</Banner>}{m.status === 'error' && <Banner kind="warn" title="Having trouble">{m.last_error} Backroom keeps trying on its own.</Banner>}{m.note && <Banner>{m.note}</Banner>}{m.copy_only && <Banner>{m.name} restricts accounts that use automated tools, so Backroom only gives you text and photos to copy unless you turn on hands-free mode.</Banner>}
      <Capabilities c={m} />{m.api_available && !m.practice && <ApiSetup m={m} />}{!m.api_available && !m.practice && <p className="muted small">{m.name} doesn’t give individual sellers a way to connect apps. Backroom prepares everything and you press the final button, or turn on hands-free mode and your browser does it, including checking for sales. <button type="button" className="bx-link" onClick={() => { location.hash = '#/settings/extension'; }}>Set up hands-free</button></p>}
      {m.access === 'invite' && m.mode === 'assisted' && <p className="muted small">Until Depop approves you, everything works with your click.</p>}
      <div className="inline between"><span className="small muted">{m.account && `Signed in as ${m.account}. `}{m.last_sync_at && `Last checked ${relTime(m.last_sync_at)}.`}</span><div className="inline">{['api', 'practice'].includes(m.mode) && m.status === 'ok' && <Button size="s" icon={RefreshCw} busy={busy} onClick={() => run(() => api(`/connections/${m.marketplace}/sync`, { method: 'POST' }), 'Checking now')}>Check now</Button>}<Button size="s" kind="danger" busy={busy} onClick={off}>Turn off</Button></div></div></div>}</Card>;
}
export function ApiSetup({ m, guided = false, refresh }) {
  const H = HOW[m.marketplace];
  const [keys, setKeys] = useState({}), [edit, setEdit] = useState(!m.has_keys);
  const [auth, setAuth] = useState(null), [pasted, setPasted] = useState(''), [err, setErr] = useState('');
  const [busy, run] = useBusy();
  const want = guided || m.mode === 'api';
  const base = '/connections/' + m.marketplace;
  const tokenOnly = m.key_fields.some(f => f.name === 'apiKey' && f.saved);
  const checked = m.enabled && m.mode === 'api' && m.signed_in && m.status === 'ok' && m.last_ok_at;
  const action = f => run(async () => {
    setErr('');
    try { await f(); } catch (e) { setErr(e.message); }
    finally { await refresh?.(); }
  });
  const save = () => action(async () => {
    const result = await api(base + '/keys', { body: keys });
    setKeys({}); setEdit(false); setAuth(null); setPasted('');
    if (result.signed_in) await api(base + '/test', { method:'POST' });
    toast(result.signed_in ? 'Connection checked' : 'Keys saved. Continue to sign in.');
  });
  const start = () => action(async () => {
    const r = await api(base + '/auth/start', { method: 'POST' });
    setAuth(r.url); setPasted('');
    window.open(r.url, '_blank', 'noopener,noreferrer');
  });
  const finish = () => action(async () => {
    await api(base + '/auth/finish', {body:{value:pasted}});
    setAuth(null); setPasted(''); toast(m.short + ' connection checked');
  });
  return <div className="stack">
    {!guided && <div className="inline between"><h3>How to connect</h3>
      <Segmented label="Connection type" value={want ? 'api' : 'assisted'}
        onChange={mode => action(() => api(base + '/enable', {body:{mode}}))}
        options={[{value:'api',label:'Automatic'},{value:'assisted',label:'With my click'}]} />
    </div>}
    {want && <>
      {edit ? <>
        <Card title={'Get app keys from ' + m.short}><div className="stack">
          <ol style={{paddingLeft:21,margin:0,lineHeight:1.55}}>{H.steps.map(s => <li key={s}>{s}</li>)}</ol>
          {H.redirect && <CopyRow k={m.marketplace === 'ebay' ? 'Suggested accepted URL' : 'Callback address'} v={H.redirect} />}
          <div><Button icon={ExternalLink} href={H.link} target="_blank" rel="noopener noreferrer">Open {m.short} developer page</Button></div>
        </div></Card>
        <Card title="Save your app keys"><div className="stack">
          {m.key_fields.map(f => <Field key={f.name} label={f.label + (f.optional ? ' (optional)' : '')}
            hint={f.saved ? 'Already saved. Leave blank to keep it.' : undefined}>
            <Input type={f.secret ? 'password' : 'text'} autoComplete="off" spellCheck={false} autoCapitalize="none"
              value={keys[f.name] || ''} onChange={value => setKeys(old => ({...old,[f.name]:value}))} />
          </Field>)}
          <p className="muted small">Backroom encrypts these keys on your computer and leaves them out of backups. Changing keys may require you to sign in again.</p>
          <div className="inline"><Button kind="primary" busy={busy} onClick={save}>Save keys</Button>
            {m.has_keys && <Button disabled={busy} onClick={() => {setEdit(false);setKeys({});setErr('');}}>Cancel</Button>}</div>
        </div></Card>
      </> : <div className="inline between"><span className="good"><CircleCheck size={15} /> Keys saved</span>
        <Button size="s" kind="ghost" onClick={() => {setEdit(true);setAuth(null);setPasted('');setErr('');}}>Change keys</Button></div>}
      {m.has_keys && !edit && !tokenOnly && <Card title={'Sign in to ' + m.short}><div className="stack">
        <p>Use the shop you want to connect. Review the permissions on {m.short} before approving.</p>
        <div><Button kind={checked ? 'soft' : 'primary'} icon={ExternalLink} busy={busy} onClick={start}>{(auth || m.auth_pending) ? 'Restart sign-in' : m.signed_in ? 'Sign in again' : 'Sign in on ' + m.short}</Button></div>
        {(auth || m.auth_pending) && <>
          {auth && <a className="setup-text" href={auth} target="_blank" rel="noopener noreferrer">Reopen the sign-in page</a>}
          <p>After approval, copy the full address from the browser bar and paste it below. A localhost address may show a connection error. You only need the address. Keep it private.</p>
          <Field label="Address after approval"><Input type="password" autoComplete="off" value={pasted} onChange={setPasted} placeholder="Paste the full address" /></Field>
          <div><Button busy={busy} kind="primary" disabled={!pasted.trim()} onClick={finish}>Finish connecting</Button></div>
        </>}
      </div></Card>}
      {m.signed_in && !edit && m.mode === 'api' && <div className="inline">
        <Button busy={busy} onClick={() => action(async () => {
          const result = await api(base + '/test', {method:'POST'});
          if (!result.tested || result.status !== 'ok') throw new Error('The connection could not be verified.');
          toast(m.short + ' connection checked');
        })}>Test connection</Button>
        {checked && <span className="good small">Checked {relTime(m.last_ok_at)}</span>}
      </div>}
      {checked && !edit && !auth && <Card title="Listing defaults"><Options m={m} refresh={refresh} /></Card>}
    </>}
    {err && <p className="setup-error" role="alert">{err}</p>}
  </div>;
}
function Options({ m, refresh }) {
  const r = useApi(`/connections/${m.marketplace}/options`), [v, setV] = useState({}), [busy, run] = useBusy(); useEffect(() => { if (r.data) setV(Object.fromEntries(r.data.fields.map(f => [f.key, f.value ?? '']))); }, [r.data]);
  if (r.error) return <ErrorState error={r.error} retry={r.reload} />; if (!r.data) return <Skeleton rows={2} />; if (!r.data.fields.length) return <p className="muted small">{r.data.note || 'No defaults to choose.'}</p>;
  return <div className="stack s">{r.data.fields.map(f => <Field key={f.key} label={f.label} hint={f.help}>{f.type === 'text' ? <Input value={v[f.key]} onChange={x => setV({ ...v, [f.key]: x })} /> : <Select value={String(v[f.key] ?? '')} onChange={x => setV({ ...v, [f.key]: f.options.find(o => String(o.value) === x)?.value ?? null })} placeholder="Choose one" options={f.options.map(o => ({ value: String(o.value), label: o.label }))} />}</Field>)}<div className="inline"><Button kind="primary" size="s" busy={busy} disabled={r.data.fields.some(f => f.required && !String(v[f.key] ?? '').trim())} onClick={() => run(async () => { await api(`/connections/${m.marketplace}/config`, { body: v }); await refresh?.(); await r.reload(); }, 'Listing defaults saved')}>Save defaults</Button><Button size="s" onClick={r.reload}>Reload</Button></div></div>;
}
