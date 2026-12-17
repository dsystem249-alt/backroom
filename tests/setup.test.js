import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, dropCtx } from './helpers.js';
import { boot } from './helpers/boot.js';
import { readGuide, linkStatus, methodHint } from '../web/src/lib/accountSetup.js';

function shop(t, practice = false) {
  const ctx = makeCtx({ practice });
  t.after(() => dropCtx(ctx));
  return ctx;
}

test('setup saves a selection without enabling shops or clearing an existing login', async t => {
  const s = await boot();
  t.after(() => s.end());
  await s.setup();
  const c = s.app.real.connections;
  c.saveKeys('etsy', { clientId:'test-id', clientSecret:'test-secret' });
  const before = c.row('etsy').credentials;
  const patch = { selected:['mercari','ebay'], stage:'link', active:'ebay', paused:true, done:true };
  const put = await s.call('PUT','/api/settings',{onboarding:patch});
  assert.equal(put.status,200);
  const saved = (await s.call('GET','/api/settings')).body.onboarding;
  assert.deepEqual(readGuide(saved,c.all(),false),{selected:patch.selected,active:'ebay',step:'link'});
  assert.equal(c.get('mercari').enabled,false);
  assert.equal(c.row('etsy').credentials,before);
  assert.equal(c.get('etsy').enabled,true);
  assert.ok(!JSON.stringify(put.body).includes('test-secret'));
});

test('setup tolerates an older step number, a removed marketplace and an empty checklist', t => {
  const c = shop(t).connections;
  c.enable('poshmark');
  const markets = c.all().filter(m => m.marketplace !== 'other');
  assert.equal(markets.length,7);
  assert.deepEqual(readGuide({step:7,done:true},markets,false).selected,['poshmark']);
  assert.deepEqual(readGuide({stage:'link',selected:['fake','etsy','etsy'],active:'fake'}, markets,false),
    {step:'link',selected:['etsy'],active:'etsy'});
  assert.equal(readGuide({stage:'link',selected:[]},markets,false).step,'choose');
  assert.equal(methodHint(c.get('vinted')),'Copy and paste');
});

test('practice requires a separate sample check for each of the seven shops', async t => {
  const ctx = shop(t,true), c = ctx.connections;
  for (const m of c.all().filter(m => m.marketplace !== 'other')) {
    const id = m.marketplace, enabled = c.enable(id);
    const saved = {samples:[id]};
    assert.equal(linkStatus(enabled,saved),null);
    const r = await c.test(id);
    assert.equal(r.tested,true);
    assert.equal(r.mode,'practice');
    assert.equal(linkStatus(r,{}),null);
    assert.equal(linkStatus(r,saved),'Sample linked');
    assert.equal(linkStatus({...r,status:'expired'},saved),null);
    assert.throws(() => c.saveKeys(id,{clientId:'unused'}));
  }
});

test('pair once, confirm each shop individually, forget disconnected browsers and disabled shops', async t => {
  const ctx = shop(t), c = ctx.connections;
  const code = ctx.ext.pairCode();
  ctx.ext.pair(code.code,'Test browser');
  const devices = ctx.ext.devices();
  const m = c.enable('poshmark');
  const saved = ctx.settings.set('onboarding',{confirmed:{poshmark:{id:devices[0].id,created:devices[0].created_at}}});
  assert.equal(linkStatus(m,saved,devices),'Sign-in confirmed by you');
  assert.equal(linkStatus(c.enable('mercari'),saved,devices),null);
  assert.equal(linkStatus(m,saved,[{...devices[0],created_at:'later'}]),null);
  assert.equal(linkStatus(m,saved,[]),null);
  c.disable('poshmark');
  assert.equal(linkStatus(c.enable('poshmark'),ctx.settings.get('onboarding'),devices),null);
});

test('saving app keys cannot count as a successful sign-in, and changing registration invalidates prior approval', t => {
  const ctx = shop(t), c = ctx.connections;
  const r = c.saveKeys('etsy',{clientId:'first',clientSecret:'secret'});
  assert.equal(linkStatus(r,{}),null);
  c.authStart('etsy');
  assert.equal(c.get('etsy').auth_pending,true);
  c.conn('etsy').saveCreds({...c.creds('etsy'),access_token:'old',refresh_token:'old'});
  c.ok('etsy');
  assert.equal(linkStatus(c.get('etsy'),{}),'Connection checked');
  const updated = c.saveKeys('etsy',{clientId:'updated',clientSecret:'updated-secret'});
  assert.equal(updated.auth_pending,false);
  assert.equal(updated.signed_in,false);
  assert.equal(linkStatus(updated,{}),null);
  assert.equal(updated.status,'setup');
  assert.throws(() => c.saveKeys('depop',{clientId:'partial'}),/Client secret/);
  assert.throws(() => c.saveKeys('depop',{apiKey:'token',clientId:'one',clientSecret:'two'}),/Choose/);
  assert.equal(linkStatus(c.saveKeys('depop',{apiKey:'token'}),{}),null);
});

test('a seller cannot rewrite admin setup or create a pairing code', async t => {
  const s = await boot();
  t.after(() => s.end());
  await s.setup();
  await s.call('POST','/api/auth/users',{name:'Seller',username:'sam2',role:'seller',password:'sample password'});
  s.clear();
  await s.call('POST','/api/auth/login',{username:'sam2',password:'sample password'});
  assert.equal((await s.call('PUT','/api/settings',{onboarding:{done:true}})).status,403);
  assert.equal((await s.call('POST','/api/ext/code',{})).status,403);
  assert.equal((await s.call('POST','/api/connections/etsy/enable',{})).status,403);
});
