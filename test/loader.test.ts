/**
 * The classic loader script (`src/loader.ts`): it runs on import, reading
 * `document.currentScript`. Each test re-imports it (`vi.resetModules`) with
 * its own script element, CDN responses and boot flag. The launcher chunk it
 * imports by URL is `src/launcher.ts` as a file URL, so the mock below
 * replaces it and records what the loader mounts.
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { WidgetOptions } from '../src/launcher';

const mountChatWidget = vi.hoisted(() => vi.fn((options: WidgetOptions) => options));
vi.mock('../src/launcher', () => ({ mountChatWidget }));

const LAUNCHER_CHUNK = pathToFileURL(resolve(__dirname, '../src/launcher.ts')).href;
const BOOTED = Symbol.for('ds-chat.v1.loader');
const TOKENS = { light: { 'color.brand.primary': 'blue' }, dark: { 'color.brand.primary': 'navy' } };

type Responses = Record<string, () => Response>;

let fetchMock: MockInstance<typeof fetch>;
let errors: MockInstance<typeof console.error>;

function loaderScript(dataset: Record<string, string>, src = 'https://cdn.example/embed/v1/loader.js'): HTMLScriptElement {
  const script = document.createElement('script');
  script.src = src;
  Object.assign(script.dataset, dataset);
  return script;
}

/** Serves `responses` by URL; anything else is a 404. */
function serve(responses: Responses): void {
  fetchMock.mockImplementation(async (input) => {
    const url = input instanceof URL ? input.href : String(input);
    return responses[url]?.() ?? new Response('not found', { status: 404 });
  });
}

const published: Responses = {
  'https://cdn.example/ds/acme/current.json': () => Response.json({ version: '2026.11.3' }),
  'https://cdn.example/ds/acme/2026.11.3/tokens.json': () => Response.json(TOKENS),
};

/** Runs the loader for `script` (or no current script at all). */
async function runLoader(script: HTMLScriptElement | null): Promise<void> {
  vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script);
  await import('../src/loader');
}

async function expectStartFailure(message: RegExp): Promise<void> {
  await vi.waitFor(() => expect(errors).toHaveBeenCalled());
  expect(errors).toHaveBeenCalledWith('[ds-chat] the chat widget could not start.', expect.objectContaining({ message: expect.stringMatching(message) }));
  expect(mountChatWidget).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetModules();
  Reflect.deleteProperty(window, BOOTED);
  Reflect.deleteProperty(window, 'dsChat');
  vi.stubGlobal('__DS_LAUNCHER_CHUNK__', LAUNCHER_CHUNK);
  fetchMock = vi.spyOn(globalThis, 'fetch');
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  mountChatWidget.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('loader', () => {
  it('resolves the current version, fetches its tokens and mounts the widget with the data-* config', async () => {
    serve(published);
    await runLoader(loaderScript({ system: 'acme', mode: 'dark', dir: 'rtl' }));

    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    const options = mountChatWidget.mock.calls[0][0];
    expect(options).toMatchObject({ system: 'acme', mode: 'dark', dir: 'rtl', version: '2026.11.3', tokens: TOKENS, base: 'https://cdn.example/' });
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), { credentials: init?.credentials }])).toEqual([
      ['https://cdn.example/api/embed/config?system=acme', { credentials: 'omit' }],
      ['https://cdn.example/ds/acme/current.json', { credentials: 'omit' }],
      ['https://cdn.example/ds/acme/2026.11.3/tokens.json', { credentials: 'omit' }],
    ]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("asks the host page's window.dsChat.getToken for tokens at call time", async () => {
    serve(published);
    await runLoader(loaderScript({ system: 'acme' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalled());
    const { getToken } = mountChatWidget.mock.calls[0][0];

    expect(getToken?.({ refresh: false })).toBeUndefined(); // no dsChat yet: signed out
    const hostGetToken = vi.fn(() => 'header.payload.signature');
    window.dsChat = { getToken: hostGetToken };
    expect(getToken?.({ refresh: true })).toBe('header.payload.signature');
    expect(hostGetToken).toHaveBeenCalledWith({ refresh: true });
  });

  it('mounts once per page, even when the snippet is pasted twice', async () => {
    serve(published);
    await runLoader(loaderScript({ system: 'acme' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));

    vi.resetModules();
    await runLoader(loaderScript({ system: 'acme' }));
    await new Promise((done) => setTimeout(done, 20));
    expect(mountChatWidget).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3); // the first boot's three requests only (current.json, tokens.json, settings)
  });

  it('does nothing without a classic current script (e.g. loaded as a module)', async () => {
    serve(published);
    await runLoader(null);
    await new Promise((done) => setTimeout(done, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(Reflect.has(window, BOOTED)).toBe(false);
  });

  it('still mounts the widget when a setting is invalid: that setting is its default, with one warning naming it', async () => {
    const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
    serve(published);
    await runLoader(loaderScript({ system: 'acme', brand: 'Acme', launcherShape: 'hexagon' }));

    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    const options = mountChatWidget.mock.calls[0][0];
    expect(options.chat.brand).toBe('Acme');
    expect(options.launcher.shape).toBe('circle');
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings).toHaveBeenCalledWith(expect.stringMatching(/invalid data-launcher-shape "hexagon".*default/));
    expect(errors).not.toHaveBeenCalled();
  });

  it('refuses an invalid data-system before fetching anything', async () => {
    serve(published);
    await runLoader(loaderScript({ system: '../../etc' }));
    await expectStartFailure(/system/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to load from a non-https CDN', async () => {
    serve(published);
    await runLoader(loaderScript({ system: 'acme' }, 'http://cdn.example/embed/v1/loader.js'));
    await expectStartFailure(/https/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reports an HTTP error from current.json', async () => {
    serve({});
    await runLoader(loaderScript({ system: 'acme' }));
    await expectStartFailure(/^\[ds-chat\] \/ds\/acme\/current\.json: HTTP 404$/);
  });

  it.each([
    ['no version', () => Response.json({ current: '2026.11.3' }), /current\.json has no version/],
    ['not an object', () => Response.json(['2026.11.3']), /current\.json has no version/],
    ['an invalid version', () => Response.json({ version: '../../evil' }), /Invalid design-system version/],
  ])('refuses a current.json with %s', async (_case, pointer, message) => {
    serve({ 'https://cdn.example/ds/acme/current.json': pointer });
    await runLoader(loaderScript({ system: 'acme' }));
    await expectStartFailure(message);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain('https://cdn.example/ds/acme/2026.11.3/tokens.json'); // no tokens.json request
  });

  it('refuses a tokens.json without string maps for both modes', async () => {
    serve({ ...published, 'https://cdn.example/ds/acme/2026.11.3/tokens.json': () => Response.json({ light: { 'color.brand.primary': 'blue' } }) });
    await runLoader(loaderScript({ system: 'acme' }));
    await expectStartFailure(/tokens\.json is not a tokens\.json/);
  });

  it('reports a launcher chunk that cannot be imported', async () => {
    serve(published);
    vi.stubGlobal('__DS_LAUNCHER_CHUNK__', pathToFileURL(resolve(__dirname, 'missing-launcher-chunk.js')).href);
    await runLoader(loaderScript({ system: 'acme' }));
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith('[ds-chat] the chat widget could not start.', expect.anything()));
    expect(mountChatWidget).not.toHaveBeenCalled();
  });
});
