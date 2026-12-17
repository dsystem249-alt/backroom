/* Reads only the page the seller is looking at. No requests, no navigation. Plain functions so they can be unit-tested. */
(() => {
  const MARKETS = {
    ebay: { name: 'eBay', host: 'ebay.com', id: /\/itm\/(?:[^/?#]+\/)?(\d{9,})/, sell: /\/(sl|lstng)(\/|$|\?)|\/sell/, order: /[?&]orderid=([\w-]+)/i, order2: /\/mesh\/ord\/details/ },
    poshmark: { name: 'Poshmark', host: 'poshmark.com', id: /\/listing\/(?:[^/?#]*-)?([0-9a-f]{24})(?=$|[/?#])/i, sell: /\/create-listing/, order: /\/order\/sales\/([\w-]{8,})/ },
    mercari: { name: 'Mercari', host: 'mercari.com', id: /\/item\/(m\d+)/, sell: /\/sell(\/|$|\?)/, order: /\/(?:transaction\/order_status|order)\/(m?\w{6,})/ },
    facebook: { name: 'Facebook Marketplace', host: 'facebook.com', id: /\/marketplace\/item\/(\d+)/, sell: /\/marketplace\/create/, order: /\/marketplace\/(?:you\/)?orders?\/(\w{5,})/ },
    etsy: { name: 'Etsy', host: 'etsy.com', id: /\/listing\/(\d{6,})/, sell: /\/listing-editor\/create/, order: /[?&]order_id=(\d+)|\/your\/orders\/sold\/(?:[^/?#]+\/)?(\d{6,})/ },
    depop: { name: 'Depop', host: 'depop.com', id: /\/products\/(?!create|edit)([\w.-]+)(?=$|[/?#])/, sell: /\/products\/create/, order: /\/(?:sold-items|receipts?|purchases?)\/(\w{5,})/ },
    vinted: { name: 'Vinted', host: 'vinted.com', id: /\/items\/(\d{4,})/, sell: /\/items\/new/, order: /\/(?:transactions?|my_orders\/sold|inbox)\/(\d{5,})/ }
  };
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const similarity = (a, b) => { const A = new Set(norm(a).split(' ').filter(Boolean)), B = new Set(norm(b).split(' ').filter(Boolean)); if (!A.size || !B.size) return 0; let n = 0; for (const w of A) if (B.has(w)) n++; return 2 * n / (A.size + B.size); };
  function toCents(v) { if (v == null || v === '') return null; const m = String(v).replace(/,(?=\d{3}(\D|$))/g, '').match(/\d+(?:[.,]\d{1,2})?/); return m ? Math.round(parseFloat(m[0].replace(',', '.')) * 100) : null; }
  function market(url) { let h; try { h = new URL(url).hostname; } catch { return null; } return Object.keys(MARKETS).find(k => h === MARKETS[k].host || h.endsWith('.' + MARKETS[k].host)) || null; }
  const listingId = (mp, url) => { const p = (() => { try { const u = new URL(url); return u.pathname; } catch { return ''; } })(); if (/\/edit(\/|$)/.test(p)) return null; return MARKETS[mp]?.id.exec(p)?.[1] || null; };
  const isSellPage = (mp, url) => { try { const u = new URL(url); return !!MARKETS[mp]?.sell.test(u.pathname) && !listingId(mp, url); } catch { return false; } };
  const visible = el => { if (!el?.isConnected) return false; if (!el.ownerDocument.defaultView) return true; /* a page read without opening it has no layout */ const r = el.getBoundingClientRect(), s = el.ownerDocument.defaultView.getComputedStyle(el); return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none'; };

  /** A sign-in page or human check means: stop, tell the seller, touch nothing. */
  function blocked(doc = document, url = location.href) {
    const t = norm(doc.title), text = norm((doc.body?.innerText || '').slice(0, 1500));
    const frames = [...doc.querySelectorAll('iframe')].filter(f => /recaptcha\/(api2|enterprise)\/(anchor|bframe)|hcaptcha\.com|challenges\.cloudflare\.com|captcha-delivery\.com|arkoselabs|funcaptcha/i.test(f.src || '') && !f.closest('.grecaptcha-badge') && !/[?&]size=invisible/.test(f.src) && visible(f));
    if (frames.length || [...doc.querySelectorAll('#px-captcha, .g-recaptcha:not([data-size="invisible"]), .h-captcha, .cf-turnstile, #captcha, form[action*="captcha" i]')].some(visible) || /^(just a moment|pardon our interruption|security measure|attention required|robot or human)/.test(t) || (text.length < 1200 && /(verify (that )?you are (a )?human|are you a robot|press and hold|complete the security check)/.test(text))) return { kind: 'captcha', message: 'This site is checking that you’re a person. Finish the check yourself, then come back to this panel.' };
    const path = (() => { try { return new URL(url).pathname; } catch { return ''; } })();
    if ([...doc.querySelectorAll('input[type=password]')].some(visible) || /\/(log-?in|sign-?in|signup)(\/|$)/i.test(path)) return { kind: 'login', message: 'You’re signed out here. Sign in first, then open the task again.' };
    return null;
  }

  function jsonLd(doc) {
    const out = []; const walk = x => { if (Array.isArray(x)) x.forEach(walk); else if (x && typeof x === 'object') { out.push(x); if (x['@graph']) walk(x['@graph']); if (x.mainEntity) walk(x.mainEntity); } };
    for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) try { walk(JSON.parse(s.textContent)); } catch { /* not ours to fix */ } return out;
  }
  const one = v => Array.isArray(v) ? v[0] : v; const nameOf = v => { v = one(v); return v && typeof v === 'object' ? v.name || '' : v || ''; };
  const CONDITION = [[/new with tags|nwt|NewCondition|brand new/i, 'New with tags'], [/without tags|nwot/i, 'New without tags'], [/like new|excellent/i, 'Like new'], [/fair|poor/i, 'Fair'], [/parts|damaged/i, 'For parts'], [/good|used/i, 'Good']];
  const condition = v => { const s = String(nameOf(v)); return s ? (CONDITION.find(([r]) => r.test(s)) || [, ''])[1] : ''; };

  /** The open listing, from the structured data sites publish for search engines. State stays "unknown" unless the page says so. */
  function readListing(doc = document, url = location.href) {
    const mp = market(url), external_id = mp && listingId(mp, url); if (!external_id) return null;
    const meta = k => doc.querySelector(`meta[property="${k}"],meta[name="${k}"]`)?.content?.trim() || '';
    const canonical = doc.querySelector('link[rel=canonical]')?.href || meta('og:url'); const matches = u => !u || !listingId(mp, u) || listingId(mp, u) === external_id;
    // Single-page sites can leave the previous listing's data behind, so ignore data that names a different listing.
    const metaOk = matches(canonical); const p = jsonLd(doc).find(x => [].concat(x['@type'] || []).some(t => /Product|IndividualProduct/.test(t)) && matches(one(x.offers)?.url || x.url || x['@id']) && (metaOk || x.url || one(x.offers)?.url));
    if (!p && !metaOk) return { marketplace: mp, external_id, url: url.split(/[?#]/)[0], title: '', status: 'unknown', photos: [], stale: true };
    const offer = one(p?.offers) || {}, av = String(one(offer.availability) || (metaOk ? meta('product:availability') || meta('og:availability') : '')).toLowerCase();
    let status = /soldout|sold_?out|sold/.test(av) ? 'sold' : /discontinued|outofstock|out of stock|oos/.test(av) ? 'ended' : /instock|in stock|limited|onlineonly|available/.test(av) ? 'active' : 'unknown';
    const notice = [...doc.querySelectorAll('h1,h2,[role=alert],[role=status],.status-message,.ux-message,.sold-tag,[data-testid*="sold" i],[class*="sold-out" i],[data-et-name*="sold" i]')].filter(visible).map(e => norm(e.innerText)).filter(t => t && t.length < 200);
    if (notice.some(t => /^(sold|sold out|this (item|listing)( has)? (been )?sold( out)?|item sold)$/.test(t))) status = 'sold';
    else if (notice.some(t => /(this|the) (listing|item) (was|has|is)?( been)? ?(ended|removed|deleted|no longer (available|for sale)|not for sale)|listing (was )?ended|you ended this listing/.test(t))) status = 'ended';
    const photos = [...new Set([].concat(p?.image || []).map(x => typeof x === 'object' ? x.url || x.contentUrl : x).concat(metaOk ? [...doc.querySelectorAll('meta[property="og:image"]')].map(m => m.content) : []).filter(x => /^https:/.test(x || '')))].slice(0, 24);
    const title = String(p?.name || (metaOk ? meta('og:title') : '') || (metaOk && doc.querySelector('h1')?.innerText) || '').replace(/\s+[|–-]\s+(ebay|poshmark|mercari|etsy|depop|vinted|facebook).*$/i, '').trim();
    return { marketplace: mp, external_id, url: url.split(/[?#]/)[0], title, description: String(p?.description || (metaOk ? meta('og:description') : '')).trim(), price: toCents(offer.price ?? offer.lowPrice ?? (metaOk ? meta('product:price:amount') || meta('og:price:amount') : null)), quantity: null, sku: '', brand: String(nameOf(p?.brand)), color: String(nameOf(p?.color)), size: String(nameOf(p?.size)), category: String(nameOf(p?.category)), condition: condition(p?.itemCondition || offer.itemCondition), photos, status };
  }

  /** Nearest wrapper that still holds only this one link target: the "card" around a listing or order. */
  function card(a, same, re) { let el = a, best = a; for (let i = 0; i < 9 && el.parentElement && el.parentElement !== a.ownerDocument.body; i++) { el = el.parentElement; const ids = new Set([...el.querySelectorAll('a[href]')].map(x => re(x.href)).filter(Boolean)); if (ids.size > 1) break; if (ids.has(same)) best = el; } return best; }
  const lines = el => (el.innerText || '').split('\n').map(s => s.trim()).filter(Boolean);
  const priceIn = el => { const m = (el.innerText || '').match(/(?:US ?)?\$\s?([\d,]+(?:\.\d{2})?)/); return m ? toCents(m[1]) : null; };
  const titleIn = (el, a) => { const img = el.querySelector('img[alt]'); const c = [a.getAttribute('title'), a.getAttribute('aria-label'), ...lines(a), img?.alt, ...lines(el)].map(s => (s || '').trim()); return c.find(s => s.length > 5 && !/^\W*\$|^\d|^(sold|share|edit|like|view|order|ship|print|details|new|size|paid|buyer|message)\b/i.test(s)) || ''; };

  function readListings(doc = document, url = location.href) {
    const mp = market(url), out = new Map(); if (!mp) return []; const re = h => listingId(mp, h);
    for (const a of doc.querySelectorAll('a[href]')) { const id = re(a.href); if (!id || !visible(a)) continue; const c = card(a, id, re), t = titleIn(c, a), old = out.get(id); if (old && old.title) continue; const img = c.querySelector('img'); const sold = lines(c).some(s => /^sold( out)?$/i.test(s)); out.set(id, { external_id: id, url: a.href.split(/[?#]/)[0], title: t, price: priceIn(c), status: sold ? 'sold' : 'active', photos: img?.currentSrc?.startsWith('https:') ? [img.currentSrc] : [] }); }
    return [...out.values()];
  }
  const DATE = /\b((?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{1,2}(?:,? \d{4})?|\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\b/i;
  function soldDate(text, now = new Date()) { const m = text.match(DATE); if (!m) return null; let s = m[1].replace('.', ''); const bare = !/\d{4}|\/\d{2}$/.test(s); if (bare) s += `, ${now.getFullYear()}`; const d = new Date(/^\d{4}-/.test(s) ? s + 'T12:00:00' : s + ' 12:00'); if (Number.isNaN(+d)) return null; if (bare && d - now > 2 * 864e5) d.setFullYear(d.getFullYear() - 1); return d.toISOString(); }
  function readSales(doc = document, url = location.href) {
    const mp = market(url), out = new Map(); if (!mp) return []; const re = h => { try { const u = new URL(h); if (market(h) !== mp) return null; const m = MARKETS[mp].order.exec(u.pathname + u.search); return m ? m[1] || m[2] : null; } catch { return null; } };
    for (const a of doc.querySelectorAll('a[href]')) {
      const id = re(a.href); if (!id || !visible(a) || out.get(id)?.title) continue; const c = card(a, id, re), text = c.innerText || ''; const st = text.match(/\b(awaiting shipment|ship by|need to ship|shipped|in transit|delivered|completed?|canceled|cancelled|returned|refunded|pending|paid|sold)\b/i);
      const own = [...c.querySelectorAll('a[href]')].map(x => listingId(mp, x.href)).find(Boolean) || '';
      out.set(id, { external_id: id, listing_external_id: own, url: a.href, title: titleIn(c, a), price: priceIn(c), sold_at: soldDate(text), buyer: (text.match(/(?:buyer|sold to|buyer username)[:\s]+@?([\w.-]{2,40})/i) || [])[1] || '', status: 'sold', status_text: st ? st[1] : '' });
    } return [...out.values()];
  }

  /** Share buttons on the open closet page, in page order, one per listing. */
  function shareTargets(doc = document, url = location.href) {
    const out = [], seen = new Set(); const label = b => norm([b.getAttribute('aria-label'), b.getAttribute('data-et-name'), b.getAttribute('title'), b.className?.baseVal ?? b.className, b.innerText].join(' '));
    for (const b of doc.querySelectorAll('button,a,[role=button],i.share,[data-et-name="share"]')) {
      if (!/\bshare\b/.test(label(b)) || !visible(b) || b.closest('header,nav,footer')) continue; let el = b, id = null;
      for (let i = 0; i < 8 && el; i++, el = el.parentElement) { const ids = new Set([...el.querySelectorAll('a[href]')].map(a => listingId('poshmark', a.href)).filter(Boolean)); if (ids.size > 1) break; id = [...ids][0]; if (id) break; }
      if (id && !seen.has(id)) { seen.add(id); const c = el || b; out.push({ id, button: b, sold: lines(c).some(s => /^(sold( out)?|not for sale)$/i.test(s)), title: c.querySelector?.('img[alt]')?.alt || '' }); }
    } return out.filter(x => !x.sold);
  }
  const closetOwner = url => (url.match(/poshmark\.com\/closet\/([\w.-]+)/) || [])[1] || null;
  globalThis.BackroomRead = { MARKETS, norm, similarity, toCents, market, listingId, isSellPage, visible, blocked, readListing, readListings, readSales, soldDate, shareTargets, closetOwner };
})();
