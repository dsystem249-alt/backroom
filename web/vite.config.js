import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
/** icon="Package" works anywhere: this collects every icon name written in quotes and ships only those, not all 1,500. */
export const icons = () => ({
  name: 'backroom-icons', resolveId: id => id === 'virtual:icons' ? '\0icons' : null,
  async load(id) {
    if (id !== '\0icons') return; const all = await import('lucide-react'), names = new Set();
    const walk = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else if (/\.(jsx?|mjs)$/.test(f.name)) for (const [, n] of fs.readFileSync(p, 'utf8').matchAll(/['"`]([A-Z][A-Za-z0-9]+)['"`]/g)) if (all[n]) names.add(n); } };
    walk(path.join(here, 'src')); walk(path.join(here, '../server/core')); const l = [...names].sort(); return `export { ${l.join(', ')} } from 'lucide-react';`;
  }
});
export default defineConfig({
  base: '/', plugins: [icons(), react()],
  build: { outDir: 'dist', emptyOutDir: true, target: 'es2022' },
  server: { proxy: { '/api': 'http://127.0.0.1:4780' } }
});
