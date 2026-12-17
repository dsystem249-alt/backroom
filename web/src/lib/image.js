import { api } from '../api.js';
/** All photo work happens in the browser with ordinary canvas math. Nothing is uploaded anywhere but this PC. */
export async function loadBitmap(src) {
  const blob = typeof src === 'string' ? await fetch(src, { credentials: 'same-origin' }).then(r => { if (!r.ok) throw new Error('That photo couldn’t be opened.'); return r.blob(); }) : src;
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { throw new Error(/hei[cf]/i.test((blob.type || '') + (blob.name || '')) ? 'This browser can’t open HEIC photos. Set the iPhone camera to “Most Compatible”, or save the photo as JPG.' : 'That file isn’t a photo this browser can open.'); }
}
export const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
export const toBlob = (c, type = 'image/jpeg', q = 0.9) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('The photo couldn’t be saved.')), type, q));
const MAX = 4000;
/** Keep the file untouched when the server can store it; convert only when it can't (HEIC, huge, odd formats). */
export async function uploadPhotos(itemId, files, onProgress) {
  const bad = []; let i = 0;
  for (const f of files) {
    try {
      const bmp = await loadBitmap(f); let { width, height } = bmp, body = f;
      if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size > 22e6 || Math.max(width, height) > 9000) { const k = Math.min(1, MAX / Math.max(width, height)), c = canvas(width * k, height * k); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); body = await toBlob(c, 'image/jpeg', .93); width = c.width; height = c.height; }
      bmp.close(); await api(itemId ? `/items/${itemId}/photos` : '/photos', { raw: body, query: { name: f.name, width, height } });
    } catch (e) { bad.push(e.message); }
    onProgress?.(++i, files.length);
  }
  return bad;
}
export const FORMATS = [
  { id: 'free', label: 'Keep shape' }, { id: 'square', label: 'Square', ratio: 1, max: 1600, note: 'Poshmark, Mercari, Depop' }, { id: 'ebay', label: 'eBay', ratio: 1, max: 1600, note: '1600 square, zoom works' }, { id: 'etsy', label: 'Etsy', ratio: 4 / 3, max: 2000, note: '2000 wide, 4:3' }, { id: 'vinted', label: 'Vinted', ratio: 3 / 4, max: 1600, note: 'Tall 3:4' }, { id: 'facebook', label: 'Facebook', ratio: 1, max: 1200, note: '1200 square' }
];
export const BLANK = { rotate: 0, flip: false, crop: null, brightness: 0, contrast: 0, saturation: 0, format: 'free', fit: 'crop', max: 2400, quality: 88, watermark: '', wmPos: 'br', wmOpacity: 60, bg: null };
/** Rotate/flip the original at working size. */
export function base(bmp, e, limit = 2400) {
  const k = Math.min(1, limit / Math.max(bmp.width, bmp.height)), w = bmp.width * k, h = bmp.height * k, t = ((e.rotate % 360) + 360) % 360, swap = t % 180 !== 0;
  const c = canvas(swap ? h : w, swap ? w : h), g = c.getContext('2d', { willReadFrequently: true }); g.imageSmoothingQuality = 'high'; g.translate(c.width / 2, c.height / 2); g.rotate(t * Math.PI / 180); if (e.flip) g.scale(-1, 1); g.drawImage(bmp, -w / 2, -h / 2, w, h); return c;
}
/** Brightness, contrast and color as one lookup pass. Values are -100..100. */
export function tone(c, { brightness = 0, contrast = 0, saturation = 0 }) {
  if (!brightness && !contrast && !saturation) return c; const g = c.getContext('2d', { willReadFrequently: true }), im = g.getImageData(0, 0, c.width, c.height), d = im.data, lut = new Uint8ClampedArray(256), b = brightness * 1.1, k = contrast >= 0 ? 1 + contrast / 70 : 1 + contrast / 130, s = 1 + saturation / 100;
  for (let i = 0; i < 256; i++) lut[i] = (i - 128) * k + 128 + b;
  for (let i = 0; i < d.length; i += 4) { let r = lut[d[i]], G = lut[d[i + 1]], B = lut[d[i + 2]]; if (s !== 1) { const l = .299 * r + .587 * G + .114 * B; r = l + (r - l) * s; G = l + (G - l) * s; B = l + (B - l) * s; } d[i] = r; d[i + 1] = G; d[i + 2] = B; }
  g.putImageData(im, 0, 0); return c;
}
/**
 * Background removal without AI: flood in from the edges through pixels that resemble the border and each neighbor.
 * Returns a mask (255 = keep). Works best on plain, evenly lit backgrounds.
 */
export function backgroundMask(c, tolerance = 32) {
  const W = Math.min(640, c.width), k = W / c.width, H = Math.max(1, Math.round(c.height * k)), s = canvas(W, H), g = s.getContext('2d', { willReadFrequently: true }); g.drawImage(c, 0, 0, W, H); const d = g.getImageData(0, 0, W, H).data, n = W * H, keep = new Uint8Array(n).fill(255), q = new Int32Array(n); let a = 0, z = 0;
  const border = []; for (let x = 0; x < W; x++) border.push(x, (H - 1) * W + x); for (let y = 1; y < H - 1; y++) border.push(y * W, y * W + W - 1);
  // Up to 4 representative border colors, so two-tone walls and floors work.
  const reps = []; for (const p of border) { const i = p * 4; let b = null; for (const r of reps) { const e = Math.abs(r.c[0] - d[i]) + Math.abs(r.c[1] - d[i + 1]) + Math.abs(r.c[2] - d[i + 2]); if (e < 60) { b = r; break; } } if (b) { b.n++; for (let j = 0; j < 3; j++) b.c[j] += (d[i + j] - b.c[j]) / b.n; } else reps.push({ c: [d[i], d[i + 1], d[i + 2]], n: 1 }); }
  const top = reps.sort((x, y) => y.n - x.n).filter(r => r.n > border.length * .07).slice(0, 4).map(r => r.c); if (!top.length) top.push(reps[0].c);
  const T = (tolerance * 2.2) ** 2, S = (6 + tolerance * .55) ** 2; const near = p => { const i = p * 4; let m = 1e9; for (const r of top) { const x = d[i] - r[0], y = d[i + 1] - r[1], w = d[i + 2] - r[2], e = 2 * x * x + 4 * y * y + 3 * w * w; if (e < m) m = e; } return m / 3 < T; }, step = (p, o) => { const i = p * 4, j = o * 4, x = d[i] - d[j], y = d[i + 1] - d[j + 1], w = d[i + 2] - d[j + 2]; return x * x + y * y + w * w < S; };
  for (const p of border) if (keep[p] && near(p)) { keep[p] = 0; q[z++] = p; }
  while (a < z) { const p = q[a++], x = p % W; for (const t of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) if (t >= 0 && t < n && keep[t] && near(t) && step(t, p)) { keep[t] = 0; q[z++] = t; } }
  // Drop specks: keep foreground blobs over 0.4% of the frame, and close pinholes.
  const seen = new Uint8Array(n); for (let i = 0; i < n; i++) if (!seen[i]) { const v = keep[i]; a = 0; z = 0; q[z++] = i; seen[i] = 1; while (a < z) { const p = q[a++], x = p % W; for (const t of [x > 0 ? p - 1 : -1, x < W - 1 ? p + 1 : -1, p - W, p + W]) if (t >= 0 && t < n && !seen[t] && keep[t] === v) { seen[t] = 1; q[z++] = t; } } if ((v && z < n * .004) || (!v && z < n * .0006)) for (let j = 0; j < z; j++) keep[q[j]] = v ? 0 : 255; }
  const im = g.createImageData(W, H); for (let i = 0; i < n; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = 255; im.data[i * 4 + 3] = keep[i]; } g.putImageData(im, 0, 0);
  const out = canvas(c.width, c.height); const og = out.getContext('2d'); og.imageSmoothingQuality = 'high'; og.drawImage(s, 0, 0, out.width, out.height); return out;
}
/** Apply an alpha mask with a soft edge and lay the result on a color (or leave it transparent). */
export function cutOut(c, mask, { feather = 2, color = '#ffffff' } = {}) {
  const m = canvas(c.width, c.height), g = m.getContext('2d'); if (feather) g.filter = `blur(${feather * c.width / 1000}px)`; g.drawImage(mask, 0, 0, c.width, c.height); g.filter = 'none'; g.globalCompositeOperation = 'source-in'; g.drawImage(c, 0, 0);
  if (!color) return m; const o = canvas(c.width, c.height), h = o.getContext('2d', { willReadFrequently: true }); h.fillStyle = color; h.fillRect(0, 0, o.width, o.height); h.drawImage(m, 0, 0); return o;
}
export function finish(c, e) {
  const f = FORMATS.find(x => x.id === e.format) || FORMATS[0], r = e.crop || { x: 0, y: 0, w: 1, h: 1 }; let sx = r.x * c.width, sy = r.y * c.height, sw = r.w * c.width, sh = r.h * c.height; const pad = f.ratio && e.fit === 'pad', transparent = e.bg && !e.bg.color;
  if (f.ratio && !pad && !e.crop) { const a = sw / sh; if (a > f.ratio) { const w = sh * f.ratio; sx += (sw - w) / 2; sw = w; } else { const h = sw / f.ratio; sy += (sh - h) / 2; sh = h; } }
  let ow = pad ? Math.max(sw, sh * f.ratio) : sw, oh = pad ? ow / f.ratio : sh; const k = Math.min(1, (f.max || e.max || 2400) / Math.max(ow, oh)); const o = canvas(ow * k, oh * k), g = o.getContext('2d'); g.imageSmoothingQuality = 'high'; if (!transparent) { g.fillStyle = e.bg?.color || '#fff'; g.fillRect(0, 0, o.width, o.height); } g.drawImage(c, sx, sy, sw, sh, (o.width - sw * k) / 2, (o.height - sh * k) / 2, sw * k, sh * k);
  if (e.watermark?.trim()) { const s = Math.max(13, o.width * .034), p = s * .9; g.font = `600 ${s}px system-ui, sans-serif`; g.globalAlpha = e.wmOpacity / 100; g.fillStyle = '#fff'; g.shadowColor = 'rgba(0,0,0,.65)'; g.shadowBlur = s * .3; const mid = e.wmPos === 'c'; g.textAlign = mid ? 'center' : e.wmPos.endsWith('r') ? 'right' : 'left'; g.textBaseline = mid ? 'middle' : e.wmPos.startsWith('t') ? 'top' : 'bottom'; g.fillText(e.watermark.trim(), mid ? o.width / 2 : e.wmPos.endsWith('r') ? o.width - p : p, mid ? o.height / 2 : e.wmPos.startsWith('t') ? p : o.height - p, o.width - p * 2); g.globalAlpha = 1; }
  return o;
}
export function render(bmp, e, { limit = 2800, mask } = {}) { let c = tone(base(bmp, e, limit), e); if (e.bg) c = cutOut(c, mask || backgroundMask(base(bmp, e, limit), e.bg.tolerance), e.bg); return finish(c, e); }
export const exportBlob = (c, e) => e.bg && !e.bg.color ? toBlob(c, 'image/png') : toBlob(c, 'image/jpeg', e.quality / 100);
export async function savePhoto(id, src, e, opts) { const bmp = await loadBitmap(src); try { const c = render(bmp, e, opts), b = await exportBlob(c, e); return await api(`/photos/${id}/edit`, { raw: b, query: { width: c.width, height: c.height } }); } finally { bmp.close(); } }
