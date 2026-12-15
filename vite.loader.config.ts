/**
 * Embed build, step 2: `dist/embed/v1/loader.js`, a small classic (IIFE)
 * script with the hashed launcher chunk path from step 1 baked
 * in. Its URL is stable (short TTL); everything it loads is immutable.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const manifest = JSON.parse(readFileSync(here('dist/embed/v1/.vite/manifest.json'), 'utf8')) as Record<string, { file: string }>;
const chunk = (entry: string) => {
  const file = manifest[entry]?.file;
  if (!file) throw new Error(`${entry} is missing from the embed manifest: run the chunk build first`);
  return JSON.stringify(file);
};

export default defineConfig({
  define: {
    __DS_LAUNCHER_CHUNK__: chunk('src/launcher.ts'),
  },
  build: {
    outDir: 'dist/embed/v1',
    emptyOutDir: false,
    target: 'es2020',
    lib: {
      entry: here('src/loader.ts'),
      formats: ['iife'],
      name: 'dsChatLoader',
      fileName: () => 'loader.js',
    },
  },
});
