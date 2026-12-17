import dns from 'node:dns/promises';
import net from 'node:net';
const block = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) block.addSubnet(a, n);
for (const [a, n] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) block.addSubnet(a, n, 'ipv6');
/** True for this PC, the home network and anything else that isn't an ordinary internet address. */
export function isPrivateAddress(ip) { const v = net.isIP(ip); return !v || block.check(ip, v === 6 ? 'ipv6' : 'ipv4'); }
/** Download from an address found in imported data. It may not lead to the home network, redirect, or be larger than `max`. */
export async function fetchPublic(url, { max = 20e6, timeout = 20000, lookup = dns.lookup } = {}) {
  const found = await lookup(new URL(url).hostname.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []); if (found.some(a => isPrivateAddress(a.address))) throw new Error('That address isn’t on the public internet.');
  const r = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' }); if (!r.ok || +r.headers.get('content-length') > max) { await r.body?.cancel(); throw new Error('The file couldn’t be downloaded.'); }
  const parts = []; let n = 0; for await (const c of r.body || []) { n += c.length; if (n > max) throw new Error('That file is too large.'); parts.push(c); } return Buffer.concat(parts);
}
