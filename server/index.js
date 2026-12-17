// Node prints a warning about its built-in SQLite module; it is expected, so only that one is hidden.
const emit = process.emitWarning; process.emitWarning = (w, ...a) => { if (/SQLite is an experimental/.test(String(w?.message || w))) return; return emit.call(process, w, ...a); };
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 22 || (maj === 22 && min < 13)) { console.error(`Backroom needs Node.js 22.13 or newer. This computer has ${process.versions.node}. Get the current version from https://nodejs.org`); process.exit(1); }
const { startApp } = await import('./app.js');
const { openBrowser } = await import('./lib/open.js');

const port = +process.env.BACKROOM_PORT || 4780, url = `http://localhost:${port}`, quiet = process.argv.includes('--no-open') || process.env.BACKROOM_NO_OPEN;
try {
  const app = await startApp({ port });
  console.log(`\n  Backroom is running.\n\n  On this computer:  ${url}${app.listener.lanUrl ? `\n  On your phone:     ${app.listener.lanUrl}` : ''}\n\n  Leave this window open while you work. Press Ctrl+C to stop.\n`);
  if (!quiet) openBrowser(url);
  let stopping = false; const stop = async () => { if (stopping) return process.exit(1); stopping = true; console.log('  Finishing up...'); const t = setTimeout(() => process.exit(0), 15000); await app.close(); clearTimeout(t); process.exit(0); };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) try { process.on(s, stop); } catch { /* not on this system */ }
  process.on('uncaughtException', e => { app.log('Unexpected crash', e); console.error('  Backroom hit a problem and is closing. Details are in backroom.log. Start it again to continue.'); app.unlock(); process.exit(1); });
  process.on('unhandledRejection', e => app.log('Background problem', e));
} catch (e) {
  if (e.code === 'RUNNING') { console.log(`  Backroom is already running. Opening ${url}`); if (!quiet) openBrowser(url); process.exit(0); }
  console.error(`\n  Backroom couldn't start: ${e.code === 'EADDRINUSE' ? `another program is using port ${port}. Close it, or set BACKROOM_PORT to a different number.` : e.message}\n`); process.exit(1);
}
