// Local preview server: serves the built widget and the Default design system, no backend.
//   /embed/v1/*  -> dist/embed/v1  (run `pnpm build` first)
//   /ds/*        -> the CDN layout: the Default system from the design-tokens package
//   /fonts/*     -> the design-tokens package's web fonts (Default's Brewflock Sans: /fonts/default/<sha256>.woff2)
//   /            -> dev/index.html (and /stage.html -> ../stage.html, the page that loads the stage CDN)
// With DASHBOARD_ORIGIN=http://localhost:3000, /ds/* and /api/embed/* come from that dashboard instead (its Studio data,
// for example in MongoDB), so the widget shows what the Studio saved.
//   /dev/systems -> the list behind the page's Tenants button: every published design system, grouped by tenant. With
//                   DASHBOARD_ORIGIN and DS_CATALOG_TOKEN (server side only, never sent to the browser) it is the dashboard's
//                   catalogue; otherwise the systems found in the local /ds/ folders. Start it with
//                   `node --env-file=../platform-studio/apps/dashboard/.env.development dev/serve.mjs` to pass the token.
import { createServer } from 'node:http';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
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

/** The systems in the local /ds/ folders (`<id>/current.json` and the version's manifest), for when there is no dashboard catalogue. */
function localSystems() {
  const found = new Map();
  for (const dir of roots['/ds/']) {
    if (!existsSync(dir)) continue;
    for (const id of readdirSync(dir)) {
      if (found.has(id)) continue;
      try {
        const { version } = JSON.parse(readFileSync(join(dir, id, 'current.json'), 'utf8'));
        const { label } = JSON.parse(readFileSync(join(dir, id, version, 'manifest.json'), 'utf8'));
        found.set(id, { id, label: label ?? id, default: true });
      } catch {
        // not a system folder
      }
    }
  }
  return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/** `{ source, note?, groups: [{ id, name, host?, systems: [{ id, label, default? }] }] }` for the Tenants button. */
async function systemsList() {
  const local = () => ({ source: 'local', groups: [{ id: 'built-in', name: 'Built-in systems', systems: localSystems() }] });
  if (!dashboard) return local();
  const token = process.env.DS_CATALOG_TOKEN;
  if (!token) return { ...local(), note: 'Only the built-in systems are listed. Start with DS_CATALOG_TOKEN set (see the top of dev/serve.mjs) to list the dashboard\'s tenants.' };
  try {
    const response = await fetch(`${dashboard}/api/design-systems`, { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const { systems } = await response.json();
    const groups = new Map();
    for (const system of systems) {
      const key = system.tenant?.id ?? `kind:${system.kind}`;
      if (!groups.has(key)) groups.set(key, { id: key, name: system.tenant?.name ?? (system.kind === 'preset' ? 'Presets' : system.kind === 'fixture' ? 'Fixtures' : 'Other systems'), ...(system.tenant ? { host: system.tenant.host } : {}), systems: [] });
      groups.get(key).systems.push({ id: system.id, label: system.label, default: system.default === true });
    }
    for (const group of groups.values()) group.systems.sort((a, b) => Number(b.default === true) - Number(a.default === true) || a.id.localeCompare(b.id));
    return { source: 'dashboard', groups: [...groups.values()].sort((a, b) => Number(a.host === undefined) - Number(b.host === undefined) || a.name.localeCompare(b.name)) };
  } catch (error) {
    return { ...local(), note: `The dashboard's catalogue could not be read (${error.message}). Check DS_CATALOG_TOKEN. Showing the built-in systems.` };
  }
}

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
  if (pathname === '/dev/systems') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(await systemsList()));
    return console.log(200, pathname);
  }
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
