import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, ChevronRight, CircleCheck, FlaskConical, Monitor, ShieldCheck, Store } from 'lucide-react';
import { api, Button, Card, ErrorState, go, Market, Skeleton, useApi, useApp } from '../ui.jsx';
import { linkStatus, methodHint, readGuide } from '../lib/accountSetup.js';
import '../setup.css';

const stages = ['choose', 'link', 'review'];
const titles = ['Choose shops', 'Link accounts', 'Review'];
export default function SetupGuide({ LiveLink, Extras, hosted = false }) {
  const { settings, saveSettings, practice: inPractice, setPractice, seller } = useApp();
  const practice = hosted || inPractice;
  const source = useApi('/connections', null, ['connections']);
  const devices = useApi(practice ? null : '/ext/devices');
  const markets = (source.data || []).filter(m => m.marketplace !== 'other');
  const saved = settings.onboarding || {};
  const { selected, active, step } = readGuide(saved, markets, practice);
  const current = markets.find(m => m.marketplace === active);
  const number = stages.indexOf(step);
  const index = selected.indexOf(active);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false), heading = useRef(null);
  const state = m => linkStatus(m, saved, devices.data || []);
  const chosen = selected.map(id => markets.find(m => m.marketplace === id));
  const reviewed = chosen.filter(state).length;
  const run = async task => {
    if (lock.current) return;
    lock.current = true;
    setWorking(true);
    setError('');
    try { await task(); }
    catch (e) { setError(e.message || 'Your changes couldn’t be saved. Try again.'); }
    finally { setWorking(false); lock.current = false; }
  };
  const save = p => saveSettings({ onboarding: { selected, stage: step, active: active || null, ...p } });
  const move = (stage, id) => run(() => save({ stage, active: id || active || null }));
  const leave = (pause, path = '/home') => run(async () => {
    await save({ done: true, guideSeen: true, paused: pause, stage: pause ? step : 'choose', active: pause ? active || null : null });
    go(path);
  });
  const toggle = id => run(() => save({ selected: selected.includes(id)
    ? selected.filter(x => x !== id) : [...selected, id] }));
  const jump = id => move('link', id);
  const change = step === 'link' ? active : step;
  const loading = !source.data;
  useEffect(() => {
    if (loading) return;
    window.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, [change, loading]);
  if (source.error && !source.data) return <div className="gate"><ErrorState error={source.error} retry={source.reload} /></div>;
  if (loading) return <div className="setup-wrap"><Skeleton rows={5} /></div>;
  const last = index === selected.length - 1;
  const linked = current && state(current);
  const next = () => last ? move('review') : jump(selected[index + 1]);
  return <main className="setup-wrap">
    <header className="setup-top">
      <div className="setup-logo"><img src="/icon.svg" alt="" width="33" height="33" />Backroom</div>
      <Button kind="ghost" disabled={working} onClick={() => leave(true)}>{step === 'choose' && !selected.length ? 'Skip setup' : 'Save for later'}</Button>
    </header>
    <ol className="setup-steps" aria-label="Setup progress">{titles.map((title, i) =>
      <li key={title} aria-current={i === number ? 'step' : undefined} className={i <= number ? 'reached' : ''}>
        <span>{i < number ? <Check size={14} /> : i + 1}</span>{title}
      </li>)}</ol>
    <section className="setup-panel">
      {practice && <div className="setup-note"><FlaskConical size={19} /><span><strong>Practice shop.</strong> Use sample accounts here. No passwords, real listings or messages.</span></div>}
      {step === 'choose' && <>
        <h1 ref={heading} tabIndex={-1}>Where do you sell?</h1>
        <p className="setup-lead">Choose the shops you use. We’ll walk through each one. You can add more later.</p>
        <div className="setup-count"><span aria-live="polite">{selected.length} of {markets.length} selected</span>
          <button className="setup-text" disabled={working} onClick={() => run(() => save({ selected: selected.length === markets.length ? [] : markets.map(m => m.marketplace) }))}>{selected.length === markets.length ? 'Clear selection' : 'Select all'}</button>
        </div>
        <div className="setup-grid">{markets.map(m => {
          const id = m.marketplace, on = selected.includes(id);
          return <button type="button" key={id} className="setup-tile" aria-pressed={on} disabled={working} onClick={() => toggle(id)}>
            <span aria-hidden="true"><Market id={id} size="l" label={false} /></span>
            <span><strong>{m.name}</strong><small>{state(m) || methodHint(m)}</small></span>
            <i>{on && <Check size={14} strokeWidth={3} />}</i>
          </button>;
        })}</div>
        <p className="setup-fine">{!practice && 'Choosing shops here won’t change any existing connections. '}No online shops yet? You can still track inventory and in-person sales.</p>
        {!practice && <button className="setup-text" onClick={() => setPractice(true)}>Explore practice mode first</button>}
        <footer className="setup-footer">{selected.length > 0 && <Button kind="ghost" disabled={working} onClick={() => move('review')}>Link later</Button>}
          <Button kind="primary" size="l" disabled={working} onClick={() => selected.length ? jump(selected[0]) : move('review')}>
            {selected.length ? 'Continue' : 'Continue without shops'} <ArrowRight size={18} />
          </Button></footer>
      </>}
      {step === 'link' && current && <>
        <div className="setup-count"><button className="setup-text" disabled={working} onClick={() => move('choose')}>Edit shops</button>
          <span>Account {index + 1} of {selected.length}</span></div>
        <div className="setup-heading"><span aria-hidden="true"><Market id={active} label={false} size="l" /></span><h1 ref={heading} tabIndex={-1}>{current.name}</h1></div>
        {practice ? <SampleLink key={active} m={current} linked={linked} busy={working} paired={saved.samplePaired}
          pair={() => run(() => save({ samplePaired: true }))}
          connect={() => run(async () => {
            const base = '/connections/' + active;
            if (!current.enabled) await api(base + '/enable', { body: {} });
            const check = await api(base + '/test', { method: 'POST' });
            if (!check.practice || !check.tested || check.status !== 'ok') throw new Error('This sample connection could not be checked. Try again.');
            await source.reload();
            await save({ samples: [...new Set([...(saved.samples || []), active])] });
          })} /> : <LiveLink key={active} m={current} linked={linked} saved={saved} save={save} run={run}
            devices={devices} refresh={source.reload} busy={working} />}
        <footer className="setup-footer">
          <Button kind="ghost" disabled={working} onClick={() => index ? jump(selected[index-1]) : move('choose')}>Back</Button>
          <Button kind={linked ? 'primary' : 'soft'} disabled={working} onClick={next}>{linked ? last ? 'Review setup' : 'Next account' : 'Skip for now'} <ArrowRight size={17} /></Button>
        </footer>
      </>}
      {step === 'review' && <>
        <h1 ref={heading} tabIndex={-1}>Review your shop</h1>
        <p className="setup-lead">{selected.length ? reviewed + ' of ' + selected.length + ' accounts set up' + (practice ? ' for practice.' : '.') : 'You can keep track of items and expenses now, and link accounts later.'}</p>
        <div className="setup-review">{chosen.map(m => <button key={m.marketplace} disabled={working} onClick={() => jump(m.marketplace)}>
          <span aria-hidden="true"><Market id={m.marketplace} label={false} /></span><span><strong>{m.name}</strong><small className={state(m) ? 'good' : 'muted'}>{state(m) || 'Finish later'}</small></span><ChevronRight size={18} />
        </button>)}</div>
        <button className="setup-text" disabled={working} onClick={() => move('choose')}>Change shops</button>
        {practice ? <div className="setup-info"><Store size={21} /><span><strong>Try your first listing</strong><br />{hosted ? (seller ? 'Choose Sell something, then Use a sample item. You can simulate a sale under Demo tools.' : 'Choose Add item, then Use a sample item. You can simulate a sale under Demo tools.') : 'Open Inventory to explore sample listings and orders.'} Sales and expenses appear under Taxes.</span></div>
          : <Extras leave={leave} />}
        <footer className="setup-footer">
          <Button kind="ghost" disabled={working} onClick={() => selected.length ? jump(selected.at(-1)) : move('choose')}>Back</Button>
          <Button kind="primary" size="l" busy={working} onClick={() => leave(false)}>Open Home <ArrowRight size={17} /></Button>
        </footer>
      </>}
      {error && <div className="setup-error" role="alert">{error}</div>}
    </section>
    <div className="setup-end"><ShieldCheck size={16} />{practice ? 'Practice only. No live accounts are connected.' : 'Always enter your seller password on the marketplace itself.'}</div>
  </main>;
}

function SampleLink({ m, paired, linked, pair, connect, busy }) {
  const direct = m.access === 'api';
  const browser = !direct && !paired;
  const detail = m.copy_only ? 'The helper gives you text and photos to copy. You post the listing yourself.'
    : direct ? 'At home, an admin adds app keys, approves access on ' + m.short + ' and checks the shop before listing.'
    : 'At home, sign in on ' + m.short + ' in the paired browser. The helper prepares the form and you review it before posting.';
  const [approved, setApproved] = useState(false);
  return <div className="stack">
    <p className="setup-lead">{detail}{m.access === 'invite' && ' Approved Depop partners can also use a direct connection.'}</p>
    {linked ? <div className="setup-success" role="status"><CircleCheck size={22} /><span><strong>Sample account linked</strong><br />You can try {m.short} with practice inventory.</span></div>
      : <Card><div className="stack">
        <div className="setup-heading">{browser ? <Monitor /> : <Store />}<h2>{browser ? 'Pair the browser helper' : approved ? 'Check the sample shop' : 'Use a sample seller account'}</h2></div>
        <p className="muted">{browser ? 'In the home app you pair Chrome or Edge once with a one-time code. Here you can practice without installing anything.' : approved ? 'Backroom will check its practice records for this shop.' : 'Practice Seller · ' + m.name}</p>
        <div>{browser ? <Button kind="primary" busy={busy} onClick={pair}>Pair sample browser</Button>
          : approved ? <Button kind="primary" busy={busy} onClick={connect}>Check sample connection</Button>
          : <Button kind="primary" onClick={() => setApproved(true)}>{direct ? 'Approve sample access' : 'Confirm sample sign-in'}</Button>}</div>
      </div></Card>}
  </div>;
}
