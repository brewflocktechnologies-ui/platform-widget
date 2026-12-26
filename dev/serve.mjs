// Local preview server: serves the built widget and the Default design system, no backend.
//   /embed/v1/*  -> dist/embed/v1  (run `pnpm build` first)
//   /ds/*        -> the CDN layout: the Default system from the design-tokens package
//   /fonts/*     -> the design-tokens package's web fonts (Default's Brewflock Sans: /fonts/default/<sha256>.woff2)
//   /            -> dev/index.html (and /stage.html -> ../stage.html, the page that loads the stage CDN)
// With DASHBOARD_ORIGIN=http://localhost:3000, /ds/* and /api/embed/* come from that dashboard instead (its Studio data,
// for example in MongoDB), so the widget shows what the Studio saved.
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.PORT ?? 5199);
const dashboard = process.env.DASHBOARD_ORIGIN?.replace(/\/$/, '');
const roots = {
  '/embed/v1/': join(root, 'dist/embed/v1'),
  '/ds/': join(root, 'node_modules/@brewflocktechnologies-ui/design-tokens/dist/ds'),
  '/fonts/': join(root, 'node_modules/@brewflocktechnologies-ui/design-tokens/dist/fonts'),
  '/': join(root, 'dev'),
};
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

function find(pathname) {
  if (pathname === '/stage.html') return join(root, 'stage.html'); // the stage test page lives at the repo root
  for (const [prefix, dirs] of Object.entries(roots)) {
    if (!pathname.startsWith(prefix)) continue;
    for (const dir of [dirs].flat()) {
      const file = normalize(join(dir, pathname.slice(prefix.length) || 'index.html'));
      if (file.startsWith(normalize(dir)) && existsSync(file) && statSync(file).isFile()) return file;
    }
    if (prefix !== '/') return undefined;
  }
}

createServer(async (req, res) => {
  const { pathname, search } = new URL(req.url, 'http://localhost');
  if (dashboard && /^\/(ds|api\/embed)\//.test(pathname)) {
    try {
      const upstream = await fetch(dashboard + pathname + search, { headers: { accept: req.headers.accept ?? '*/*' } });
      res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(Buffer.from(await upstream.arrayBuffer()));
      return console.log(upstream.status, pathname, '(dashboard)');
    } catch (error) {
      res.writeHead(502, { 'content-type': 'text/plain' }).end(`dashboard ${dashboard} unreachable: ${error.message}`);
      return console.log(502, pathname);
    }
  }
  const file = find(decodeURIComponent(pathname));
  if (!file) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    return console.log(404, pathname);
  }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(readFileSync(file));
}).listen(port, '127.0.0.1', () => console.log(`widget preview: http://localhost:${port}/${dashboard ? ` (design systems and settings from ${dashboard})` : ''}`));
