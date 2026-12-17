import { spawn } from 'node:child_process';
export function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['cmd', ['/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { const c = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }); c.on('error', () => {}); c.unref(); } catch { /* the address is printed on screen anyway */ }
}
