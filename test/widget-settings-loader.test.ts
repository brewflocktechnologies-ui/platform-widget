/**
 * The loader's settings fetch (`api/embed/config`): fetched settings win over the snippet's attributes, and every
 * failure keeps the snippet's attributes and the chat running. Runs the loader as `loader.test.ts` does.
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
const CONFIG = 'https://cdn.example/api/embed/config?system=acme';

let fetchMock: MockInstance<typeof fetch>;
let errors: MockInstance<typeof console.error>;
let warnings: MockInstance<typeof console.warn>;

function loaderScript(dataset: Record<string, string>): HTMLScriptElement {
  const script = document.createElement('script');
  script.src = 'https://cdn.example/embed/v1/loader.js';
  Object.assign(script.dataset, dataset);
  return script;
}

/** The design-system files every test needs, plus `extra` (the settings endpoint's answer). */
function serve(extra: Record<string, () => Response>): void {
  const responses: Record<string, () => Response> = {
    'https://cdn.example/ds/acme/current.json': () => Response.json({ version: '2026.11.3' }),
    'https://cdn.example/ds/acme/2026.11.3/tokens.json': () => Response.json(TOKENS),
    ...extra,
  };
  fetchMock.mockImplementation(async (input) => {
    const url = input instanceof URL ? input.href : String(input);
    return responses[url]?.() ?? new Response('not found', { status: 404 });
  });
}

async function runLoader(script: HTMLScriptElement): Promise<void> {
  vi.spyOn(document, 'currentScript', 'get').mockReturnValue(script);
  await import('../src/loader');
}

beforeEach(() => {
  vi.resetModules();
  Reflect.deleteProperty(window, BOOTED);
  vi.stubGlobal('__DS_LAUNCHER_CHUNK__', LAUNCHER_CHUNK);
  fetchMock = vi.spyOn(globalThis, 'fetch');
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  warnings = vi.spyOn(console, 'warn').mockImplementation(() => {});
  mountChatWidget.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('loader: widget settings', () => {
  it('requests the settings for the snippet’s system, without credentials', async () => {
    serve({ [CONFIG]: () => Response.json({ attributes: {} }) });
    await runLoader(loaderScript({ system: 'acme' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.credentials])).toContainEqual([CONFIG, 'omit']);
  });

  it('applies the fetched settings over the snippet’s attributes, and keeps the snippet’s system and mode', async () => {
    serve({ [CONFIG]: () => Response.json({ attributes: { 'data-brand': 'Saved', 'data-launcher-size': 'lg' } }) });
    await runLoader(loaderScript({ system: 'acme', mode: 'dark', brand: 'Snippet', launcherShape: 'square' }));

    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    const options = mountChatWidget.mock.calls[0][0];
    expect(options).toMatchObject({ system: 'acme', mode: 'dark' });
    expect(options.chat.brand).toBe('Saved');
    expect(options.launcher.size).toBe('lg');
    // The snippet's launcher shape is not in the fetched settings, so it is the default.
    expect(options.launcher.shape).toBe('circle');
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled();
  });

  it('keeps the snippet’s attributes when the system has no settings endpoint entry (404)', async () => {
    serve({ [CONFIG]: () => new Response('unknown system', { status: 404 }) });
    await runLoader(loaderScript({ system: 'acme', brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
    expect(warnings).not.toHaveBeenCalled();
  });

  it('keeps the snippet’s attributes and warns once when the endpoint fails', async () => {
    serve({ [CONFIG]: () => new Response('boom', { status: 500 }) });
    await runLoader(loaderScript({ system: 'acme', brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
    expect(warnings).toHaveBeenCalledTimes(1);
    expect(warnings).toHaveBeenCalledWith(expect.stringMatching(/settings could not be loaded/), expect.anything());
    expect(errors).not.toHaveBeenCalled();
  });

  it('keeps the snippet’s attributes, without a warning, when the Studio never saved the settings (null)', async () => {
    serve({ [CONFIG]: () => Response.json({ attributes: null }) });
    await runLoader(loaderScript({ system: 'acme', brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
    expect(warnings).not.toHaveBeenCalled();
  });

  it('keeps the snippet’s attributes when the response is not settings', async () => {
    serve({ [CONFIG]: () => Response.json({ brand: 'Saved' }) });
    await runLoader(loaderScript({ system: 'acme', brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
    expect(warnings).toHaveBeenCalledTimes(1);
  });

  it('keeps the snippet’s attributes when the request network-fails', async () => {
    serve({ [CONFIG]: () => { throw new TypeError('Failed to fetch'); } });
    await runLoader(loaderScript({ system: 'acme', brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
    expect(warnings).toHaveBeenCalledTimes(1);
  });

  it('gives the settings request a timeout, so slow settings never hold the chat back', async () => {
    serve({ [CONFIG]: () => Response.json({ attributes: {} }) });
    await runLoader(loaderScript({ system: 'acme' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    const init = fetchMock.mock.calls.find(([url]) => String(url) === CONFIG)?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('an old snippet with no settings endpoint still renders as before', async () => {
    serve({ [CONFIG]: () => new Response('unknown system', { status: 404 }) });
    await runLoader(loaderScript({ system: 'acme', dir: 'rtl', launcherShape: 'square', hint: 'Hi' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    const options = mountChatWidget.mock.calls[0][0];
    expect(options).toMatchObject({ system: 'acme', dir: 'rtl', version: '2026.11.3' });
    expect(options.launcher.shape).toBe('square');
    expect(options.hint?.text).toBe('Hi');
  });
});

describe('loader: widget settings in core mode', () => {
  const API = 'https://api.example';
  const KEY = 'acme-shop.k3J9';
  const CORE_CONFIG = `${API}/api/v1/chat/widget/config?key=${KEY}`;
  const core = { system: 'acme', widgetKey: KEY, api: API };
  const requested = () => fetchMock.mock.calls.map(([url]) => String(url));

  it('asks the platform API by widget key, without credentials, and never api/embed/config', async () => {
    serve({ [CORE_CONFIG]: () => Response.json({ attributes: null }) });
    await runLoader(loaderScript(core));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls.map(([url, init]) => [String(url), init?.credentials])).toContainEqual([CORE_CONFIG, 'omit']);
    expect(requested().filter((url) => url.includes('api/embed/config'))).toEqual([]);
  });

  it('replaces the look-and-feel attributes, never the snippet-only ones', async () => {
    const attributes = {
      'data-brand': 'Saved',
      'data-system': 'other',
      'data-mode': 'light',
      'data-dir': 'ltr',
      'data-widget-key': 'other.key',
      'data-api': 'https://evil.example',
    };
    serve({ [CORE_CONFIG]: () => Response.json({ attributes }) });
    await runLoader(loaderScript({ ...core, mode: 'dark', dir: 'rtl', brand: 'Snippet', launcherShape: 'square' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    const options = mountChatWidget.mock.calls[0][0];
    expect(options).toMatchObject({ system: 'acme', mode: 'dark', dir: 'rtl', core: { widgetKey: KEY, api: API } });
    expect(options.chat.brand).toBe('Saved');
    expect(options.launcher.shape).toBe('circle');
  });

  it.each([
    ['null attributes', () => Response.json({ attributes: null }), 0],
    ['a 404', () => new Response('CHAT_WIDGET_NOT_AVAILABLE', { status: 404 }), 0],
    ['a 500', () => new Response('boom', { status: 500 }), 1],
    ['invalid JSON', () => new Response('<html>', { status: 200 }), 1],
  ])('keeps the snippet’s attributes on %s', async (_case, answer, warned) => {
    serve({ [CORE_CONFIG]: answer });
    await runLoader(loaderScript({ ...core, brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
    expect(warnings).toHaveBeenCalledTimes(warned);
    expect(errors).not.toHaveBeenCalled();
  });

  it('mounts with the snippet’s attributes once the request is 3 s old', async () => {
    const timeout = new AbortController();
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
    serve({});
    const files = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) => {
      if (String(input) !== CORE_CONFIG) return files(input, init);
      return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal?.reason)));
    });
    await runLoader(loaderScript({ ...core, brand: 'Snippet' }));
    await vi.waitFor(() => expect(requested()).toContain(CORE_CONFIG));
    expect(timeoutSpy).toHaveBeenCalledWith(3000);
    expect(mountChatWidget).not.toHaveBeenCalled();
    timeout.abort(new DOMException('timed out', 'TimeoutError'));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
  });

  it.each([
    ['an invalid data-api', { api: 'http://api.example' }],
    ['a data-api with a path', { api: 'https://api.example/v1' }],
    ['no data-api', { api: '' }],
    ['an invalid data-widget-key', { widgetKey: 'a/b' }],
  ])('makes no settings request with %s, and still mounts', async (_case, bad) => {
    serve({});
    await runLoader(loaderScript({ ...core, ...bad, brand: 'Snippet' }));
    await vi.waitFor(() => expect(mountChatWidget).toHaveBeenCalledTimes(1));
    expect(requested().filter((url) => url.includes('config'))).toEqual([]);
    expect(mountChatWidget.mock.calls[0][0].chat.brand).toBe('Snippet');
  });
});
