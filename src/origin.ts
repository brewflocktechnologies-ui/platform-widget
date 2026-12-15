/**
 * Origin rules shared by the browser embed and the server (`@ds/embed-auth`):
 * an embed origin is exact (scheme, host and port, as `URL#origin` serialises
 * it), and https, except on a local development host. Dependency-free.
 *
 * The browser side allows local hosts by default (development pages). The
 * server passes `allowLocalhost` explicitly, off unless a dev flag says so.
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// DNS labels (also matches IPv4), or a bracketed IPv6 literal. The URL parser
// alone accepts hosts like `*.example.com`, a wildcard in a CSP source list.
const DNS_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(String.raw`^(?:(?:${DNS_LABEL}\.)*${DNS_LABEL}|\[[0-9a-f:.]+\])$`);

export interface OriginOptions {
  /** Accept `http:` on localhost, 127.0.0.1 and [::1]. Default true. */
  allowLocalhost?: boolean;
}

/** `https:`, or (when allowed) `http:` on a local development host. */
export function isSecureOrLocal(url: URL, { allowLocalhost = true }: OriginOptions = {}): boolean {
  if (url.protocol === 'https:') return !(LOCAL_HOSTS.has(url.hostname) && !allowLocalhost);
  return allowLocalhost && url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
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
