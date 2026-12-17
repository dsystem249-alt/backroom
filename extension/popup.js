const main = document.getElementById('main'), R = globalThis.BackroomRead;
const send = async m => { const r = await chrome.runtime.sendMessage(m); if (!r) throw new Error('The extension needs a reload.'); if (r.error) throw Object.assign(new Error(r.error), { code: r.code }); return r.ok; };
const h = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) k in e ? e[k] = v : e.setAttribute(k, v); e.append(...kids.flat().filter(x => x != null)); return e; };
const VERB = { publish: 'List on', delist: 'Remove from', update: 'Update on', set_quantity: 'Change quantity on', share_session: 'Share your closet on', sync_orders: 'Check sales on', ship: 'Add tracking on', message_send: 'Reply on', offer_respond: 'Answer an offer on', offers_to_likers: 'Send offers on', verify: 'Check on' };

function settings(s, error) {
  const server = h('input', { value: s.server, type: 'url', id: 'server', spellcheck: false }), code = h('input', { id: 'code', placeholder: 'ABCD-2345', autocomplete: 'off', maxLength: 12 }), msg = h('p', { className: 'bad', role: 'alert' }, error || '');
  const form = h('form', { onsubmit: async e => {
    e.preventDefault(); msg.textContent = ''; let o; try { const u = new URL(server.value.trim()); if (!/^https?:$/.test(u.protocol)) throw 0; o = u.origin; } catch { msg.textContent = 'That address doesn’t look right. It usually is http://127.0.0.1:4780'; return; }
    try {
      const origins = [`${new URL(o).protocol}//${new URL(o).hostname}/*`]; if (!/^(127\.0\.0\.1|localhost)$/.test(new URL(o).hostname) && !await chrome.permissions.request({ origins })) { msg.textContent = 'The browser needs permission to reach that address.'; return; }
      await send({ do: 'pair', server: o, code: code.value }); load();
    } catch (x) { msg.textContent = x.message; }
  } }, h('label', {}, 'Pairing code', code), h('label', {}, 'Backroom address', server), msg, h('button', { className: 'main', type: 'submit' }, 'Connect'));
  main.replaceChildren(h('p', {}, s.paired ? 'This browser is connected to Backroom.' : 'In Backroom, open Settings, choose Browser extension, then make a pairing code.'), form, s.paired ? h('button', { className: 'quiet', onclick: async () => { await send({ do: 'unpair' }); load(); } }, 'Disconnect this browser') : null);
}
async function load() {
  const s = await send({ do: 'status' }); if (!s.paired) return settings(s);
  main.replaceChildren(h('p', { className: 'sub' }, 'Loading your tasks…')); let state; try { state = await send({ do: 'state' }); } catch (e) { if (e.code === 'unpaired') return settings(s, e.message); main.replaceChildren(h('p', { className: 'bad' }, e.message), h('button', { className: 'main', onclick: load }, 'Try again')); return; }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }), mp = tab?.url && R.market(tab.url);
  const list = h('section', {}, h('h2', {}, 'Waiting for you'), state.tasks.some(t => !t.auto) ? state.tasks.filter(t => !t.auto).map(t => h('button', { className: 'task', onclick: async e => { e.currentTarget.disabled = true; try { await send({ do: 'open', id: t.id, url: t.url }); window.close(); } catch (x) { main.prepend(h('p', { className: 'bad' }, x.message)); } } }, h('b', {}, t.title), h('span', { className: 'sub' }, `${VERB[t.type] || 'Finish on'} ${t.marketplace_name}`))) : h('p', { className: 'sub' }, 'Nothing is waiting. When you list on a marketplace that has no connection of its own, the task shows up here.'));
  const tool = (label, action) => h('button', { onclick: async () => { try { await chrome.tabs.sendMessage(tab.id, { tool: action }); window.close(); } catch { main.prepend(h('p', { className: 'bad' }, 'Reload the page first, then try again.')); } } }, label);
  const tools = mp && h('section', {}, h('h2', {}, `On this ${R.MARKETS[mp].name} page`), h('div', { className: 'tools' }, R.listingId(mp, tab.url) ? [tool('Import this listing', 'import'), tool('Check if it’s still for sale', 'check')] : [tool('Import everything I’m selling', 'all'), tool('Import the listings I can see', 'listings'), tool('Import the sales I can see', 'sales')], mp === 'poshmark' && /\/closet\//.test(tab.url) ? tool('Share my closet', 'share') : null));
  const au = state.auto?.markets?.length ? await send({ do: 'autoState' }) : null, mine = state.tasks.filter(t => t.auto).length;
  const hands = au && h('section', {}, h('h2', {}, au.paused ? 'Hands-free is paused' : 'Hands-free is on'), h('p', { className: 'sub' }, au.paused ? 'Nothing happens by itself in this browser.' : au.working ? `Working on: ${au.working}` : mine ? `${mine} waiting. It starts within a minute.` : 'Keep this browser open. It looks for work every minute.'), h('button', { onclick: async () => { await send({ do: 'autoPause', value: !au.paused }); load(); } }, au.paused ? 'Resume' : 'Pause in this browser'));
  main.replaceChildren(...(hands ? [hands] : []), list, ...(tools ? [tools] : []));
}
const gear = document.getElementById('gear'); gear.onclick = async () => { const on = gear.getAttribute('aria-expanded') !== 'true'; gear.setAttribute('aria-expanded', on); gear.textContent = on ? 'Back' : 'Settings'; on ? settings(await send({ do: 'status' })) : load(); }; load();
