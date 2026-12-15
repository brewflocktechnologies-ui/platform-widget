/**
 * Origin rules shared by the browser embed and the server (`@ds/embed-auth`):
 * an embed origin is exact (scheme, host and port, as `URL#origin` serialises
 * it), and https, except on a local development host. Dependency-free.
 *
 * The browser side allows local hosts by default (development pages). The
 * server passes `allowLocalhost` explicitly, off unless a dev flag says so.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** `localhost`, 127.0.0.1, [::1] and any `*.localhost` (which browsers resolve to loopback), for the platform's local gateway. */
const isLocalName = (hostname: string) => LOCAL_HOSTS.has(hostname) || hostname.endsWith('.localhost');

// DNS labels (also matches IPv4), or a bracketed IPv6 literal. The URL parser
// alone accepts hosts like `*.example.com`, a wildcard in a CSP source list.
const DNS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(String.raw`^(?:(?:${DNS_LABEL}\.)*${DNS_LABEL}|\[[0-9a-f:.]+\])$`);

export interface OriginOptions {
  /** Accept `http:` on localhost, 127.0.0.1, [::1] and `*.localhost`. Default true. */
  allowLocalhost?: boolean;
}

/** `https:`, or (when allowed) `http:` on a local development host. */
export function isSecureOrLocal(url: URL, { allowLocalhost = true }: OriginOptions = {}): boolean {
  if (url.protocol === 'https:') return !(isLocalName(url.hostname) && !allowLocalhost);
  return allowLocalhost && url.protocol === 'http:' && isLocalName(url.hostname);
}

/** An https origin (http only for localhost), exactly as `URL#origin` serialises it: no path, no trailing slash, no wildcard. */
export function isValidOrigin(origin: unknown, options: OriginOptions = {}): origin is string {
  if (typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin && HOSTNAME.test(parsed.hostname) && isSecureOrLocal(parsed, options);
  } catch {
    return false;
  }
}

export function assertValidOrigin(origin: string): void {
  if (!isValidOrigin(origin)) throw new Error(`[ds-chat] invalid origin "${origin}" (https only, except localhost)`);
}


function isSecureOrLocalName(url: URL): boolean {
  if (url.protocol === 'https:' || url.protocol === 'wss:') return true;
  return (url.protocol === 'http:' || url.protocol === 'ws:') && isLocalName(url.hostname);
}

/**
 * An origin the widget may connect to (`connect-src`, `data-api`): http(s) or ws(s), exactly as `URL#origin` serialises
 * it (no path, no wildcard). Secure schemes always; `http:` and `ws:` only on a local development host.
 */
export function isValidConnectOrigin(origin: unknown): origin is string {
  if (typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    return parsed.origin === origin && HOSTNAME.test(parsed.hostname) && isSecureOrLocalName(parsed);
  } catch {
    return false;
  }
}

/** The platform API's origin (`data-api`): an http(s) origin, `http:` only on a local development host. */
export const isApiOrigin = (origin: unknown): origin is string => isValidConnectOrigin(origin) && origin.startsWith('http');

/** The realtime (Centrifugo) WebSocket address: `wss:`, or `ws:` on a local development host; a path is allowed, credentials are not. */
export function isRealtimeEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'ws:' || url.protocol === 'wss:') && !url.username && !url.password && !url.hash && HOSTNAME.test(url.hostname) && isSecureOrLocalName(url)
    );
  } catch {
    return false;
  }
}
