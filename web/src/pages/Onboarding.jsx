import { useEffect, useState } from 'react';
import { CircleCheck, ExternalLink, Receipt } from 'lucide-react';
import { api, Banner, Button, Card, ErrorState, Field, Select, Skeleton, Toggle, useApi, useApp, useBusy, fmtDate } from '../ui.jsx';
import { CopyRow } from '../components/TaskSheet.jsx';
import { ApiSetup } from '../components/MarketConnect.jsx';
import SetupGuide from '../components/SetupGuide.jsx';

export default function Onboarding() {
  return <SetupGuide LiveLink={LiveLink} Extras={Extras} />;
}

function LiveLink(props) {
  const { m, saved, run, save, busy, refresh, linked } = props;
  const id = m.marketplace;
  // Selecting a route is reversible. A live account is only changed by a
  // deliberate action inside the relevant connector.
  const fixed = m.enabled && m.mode === 'api' && m.signed_in;
  const mode = fixed ? 'api' : saved.methods?.[id] ||
    (m.enabled ? m.mode : m.access === 'api' ? 'api' : 'assisted');
  const direct = m.api_available && mode === 'api';
  return <div className="stack">
    {m.api_available && !fixed && <div>
      <p className="setup-lead">{m.access === 'invite' ? 'Use the browser helper unless you already have Depop partner access.' : 'Choose direct access if you have app keys. The browser helper works without them.'}</p>
      <div className="inline">{[['api', 'Direct access'], ['assisted', 'Browser helper']].map(([key, text]) =>
        <Button key={key} kind={mode === key ? 'primary' : 'soft'} disabled={busy} aria-pressed={mode === key}
          onClick={() => run(() => save({ methods: { [id]: key } }))}>{text}</Button>)}</div>
    </div>}
    {m.last_error && <Banner kind="warn" title="This shop needs attention">{m.last_error}</Banner>}
    {direct ? <>
      {linked && m.mode === 'api' && <div className="setup-success" role="status"><CircleCheck /><span>Connection checked{m.account ? ' · ' + m.account : ''}. Review the listing defaults below.</span></div>}
      <ApiSetup m={m} guided refresh={refresh} />
    </> : <BrowserLink {...props} />}
  </div>;
}

function BrowserLink({ m, devices, busy, run, save, refresh, linked }) {
  const [code, setCode] = useState(null);
  const [deviceId, setDeviceId] = useState(null);
  const [checked, setChecked] = useState(false);
  const [adding, setAdding] = useState(false);
  const list = devices.data || [];
  const { settings } = useApp();
  const lastDevice = settings.onboarding?.confirmed?.[m.marketplace];
  const device = list.find(d => d.id === (deviceId ?? lastDevice?.id)) || list.at(-1);
  const paired = device && !adding;
  useEffect(() => {
    if (!code) return;
    const newest = devices.data?.find(d => !code.previous.includes(d.id));
    if (newest) {
      setCode(null);
      setDeviceId(newest.id);
      setAdding(false);
      setChecked(false);
      return;
    }
    const until = Date.parse(code.expires_at) - Date.now();
    if (until <= 0) { setCode(null); return; }
    const timer = setInterval(devices.reload, 3000);
    const expiry = setTimeout(() => setCode(null), until);
    return () => { clearInterval(timer); clearTimeout(expiry); };
  }, [code, devices.data, devices.reload]);
  if (devices.error) return <ErrorState error={devices.error} retry={devices.reload} />;
  if (!devices.data) return <Skeleton rows={3} />;
  const confirm = () => run(async () => {
    if (!device || !checked) return;
    const current = await api('/ext/devices');
    if (!current.some(d => d.id === device.id && d.created_at === device.created_at)) {
      await devices.reload();
      throw new Error('That browser is no longer paired. Pair your browser and try again.');
    }
    if (!m.enabled || m.mode !== 'assisted' || m.status !== 'ok') {
      await api('/connections/' + m.marketplace + '/enable', { body: { mode: 'assisted' } });
    }
    await save({ confirmed: { [m.marketplace]: {id:device.id, created:device.created_at} } });
    await refresh();
    setChecked(false);
  });
  return <div className="stack">
    <p className="muted">{m.copy_only ? 'Vinted uses copy and paste. The helper gives you text and photos and you post each listing yourself.' : 'Pair the helper once, then sign in to each shop in that same browser. Pairing does not turn on hands-free posting.'}</p>
    {!paired ? <>
      <Card title="1. Add the helper on your computer"><div className="stack">
        <p>Use Chrome or Edge on the computer running Backroom. Copy the matching address into a new tab.</p>
        <CopyRow k="Chrome" v="chrome://extensions" /><CopyRow k="Edge" v="edge://extensions" />
        <p>Turn on <strong>Developer mode</strong>, choose <strong>Load unpacked</strong> and pick the <strong>extension</strong> folder inside your Backroom folder. Keep that folder in place.</p>
      </div></Card>
      <Card title="2. Pair this browser"><div className="stack">
        <p>Click the Backroom helper in your browser’s Extensions menu. Enter the address and one-time code, then choose <strong>Connect</strong>.</p>
        <CopyRow k="Backroom address" v={location.origin} />
        {code && <div role="status"><div className="setup-code">{code.code}</div>
          <p className="muted small">Waiting for your browser. This code expires at {fmtDate(code.expires_at, 'time')}. Keep it private.</p></div>}
        <div className="inline"><Button kind="primary" busy={busy} onClick={() => run(async () => {
          const pair = await api('/ext/code', {method:'POST'});
          setCode({ ...pair, previous: list.map(d => d.id) });
        })}>{code ? 'Get a new code' : 'Get a pairing code'}</Button>
        <Button onClick={devices.reload}>Check again</Button></div>
        {device && <Button kind="ghost" onClick={() => { setCode(null); setAdding(false); }}>Use an existing browser</Button>}
      </div></Card>
    </> : <>
      <div className="setup-success" role="status"><CircleCheck /><span>Browser paired · {device.name}</span></div>
      {list.length > 1 && <Field label="Paired browser"><Select value={String(device.id)}
        options={list.map(d => ({value:String(d.id),label:d.name + ' · ' + fmtDate(d.created_at)}))}
        onChange={id => { setDeviceId(+id); setChecked(false); }} /></Field>}
      <Card title={'Sign in on ' + m.short}><div className="stack">
        <p>Open your seller page in the paired browser. Check that it shows your own shop, then come back here.</p>
        <div><Button href={m.links.listings} icon={ExternalLink} target="_blank" rel="noopener noreferrer">Open {m.short}</Button></div>
        {linked && lastDevice?.id === device.id ? <p className="good">You confirmed this sign-in. Backroom cannot verify your browser login automatically.</p>
          : <><label className="setup-check"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />I can see my seller account on {m.short} in this browser.</label>
            <div><Button kind="primary" disabled={!checked} busy={busy} onClick={confirm}>{m.enabled && m.mode === 'assisted' ? 'Confirm sign-in' : 'Enable ' + m.short + ' with the helper'}</Button></div></>}
      </div></Card>
      <div><button className="setup-text" onClick={() => { setAdding(true); setChecked(false); }}>Pair another browser</button></div>
    </>}
  </div>;
}

const routines = [
  ['auto_delist', 'Take sold items down elsewhere'],
  ['sync_quantities', 'Keep quantities in step'],
  ['ship_deadline', 'Warn me before shipping deadlines'],
  ['unpaid', 'Show unpaid orders'],
  ['auto_backup', 'Back up daily on this computer']
];
function Extras({ leave }) {
  const { settings, saveSettings } = useApp();
  const [busy, run] = useBusy();
  const inventory = useApi('/items', { status: 'all', limit: 1 }, ['items']);
  const duplicates = useApi('/items/duplicates', null, ['items']);
  const automation = useApi('/automations');
  const rules = Array.isArray(automation.data) ? automation.data : automation.data?.automations || [];
  const n = settings.notifications || {};
  const notify = patch => run(() => saveSettings({notifications:patch}));
  return <div className="stack">
    <div className="setup-info"><Receipt size={20} /><span><strong>Keep your records up to date</strong><br />Add what you paid when you save an item. Backroom tracks recorded sales, costs and expenses in Taxes. Review missing amounts there.</span></div>
    <p className="muted small">Check one listing on each site before relying on automatic updates. A connection check alone cannot confirm that posting or removal will work.</p>
    <details><summary>Inventory and imports</summary><div className="stack">
      <p>Preview a spreadsheet or review listings sent by the browser helper. Match duplicate items before listing in several places.</p>
      <p>{inventory.data && inventory.data.total + ' items in inventory. '}{duplicates.data?.length > 0 && duplicates.data.length + ' possible duplicates.'}</p>
      <div className="inline"><Button onClick={() => leave(false, '/import')}>Import or review listings</Button>
        <Button onClick={() => leave(false, '/inventory')}>Open inventory</Button></div>
    </div></details>
    <details><summary>Automation and backups</summary><div className="stack">
      {automation.error ? <ErrorState error={automation.error} retry={automation.reload} /> : !automation.data ? <Skeleton rows={2} /> :
       routines.map(([key, label]) => { const rule = rules.find(x => x.key === key); return rule && <Toggle key={key} label={label} disabled={busy}
         checked={!!rule.enabled} onChange={enabled => run(async () => { await api('/automations/' + key, {method:'PATCH',body:{enabled}}); await automation.reload(); })} />; })}
    </div></details>
    <details><summary>Alerts and reminders</summary><div className="stack">
      <Toggle label="Show alerts on this computer" checked={!!n.desktop} onChange={v => run(async () => {
        if (v && (!window.Notification || await Notification.requestPermission() !== 'granted')) throw new Error('Allow browser notifications to use desktop alerts.');
        await saveSettings({notifications:{desktop:v}});
      })} />
      <Toggle label="Quiet overnight" checked={!!n.quiet?.on} onChange={on => notify({quiet:{on}})} />
      <Toggle label="Daily summary" checked={!!n.summary?.daily} onChange={daily => notify({summary:{daily}})} />
    </div></details>
  </div>;
}
