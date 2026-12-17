// Local preview server: serves the built widget and the Default design system, no backend.
//   /embed/v1/*  -> dist/embed/v1  (run `pnpm build` first)
//   /ds/*        -> design-tokens package dist/ds (the CDN layout; tenant systems come from platform-tenanthemes dist/ds when built)
//   /            -> dev/index.html
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT ?? 5199);
const roots = {
  '/embed/v1/': join(root, 'dist/embed/v1'),
  '/ds/': [join(root, '../platform-tenanthemes/dist/ds'), join(root, 'node_modules/@brewflocktechnologies-ui/design-tokens/dist/ds')],
  '/': join(root, 'dev'),
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

function find(pathname) {
  for (const [prefix, dirs] of Object.entries(roots)) {
    if (!pathname.startsWith(prefix)) continue;
    for (const dir of [dirs].flat()) {
      const file = normalize(join(dir, pathname.slice(prefix.length) || 'index.html'));
      if (file.startsWith(normalize(dir)) && existsSync(file) && statSync(file).isFile()) return file;
    }
    if (prefix !== '/') return undefined;
  }
}

createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  const file = find(decodeURIComponent(pathname));
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return console.log(404, pathname);
  }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`widget preview: http://localhost:${port}/`));
