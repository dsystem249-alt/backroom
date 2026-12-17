import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from './core/context.js';
import { Auth } from './core/auth.js';
import { makeHandler, Listener } from './http.js';
import { makeRouter } from './routes.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

/** Only one copy may use a data folder at a time: two would both work the marketplace queue. */
function lock(dir) {
  const f = path.join(dir, 'running.lock');
  for (let i = 0; i < 2; i++) {
    try { fs.writeFileSync(f, String(process.pid), { flag: 'wx' }); return () => { try { if (fs.readFileSync(f, 'utf8') === String(process.pid)) fs.unlinkSync(f); } catch { /* already gone */ } }; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e; const pid = +fs.readFileSync(f, 'utf8'); let alive = false;
      if (pid && pid !== process.pid) try { process.kill(pid, 0); alive = true; } catch (x) { alive = x.code === 'EPERM'; }
      if (alive) throw Object.assign(new Error('Backroom is already running.'), { code: 'RUNNING', pid }); fs.unlinkSync(f); // left behind by a crash or power cut
    }
  }
  throw Object.assign(new Error('Backroom is already running.'), { code: 'RUNNING' });
}
/** After a reboot Windows can reuse the old process number for another program, so ask the port who is really there. */
async function answering(port) { try { const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(2500) }); return (await r.json()).app === 'backroom'; } catch { return false; } }

/** On a home server: give the server's own browser its key, and fill in what the installer already knows. */
function serverSetup(ctx) {
  const s = ctx.settings, url = process.env.BACKROOM_SCREEN_URL, dir = process.env.BACKROOM_SHARED, back = process.env.BACKROOM_BACKUP_DIR; if (url && s.get('server').screenUrl !== url) s.set('server', { screenUrl: url }); if (back && !s.get('backup').folder) s.set('backup', { folder: back });
  if (!dir) return; const f = path.join(dir, 'device.json'); let t = null; try { t = JSON.parse(fs.readFileSync(f, 'utf8')).token; } catch { /* first start */ } if (t && ctx.ext.auth(t)) return;
  const { token } = ctx.ext.issue('Server’s browser'); fs.writeFileSync(f + '.tmp', JSON.stringify({ server: 'http://127.0.0.1:4780', token }), { mode: 0o600 }); fs.renameSync(f + '.tmp', f);
}
/** Start everything. `background:false` is for tests, which step the queue by hand. */
export async function startApp({ dir = process.env.BACKROOM_DATA || path.join(ROOT, 'data'), port = 4780, background = true, webRoot = path.join(ROOT, 'web/dist') } = {}) {
  dir = path.resolve(dir); fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); // new data folders are private to this account
  const logFile = path.join(dir, 'backroom.log');
  const log = (what, e) => { const line = `${new Date().toISOString()} ${what}: ${e?.stack || e}\n`; try { if (fs.statSync(logFile, { throwIfNoEntry: false })?.size > 5e6) fs.renameSync(logFile, logFile + '.old'); fs.appendFileSync(logFile, line); } catch { /* disk full: the console still has it */ } console.error(line.trim()); };
  let unlock;
  try { unlock = lock(dir); } catch (e) { if (e.code !== 'RUNNING' || !e.pid || await answering(port)) throw e; fs.rmSync(path.join(dir, 'running.lock'), { force: true }); unlock = lock(dir); }
  const app = { dir, log, unlock, version: VERSION, practiceCtx: null };
  const open = practice => { const c = new Context({ dir: path.join(dir, practice ? 'practice' : 'real'), practice }); c.version = VERSION; c.onError = e => log(practice ? 'Practice background work' : 'Background work', e); if (background) c.start(); return c; };
  try {
    app.real = open(false); app.auth = new Auth(app.real);
    app.practice = () => app.practiceCtx && !app.practiceCtx.closed ? app.practiceCtx : (app.practiceCtx = open(true));
    app.listener = new Listener(makeHandler({ router: makeRouter(app), app, webRoot: path.resolve(webRoot), log }), port);
    await app.listener.start(); serverSetup(app.real);
    if (app.real.settings.get('network').lan) try { await app.listener.setLan(true); } catch (e) { log('Phone access', e); }
    if (background) { app.lanTimer = setInterval(() => { if (app.listener.lan) app.listener.refreshLan().catch(e => log('Phone access', e)); }, 60000); app.lanTimer.unref(); }
  } catch (e) { await app.real?.close().catch(() => {}); unlock(); if (!['EADDRINUSE'].includes(e.code)) log('Could not start', e); else if (await answering(port)) e.code = 'RUNNING'; throw e; }
  app.close = async () => { clearInterval(app.lanTimer); await app.listener.close(); for (const c of [app.practiceCtx, app.real]) if (c) await c.close().catch(e => log('Closing', e)); unlock(); };
  return app;
}
