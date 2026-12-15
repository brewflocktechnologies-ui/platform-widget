/**
 * `@ds/embed/server` (Node only): serving the embed build from "our origin" with
 * the production policy, shared by every server that hosts it (the dashboard,
 * the fixture's CDN server).
 *
 *   embed/v1/loader.js       short TTL (stable URL)
 *   embed/v1/assets/*        immutable (content-hashed)
 *   embed/v1/panel.html      private, no-store, and `panelCsp(frameAncestors)`: its
 *                            frame-ancestors depends on the system in its query
 *
 * Paths are served only in their one canonical spelling: plain characters, no
 * percent-encoding, no dot or empty segments, and the exact case of the file on
 * disk. The panel's headers are chosen by the resolved file, so no other spelling
 * (`%70anel.html`, `Panel.html` on a case-insensitive disk) can serve the panel
 * without them.
 */
import { realpathSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { isValidConnectOrigin } from './origin';

export const STATIC_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.woff2': 'font/woff2',
};

export const IMMUTABLE = 'public, max-age=31536000, immutable';
export const SHORT_TTL = 'public, max-age=300';

/** Plain URL paths only: letters, digits, `.`, `_`, `-` and single slashes. Anything percent-encoded is refused. */
export const CANONICAL_PATH = /^(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;

/**
 * The panel's policy: same-origin scripts, styles, fonts and connections only; images from our origin,
 * `data:` (the visitor's cropped pictures) and https (the tenant's welcome logo and team photos,
 * `data-welcome-logo`, `data-welcome-team-photos`); framed only by `frameAncestors`.
 * `connectSources` adds origins the panel may connect to besides its own, e.g. the realtime WebSocket
 * (`wss://realtime.example`); each must be an http(s) or ws(s) origin (plain http and ws on a local host only).
 */
export function panelCsp(frameAncestors: string, connectSources: string[] = []): string {
  for (const source of connectSources) {
    if (!isValidConnectOrigin(source)) throw new Error(`[ds-chat] invalid connect source "${source}" (an https, wss, http or ws origin; http and ws only on a local host)`);
  }
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: https:",
    "font-src 'self'",
    ["connect-src 'self'", ...connectSources].join(' '),
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}

export interface StaticRoot {
  /** URL prefix, with leading and trailing slash (`/embed/`). */
  prefix: string;
  /** Directory it maps to. */
  dir: string;
}

const realDir = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    return path; // not built yet: nothing under it resolves
  }
};

/**
 * A resolver from canonical URL paths to files under `roots` (tried in order),
 * exactly as they are on disk; undefined for any other spelling or a missing file.
 */
export function createCanonicalResolver(roots: readonly StaticRoot[]): (path: string) => string | undefined {
  const resolved = roots.map((r) => ({ prefix: r.prefix, dir: realDir(r.dir) }));
  return (path) => {
    if (!CANONICAL_PATH.test(path)) return undefined;
    for (const { prefix, dir } of resolved.filter((r) => path.startsWith(r.prefix))) {
      const file = join(dir, ...path.slice(prefix.length).split('/'));
      try {
        // On a case-insensitive disk `Panel.html` exists too; only the exact spelling is served.
        if (statSync(file).isFile() && realpathSync.native(file) === file) return file;
      } catch {
        // not under this root; try the next
      }
    }
    return undefined;
  };
}

/**
 * The panel's URL path. Resolution is canonical (one spelling per file), so a file
 * is the panel exactly when it was resolved from this path.
 */
export const PANEL_PATH = '/embed/v1/panel.html';

/** Response headers for a resolved file of the embed build, by its canonical URL path. The panel additionally needs `panelCsp(...)`. */
export function embedFileHeaders(path: string, file: string): Record<string, string> {
  let cacheControl = SHORT_TTL;
  if (path === PANEL_PATH) cacheControl = 'private, no-store';
  else if (path.startsWith('/embed/v1/assets/')) cacheControl = IMMUTABLE;
  return {
    'Access-Control-Allow-Origin': '*',
    'Content-Type': STATIC_CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  };
}
