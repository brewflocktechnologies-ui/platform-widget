/**
 * Embed build, step 1: hashed, immutable ESM chunks in dist/embed/v1/assets
 * (launcher and panel page) plus panel.html. Lit is
 * bundled here, shared between launcher and panel through a common chunk.
 * Step 2 (vite.loader.config.ts) builds the classic loader from the manifest.
 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // Chunks are loaded cross-origin from the loader's URL: keep every reference relative.
  base: './',
  // esbuild's `esnext` assumes native TC39 decorators; lower them (and `accessor`).
  esbuild: { target: 'es2022' },
  build: {
    outDir: 'dist/embed/v1',
    emptyOutDir: true,
    target: 'es2022',
    manifest: true,
    modulePreload: { polyfill: false },
    rollupOptions: {
      input: {
        panel: here('panel.html'),
        launcher: here('src/launcher.ts'),
      },
      // The loader calls the launcher's `mountChatWidget` export.
      preserveEntrySignatures: 'exports-only',
      output: {
        entryFileNames: 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/chunk-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
