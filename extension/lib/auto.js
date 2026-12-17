/*
 * Hands-free mode. Works one task from start to finish in a tab Backroom opened, in the seller's own signed-in account.
 * It runs only for marketplaces the seller switched on. A human check or sign-in page stops it at once: it never tries to pass one.
 * Nothing is reported as done unless the page shows it. Progress is saved before every click that can change the page.
 */
(() => {
  const R = globalThis.BackroomRead, M = globalThis.BackroomMatch, norm = R.norm;
  class Stop extends Error { constructor(m, kind) { super(m); this.kind = kind; } }
  const PACE = { slow: 12000, normal: 6000, fast: 3000 };
  const FINAL = /^(list|list it|list item|list this item|list now|list for sale|publish|publish now|post|post it|post item|post listing|upload|submit listing|share listing)$/, NEXT = /^(next|continue|review|review listing|save and continue)$/;
  const REMOVE = /^(delete|delete (this )?(listing|item|product|post)|deactivate|deactivate (this )?(listing|item)|end (this )?(listing|item)|remove|remove (this )?(listing|item)|take down|not for sale|mark as not for sale)$/;
  const SURE = /^(yes|yes .{0,24}|delete|delete (this )?(listing|item|product)|confirm|confirm and delete|end (this )?(listing|item)|deactivate|remove|ok|done)$/;
  const MORE = /^(more|more options|options|actions|manage|manage listing|open menu|edit|edit (this )?(listing|item|product))$/, EDIT = /^(edit|edit (this )?(listing|item|product)|revise|revise listing)$/, SAVE = /^(update|update (this )?(listing|item)|save|save changes|save and publish|done|list|list this item|publish)$/;
  const NEED = { poshmark: ['category', 'size'], mercari: ['category', 'condition'], facebook: ['category', 'condition'], depop: ['category', 'condition'], vinted: ['category', 'condition'], ebay: ['condition'], etsy: ['category'] };
  const SAME = { tops: ['tops', 'shirts', 'blouses', 'tops and blouses'], 'coats jackets': ['jackets coats', 'coats and jackets', 'jackets and coats', 'outerwear', 'coats jackets'], activewear: ['activewear', 'athletic apparel', 'active', 'sportswear'], bags: ['bags', 'handbags', 'women s handbags', 'bags and purses'], shoes: ['shoes', 'footwear', 'women s shoes', 'men s shoes'], sweaters: ['sweaters', 'knitwear', 'jumpers and cardigans'], 't shirts': ['t shirts', 'tees', 'shirts', 'tops'], hoodies: ['hoodies', 'sweatshirts and hoodies', 'sweatshirts hoodies', 'sweaters'], women: ['women', 'womens', 'womenswear'], men: ['men', 'mens', 'menswear'], kids: ['kids', 'children', 'baby and kids'], home: ['home', 'home and living', 'home goods', 'home garden'] };
  let send, active, busy = false, stopped = false, speed = 'normal';

  // ---- small tools ----
  // Waiting goes through the background page because browsers slow down timers in tabs that aren't in front.
  const wait = ms => send({ do: 'wait', ms: Math.min(ms, 20000) }); const save = async p => { active = { ...active, ...p }; await send({ do: 'setActive', value: active }); };
  const safe = () => { if (stopped) throw new Stop('You stopped it.'); const b = R.blocked(); if (b) throw new Stop(b.message, b.kind); };
  async function until(f, ms = 10000) { const end = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > end) return null; safe(); await wait(400); } }
  const off = el => el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('#backroom-helper');
  const names = el => [el.innerText, el.getAttribute('aria-label'), el.value && el.tagName === 'INPUT' ? el.value : '', el.getAttribute('title')].map(norm).filter(Boolean);
  const dialog = () => [...document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open],.modal')].filter(R.visible).pop() || null;
  const PRESS = 'button,a,[role=button],[role=menuitem],[role=option],[role=link],[role=tab],input[type=submit],input[type=button]';
  function find(re, root, { chrome = false } = {}) { root ||= dialog() || document; return [...root.querySelectorAll(PRESS)].find(el => !off(el) && R.visible(el) && (chrome || root !== document || !el.closest('header,nav,footer')) && names(el).some(n => re.test(n))) || null; }
  async function press(el) {
    safe(); el.scrollIntoView?.({ block: 'center' }); const o = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...o, pointerId: 1, isPrimary: true })); el.dispatchEvent(new MouseEvent('mousedown', o)); el.focus?.(); el.dispatchEvent(new PointerEvent('pointerup', { ...o, pointerId: 1, isPrimary: true })); el.dispatchEvent(new MouseEvent('mouseup', o)); el.click(); await wait(700);
  }
  async function visit(url) { if (R.market(url) !== R.market(location.href)) throw new Stop('The next page isn’t on this marketplace.'); location.href = url; await wait(15000); location.reload(); await wait(15000); }
  const complaint = () => { const t = [...document.querySelectorAll('[role=alert],[class*="error" i],[id*="error" i]')].filter(R.visible).map(e => e.innerText.trim()).find(s => s && s.length < 160); return t ? t.replace(/\s+/g, ' ') : ''; };
  const gone = () => /not found|no longer (available|exists)|doesn t exist|does not exist|page unavailable|isn t available|has been (removed|deleted)|404/.test(norm(`${document.title} ${document.querySelector('h1')?.innerText || ''}`));
  const name = () => R.MARKETS[R.market(location.href)]?.name || 'The site';

  // ---- publishing ----
  async function files(task) { const out = []; for (const p of task.photos) { const d = await send({ do: 'photo', url: p.url }); out.push(new File([Uint8Array.from(atob(d.data), c => c.charCodeAt(0))], p.name, { type: d.type })); } return out; }
  /** Short visible choices that weren't on screen before the menu opened, innermost element only. */
  const choices = () => [...document.querySelectorAll('[role=option],[role=menuitem],[role=radio],[role=treeitem],li,button,a,label,div,span,p')].filter(e => !e.closest('#backroom-helper,header,nav,footer') && e.childElementCount < 4 && (e.innerText || '').length < 60 && (e.innerText || '').trim() && R.visible(e) && ![...e.children].some(c => norm(c.innerText) === norm(e.innerText)));
  function trigger(field) {
    const w = M.FIELDS[field].words.flatMap(x => [x, `select ${x}`, `select a ${x}`, `choose ${x}`, `choose a ${x}`, `select ${x} required`, `${x} required`]); const all = [...document.querySelectorAll('[aria-haspopup],[role=combobox],button,[role=button],[class*="dropdown" i],[class*="select" i],[data-testid]')].filter(e => !off(e) && R.visible(e) && !e.closest('header,nav,footer'));
    return all.find(e => names(e).some(n => w.includes(n))) || null;
  }
  async function choose(field, value, el) {
    el = el && !Array.isArray(el) ? el : trigger(field); if (!el) return false; const before = new Set(choices()); const path = field === 'category' ? String(value).split(/[/>]/).map(s => s.trim()).filter(Boolean) : [value]; await press(el); let last = null;
    for (const seg of path) {
      const look = () => { const list = choices().filter(c => !before.has(c) && c !== last), texts = list.map(c => c.innerText); for (const v of [seg, ...(SAME[norm(seg)] || [])]) { const i = M.pickOption(field === 'category' ? 'other' : field, v, texts); if (i >= 0) return list[i]; } return null; };
      let hit = await until(look, 2500); if (!hit) { const box = [...document.querySelectorAll('input')].find(i => R.visible(i) && (/search/i.test(i.type + i.placeholder + (i.getAttribute('aria-label') || '')) || i === el) && !i.closest('header,nav')); if (box) { M.setValue(box, seg); hit = await until(look, 3000); } } if (!hit) { if (seg !== path[path.length - 1]) continue; break; }
      last = hit; await press(hit);
    }
    const d = dialog(), ok = last && d && find(/^(done|save|apply|ok|confirm|select)$/, d); if (ok) await press(ok); if (!last) document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !!last;
  }
  async function publish(task) {
    if (active.step === 'submitted' || active.step === 'lookup') return landed(task); if (!R.isSellPage(task.marketplace, location.href)) return visit(task.url);
    const ready = await until(() => { const f = M.find(document, ['title', 'description', 'price']); return (f.title || f.description) && f; }, 25000) || await until(() => M.photoInput(document), 2000); if (!ready) throw new Stop('The form didn’t load the way Backroom expects.');
    const pics = await files(task); if (!pics.length) throw new Stop('This item has no photos.'); const input = await until(() => M.photoInput(document), 5000); if (!input) throw new Stop('Backroom couldn’t find where photos go.'); M.attach(input, pics); await wait(3000);
    for (let i = 0; i < 2; i++) { const d = dialog(), b = d && find(/^(apply|done|save|use photos?|continue)$/, d); if (b) { await press(b); await wait(1500); } }
    await until(() => Object.keys(M.find(document, ['title', 'description', 'price'])).length, 8000); let res = M.fill(document, task.fields, { whole: task.whole_dollars }); await wait(800);
    for (const f of ['category', 'condition', 'size', 'brand', 'color']) {
      const v = task.fields[f], s = M.fill(document, { [f]: v }, {})[f] || res[f]; if (!v) continue; if (['filled', 'kept'].includes(s?.state)) continue; const ok = await choose(f, v, s?.el); safe();
      if (!ok && NEED[task.marketplace]?.includes(f) && (s?.el || trigger(f))) throw new Stop(`Backroom filled in the form but couldn’t choose the ${f} (${v}). Pick it in the open tab, then post.`);
    }
    res = M.fill(document, task.fields, { whole: task.whole_dollars }); // later menus can reveal or reset fields
    for (const f of ['title', 'description', 'price']) if (res[f]?.el && !['filled', 'check'].includes(res[f].state)) throw new Stop(`The ${f} box already had something else in it, so Backroom left it alone.`); if (!res.price?.el) throw new Stop('Backroom couldn’t find the price box.');
    for (let i = 0; i < 8; i++) {
      safe(); const last = find(FINAL); if (last) { await send({ do: 'attempt', id: task.id, body: { phase: 'submitting' } }); await save({ step: 'submitted', from: location.href }); await press(last); return landed(task); }
      const next = find(NEXT); if (!next) { if (i && complaint()) break; await wait(2000); continue; } await press(next); await wait(2000);
    } throw new Stop(complaint() ? `${name()} says: ${complaint()}` : 'Backroom filled in the form but couldn’t find the button to post it.');
  }
  const matches = (l, f) => R.similarity(l.title, f.title) >= .9 && (l.price == null || f.price == null || Math.abs(l.price - f.price) < 100);
  /** After posting: believe it only when the new listing is on screen. */
  async function landed(task) {
    const f = task.fields, done = async l => { try { await send({ do: 'complete', id: task.id, body: { url: l.url, external_id: l.external_id, by: 'extension' } }); return true; } catch (e) { if (e.code === 'known_listing') return false; throw e; } };
    const start = Date.now(), t = start + (active.step === 'lookup' ? 12000 : 25000);
    while (Date.now() < t) {
      safe(); if (active.step === 'submitted' && Date.now() - start > 7000 && !R.isSellPage(task.marketplace, location.href)) break; const l = R.readListing(); if (l && l.status !== 'ended' && l.title && matches(l, f) && await done(l)) return 'done'; const hits = R.isSellPage(task.marketplace, location.href) && !dialog() ? [] : R.readListings().filter(x => x.status === 'active' && x.title && matches(x, f)); if (hits.length === 1 && await done(hits[0])) return 'done';
      if (active.step === 'submitted' && location.href === active.from && Date.now() > t - 19000 && complaint()) throw new Stop(`${name()} says: ${complaint()}`); await wait(1000);
    }
    if (active.step === 'submitted') { await save({ step: 'lookup' }); return visit(await mine(task)); }
    throw new Stop('Backroom pressed Post but couldn’t find the new listing. Check whether it’s up, then paste its link or try again.');
  }
  /** The seller's own listings page. Poshmark's address includes the closet name, which the page header links to. */
  async function mine(task) { if (task.marketplace !== 'poshmark') return task.listings_url; const a = [...document.querySelectorAll('header a[href*="/closet/"],nav a[href*="/closet/"]')].find(x => R.closetOwner(x.href)); if (a) await send({ do: 'closet', value: R.closetOwner(a.href) }); const c = a ? R.closetOwner(a.href) : (await send({ do: 'closet' })).name; if (!c) throw new Stop('Backroom couldn’t tell which closet is yours. Open your closet once while signed in, then try again.'); return `https://poshmark.com/closet/${c}`; }

  // ---- removing and changing one listing ----
  const onIt = t => location.href.includes(t.listing.external_id); const must = t => { if (!t.listing?.external_id) throw new Stop('This listing’s link isn’t saved, so Backroom can’t be sure which one to change.'); };
  async function state(t) { return until(() => { const l = R.readListing(); if (l && l.external_id === t.listing.external_id && l.status !== 'unknown') return l.status; return gone() ? 'gone' : null; }, 12000); }
  async function delist(t) {
    must(t); if (!onIt(t)) return visit(t.url); if (active.step !== 'editing') { const s = await state(t); if (['ended', 'sold'].includes(s)) { await send({ do: 'complete', id: t.id, body: { state: s, by: 'extension' } }); return 'done'; }
      if (active.step === 'removed') { if (s === 'gone') { await send({ do: 'complete', id: t.id, body: { state: 'ended', by: 'extension' } }); return 'done'; } if ((active.looks || 0) < 2) { await save({ looks: (active.looks || 0) + 1 }); await wait(5000); location.reload(); return wait(15000); } throw new Stop(`${name()} still shows it for sale.`); }
      if (s === 'gone') throw new Stop('The listing’s page is missing. Check that it’s really gone, then confirm.'); }
    let b = find(REMOVE); for (let i = 0; i < 3 && !b; i++) { const m = find(MORE) || document.querySelector(`a[href*="${CSS.escape(t.listing.external_id)}"][href*="edit"]`); if (!m) break; if (EDIT.test(names(m)[0] || '') || /edit/.test(m.href || '')) await save({ step: 'editing' }); await press(m); b = await until(() => find(REMOVE), 5000); }
    if (!b) throw new Stop('Backroom couldn’t find the remove button.'); await press(b);
    for (let i = 0; i < 3; i++) { const d = await until(dialog, 3000); if (!d) break; const r = [...d.querySelectorAll('input[type=radio]')]; if (r.length && !r.some(x => x.checked)) { r[0].click(); await wait(400); } const y = find(SURE, d); if (!y) break; await save({ step: 'removed', looks: 0 }); await press(y); }
    await save({ step: 'removed', looks: 0 }); await wait(3000); return visit(t.url);
  }
  async function update(t) {
    must(t); const f = t.fields, p = t.payload.price ?? f.price;
    if (active.step === 'saved') { if (!onIt(t)) return visit(t.url); const ok = await until(() => { const l = R.readListing(); return l && l.external_id === t.listing.external_id && l.price === p; }, 12000); if (ok) { await send({ do: 'complete', id: t.id, body: { state: 'active', by: 'extension' } }); return 'done'; } if (!active.looks) { await save({ looks: 1 }); location.reload(); return wait(15000); } throw new Stop(`${name()} doesn’t show the new price yet. Check the listing.`); }
    if (!onIt(t)) return visit(t.url); if (active.step !== 'editing') { const byLink = () => find(EDIT) || document.querySelector(`a[href*="${CSS.escape(t.listing.external_id)}"][href*="edit"]`); let e = byLink(); if (!e) { const m = find(MORE); if (m) { await press(m); e = await until(byLink, 4000); } } if (!e) throw new Stop('Backroom couldn’t find the edit button.'); await save({ step: 'editing' }); await press(e); }
    const els = await until(() => { const x = M.find(document, ['title', 'description', 'price']); return x.price && x; }, 15000); if (!els) throw new Stop('The edit page didn’t load the way Backroom expects.'); for (const k of ['title', 'description', 'price']) { const v = M.text(k, { ...f, price: p }, t.whole_dollars); if (els[k] && v) M.setValue(els[k], v); } await wait(800);
    for (let i = 0; i < 5; i++) { const b = find(SAVE) || find(NEXT); if (!b) break; const last = SAVE.test(names(b)[0] || ''); if (last) await save({ step: 'saved', looks: 0 }); await press(b); await wait(2500); if (last && !dialog()) break; }
    if (active.step !== 'saved') throw new Stop('Backroom couldn’t find the save button.'); if (complaint() && M.find(document, ['price']).price) throw new Stop(`${name()} says: ${complaint()}`); return visit(t.url);
  }
  /** Opens the edit form, changes only the quantity, saves, then opens the form again to read it back. */
  async function quantity(t) {
    must(t); const want = t.payload.quantity ?? t.fields.quantity, box = () => M.find(document, ['quantity']).quantity; if (!onIt(t)) return visit(t.url);
    if (!['editing', 'checking'].includes(active.step)) { const link = () => find(EDIT) || document.querySelector(`a[href*="${CSS.escape(t.listing.external_id)}"][href*="edit"]`); let e = await until(link, 4000); if (!e) { const m = find(MORE); if (m) { await press(m); e = await until(link, 4000); } } if (!e) throw new Stop('Backroom couldn’t find the edit button.'); await save({ step: active.step === 'saved' ? 'checking' : 'editing' }); await press(e); }
    const el = await until(box, 15000); if (!el) throw new Stop(`${name()} doesn’t show a quantity box for this listing.`); if (Number(el.value) === want) { await send({ do: 'complete', id: t.id, body: { by: 'extension' } }); return 'done'; } if (active.step === 'checking') throw new Stop(`${name()} still shows ${el.value || 'the old quantity'}.`);
    M.setValue(el, String(want)); await wait(600); for (let i = 0; i < 5; i++) { const b = find(SAVE) || find(NEXT); if (!b) break; const last = SAVE.test(names(b)[0] || ''); if (last) await save({ step: 'saved' }); await press(b); await wait(2500); if (last && !dialog()) break; }
    if (active.step !== 'saved') throw new Stop('Backroom couldn’t find the save button.'); if (complaint() && box()) throw new Stop(`${name()} says: ${complaint()}`); return visit(t.url);
  }
  async function verify(t) { must(t); if (!onIt(t)) return visit(t.url); const s = await state(t); if (!['active', 'ended', 'sold'].includes(s)) throw new Stop('The page doesn’t clearly say whether it’s still for sale.'); await send({ do: 'complete', id: t.id, body: { state: s, by: 'extension' } }); return 'done'; }

  // ---- offers to likers ----
  async function likers(t) {
    const list = t.targets || [], i = active.i || 0, sent = active.sent || []; if (i >= list.length) { if (!sent.length) throw new Stop(`${name()} didn’t offer a way to send offers on these listings. That usually means nobody has liked them yet.`); await send({ do: 'complete', id: t.id, body: { count: sent.length, sent_ids: sent, by: 'extension' } }); return 'done'; }
    const x = list[i]; if (!location.href.includes(x.external_id)) return visit(x.url); await until(() => R.readListing()?.title, 8000); await save({ i: i + 1 }); const next = () => i + 1 < list.length ? visit(list[i + 1].url) : likers(t);
    const O = /^(offer|send (an )?offers?|offer to likers|send offers? to likers|make (an )?offer to likers|offer price drop|price drop|promote|send private offer)$/; let b = find(O); if (!b) return next(); await press(b); const deep = await until(() => dialog() && find(/(offer|discount).*likers|^private (offer|discount)|^send (an )?offers?( to likers)?$/, dialog()), 2500); if (deep && !M.find(dialog(), ['price']).price) await press(deep);
    const box = await until(() => { const d = dialog() || document, only = dialog() ? [...d.querySelectorAll('input:not([type]),input[type=text],input[type=number],input[type=tel]')].filter(R.visible) : []; return M.find(d, ['price']).price || (only.length === 1 && only[0]) || [...d.querySelectorAll('input')].find(e => R.visible(e) && /offer|price|amount/i.test([e.name, e.placeholder, e.getAttribute('aria-label'), e.id].join(' '))); }, 5000); if (!box) return next();
    M.setValue(box, t.whole_dollars ? String(Math.ceil(x.price / 100)) : (x.price / 100).toFixed(2)); await wait(500); for (const s of (dialog() || document).querySelectorAll('select')) if (R.visible(s) && !s.value) { const o = [...s.options].find(y => y.value && !y.disabled); if (o) M.setValue(s, o.value); }
    for (let n = 0; n < 3; n++) { const go = find(/^(submit|send|send (the )?offers?|send offers? to likers|apply|continue|next|confirm)$/, dialog() || document); if (!go) break; const d = dialog(); await press(go); await wait(1500); if (d && !dialog()) { await save({ sent: [...(active.sent || []), x.id] }); break; } if (/offer(s)? (was |were )?(sent|submitted)|sent (your )?offer/.test(norm((dialog() || document.body).innerText.slice(0, 3000)))) { await save({ sent: [...(active.sent || []), x.id] }); break; } }
    await wait(PACE[speed]); return next();
  }

  // ---- Poshmark sharing and following ----
  async function shareOne(t, party) {
    await press(t.button); const opt = await until(() => { const d = dialog(); return d && (party ? find(/party/, d) : find(/^(share )?(to )?(my |your )?followers$/, d)); }, 4000);
    if (!opt) { const x = dialog() && find(/^(close|cancel|x|dismiss)$/, dialog()); if (x) await press(x); else document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return false; } await press(opt); await wait(PACE[speed]); return true;
  }
  async function loadAll(want, f, max = 40) { let n = -1, same = 0; for (let i = 0; i < max && f() < want && same < 3; i++) { scrollTo(0, document.documentElement.scrollHeight); await wait(1200); safe(); const c = f(); same = c === n ? same + 1 : 0; n = c; } }
  async function share(t) {
    const p = t.payload, kind = p.kind || 'closet', goal = Math.min(p.count || 40, 500), here = R.closetOwner(location.href); const end = async (count, shared) => { await send({ do: 'complete', id: t.id, body: { count, shared, by: 'extension' } }); return 'done'; };
    if (kind === 'follow') {
      if (!active.step) { const own = [...document.querySelectorAll('header a,nav a')].some(a => R.closetOwner(a.href)); const closet = await mine(t); if (p.mode !== 'follow' && p.mode) { if (here !== R.closetOwner(closet)) return visit(closet); const a = [...document.querySelectorAll('a[href]')].find(x => (p.mode === 'unfollow' ? /following$/ : /followers$/).test(norm(x.innerText)) && /user|follow/.test(x.href)); if (!a) throw new Stop('Backroom couldn’t find your followers page.'); await save({ step: 'people' }); return visit(a.href); }
        const a = own && [...document.querySelectorAll('a[href]')].find(x => /^(find people|fresh closets|new people)$/.test(norm(x.textContent))); await save({ step: 'people' }); return visit(a?.href || 'https://poshmark.com/find-people/fresh-closets'); }
      const re = p.mode === 'unfollow' ? /^(following|unfollow)$/ : /^follow$/, list = () => [...document.querySelectorAll('button,[role=button],a')].filter(b => !off(b) && R.visible(b) && !b.closest('header,nav,footer') && re.test(norm(b.innerText))); await until(() => list().length, 10000); await loadAll(goal, () => list().length, 15); let n = 0;
      for (const b of list().slice(0, goal)) { await press(b); if (p.mode === 'unfollow') { const y = dialog() && find(/^(unfollow|yes|confirm)$/, dialog()); if (y) await press(y); } if (!re.test(norm(b.innerText)) || !b.isConnected) n++; await wait(PACE[speed]); } if (!n) throw new Stop('There was nobody to follow or unfollow on that page.'); return end(n);
    }
    if (kind === 'community') {
      if (!active.queue) { const me = R.closetOwner(await mine(t)); if (!/\/news/.test(location.pathname)) return visit('https://poshmark.com/news'); await wait(3000); await loadAll(goal * 2, () => document.querySelectorAll('a[href*="/closet/"]').length, 8);
        const q = []; for (const a of document.querySelectorAll('a[href*="/closet/"]')) { const c = R.closetOwner(a.href); let e = a; for (let i = 0; i < 5 && e.parentElement; i++) { if (new Set([...e.parentElement.querySelectorAll('a[href*="/closet/"]')].map(y => R.closetOwner(y.href))).size > 1) break; e = e.parentElement; } if (c && c !== me && !q.includes(c) && /\bshared\b/i.test(e.innerText.slice(0, 300))) q.push(c); }
        if (!q.length) throw new Stop('No one’s shares were showing on your news page, so there was nothing to return.'); await save({ queue: q.slice(0, goal), i: 0, n: 0 }); return visit(`https://poshmark.com/closet/${q[0]}`); }
      const who = active.queue[active.i]; if (!who) { if (!active.n) throw new Stop('None of those closets had anything to share.'); return end(active.n); } if (here !== who) return visit(`https://poshmark.com/closet/${who}`); const x = await until(() => R.shareTargets()[0], 8000); const ok = x && await shareOne(x); await save({ i: active.i + 1, n: active.n + (ok ? 1 : 0) }); return active.queue[active.i] ? visit(`https://poshmark.com/closet/${active.queue[active.i]}`) : share(t);
    }
    const closet = await mine(t); if (here !== R.closetOwner(closet)) return visit(closet); const wanted = (t.targets || []).map(x => x.external_id); await until(() => R.shareTargets().length, 12000); await loadAll(wanted.length || goal, () => { const s = new Set(R.shareTargets().map(x => x.id)); return wanted.length ? wanted.filter(w => s.has(w)).length : s.size; });
    const all = R.shareTargets(), order = wanted.length ? wanted.map(w => all.find(x => x.id === w)).filter(Boolean) : all, done = []; let miss = 0;
    for (const x of order.slice(0, goal)) { if (await shareOne(x, kind === 'party')) { done.push(x.id); miss = 0; } else if (++miss >= (kind === 'party' ? 8 : 4)) break; await send({ do: 'progress', text: `${done.length} of ${Math.min(goal, order.length)} shared` }); }
    if (!done.length) throw new Stop(kind === 'party' ? 'Poshmark didn’t offer a party for these listings. There may not be one right now.' : 'Backroom couldn’t share any listings from your closet page.'); return end(done.length, kind === 'party' ? [] : done);
  }

  async function sales(mp) { await until(() => R.readSales().length, 15000); for (let i = 0; i < 3; i++) { scrollTo(0, document.documentElement.scrollHeight); await wait(1000); } safe(); await send({ do: 'sales', body: { marketplace: mp, rows: R.readSales().slice(0, 300) } }); return 'done'; }

  const DO = { publish, delist, update, set_quantity: quantity, verify, offers_to_likers: likers, share_session: share };
  /** Returns when the task is finished, stopped, or the page is about to change. Runs once per page at a time. */
  async function run(a, sender, show) {
    if (busy) return; busy = true; active = a; send = sender; stopped = false; speed = a.speed || 'normal';
    try {
      show(async () => { stopped = true; }); await wait(1200); safe(); let t = null;
      if (a.sales) await sales(a.sales); else { t = await send({ do: 'task', id: a.id }); if (t.payload?.restore_review) throw Object.assign(new Stop('Check this restored task first.'), { code: 'not_waiting' }); if (!DO[t.type]) throw new Stop('This step needs you.'); if (await DO[t.type](t) !== 'done') return; }
      await send({ do: 'workDone' });
    } catch (e) {
      const kind = e.kind; if (e.code === 'not_waiting') return send({ do: 'workDone' }).catch(() => {});
      if (active.id) await send({ do: 'attempt', id: active.id, body: { reason: e.message, kind } }).catch(() => {}); else if (kind) await send({ do: 'hold', body: { marketplace: active.sales, kind } }).catch(() => {});
      await send({ do: 'workDone', keep: !!kind || (a.type === 'publish'), held: kind ? R.market(location.href) : null }).catch(() => {}); show(null, e.message);
    } finally { busy = false; }
  }
  /**
   * The seller is finishing a human check or signing in. Backroom only watches for the page to clear, and carries on after
   * the seller has really used the page (isTrusted is false for anything a script does).
   */
  function waitForSeller(a, sender, show) {
    let used = !!a.used; const mark = e => { if (e.isTrusted && !used) { used = true; sender({ do: 'setActive', value: { ...a, used: true } }).catch(() => {}); } }; for (const k of ['pointerdown', 'keydown']) addEventListener(k, mark, true);
    let clear = 0; const t = setInterval(async () => { clear = R.blocked() || document.readyState !== 'complete' ? 0 : clear + 1; if (!used || clear < 3) return; clearInterval(t); try { await sender({ do: 'resume', marketplace: a.held }); show('Thanks. Backroom is carrying on.'); await sender({ do: 'workDone' }); } catch (e) { show(e.message); } }, 1000);
    if (R.blocked()) show(R.blocked().kind === 'login' ? 'Sign in here and Backroom carries on by itself.' : 'Finish this check and Backroom carries on by itself.');
  }
  globalThis.BackroomAuto = { run, waitForSeller, get busy() { return busy; }, FINAL, REMOVE, find, dialog };
})();
