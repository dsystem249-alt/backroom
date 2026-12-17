/* Finds form fields by what a person would read next to them, not by a site's private class names. Never clicks buttons. */
(() => {
  const norm = s => String(s || '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const FIELDS = {
    title: { words: ['title', 'item title', 'listing title', 'what are you selling', 'item name', 'product name', 'name'], not: ['store', 'user', 'first', 'last', 'full'] },
    description: { words: ['description', 'describe your item', 'describe it', 'describe', 'item description', 'tell buyers', 'details'], not: ['short', 'shipping', 'meta'], long: true },
    price: { words: ['listing price', 'price', 'item price', 'buy it now price', 'your price', 'selling price', 'set your price'], not: ['original', 'retail', 'minimum', 'min', 'floor', 'lowest', 'shipping', 'auction', 'starting', 'reserve', 'drop', 'smart', 'offer', 'compare', 'cost'], number: true },
    quantity: { words: ['quantity', 'qty', 'quantity available', 'stock'], not: ['min', 'max', 'lot'], number: true },
    brand: { words: ['brand', 'designer', 'brand name', 'brand designer'], not: [] },
    category: { words: ['category', 'item category', 'select category', 'choose a category'], not: ['sub', 'store'] },
    condition: { words: ['condition', 'item condition', 'quality'], not: ['description'] },
    size: { words: ['size', 'item size', 'select size'], not: ['package', 'parcel', 'type', 'weight', 'shoe width', 'text'] },
    color: { words: ['color', 'colour', 'colors', 'primary color'], not: ['background', 'text'] },
    sku: { words: ['sku', 'custom label', 'custom label sku', 'style tag sku', 'item number'], not: [] },
    upc: { words: ['upc', 'ean', 'barcode'], not: [] }
  };
  const SOURCES = [['label', 1], ['aria-label', 1], ['near', .8], ['placeholder', .75], ['name', .7], ['id', .6], ['data-testid', .6]];
  const CONTROL = 'input:not([type=hidden]):not([type=file]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button]):not([type=password]):not([type=search]),textarea,select,[contenteditable=""],[contenteditable=true],[role=combobox],[role=textbox],button[aria-haspopup=listbox]';

  function shown(el) { const r = el.getBoundingClientRect(), s = el.ownerDocument.defaultView.getComputedStyle(el); return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none'; }
  function words(el) {
    const d = el.ownerDocument, out = {}; const own = n => { const c = n.cloneNode(true); c.querySelectorAll('input,select,textarea,button,option,small').forEach(x => x.remove()); return c.textContent; };
    const labels = [...(el.labels || [])]; const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map(i => i && d.getElementById(i)).filter(Boolean);
    out.label = [...labels, ...by].map(own).join(' '); if (!out.label && el.closest('label')) out.label = own(el.closest('label'));
    out['aria-label'] = el.getAttribute('aria-label') || ''; out.placeholder = el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || ''; out.name = el.getAttribute('name') || el.getAttribute('data-vv-name') || ''; out.id = el.id; out['data-testid'] = el.getAttribute('data-testid') || el.getAttribute('data-test') || '';
    if (!out.label && !out['aria-label']) { // visible text just before the control, as long as no other control sits in that block
      let n = el; for (let i = 0; i < 4 && n.parentElement && !out.near; i++) { n = n.parentElement; if (n.querySelectorAll(CONTROL).length > 1) break; const t = own(n).trim(); if (t && t.length < 90) out.near = t; }
    } return out;
  }
  function score(field, w) {
    const f = FIELDS[field]; let best = 0;
    for (const [src, weight] of SOURCES) {
      const t = norm(w[src]).replace(/\b(required|optional|usd)\b/g, '').replace(/\s+/g, ' ').trim(); if (!t) continue; const tok = t.split(' '); if (f.not.some(x => tok.includes(x))) { if (weight >= .8) return 0; continue; } if (tok.includes('search') || tok.includes('filter') || tok.includes('coupon')) continue;
      for (const s of f.words) { let v = 0; if (t === s) v = 100; else if (t.startsWith(s + ' ')) v = 78; else if ((' ' + t + ' ').includes(' ' + s + ' ') && tok.length <= 10) v = 55; if (s === 'name' || s === 'details' || s === 'quality') v *= .6; best = Math.max(best, v * weight); }
    } return best;
  }
  /** Give each wanted field its best control; every control is used once. */
  function find(doc, wanted = Object.keys(FIELDS)) {
    const els = [...doc.querySelectorAll(CONTROL)].filter(e => shown(e) && !e.disabled && !e.readOnly && !e.closest('nav,footer,[role=search],#backroom-helper')), pairs = [];
    for (const el of els) { const w = words(el), tag = el.tagName, rich = el.isContentEditable || tag === 'TEXTAREA';
      for (const f of wanted) { let s = score(f, w); if (!s) continue; if (FIELDS[f].long) s += rich ? 15 : -25; else if (rich) s -= 20; if (FIELDS[f].number && (el.type === 'number' || el.inputMode === 'decimal' || el.inputMode === 'numeric')) s += 8; if (s >= 35) pairs.push([s, f, el]); } }
    pairs.sort((a, b) => b[0] - a[0]); const out = {}, used = new Set(); for (const [, f, el] of pairs) if (!out[f] && !used.has(el)) { out[f] = el; used.add(el); }
    if (wanted.includes('condition') && !out.condition) { const g = radios(doc); if (g) out.condition = g; } return out;
  }
  function radios(doc) { const groups = {}; for (const r of doc.querySelectorAll('input[type=radio][name]')) (groups[r.name] ||= []).push(r); for (const g of Object.values(groups)) { const t = norm(g[0].name + ' ' + (g[0].closest('fieldset')?.querySelector('legend')?.textContent || g[0].closest('[role=radiogroup]')?.getAttribute('aria-label') || '')); if (/\bcondition\b/.test(t)) return g; } return null; }

  const CONDITIONS = { 'New with tags': ['new with tags', 'nwt', 'brand new', 'new'], 'New without tags': ['new without tags', 'new other', 'new without box', 'nwot', 'new', 'like new'], 'Like new': ['like new', 'used like new', 'excellent used condition', 'used excellent', 'excellent', 'very good', 'pre owned excellent'], Good: ['good', 'used good', 'good used condition', 'pre owned good', 'used', 'pre owned'], Fair: ['fair', 'used fair', 'pre owned fair', 'satisfactory', 'used'], 'For parts': ['for parts', 'for parts or not working', 'poor'] };
  const SIZES = { xs: 'extra small', s: 'small', m: 'medium', l: 'large', xl: 'extra large', xxl: '2xl', xxxl: '3xl', os: 'one size' };
  function choices(field, value) { if (field === 'condition' && CONDITIONS[value]) return CONDITIONS[value]; const v = norm(value), out = [v]; if (field === 'size') { if (SIZES[v]) out.push(SIZES[v]); for (const k in SIZES) if (SIZES[k] === v) out.push(k); if (v.startsWith('us ')) out.push(v.slice(3)); else out.push('us ' + v); } if (field === 'color') out.push(v.replace('gray', 'grey'), v.replace('grey', 'gray')); if (field === 'category') out.push(...String(value).split('/').map(norm).filter(Boolean).reverse()); return [...new Set(out)]; }
  const pickOption = (field, value, texts) => { const n = texts.map(norm); for (const c of choices(field, value)) { const i = n.indexOf(c); if (i >= 0) return i; } return -1; };

  /** Set a value the way typing does, so React, Vue and plain forms all notice. */
  function setValue(el, value) {
    const win = el.ownerDocument.defaultView; el.focus?.();
    if (el.isContentEditable) { const sel = win.getSelection(); sel.selectAllChildren(el); if (!el.ownerDocument.execCommand('insertText', false, value)) { el.textContent = value; el.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: value, inputType: 'insertText' })); } el.blur(); return; }
    const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement : el.tagName === 'SELECT' ? win.HTMLSelectElement : win.HTMLInputElement; Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new win.Event('input', { bubbles: true })); el.dispatchEvent(new win.Event('change', { bubbles: true })); el.blur?.(); el.dispatchEvent(new win.Event('blur'));
  }
  const read = el => Array.isArray(el) ? (el.find(r => r.checked)?.value || '') : el.isContentEditable ? el.innerText.trim() : el.value ?? '';
  const text = (field, f, whole) => { const v = f[field]; if (v == null || v === '') return ''; if (field === 'price') return whole ? String(Math.ceil(v / 100)) : (v / 100).toFixed(2); return String(v); };

  /** Fill one field. Returns filled | check | kept | yours (seller must choose) | missing | empty. */
  function fillOne(field, el, value) {
    if (!value) return { state: 'empty' }; if (!el) return { state: 'missing' };
    if (Array.isArray(el)) { if (el.some(r => r.checked)) return { state: 'kept' }; const i = pickOption(field, value, el.map(r => r.labels?.[0]?.textContent || r.value)); if (i < 0) return { state: 'yours' }; el[i].click(); return { state: el[i].checked ? 'filled' : 'yours' }; }
    if (el.tagName === 'SELECT') { const cur = el.selectedOptions[0]; if (el.value && cur && !/^(select|choose|none|\W*$)/i.test(cur.textContent.trim())) { return pickOption(field, value, [cur.textContent]) >= 0 ? { state: 'filled' } : { state: 'kept' }; } const i = pickOption(field, value, [...el.options].map(o => o.textContent)); if (i < 0) return { state: 'yours' }; setValue(el, el.options[i].value); return { state: el.value === el.options[i].value ? 'filled' : 'yours' }; }
    if (!el.isContentEditable && !['INPUT', 'TEXTAREA'].includes(el.tagName)) return { state: 'yours' }; // a custom menu: the seller picks
    const now = String(read(el)).trim(), blank = !now || (FIELDS[field].number && /^\$?[01]?(\.00)?$/.test(now)); if (now === value || (FIELDS[field].number && Number(now) === Number(value) && now)) return { state: 'filled' }; if (!blank) return { state: 'kept' };
    const max = el.maxLength > 0 ? el.maxLength : Infinity, v = value.slice(0, max); setValue(el, v); const got = String(read(el)).replace(/\s+/g, ' ').trim(), want = v.replace(/\s+/g, ' ').trim();
    if (got !== want && !(FIELDS[field].number && Number(got.replace(/[^\d.]/g, '')) === Number(want))) return { state: 'yours' };
    return v.length < value.length ? { state: 'check', note: `Shortened to ${max} characters` } : el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') || el.list ? { state: 'check', note: 'Pick it from the list that appears' } : { state: 'filled' };
  }
  function fill(doc, fields, { whole = false } = {}) { const wanted = Object.keys(FIELDS).filter(f => text(f, fields, whole)), els = find(doc, wanted), out = {}; for (const f of wanted) out[f] = { ...fillOne(f, els[f], text(f, fields, whole)), el: els[f] }; return out; }

  /** The page's own photo picker, if it has one. */
  function photoInput(doc) { const c = [...doc.querySelectorAll('input[type=file]')].filter(i => !i.disabled && (!i.accept || /image|jpe?g|png|\*/i.test(i.accept))); return c.sort((a, b) => b.multiple - a.multiple || /image/i.test(b.accept) - /image/i.test(a.accept))[0] || null; }
  function attach(input, files) { const win = input.ownerDocument.defaultView, dt = new win.DataTransfer(); (input.multiple ? files : files.slice(0, 1)).forEach(f => dt.items.add(f)); input.files = dt.files; const n = input.files.length; input.dispatchEvent(new win.Event('input', { bubbles: true })); input.dispatchEvent(new win.Event('change', { bubbles: true })); return n; }
  globalThis.BackroomMatch = { FIELDS, norm, score, find, fill, fillOne, setValue, choices, pickOption, text, photoInput, attach };
})();
