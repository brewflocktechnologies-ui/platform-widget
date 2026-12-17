/**
 * The widget's CDN Worker: the whole origin in one deployment, no bucket.
 *
 *   /embed/v1/loader.js, panel.html, assets/*   the build, bundled with the Worker (`[assets]` in wrangler.toml)
 *   /ds/*, /fonts/*                             the design systems and fonts, read from the dashboard and cached here
 *   /api/embed/config?system=<id>               the Studio's saved widget settings (the loader reads them from its own origin)
 *
 * `panel.html` gets the one header a static file cannot have: a `frame-ancestors` that depends on the tenant, asked
 * from the dashboard (`/api/embed/frame-ancestors?system=`). Any failure there is `'none'`: the panel is then framed
 * by nobody (fail closed), never by everybody.
 *
 * Runs on Cloudflare Workers: no Node APIs. Only canonical paths (`CANONICAL_PATH`) and an explicit list of build files
 * are served, so no other spelling (`%70anel.html`) reaches the panel without its CSP, and nothing else in the assets
 * (the Vite manifest) is exposed.
 */
import { panelCsp } from '../csp';
import { isValidOrigin } from '../origin';

/** The parts of Cloudflare's runtime this file uses (no `@cloudflare/workers-types` dependency). */
export interface WorkerEnv {
  /** The bundled build (`[assets]` with `binding = "ASSETS"`). */
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** The dashboard's origin, e.g. `https://studio.example`: serves `/ds`, `/fonts` and the frame-ancestors lookup. */
  DASHBOARD_ORIGIN: string;
  /** Realtime WebSocket origins the panel may connect to, comma separated (`wss://realtime.example`). Optional. */
  REALTIME_ORIGINS?: string;
}

const CANONICAL_PATH = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;
const SYSTEM_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const PANEL_PATH = '/embed/v1/panel.html';
const BUILD_FILE = /^\/embed\/v1\/(?:loader\.js|panel\.html|assets\/[A-Za-z0-9_-]+\.(?:js|css))$/;
const THEME_FILE = /^\/(?:ds|fonts)\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;
const IMMUTABLE = 'public, max-age=31536000, immutable';
const POINTER = 'public, max-age=60, stale-while-revalidate=300';
const NONE = "'none'";
const LOOKUP_TIMEOUT_MS = 3000;

const TYPES: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  woff2: 'font/woff2',
};

const isPointer = (path: string) => /^\/ds\/[^/]+\/current\.json$/.test(path);

function cacheControl(path: string): string {
  if (path === PANEL_PATH) return 'private, no-store';
  if (path === '/embed/v1/loader.js') return 'public, max-age=300';
  if (isPointer(path)) return POINTER;
  return IMMUTABLE; // /embed/v1/assets/* (hashed), /ds/<id>/<version>/*, /fonts/*
}

const baseHeaders = (path: string, upstreamType?: string | null): Headers =>
  new Headers({
    'Access-Control-Allow-Origin': '*',
    'Content-Type': TYPES[path.slice(path.lastIndexOf('.') + 1)] ?? upstreamType ?? 'application/octet-stream',
    'Cache-Control': cacheControl(path),
    'X-Content-Type-Options': 'nosniff',
  });

/** True for a `frame-ancestors` value that is `'none'` or only exact origins: nothing else may reach the header. */
function isSafeAncestors(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value === NONE) return true;
  return value.split(' ').every((origin) => isValidOrigin(origin));
}

const dashboard = (env: WorkerEnv, pathAndQuery: string) => `${env.DASHBOARD_ORIGIN.replace(/\/$/, '')}${pathAndQuery}`;

/** The sites allowed to frame the panel of `system`; `'none'` for an invalid id, an unknown system or any failure. */
export async function lookupFrameAncestors(env: WorkerEnv, system: string | null, fetcher: typeof fetch = fetch): Promise<string> {
  if (system === null || !SYSTEM_ID.test(system)) return NONE;
  try {
    const response = await fetcher(dashboard(env, `/api/embed/frame-ancestors?system=${encodeURIComponent(system)}`), {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      headers: { accept: 'application/json' },
      // As long as the dashboard's own cache (30 s): every panel load otherwise waits for the dashboard and its database.
      cf: { cacheTtlByStatus: { '200-299': 30, '300-599': 0 } },
    } as RequestInit);
    if (!response.ok) return NONE;
    const { frameAncestors } = (await response.json()) as { frameAncestors?: unknown };
    return isSafeAncestors(frameAncestors) ? frameAncestors : NONE;
  } catch {
    return NONE;
  }
}

const realtimeOrigins = (env: WorkerEnv): string[] => (env.REALTIME_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const CORS = { 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' };
const json = (body: unknown, status: number, cacheControl: string) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl } });

/**
 * `GET /api/embed/config?system=<id>`: the loader asks its own origin for the settings the Studio saved. Read from the
 * dashboard. 200 and 404 (unknown system: the loader keeps the snippet's attributes) are passed on, with CORS and a
 * 60 s cache; anything else is a 502 that is never cached.
 */
async function widgetConfig(request: Request, env: WorkerEnv, system: string | null): Promise<Response> {
  if (system === null || !SYSTEM_ID.test(system)) return json({ error: 'unknown system' }, 404, 'no-store');
  let upstream: Response;
  try {
    upstream = await fetch(dashboard(env, `/api/embed/config?system=${encodeURIComponent(system)}`), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      cf: { cacheTtlByStatus: { '200-299': 60, '300-599': 0 } },
    } as RequestInit);
  } catch {
    return json({ error: 'unavailable' }, 502, 'no-store');
  }
  if (upstream.status === 404) return json({ error: 'unknown system' }, 404, 'no-store');
  if (!upstream.ok) return json({ error: 'unavailable' }, 502, 'no-store');
  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=60, stale-while-revalidate=600' },
  });
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

/** A design-system or font file: read from the dashboard (cached by Cloudflare), re-served with our headers. */
async function theme(request: Request, env: WorkerEnv, path: string): Promise<Response> {
  let upstream: Response;
  try {
    upstream = await fetch(dashboard(env, path), {
      headers: { accept: request.headers.get('accept') ?? '*/*' },
      // Cache only good answers: files by version are immutable, the pointer moves on publish. A 404 or an error is never kept.
      cf: { cacheTtlByStatus: { '200-299': isPointer(path) ? 60 : 31536000, '300-599': 0 } },
    } as RequestInit);
  } catch {
    return new Response('Bad gateway', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  if (upstream.status === 404) return notFound();
  if (!upstream.ok) return new Response('Bad gateway', { status: 502, headers: { 'Cache-Control': 'no-store' } });
  return new Response(request.method === 'HEAD' ? null : upstream.body, { headers: baseHeaders(path, upstream.headers.get('content-type')) });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD', 'Cache-Control': 'no-store' } });
    }
    const url = new URL(request.url);
    const path = url.pathname;
    if (!CANONICAL_PATH.test(path)) return notFound();

    if (path === '/api/embed/config') return widgetConfig(request, env, url.searchParams.get('system'));
    if (THEME_FILE.test(path)) return theme(request, env, path);
    if (!BUILD_FILE.test(path)) return notFound();

    const asset = await env.ASSETS.fetch(new Request(`${url.origin}${path}`, { method: 'GET' }));
    if (asset.status !== 200) return notFound();
    const headers = baseHeaders(path);
    if (path === PANEL_PATH) {
      const ancestors = await lookupFrameAncestors(env, url.searchParams.get('system'));
      headers.set('Content-Security-Policy', panelCsp(ancestors, realtimeOrigins(env)));
    }
    return new Response(request.method === 'HEAD' ? null : asset.body, { headers });
  },
};
