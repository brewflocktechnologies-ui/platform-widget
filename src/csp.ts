/**
 * The panel's Content-Security-Policy. Dependency-free (no Node APIs), so the CDN Worker and the Node servers share it.
 */
import { isValidConnectOrigin } from './origin';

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
