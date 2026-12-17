import fs from 'node:fs';
/** Minimal tar writer/reader, so a full backup is one ordinary file any archive tool can open. */
function header(name, size) {
  const b = Buffer.alloc(512); if (Buffer.byteLength(name) > 99) throw new Error('Name too long');
  b.write(name, 0); b.write('0000644\0', 100); b.write('0000000\0', 108); b.write('0000000\0', 116); b.write(size.toString(8).padStart(11, '0') + '\0', 124);
  b.write(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 136); b.write('        ', 148); b.write('0', 156); b.write('ustar\0' + '00', 257);
  let s = 0; for (const x of b) s += x; b.write(s.toString(8).padStart(6, '0') + '\0 ', 148); return b;
}
export async function writeTar(out, files) {
  const w = b => new Promise((res, rej) => out.write(b, e => e ? rej(e) : res()));
  for (const f of files) { const size = f.data ? f.data.length : fs.statSync(f.path).size; await w(header(f.name, size)); if (f.data) await w(f.data); else for await (const c of fs.createReadStream(f.path)) await w(c); if (size % 512) await w(Buffer.alloc(512 - size % 512)); }
  await w(Buffer.alloc(1024));
}
/** Yields {name,size,copyTo(path),read()}; only plain files with safe relative names. */
export function readTar(file) {
  const fd = fs.openSync(file, 'r'), total = fs.fstatSync(fd).size, out = []; let pos = 0; const h = Buffer.alloc(512);
  try {
    while (pos + 512 <= total) {
      fs.readSync(fd, h, 0, 512, pos); if (h.every(x => x === 0)) break;
      const name = h.toString('utf8', 0, 100).replace(/\0.*$/s, ''), size = parseInt(h.toString('ascii', 124, 136), 8), start = pos + 512, plain = h[156] === 0x30 || h[156] === 0;
      if (!Number.isFinite(size) || size < 0 || !plain || !/^[\w.-]+(\/[\w.-]+)*$/.test(name) || name.includes('..') || start + size > total) throw new Error('This file is not a Backroom backup, or it is damaged.');
      out.push({ name, size, start }); pos = start + Math.ceil(size / 512) * 512;
    }
  } finally { fs.closeSync(fd); }
  return out.map(e => ({ ...e, read() { const f = fs.openSync(file, 'r'); const b = Buffer.alloc(e.size); fs.readSync(f, b, 0, e.size, e.start); fs.closeSync(f); return b; } }));
}
