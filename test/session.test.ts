import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_REFRESH_ATTEMPTS, PanelSession, REFRESH_BACKOFF_MS, REFRESH_BEFORE_EXPIRY_MS, type AuthState } from '../src/panel/session';

const ENDPOINT = new URL('https://cdn.example/api/embed/session');
const ORIGIN = 'https://shop.example';
const T0 = 1_800_000_000_000;
const LIFETIME_S = 15 * 60;

/**
 * A session endpoint by the server's clock: it accepts each token named in
 * `valid` (token → seconds left at T0) once, answers 401 otherwise, and
 * reports `expiresIn` from its own clock (`serverNow`), never the client's.
 */
function server(valid: Record<string, number>, serverNow = () => T0 + (Date.now() - clientStart)) {
  const used = new Set<string>();
  return vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => {
    const token = new Headers(init?.headers).get('authorization')?.replace(/^Bearer /, '') ?? '';
    const expiresAt = T0 + (valid[token] ?? -1) * 1000;
    if (!(token in valid) || used.has(token) || expiresAt <= serverNow()) return new Response('{"error":"invalid_token"}', { status: 401 });
    used.add(token);
    return Response.json({ sessionId: `sid-${token}`, tenant: 'acme', sub: 'user-1', name: 'Ada', expiresIn: Math.floor((expiresAt - serverNow()) / 1000) });
  });
}
let clientStart = T0;

function setup(fetch: ReturnType<typeof server>) {
  const requests: boolean[] = [];
  const states: AuthState['status'][] = [];
  const session = new PanelSession({
    endpoint: ENDPOINT,
    origin: ORIGIN,
    system: 'acme',
    requestToken: (refresh) => requests.push(refresh),
    onChange: (state) => states.push(state.status),
    fetch: fetch as unknown as typeof globalThis.fetch,
  });
  return { session, requests, states };
}

/** Sets the browser's clock; the server's clock stays at T0 (+ elapsed). */
function clientClock(offsetMs: number) {
  clientStart = T0 + offsetMs;
  vi.setSystemTime(clientStart);
}

beforeEach(() => {
  vi.useFakeTimers();
  clientClock(0);
});
afterEach(() => vi.useRealTimers());

describe('PanelSession', () => {
  it('asks for a token, then exchanges it with the bound origin and system, the token only in the Authorization header', async () => {
    const fetch = server({ good: LIFETIME_S });
    const { session, requests } = setup(fetch);
    session.start();
    expect(requests).toEqual([false]);
    expect(session.state).toEqual({ status: 'connecting' });

    await session.accept('good');
    expect(session.state).toEqual({ status: 'authenticated', session: { sessionId: 'sid-good', tenant: 'acme', sub: 'user-1', name: 'Ada', expiresIn: LIFETIME_S } });
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toBe(ENDPOINT.href);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error' });
    expect(JSON.parse(init!.body as string)).toEqual({ origin: ORIGIN, system: 'acme' });
    expect(String(url)).not.toContain('good');
  });

  for (const offset of [+20, -20]) {
    it(`schedules from the server's expiresIn: a client clock ${offset > 0 ? 'ahead' : 'behind'} by 20 min causes no refresh storm`, async () => {
      clientClock(offset * 60_000);
      const { session, requests } = setup(server({ first: LIFETIME_S, second: 2 * LIFETIME_S }));
      await session.accept('first');
      expect(session.state.status).toBe('authenticated');
      await vi.advanceTimersByTimeAsync(LIFETIME_S * 1000 - REFRESH_BEFORE_EXPIRY_MS - 1);
      expect(requests).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(requests).toEqual([true]);
      await session.accept('second');
      await vi.advanceTimersByTimeAsync(REFRESH_BEFORE_EXPIRY_MS); // the first session's expiry passes harmlessly
      expect(session.state.status).toBe('authenticated');
      expect(requests).toEqual([true]);
    });
  }

  it('a rejected token (expired, already used) triggers a refresh; a fresh token signs in', async () => {
    const { session, requests, states } = setup(server({ fresh: LIFETIME_S }));
    await session.accept('expired');
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([true]);
    expect(session.state.status).toBe('connecting');
    await session.accept('fresh');
    expect(states).toEqual(['authenticated']);
  });

  it('a reused token (e.g. a host cache after a panel reload) is refused, and the refresh recovers', async () => {
    const fetch = server({ cached: LIFETIME_S, fresh: LIFETIME_S });
    await setup(fetch).session.accept('cached'); // the first panel used it
    const { session, requests } = setup(fetch); // reloaded panel; the host returns its cache
    await session.accept('cached');
    await vi.advanceTimersByTimeAsync(0);
    expect(requests).toEqual([true]);
    await session.accept('fresh');
    expect(session.state.status).toBe('authenticated');
  });

  it(`retries with backoff, ${MAX_REFRESH_ATTEMPTS} times, then signs out`, async () => {
    const { session, requests } = setup(server({}));
    // Delays before each refresh: immediately, then 1 s, 2 s, … (doubling).
    const delays = Array.from({ length: MAX_REFRESH_ATTEMPTS }, (_, i) => (i === 0 ? 0 : REFRESH_BACKOFF_MS * 2 ** (i - 1)));
    expect(delays.slice(0, 3)).toEqual([0, 1000, 2000]);
    await session.accept('bad-0');
    for (const [i, delay] of delays.entries()) {
      if (delay > 0) {
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(requests).toHaveLength(i);
      }
      await vi.advanceTimersByTimeAsync(delay > 0 ? 1 : 0);
      expect(requests).toHaveLength(i + 1);
      await session.accept(`bad-${i + 1}`);
    }
    expect(requests).toEqual(Array(MAX_REFRESH_ATTEMPTS).fill(true));
    expect(session.state).toEqual({ status: 'unauthenticated' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(requests).toHaveLength(MAX_REFRESH_ATTEMPTS); // no more asking
  });

  it('treats a network failure or a malformed answer like a rejection', async () => {
    const failing = vi.fn(async () => {
      throw new TypeError('network down');
    });
    const one = setup(failing as unknown as ReturnType<typeof server>);
    await one.session.accept('any');
    await vi.advanceTimersByTimeAsync(0);
    expect(one.requests).toEqual([true]);

    const malformed = vi.fn(async () => Response.json({ tenant: 'acme', expiresIn: 900 }));
    const other = setup(malformed as unknown as ReturnType<typeof server>);
    await other.session.accept('any');
    await vi.advanceTimersByTimeAsync(0);
    expect(other.requests).toEqual([true]);
  });

  it('signs out when the host has no token and there is no valid session', () => {
    const { session } = setup(server({}));
    session.unavailable();
    expect(session.state).toEqual({ status: 'unauthenticated' });
  });

  it('keeps a still-valid session when the host has no new token, until it expires', async () => {
    const { session, states, requests } = setup(server({ only: LIFETIME_S }));
    await session.accept('only');
    await vi.advanceTimersByTimeAsync(LIFETIME_S * 1000 - REFRESH_BEFORE_EXPIRY_MS);
    expect(requests).toEqual([true]);
    session.unavailable();
    expect(session.state.status).toBe('authenticated');
    await vi.advanceTimersByTimeAsync(REFRESH_BEFORE_EXPIRY_MS);
    expect(states).toEqual(['authenticated', 'unauthenticated']);
  });

  it('a token that is about to expire is used but is not fresh: no reset of the attempts, no tight loop', async () => {
    const { session, requests } = setup(server({ stale1: 30, stale2: 30, stale3: 30, stale4: 30 }));
    for (let i = 1; i <= MAX_REFRESH_ATTEMPTS + 1; i++) {
      await session.accept(`stale${i}`);
      expect(session.state.status).toBe('authenticated');
      await vi.advanceTimersByTimeAsync(REFRESH_BACKOFF_MS * 2 ** i);
    }
    expect(requests).toHaveLength(MAX_REFRESH_ATTEMPTS);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(session.state.status).toBe('unauthenticated');
  });

  it('at expiry without a fresh token, the session ends and asks again', async () => {
    const { session, requests, states } = setup(server({ only: 10 * 60 }));
    await session.accept('only');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await vi.advanceTimersByTimeAsync(1); // the refresh scheduled at expiry
    // The proactive refresh, then the attempt at expiry.
    expect(requests).toEqual([true, true]);
    expect(session.state.status).toBe('connecting');
    expect(states).toEqual(['authenticated', 'connecting']);
  });

  it('a slow exchange for an older token cannot overwrite a newer token', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const fetch = server({ old: LIFETIME_S, newer: 5 * 60 });
    const slow = vi.fn(async (url: URL | RequestInfo, init?: RequestInit) => {
      if (new Headers(init?.headers).get('authorization') === 'Bearer old') await gate;
      return fetch(url, init);
    });
    const { session } = setup(slow as unknown as ReturnType<typeof server>);
    const pending = session.accept('old');
    await session.accept('newer');
    release();
    await pending;
    expect(session.state).toMatchObject({ status: 'authenticated', session: { sessionId: 'sid-newer' } });
  });
});
