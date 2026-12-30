/** The CDN Worker: canonical paths only, production headers, and a panel CSP whose frame-ancestors fails closed. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker, { lookupFrameAncestors, type WorkerEnv } from '../src/worker';

const built: Record<string, string> = {
  '/embed/v1/panel.html': '<html>panel</html>',
  '/embed/v1/loader.js': 'loader',
  '/embed/v1/assets/panel-abc.js': 'js',
  '/embed/v1/.vite/manifest.json': '{}',
};
const env = (extra: Partial<WorkerEnv> = {}): WorkerEnv => ({
  ASSETS: { fetch: async (request) => { const body = built[new URL(request.url).pathname]; return body === undefined ? new Response('x', { status: 404 }) : new Response(body); } },
  DASHBOARD_ORIGIN: 'https://studio.example',
  ...extra,
});
const get = (path: string, e = env(), method = 'GET') => worker.fetch(new Request(`https://cdn.example${path}`, { method }), e);
const stubDashboard = (body: unknown, ok = true) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status: ok ? 200 : 500 })));
/** A dashboard that serves theme files, and answers the frame-ancestors lookup. */
const stubThemes = (status = 200) => vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(status === 200 ? `from ${new URL(url).pathname}` : 'x', { status, headers: { 'content-type': 'application/octet-stream' } })));
afterEach(() => vi.unstubAllGlobals());

describe('the build (bundled assets)', () => {
  it('serves the build files with the production cache policy', async () => {
    expect((await get('/embed/v1/loader.js')).headers.get('cache-control')).toBe('public, max-age=300');
    expect((await get('/embed/v1/assets/panel-abc.js')).headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    const loader = await get('/embed/v1/loader.js');
    expect(loader.headers.get('access-control-allow-origin')).toBe('*');
    expect(loader.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await loader.text()).toBe('loader');
  });

  it.each(['/embed/v1/%70anel.html', '/embed/v1/Panel.html', '//embed/v1/loader.js', '/embed/v1/missing.js', '/embed/v1/.vite/manifest.json', '/embed/v1/assets/x.map', '/other/x.js', '/'])('refuses %s', async (path) => {
    expect((await get(path)).status).toBe(404);
  });

  it('allows only GET and HEAD', async () => {
    expect((await get('/embed/v1/loader.js', env(), 'POST')).status).toBe(405);
    const head = await get('/embed/v1/loader.js', env(), 'HEAD');
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });
});

describe('design systems and fonts (from the dashboard)', () => {
  it('serves them with our headers, whatever the dashboard sent', async () => {
    stubThemes();
    const pointer = await get('/ds/google/current.json');
    expect(pointer.status).toBe(200);
    expect(await pointer.text()).toBe('from /ds/google/current.json');
    expect(pointer.headers.get('cache-control')).toContain('max-age=60');
    expect(pointer.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(pointer.headers.get('access-control-allow-origin')).toBe('*');
    const css = await get('/ds/google/1.1.0/tokens.css');
    expect(css.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect((await get('/fonts/brand/abc.woff2')).headers.get('content-type')).toBe('font/woff2');
    expect(fetch).toHaveBeenCalledWith('https://studio.example/ds/google/current.json', expect.anything());
  });

  it('sends nothing of the visitor to the dashboard but the accepted type', async () => {
    stubThemes();
    await worker.fetch(new Request('https://cdn.example/ds/google/current.json', { headers: { cookie: 'a=b', authorization: 'Bearer x' } }), env());
    const init = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1] as RequestInit;
    expect(Object.keys(init.headers as object)).toEqual(['accept']);
  });

  it('maps a missing file to 404 and any other dashboard failure to 502, never cached', async () => {
    stubThemes(404);
    expect((await get('/ds/nope/current.json')).status).toBe(404);
    stubThemes(500);
    const quietLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const bad = await get('/fonts/google/abc.woff2');
    quietLog.mockRestore();
    expect(bad.status).toBe(502);
    expect(bad.headers.get('cache-control')).toBe('no-store');
    // A font has no fallback: an unreachable dashboard is a 502 (a design gets the default design: see the outage tests below).
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await get('/fonts/google/abc.woff2')).status).toBe(502);
    log.mockRestore();
  });

  it('does not forward paths that are not canonical', async () => {
    stubThemes();
    expect((await get('/ds/google/%41.json')).status).toBe(404);
    expect((await get('/ds/')).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('panel.html', () => {
  it("is framed only by the dashboard's origins, private and no-store", async () => {
    stubDashboard({ frameAncestors: 'https://a.example https://b.example' });
    const response = await get('/embed/v1/panel.html?system=google');
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const csp = response.headers.get('content-security-policy')!;
    expect(csp).toContain('frame-ancestors https://a.example https://b.example');
    expect(csp).toContain("script-src 'self'");
    expect(fetch).toHaveBeenCalledWith('https://studio.example/api/embed/frame-ancestors?system=google', expect.anything());
  });

  it('adds the realtime origins to connect-src', async () => {
    stubDashboard({ frameAncestors: "'none'" });
    const csp = (await get('/embed/v1/panel.html?system=google', env({ REALTIME_ORIGINS: 'wss://rt.example, wss://rt2.example' }))).headers.get('content-security-policy')!;
    expect(csp).toContain("connect-src 'self' wss://rt.example wss://rt2.example");
  });

  it.each([
    ['dashboard error', () => stubDashboard({}, false)],
    ['dashboard unreachable', () => vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }))],
    ['a value that is not origins', () => stubDashboard({ frameAncestors: "https://a.example; script-src *" })],
    ['a wildcard', () => stubDashboard({ frameAncestors: '*' })],
    ['a non-string', () => stubDashboard({ frameAncestors: 5 })],
  ])('fails closed on %s', async (_name, arrange) => {
    arrange();
    expect((await get('/embed/v1/panel.html?system=google')).headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });

  it('does not call the dashboard for a missing or invalid system id', async () => {
    const spy = vi.fn();
    expect(await lookupFrameAncestors(env(), null, spy)).toBe("'none'");
    expect(await lookupFrameAncestors(env(), 'a/../b', spy)).toBe("'none'");
    expect(await lookupFrameAncestors(env(), 'X'.repeat(80), spy)).toBe("'none'");
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('the frame-ancestors lookup', () => {
  it('asks the dashboard with a 30 s cache for answers and none for failures', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ frameAncestors: 'https://a.example' })));
    expect(await lookupFrameAncestors({ ASSETS: { fetch: vi.fn() }, DASHBOARD_ORIGIN: 'https://studio.example' }, 'acme', fetcher as unknown as typeof fetch)).toBe('https://a.example');
    const init = (fetcher.mock.calls[0] as unknown as [string, { cf?: unknown }])[1];
    expect(init.cf).toEqual({ cacheTtlByStatus: { '200-299': 30, '300-599': 0 } });
  });
});

describe('/api/embed/config (the Studio\'s saved widget settings)', () => {
  const dashboardJson = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })));

  it('passes the dashboard answer on with CORS and a 60 s cache', async () => {
    dashboardJson({ attributes: { 'data-brand': 'Acme' } });
    const response = await get('/api/embed/config?system=google');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ attributes: { 'data-brand': 'Acme' } });
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
    expect(response.headers.get('cache-control')).toContain('max-age=60');
    expect(fetch).toHaveBeenCalledWith('https://studio.example/api/embed/config?system=google', expect.anything());
  });

  it('answers 404 with CORS for an unknown system, so the loader keeps the snippet attributes', async () => {
    dashboardJson({ error: 'unknown system' }, 404);
    const response = await get('/api/embed/config?system=nope');
    expect(response.status).toBe(404);
    expect(response.headers.get('access-control-allow-origin')).toBe('*');
  });

  it('answers 404 without asking the dashboard for a missing or invalid system id', async () => {
    dashboardJson({});
    expect((await get('/api/embed/config')).status).toBe(404);
    expect((await get('/api/embed/config?system=A/../b')).status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('answers 502, never cached, when the dashboard fails or is down', async () => {
    dashboardJson({}, 500);
    const failed = await get('/api/embed/config?system=google');
    expect(failed.status).toBe(502);
    expect(failed.headers.get('cache-control')).toBe('no-store');
    expect(failed.headers.get('access-control-allow-origin')).toBe('*');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('down'); }));
    expect((await get('/api/embed/config?system=google')).status).toBe(502);
  });

  it('serves no other /api path', async () => {
    dashboardJson({});
    expect((await get('/api/embed/session')).status).toBe(404);
    expect((await get('/api/embed/token')).status).toBe(404);
  });
});

describe('the dashboard or its database is down: the default design, a log and an alert', () => {
  const down = (status?: number) => vi.stubGlobal('fetch', vi.fn(async () => { if (status === undefined) throw new Error('connect ECONNREFUSED'); return new Response('boom', { status }); }));
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

  it.each([undefined, 500, 503])('serves the default design for a tenant when the dashboard answers %s', async (status) => {
    down(status);
    const log = quiet();
    const pointer = await get('/ds/nexora/current.json');
    expect(pointer.status).toBe(200);
    expect(pointer.headers.get('cache-control')).toBe('no-store');
    expect(pointer.headers.get('x-design-fallback')).toBe('default');
    const { version } = (await pointer.json()) as { version: string };
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
    const css = await get(`/ds/nexora/${version}/tokens.css`);
    const text = await css.text();
    expect(css.headers.get('cache-control')).toBe('no-store');
    expect(text).toContain('--ds-color-brand-background');
    expect(text).toContain('data-ds-system="nexora"');
    expect(text).not.toContain('data-ds-system="default"');
    const tokens = (await (await get(`/ds/nexora/${version}/tokens.json`)).json()) as Record<string, unknown>;
    expect(Object.keys(tokens)).toEqual(expect.arrayContaining(['light', 'dark']));
    expect(((await (await get(`/ds/nexora/${version}/manifest.json`)).json()) as { id: string }).id).toBe('nexora');
    expect(log).toHaveBeenCalled();
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({ level: 'error', event: 'dashboard_unavailable' });
    log.mockRestore();
  });

  it('gives up on a dashboard that does not answer within 3 seconds and serves the default design', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))));
    const log = quiet();
    vi.useFakeTimers();
    const pending = get('/ds/nexora/current.json');
    await vi.advanceTimersByTimeAsync(3100);
    const response = await pending;
    vi.useRealTimers();
    expect(response.status).toBe(200);
    expect(response.headers.get('x-design-fallback')).toBe('default');
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });

  it('the bundled default design is the installed tenant-themes one (run `pnpm build` after updating the package)', async () => {
    const { readFileSync } = await import('node:fs');
    const dir = 'node_modules/@brewflocktechnologies-ui/tenant-themes/dist/ds/default';
    const { version } = JSON.parse(readFileSync(`${dir}/current.json`, 'utf8')) as { version: string };
    const bundled = await import('../src/worker/fallback-design');
    expect(bundled.FALLBACK_VERSION).toBe(version);
    expect(bundled.FALLBACK_TOKENS_CSS).toBe(readFileSync(`${dir}/${version}/tokens.css`, 'utf8'));
    expect(bundled.FALLBACK_TOKENS_JSON).toBe(readFileSync(`${dir}/${version}/tokens.json`, 'utf8'));
    expect(bundled.FALLBACK_MANIFEST_JSON).toBe(readFileSync(`${dir}/${version}/manifest.json`, 'utf8'));
  });

  it('does not replace a 404 (an unknown system) or a font with the default design', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 404 })));
    expect((await get('/ds/nexora/current.json')).status).toBe(404);
    down(500);
    const log = quiet();
    expect((await get('/fonts/nexora/abc.woff2')).status).toBe(502);
    log.mockRestore();
  });

  it('tells the developers through the webhook, at most once a minute', async () => {
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://hooks.example/alert') { sent.push(String(init?.body)); return new Response('ok'); }
      return new Response('boom', { status: 500 });
    }));
    const log = quiet();
    const waited: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => void waited.push(p) };
    const e = env({ ALERT_WEBHOOK_URL: 'https://hooks.example/alert' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    await worker.fetch(new Request('https://cdn.example/ds/nexora/current.json'), e, ctx);
    await worker.fetch(new Request('https://cdn.example/ds/nexora/current.json'), e, ctx);
    await Promise.all(waited);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('database is down');
    vi.setSystemTime(new Date('2030-01-01T00:02:00Z'));
    await worker.fetch(new Request('https://cdn.example/ds/nexora/current.json'), e, ctx);
    await Promise.all(waited);
    expect(sent).toHaveLength(2);
    vi.useRealTimers();
    log.mockRestore();
  });

  it('logs a failed settings lookup and the panel still fails closed', async () => {
    down(500);
    const log = quiet();
    expect((await get('/api/embed/config?system=nexora')).status).toBe(502);
    expect(await lookupFrameAncestors(env(), 'nexora')).toBe("'none'");
    expect(log.mock.calls.length).toBeGreaterThanOrEqual(2);
    log.mockRestore();
  });
});
