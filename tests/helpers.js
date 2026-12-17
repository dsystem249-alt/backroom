import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Context } from '../server/core/context.js';

/** A throwaway workspace. Background timers are off: tests call jobs.tick() and automations.tick() themselves. */
export function makeCtx({ practice = true, dir } = {}) {
  dir ||= fs.mkdtempSync(path.join(os.tmpdir(), 'backroom-')); const ctx = new Context({ dir, practice });
  ctx.settings.set('notifications', { quiet: { on: false } }); return ctx;
}
export async function dropCtx(ctx) { await ctx.close(); fs.rmSync(ctx.dir, { recursive: true, force: true }); }
/** Make every waiting retry due now and run it, n times over. */
export async function rush(ctx, n = 1) { for (let i = 0; i < n; i++) { ctx.db.run("UPDATE jobs SET run_at=? WHERE status='queued'", new Date(Date.now() - 1000).toISOString()); await ctx.jobs.tick(); } }
export const open = (ctx, category) => ctx.notify.list({ filter: 'open', category });
