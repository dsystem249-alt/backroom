import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/** AES-256-GCM for marketplace tokens and email passwords. The key lives beside the data and is never put in a backup. */
export class Vault {
  constructor(dir) {
    const f = path.join(dir, 'secret.key');
    if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
    this.key = Buffer.from(fs.readFileSync(f, 'utf8').trim(), 'hex');
  }
  seal(obj) { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', this.key, iv); const d = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]); return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), d.toString('base64')].join('.'); }
  open(s) { if (!s) return null; try { const [, iv, tag, d] = s.split('.'); const c = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64')); c.setAuthTag(Buffer.from(tag, 'base64')); return JSON.parse(Buffer.concat([c.update(Buffer.from(d, 'base64')), c.final()])); } catch { return null; } }
}
const N = 16384;
export function hashPassword(pw) { const salt = crypto.randomBytes(16); return `scrypt.${N}.${salt.toString('base64')}.${crypto.scryptSync(pw, salt, 32, { N, maxmem: 64e6 }).toString('base64')}`; }
export function checkPassword(pw, stored) { const [, n, salt, h] = stored.split('.'); const a = Buffer.from(h, 'base64'); return crypto.timingSafeEqual(a, crypto.scryptSync(pw, Buffer.from(salt, 'base64'), 32, { N: +n, maxmem: 64e6 })); }
