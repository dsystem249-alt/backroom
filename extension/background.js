/* The only part that talks to Backroom. It opens pages by itself only in hands-free mode, which the seller turns on per marketplace. */
const DEFAULT = 'http://127.0.0.1:4780';
// Pages run next to our panel, so the pairing token is kept where only the extension's own pages can read it.
chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });
const conf = () => chrome.storage.local.get({ server: DEFAULT, token: '' });
// On a home server the extension folder holds a ready-made key, so there is nothing to pair. A normal install has no such file.
let onServer = false;
const ready = fetch(chrome.runtime.getURL('device.json')).then(r => r.json()).then(async d => { const c = await conf(); onServer = !!d?.token; if (d?.token && d.token !== c.token) await chrome.storage.local.set({ server: d.server || DEFAULT, token: d.token }); }).catch(() => {});
class Fail extends Error { constructor(m, code) { super(m); this.code = code; } }

async function call(path, { method = 'GET', body, blob, server, token } = {}) {
  const c = await conf(); server ||= c.server; token ??= c.token; let r;
  try { r = await fetch(server + path, { method, headers: { 'X-Backroom': '1', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000), credentials: 'omit', redirect: 'error' }); }
  catch { throw new Fail('Can’t reach Backroom. Make sure it’s running on your computer.', 'offline'); }
  if (blob && r.ok) return r.blob(); const j = await r.json().catch(() => null);
  if (r.status === 401) throw new Fail('This browser isn’t connected to Backroom. Open the extension and pair it.', 'unpaired');
  if (!r.ok || !j) throw new Fail(j?.error || `Backroom answered with an error (${r.status}).`, j?.code); return j;
}
async function badge(tasks) { await chrome.action.setBadgeText({ text: tasks?.length ? String(tasks.length) : '' }); await chrome.action.setBadgeBackgroundColor({ color: '#0a66e8' }); }
const dataUrl = async b => { const a = new Uint8Array(await b.arrayBuffer()); let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return { type: b.type, data: btoa(s) }; };

let opening = Promise.resolve();
const actions = {
  async status() { await ready; const c = await conf(); return { server: c.server, paired: !!c.token }; },
  async pair({ server, code }) { const r = await call('/api/ext/pair', { method: 'POST', server, token: '', body: { code, name: /Edg\//.test(navigator.userAgent) ? 'Edge' : 'Chrome' } }); await chrome.storage.local.set({ server, token: r.token }); return { ok: true }; },
  async unpair() { await chrome.storage.local.remove('token'); await badge(); return { ok: true }; },
  async state() { const s = await call('/api/ext/state'); await badge(s.tasks); return s; },
  task: ({ id }) => call(`/api/ext/task/${+id}`),
  photo: async ({ url }) => { if (!/^\/api\/files\/[\w.]+$/.test(url)) throw new Fail('That photo can’t be loaded.'); return dataUrl(await call(url, { blob: true })); },
  async complete({ id, body }) { const r = await call(`/api/ext/task/${+id}/complete`, { method: 'POST', body }); call('/api/ext/state').then(s => badge(s.tasks)).catch(() => {}); return r; },
  import: ({ body }) => call('/api/ext/import', { method: 'POST', body }),
  seen: ({ body }) => call('/api/ext/seen', { method: 'POST', body }),
  shares: () => chrome.storage.local.get({ shares: {}, shareLimit: 60 }),
  async shareLimit({ value }) { await chrome.storage.local.set({ shareLimit: Math.min(500, Math.max(1, Math.floor(+value) || 60)) }); return { ok: true }; },
  async shared({ day }) { day = String(day).slice(0, 10); const s = await chrome.storage.local.get({ shares: {} }); await chrome.storage.local.set({ shares: { [day]: (s.shares[day] || 0) + 1 } }); return { ok: true }; },
  // The task a tab is working on survives the page changes that happen while publishing.
  async active(_, tab) { await opening.catch(() => {}); return (await chrome.storage.session.get(`tab${tab}`))[`tab${tab}`] || null; },
  async setActive({ value }, tab) { const k = `tab${tab}`; if (value) await chrome.storage.session.set({ [k]: value }); else await chrome.storage.session.remove(k); return { ok: true }; },
  // ---- hands-free ----
  async wait({ ms }) { await beat(); await new Promise(r => setTimeout(r, Math.min(20000, Math.max(0, +ms || 0)))); return { ok: true }; },
  attempt: ({ id, body }) => call(`/api/ext/task/${+id}/attempt`, { method: 'POST', body }),
  hold: ({ body }) => call('/api/ext/hold', { method: 'POST', body }),
  sales: ({ body }) => call('/api/ext/sales', { method: 'POST', body }),
  async closet({ value }) { if (value) await chrome.storage.local.set({ closet: String(value) }); return { name: value || (await chrome.storage.local.get({ closet: '' })).closet }; },
  async progress({ text }) { await beat({ text: String(text).slice(0, 80) }); return { ok: true }; },
  async resume({ marketplace }) { return call('/api/ext/resume', { method: 'POST', body: { marketplace } }); },
  async workDone({ keep, held }, tab) { const w = await getWork(); if (w?.tab === tab) await chrome.storage.session.remove('work'); await chrome.storage.session.remove(`tab${tab}`); if (held) { await chrome.storage.session.set({ [`tab${tab}`]: { held } }); const t = await chrome.tabs.get(tab).catch(() => null); /* nobody is using the server's screen, so bring the check to the front for whoever opens it */ if (t && onServer) chrome.tabs.update(tab, { active: true }).catch(() => {}); if (t) chrome.windows.update(t.windowId, onServer ? { focused: true } : { drawAttention: true }).catch(() => {}); chrome.tabs.sendMessage(tab, { tool: 'route' }).catch(() => {}); }
    if (keep) await leave(tab); else setTimeout(() => chrome.tabs.remove(tab).catch(() => {}), 400); setTimeout(() => work().catch(() => {}), 3000); return { ok: true }; },
  async autoState() { const { autoPaused } = await chrome.storage.local.get({ autoPaused: false }), w = await getWork(); return { paused: autoPaused, working: w ? w.text || w.label : '' }; },
  async autoPause({ value }) { await chrome.storage.local.set({ autoPaused: !!value }); if (!value) work().catch(() => {}); return { ok: true }; },
  open({ id, url }) {
    if (!/^https:\/\//.test(url)) throw new Fail('This task has no page to open.');
    // A page that loads quickly may ask for its task before the note is saved, so `active` waits for this.
    return opening = (async () => { const t = await chrome.tabs.create({ url, active: true }); await chrome.storage.session.set({ [`tab${t.id}`]: { id } }); return { ok: true }; })();
  }
};
const getWork = async () => (await chrome.storage.session.get('work')).work || null;
async function beat(more) { const w = await getWork(); if (w) await chrome.storage.session.set({ work: { ...w, beat: Date.now(), ...more } }); }
/** Tabs left open for the seller to finish. Only the newest three stay. */
async function leave(tab) { const { left } = await chrome.storage.session.get({ left: [] }); const l = [...left.filter(x => x !== tab), tab]; while (l.length > 3) chrome.tabs.remove(l.shift()).catch(() => {}); await chrome.storage.session.set({ left: l }); }
const MARKET = /^https:\/\/([\w-]+\.)*(ebay|poshmark|mercari|facebook|etsy|depop|vinted)\.com\//;
let looking = false;
/** One job at a time, in its own window so it never takes over the tab the seller is using. */
async function work() {
  if (looking) return; looking = true;
  try {
    await ready;
    const c = await chrome.storage.local.get({ token: '', autoPaused: false }); if (!c.token || c.autoPaused) return; const w = await getWork();
    if (w) { const t = await chrome.tabs.get(w.tab).catch(() => null); if (t && Date.now() - w.beat < 240000) return; await chrome.storage.session.remove('work'); if (w.id) await call(`/api/ext/task/${w.id}/attempt`, { method: 'POST', body: { reason: t ? 'It took too long, so Backroom stopped.' : 'The window was closed before it finished.' } }).catch(() => {}); if (t) await chrome.tabs.remove(t.id).catch(() => {}); }
    const s = await call('/api/ext/state'); await badge(s.tasks?.filter(t => !t.auto)); if (!s.auto?.markets?.length) return;
    const t = s.tasks.find(x => x.auto), due = s.auto.sales[0], urgent = t?.type === 'delist'; const job = t && (urgent || !due) ? { id: t.id, type: t.type, url: t.url, label: `${t.title} on ${t.marketplace_name}` } : due ? { sales: due.marketplace, url: due.url, label: `Checking sales on ${due.marketplace}` } : null; if (!job || !MARKET.test(job.url)) { if (job?.id) await call(`/api/ext/task/${job.id}/attempt`, { method: 'POST', body: { reason: 'This task has no page to open.' } }); return; }
    opening = (async () => {
      const { win } = await chrome.storage.session.get('win'); let tab; if (win && await chrome.windows.get(win).catch(() => null)) tab = await chrome.tabs.create({ windowId: win, url: job.url, active: true }).catch(() => null);
      if (!tab) { const n = await chrome.windows.create({ url: job.url, focused: false, width: 1180, height: 860 }); tab = n.tabs[0]; await chrome.storage.session.set({ win: n.id }); }
      await chrome.storage.session.set({ work: { tab: tab.id, id: job.id, label: job.label, beat: Date.now() }, [`tab${tab.id}`]: { auto: true, id: job.id, sales: job.sales, type: job.type, speed: s.auto.speed } });
    })(); await opening;
  } catch { /* Backroom is closed or the computer just woke up; the next tick tries again */ } finally { looking = false; }
}
chrome.alarms.create('work', { periodInMinutes: 1, delayInMinutes: .2 }); chrome.alarms.onAlarm.addListener(a => { if (a.name === 'work') work(); });
const POPUP_ONLY = ['pair', 'unpair', 'open', 'autoPause'];
chrome.runtime.onMessage.addListener((m, sender, reply) => {
  const f = sender.id === chrome.runtime.id && Object.hasOwn(actions, m?.do) && actions[m.do]; if (!f) return;
  if (POPUP_ONLY.includes(m.do) && !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  Promise.resolve().then(() => f(m, sender.tab?.id)).then(v => reply({ ok: v }), e => reply({ error: e.message, code: e.code })); return true;
});
chrome.tabs.onRemoved.addListener(id => chrome.storage.session.remove(`tab${id}`));
