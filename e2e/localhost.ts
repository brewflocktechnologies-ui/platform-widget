/** What the specs need from Node to talk to the local stack. */
import dns from 'node:dns';

// Node on Windows does not resolve *.localhost names; the gateway listens on 127.0.0.1 (the browser resolves them itself)
const lookup = dns.lookup;
// @ts-expect-error the overloads of dns.lookup are wider than this wrapper needs
dns.lookup = (host: string, options: unknown, callback: unknown) => lookup(host.endsWith('.localhost') ? '127.0.0.1' : host, options as never, callback as never);

/** Whether `url` is served. A 2xx by default: the gateway answers 404 for a service that is not running. */
export const reachable = async (url: string, served: (response: Response) => boolean = (response) => response.ok) => {
  try {
    return served(await fetch(url, { signal: AbortSignal.timeout(2000) }));
  } catch {
    return false;
  }
};
