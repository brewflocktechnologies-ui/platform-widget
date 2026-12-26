/**
 * `<ds-chat-widget-v1>` (`src/widget.ts`), mounted through the launcher chunk
 * (`src/launcher.ts`) as the loader does. The panel iframe is never loaded
 * (jsdom fetches no frames): its `contentWindow` stands in for the panel, so
 * these tests drive the protocol from both ends: messages "from the panel"
 * are dispatched on `window` with the panel's origin and window as source,
 * and what the widget posts is read from a spy on that window.
 *
 * The launcher and greeting are real `@ds/lit` elements; the tests talk to
 * them through their properties and the events they fire, not their markup.
 * The full browser behaviour (focus, layout, keyboard) is the embed-fixture
 * e2e (AT-14, AT-15).
 */
import type { DsChatbar, DsChatLauncher, DsGreetWindow } from '@brewflocktechnologies-ui/lit-components';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { readEmbedConfig } from '../src/config';
import { mountChatWidget } from '../src/launcher';
import { envelope, parseLoaderMessage, type LoaderMessage, type PanelMessage } from '../src/protocol';
import { chime } from '../src/chat/chime';
import { IDLE_PREWARM_MS, PANEL_READY_TIMEOUT_MS, WIDGET_TAG, type DsChatWidget, type GetToken, type WidgetOptions } from '../src/widget';

vi.mock('../src/chat/chime', () => ({ chime: vi.fn() })); // the chunk that makes the sound

const BASE = 'https://cdn.example/';
const PANEL_ORIGIN = 'https://cdn.example';
const TOKENS = {
  light: { 'color.brand.background': 'blue' },
  dark: { 'color.brand.background': 'navy' },
};

/** A `prefers-color-scheme: dark` query whose answer the test controls. */
class FakeMediaQuery extends EventTarget {
  matches = false;
  readonly media = '(prefers-color-scheme: dark)';
  set(dark: boolean): void {
    this.matches = dark;
    this.dispatchEvent(new Event('change'));
  }
}

let systemDark: FakeMediaQuery;
let fetchMock: MockInstance<typeof fetch>;
let errors: MockInstance<typeof console.error>;

function options(dataset: Record<string, string> = {}, getToken?: GetToken): WidgetOptions {
  return { ...readEmbedConfig({ system: 'acme', mode: 'light', ...dataset }), version: '2026.11.3', tokens: TOKENS, base: BASE, getToken };
}

async function mount(widgetOptions: WidgetOptions = options()): Promise<DsChatWidget> {
  const widget = mountChatWidget(widgetOptions);
  await widget.updateComplete;
  return widget;
}

const shadow = (widget: DsChatWidget) => widget.shadowRoot!;
const launcherOf = (widget: DsChatWidget) => shadow(widget).querySelector<DsChatLauncher>('.launcher')!;
const greetingOf = (widget: DsChatWidget) => shadow(widget).querySelector<DsGreetWindow>('.greet');
const frameOf = (widget: DsChatWidget) => shadow(widget).querySelector('iframe');
const tokenStyle = (widget: DsChatWidget) => shadow(widget).querySelector('style[data-ds-embed="tokens"]')?.textContent ?? '';

async function settle(widget: DsChatWidget): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await widget.updateComplete;
}

/** The visitor toggles the launcher (what `ds-chat-launcher` fires on click). */
async function toggleLauncher(widget: DsChatWidget, open: boolean): Promise<void> {
  launcherOf(widget).dispatchEvent(new CustomEvent('ds-open-change', { detail: { open }, bubbles: true, composed: true }));
  await settle(widget);
}

/**
 * Gives the widget's panel frame a window and spies on what the widget posts to it. jsdom creates no
 * browsing context for an iframe inside a shadow root, so a frame in the light DOM supplies the window.
 */
function attachPanel(widget: DsChatWidget) {
  const standIn = document.createElement('iframe');
  standIn.className = 'panel-stand-in';
  document.body.append(standIn);
  const panel = standIn.contentWindow!;
  Object.defineProperty(frameOf(widget)!, 'contentWindow', { value: panel, configurable: true });
  const posted = vi.spyOn(panel, 'postMessage').mockImplementation(() => {});
  // jsdom has no window.focus (it logs "Not implemented").
  const focused = vi.spyOn(panel, 'focus').mockImplementation(() => {});
  return { panel, posted, focused };
}

/** Opens the chat and returns the panel frame's window, with a spy on what the widget posts to it. */
async function openPanel(widget: DsChatWidget) {
  await toggleLauncher(widget, true);
  return attachPanel(widget);
}

async function fromPanel(widget: DsChatWidget, panel: Window, message: PanelMessage, origin = PANEL_ORIGIN): Promise<void> {
  window.dispatchEvent(new MessageEvent('message', { data: envelope(message), origin, source: panel }));
  await settle(widget);
}

/** The messages the widget posted to the panel, after checking each named the panel's exact origin. */
function postedMessages(posted: MockInstance<Window['postMessage']>): (LoaderMessage | undefined)[] {
  return posted.mock.calls.map(([data, targetOrigin]) => {
    expect(targetOrigin).toBe(PANEL_ORIGIN);
    const message = parseLoaderMessage(data);
    expect(message, 'a valid protocol message').toBeDefined();
    return message;
  });
}

/** jsdom has no ResizeObserver: a stand-in the tests call when the screen "changes size". */
class FakeResizeObserver {
  static readonly observing = new Set<FakeResizeObserver>();
  constructor(private readonly callback: () => void) {}
  observe(): void {
    FakeResizeObserver.observing.add(this);
  }
  disconnect(): void {
    FakeResizeObserver.observing.delete(this);
  }
  static resize(): void {
    for (const observer of FakeResizeObserver.observing) observer.callback();
  }
}

beforeEach(() => {
  FakeResizeObserver.observing.clear();
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  systemDark = new FakeMediaQuery();
  vi.stubGlobal('matchMedia', (query: string) => (query === systemDark.media ? systemDark : new FakeMediaQuery()));
  fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }));
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  document.querySelector(WIDGET_TAG)?.remove();
  for (const standIn of document.querySelectorAll('.panel-stand-in')) standIn.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('mounting (launcher chunk)', () => {
  it('mounts one widget per page and loads the system fonts once', async () => {
    const widget = await mount();
    expect(mountChatWidget(options())).toBe(widget);
    expect(document.querySelectorAll(WIDGET_TAG)).toHaveLength(1);
    expect(customElements.get(WIDGET_TAG)).toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://cdn.example/ds/acme/2026.11.3/manifest.json');
  });

  it('applies the mode’s tokens in its shadow root and opens no panel until asked', async () => {
    const widget = await mount();
    expect(tokenStyle(widget)).toContain('--ds-color-brand-background: blue');
    expect(tokenStyle(widget)).toContain('color-scheme: light');
    expect(frameOf(widget)).toBeNull();
    expect(launcherOf(widget).label).toBe('Chat');
    expect(launcherOf(widget).open).toBe(false);
  });

  it('names the launcher after data-brand and sets data-dir on its root', async () => {
    const widget = await mount(options({ brand: 'Acme', dir: 'rtl' }));
    expect(launcherOf(widget).label).toBe('Chat with Acme');
    expect(shadow(widget).querySelector('[dir]')?.getAttribute('dir')).toBe('rtl');
  });

  it('follows prefers-color-scheme live with data-mode="system"', async () => {
    systemDark.matches = true;
    const widget = await mount(options({ mode: 'system' }));
    expect(tokenStyle(widget)).toContain('--ds-color-brand-background: navy');

    systemDark.set(false);
    await settle(widget);
    expect(tokenStyle(widget)).toContain('--ds-color-brand-background: blue');
    expect(tokenStyle(widget)).toContain('color-scheme: light');
  });
});

describe('panel frame and protocol', () => {
  it('creates the panel frame on first open, hidden until the panel is ready', async () => {
    const widget = await mount(options({ brand: 'Acme' }));
    await toggleLauncher(widget, true);
    const frame = frameOf(widget)!;
    const src = new URL(frame.src);
    expect(src.origin + src.pathname).toBe('https://cdn.example/embed/v1/panel.html');
    expect(Object.fromEntries(src.searchParams)).toEqual({ system: 'acme', version: '2026.11.3', mode: 'light', origin: location.origin, brand: 'Acme' });
    expect(frame.title).toBe('Chat with Acme');
    expect(frame.hidden).toBe(true);
    expect(launcherOf(widget).open).toBe(true);
  });

  it('shows the panel on ready and sends it the mode, then focus', async () => {
    const widget = await mount();
    const { panel, posted, focused } = await openPanel(widget);
    expect(focused).not.toHaveBeenCalled();
    await fromPanel(widget, panel, { type: 'ready' });
    expect(frameOf(widget)!.hidden).toBe(false);
    expect(postedMessages(posted)).toEqual([{ type: 'mode', mode: 'light' }, { type: 'layout', compact: false }, { type: 'pointer-open' }]);
    // Focus moves into the frame through its window (WebKit needs this for a cross-origin frame).
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it('tells the panel how it was opened: with the keyboard, or with a pointer', async () => {
    const widget = await mount();
    widget.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true }));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    expect(postedMessages(posted).at(-1)).toEqual({ type: 'open' });

    await toggleLauncher(widget, false);
    widget.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true })); // jsdom has no PointerEvent
    await toggleLauncher(widget, true);
    expect(postedMessages(posted).at(-1)).toEqual({ type: 'pointer-open' });
  });

  it('on a phone-sized screen (narrower than the panel beside its margins) the panel fills it and hears it is compact', async () => {
    const widget = await mount();
    const root = widget.shadowRoot!;
    const dock = root.querySelector<HTMLElement>('.dock')!;
    const measure = root.querySelector<HTMLElement>('.measure')!;
    expect(measure.getAttribute('aria-hidden')).toBe('true');
    expect(dock.hasAttribute('data-compact')).toBe(false);
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    expect(dock.hasAttribute('data-open')).toBe(true);
    posted.mockClear();

    // The breakpoint is measured (the test DOM lays nothing out): wider than the window is compact.
    const width = vi.spyOn(measure, 'getBoundingClientRect').mockReturnValue({ width: window.innerWidth + 1 } as DOMRect);
    FakeResizeObserver.resize();
    await settle(widget);
    expect(dock.hasAttribute('data-compact')).toBe(true);
    expect(postedMessages(posted)).toEqual([{ type: 'layout', compact: true }]);

    width.mockReturnValue({ width: window.innerWidth } as DOMRect);
    FakeResizeObserver.resize();
    await settle(widget);
    expect(dock.hasAttribute('data-compact')).toBe(false);
    expect(postedMessages(posted)).toEqual([{ type: 'layout', compact: true }, { type: 'layout', compact: false }]);

    widget.remove();
    expect(FakeResizeObserver.observing.size).toBe(0);
  });

  it('ignores messages from another origin or another window', async () => {
    const widget = await mount();
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' }, 'https://evil.example');
    window.dispatchEvent(new MessageEvent('message', { data: envelope({ type: 'ready' }), origin: PANEL_ORIGIN, source: window }));
    await settle(widget);
    expect(frameOf(widget)!.hidden).toBe(true);
    expect(posted).not.toHaveBeenCalled();
  });

  it('closes again and drops the frame when the panel is not ready in time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const widget = await mount();
    await toggleLauncher(widget, true);
    expect(frameOf(widget)).not.toBeNull();

    vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS);
    await settle(widget);
    expect(errors).toHaveBeenCalledWith(`[ds-chat] the conversation panel did not load within ${PANEL_READY_TIMEOUT_MS / 1000} s.`);
    expect(frameOf(widget)).toBeNull();
    expect(launcherOf(widget).open).toBe(false);

    // The next open retries with a new frame.
    await toggleLauncher(widget, true);
    expect(frameOf(widget)).not.toBeNull();
  });

  it('does not time out once the panel is ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const widget = await mount();
    const { panel } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS * 2);
    await settle(widget);
    expect(errors).not.toHaveBeenCalled();
    expect(frameOf(widget)!.hidden).toBe(false);
  });

  it('sizes the frame from resize messages', async () => {
    const widget = await mount();
    const { panel } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'resize', size: 'large' });
    expect(frameOf(widget)!.dataset.size).toBe('large');
    await fromPanel(widget, panel, { type: 'resize', size: 'regular' });
    expect(frameOf(widget)!.dataset.size).toBe('regular');
  });

  it('closes on the panel’s close message and keeps the frame (and its conversation)', async () => {
    const widget = await mount();
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await fromPanel(widget, panel, { type: 'close' });
    expect(launcherOf(widget).open).toBe(false);
    expect(frameOf(widget)!.hidden).toBe(true);

    // Reopening reuses the ready panel: it is shown and told to take focus again.
    const frame = frameOf(widget);
    posted.mockClear();
    await toggleLauncher(widget, true);
    expect(frameOf(widget)).toBe(frame);
    expect(frameOf(widget)!.hidden).toBe(false);
    expect(postedMessages(posted)).toEqual([{ type: 'pointer-open' }]);
  });

  it('closes from the launcher and on Escape, but lets Escape through while closed', async () => {
    const widget = await mount();
    const { panel } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await toggleLauncher(widget, false);
    expect(frameOf(widget)!.hidden).toBe(true);

    await toggleLauncher(widget, true);
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    const stop = vi.spyOn(escape, 'stopPropagation');
    widget.dispatchEvent(escape);
    await settle(widget);
    expect(stop).toHaveBeenCalled();
    expect(launcherOf(widget).open).toBe(false);

    const again = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true });
    const stopAgain = vi.spyOn(again, 'stopPropagation');
    widget.dispatchEvent(again);
    expect(stopAgain).not.toHaveBeenCalled();
  });

  it('sends later mode changes to a ready panel over the protocol, without reloading it', async () => {
    const widget = await mount(options({ mode: 'system' }));
    const { panel, posted } = await openPanel(widget);
    const src = frameOf(widget)!.src;
    await fromPanel(widget, panel, { type: 'ready' });
    posted.mockClear();

    systemDark.set(true);
    await settle(widget);
    expect(postedMessages(posted)).toEqual([{ type: 'mode', mode: 'dark' }]);
    expect(frameOf(widget)!.src).toBe(src);
  });

  it('stops listening when removed from the page', async () => {
    const widget = await mount();
    const { panel, posted } = await openPanel(widget);
    widget.remove();
    window.dispatchEvent(new MessageEvent('message', { data: envelope({ type: 'ready' }), origin: PANEL_ORIGIN, source: panel }));
    await settle(widget);
    expect(posted).not.toHaveBeenCalled();
  });
});

describe('loading the panel ahead of the first open', () => {
  const hoverDock = (widget: DsChatWidget) => shadow(widget).querySelector('.dock')!.dispatchEvent(new Event('pointerenter'));

  it('loads the hidden frame on the first hover, without opening the chat', async () => {
    const widget = await mount();
    expect(frameOf(widget)).toBeNull();
    hoverDock(widget);
    await settle(widget);
    const frame = frameOf(widget)!;
    expect(new URL(frame.src).pathname).toBe('/embed/v1/panel.html');
    expect(frame.hidden).toBe(true);
    expect(launcherOf(widget).open).toBe(false);
  });

  it('loads it when the widget takes focus', async () => {
    const widget = await mount();
    shadow(widget).querySelector('.dock')!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await settle(widget);
    expect(frameOf(widget)).not.toBeNull();
  });

  it('loads it when the greeting appears', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const widget = await mount(options({ greet: 'Need a hand?', greetDelay: '3' }));
    expect(frameOf(widget)).toBeNull();
    vi.advanceTimersByTime(3000);
    await settle(widget);
    expect(frameOf(widget)).not.toBeNull();
    expect(launcherOf(widget).open).toBe(false);
  });

  it('keeps the same frame (no reload) when the chat is then opened, and shows it once ready', async () => {
    const widget = await mount();
    hoverDock(widget);
    await settle(widget);
    const frame = frameOf(widget)!;
    const { panel } = attachPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    expect(frame.hidden).toBe(true); // ready, but not opened

    await toggleLauncher(widget, true);
    expect(frameOf(widget)).toBe(frame);
    expect(frame.hidden).toBe(false);
  });

  describe('when the browser is idle', () => {
    afterEach(() => {
      Reflect.deleteProperty(window, 'requestIdleCallback');
      Reflect.deleteProperty(window, 'cancelIdleCallback');
      Reflect.deleteProperty(navigator, 'connection');
    });

    it('loads the hidden frame in an idle callback, without a hover', async () => {
      const callbacks: (() => void)[] = [];
      Object.assign(window, { requestIdleCallback: vi.fn((cb: () => void) => callbacks.push(cb)), cancelIdleCallback: vi.fn() });
      const widget = await mount();
      expect(frameOf(widget)).toBeNull();
      expect(window.requestIdleCallback).toHaveBeenCalledWith(expect.any(Function), { timeout: IDLE_PREWARM_MS });

      callbacks[0]!();
      await settle(widget);
      expect(frameOf(widget)).not.toBeNull();
      expect(frameOf(widget)!.hidden).toBe(true);
      expect(launcherOf(widget).open).toBe(false);
    });

    it('falls back to a timer without requestIdleCallback', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const widget = await mount();
      vi.advanceTimersByTime(IDLE_PREWARM_MS - 1);
      await settle(widget);
      expect(frameOf(widget)).toBeNull();
      vi.advanceTimersByTime(1);
      await settle(widget);
      expect(frameOf(widget)).not.toBeNull();
    });

    it('does nothing for a visitor who saves data', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      Object.defineProperty(navigator, 'connection', { value: { saveData: true }, configurable: true });
      const widget = await mount();
      vi.advanceTimersByTime(IDLE_PREWARM_MS * 2);
      await settle(widget);
      expect(frameOf(widget)).toBeNull();
    });

    it('cancels the idle load when the widget is removed', async () => {
      const cancel = vi.fn();
      Object.assign(window, { requestIdleCallback: vi.fn(() => 7), cancelIdleCallback: cancel });
      const widget = await mount();
      widget.remove();
      expect(cancel).toHaveBeenCalledWith(7);
    });
  });

  it('does not try again after a panel that cannot load is dropped: the next open does', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const widget = await mount();
    hoverDock(widget);
    await toggleLauncher(widget, true);
    vi.advanceTimersByTime(PANEL_READY_TIMEOUT_MS);
    await settle(widget);
    expect(frameOf(widget)).toBeNull();

    hoverDock(widget);
    await settle(widget);
    expect(frameOf(widget)).toBeNull(); // hovering again does not reload it
    await toggleLauncher(widget, true);
    expect(frameOf(widget)).not.toBeNull();
    error.mockRestore();
  });
});

describe('session tokens', () => {
  it('answers token-request and auth-refresh with the host’s token', async () => {
    const getToken = vi.fn<GetToken>().mockReturnValueOnce('first.jwt.token').mockResolvedValueOnce('second.jwt.token');
    const widget = await mount(options({}, getToken));
    const { panel, posted } = await openPanel(widget);

    await fromPanel(widget, panel, { type: 'token-request' });
    await fromPanel(widget, panel, { type: 'auth-refresh' });
    expect(getToken.mock.calls).toEqual([[{ refresh: false }], [{ refresh: true }]]);
    expect(postedMessages(posted)).toEqual([
      { type: 'auth', token: 'first.jwt.token' },
      { type: 'auth', token: 'second.jwt.token' },
    ]);
  });

  it.each([
    ['there is no getToken', undefined],
    ['getToken returns nothing', () => undefined],
    ['getToken returns something that is not a token', () => 'not a token'],
  ])('tells the panel auth is unavailable when %s', async (_case, getToken) => {
    const widget = await mount(options({}, getToken));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'token-request' });
    expect(postedMessages(posted)).toEqual([{ type: 'auth-unavailable' }]);
    expect(errors).not.toHaveBeenCalled();
  });

  it('logs a failing getToken without its error and says auth is unavailable', async () => {
    const widget = await mount(options({}, () => Promise.reject(new Error('secret detail'))));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'token-request' });
    expect(postedMessages(posted)).toEqual([{ type: 'auth-unavailable' }]);
    expect(errors).toHaveBeenCalledWith('[ds-chat] the host page could not provide a session token (getToken failed).');
    expect(JSON.stringify(errors.mock.calls)).not.toContain('secret detail');
  });

  it('forwards only the answer to the latest request', async () => {
    let answerFirst: (token: string) => void = () => {};
    const getToken = vi
      .fn<GetToken>()
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce('newer.jwt.token');
    const widget = await mount(options({}, getToken));
    const { panel, posted } = await openPanel(widget);

    await fromPanel(widget, panel, { type: 'token-request' });
    await fromPanel(widget, panel, { type: 'auth-refresh' });
    answerFirst('older.jwt.token');
    await settle(widget);
    expect(postedMessages(posted)).toEqual([{ type: 'auth', token: 'newer.jwt.token' }]);
  });
});

describe('hint and greeting', () => {
  it('passes data-launcher-* to the launcher, and focuses a launcher hidden while open once it is back', async () => {
    const widget = await mount(
      options({ launcherSize: 'lg', launcherShape: 'rounded', launcherRing: 'hover', launcherHideOnOpen: '', launcherHoverDots: '', launcherAttention: 'bounce' }),
    );
    const launcher = launcherOf(widget);
    expect([launcher.size, launcher.shape, launcher.ring, launcher.hideOnOpen, launcher.hoverDots, launcher.attention]).toEqual(['lg', 'rounded', 'hover', true, true, 'bounce']);
    const { panel } = await openPanel(widget);
    // hide-on-open hides only [open]: the launcher must be shown again before focus moves to it.
    let shownWhenFocused: boolean | undefined;
    vi.spyOn(launcher, 'focus').mockImplementation(function (this: DsChatLauncher) {
      shownWhenFocused = !this.hasAttribute('open');
    });
    await fromPanel(widget, panel, { type: 'close' });
    expect(shownWhenFocused).toBe(true);
  });

  it('marks the launcher flat (no shadow) from data-launcher-flat', async () => {
    expect(launcherOf(await mount(options({ launcherFlat: '' }))).hasAttribute('data-flat')).toBe(true);
  });

  it('marks the panel frame flat (no shadow) from data-window-flat', async () => {
    const widget = await mount(options({ windowFlat: '' }));
    await openPanel(widget);
    expect(frameOf(widget)!.hasAttribute('data-flat')).toBe(true);
  });

  it('leaves every shadow without data-launcher-flat and data-window-flat', async () => {
    const widget = await mount();
    await openPanel(widget);
    expect(launcherOf(widget).hasAttribute('data-flat')).toBe(false);
    expect(frameOf(widget)!.hasAttribute('data-flat')).toBe(false);
  });

  it('keeps the launcher’s defaults without data-launcher-*', async () => {
    const widget = await mount();
    const launcher = launcherOf(widget);
    expect([launcher.size, launcher.shape, launcher.ring, launcher.hideOnOpen, launcher.hoverDots, launcher.attention]).toEqual(['md', 'circle', 'none', false, false, 'none']);
    expect([launcher.icon, launcher.openIcon]).toEqual(['', 'close']);
    expect(shadow(widget).querySelector('.chatbar')).toBeNull();
    expect(shadow(widget).querySelector('.dock')!.getAttribute('data-corner')).toBe('end');
  });

  it('passes the launcher’s icons', async () => {
    const launcher = launcherOf(await mount(options({ launcherIcon: 'help-circle', launcherOpenIcon: 'chevron-down' })));
    expect([launcher.icon, launcher.openIcon]).toEqual(['help-circle', 'chevron-down']);
  });

  it('puts data-launcher-image in the launcher’s icon slot, filling it with data-launcher-icon-fill', async () => {
    const launcher = launcherOf(await mount(options({ launcherImage: 'https://cdn.example/logo.svg', launcherIconFill: '' })));
    const image = launcher.querySelector('img[slot="icon"]');
    expect(image?.getAttribute('src')).toBe('https://cdn.example/logo.svg');
    expect(image?.getAttribute('alt')).toBe('');
    expect(launcher.iconFill).toBe(true);
  });

  it('has no launcher image, and the default badge, without data-launcher-image and data-badge-*', async () => {
    const launcher = launcherOf(await mount());
    expect([launcher.querySelector('img'), launcher.iconFill]).toEqual([null, false]);
    expect([launcher.badgePlacement, launcher.badgeTone, launcher.badgePulse]).toEqual(['top-end', 'danger', false]);
  });

  it('sets data-badge-* on the launcher', async () => {
    const launcher = launcherOf(await mount(options({ badgePlacement: 'bottom-start', badgeTone: 'info', badgePulse: '' })));
    expect([launcher.badgePlacement, launcher.badgeTone, launcher.badgePulse]).toEqual(['bottom-start', 'info', true]);
  });

  it('sets data-badge-* on the chat bar, and puts data-chatbar-image in its icon slot', async () => {
    const widget = await mount(options({ trigger: 'chatbar', badgePlacement: 'bottom-start', badgeTone: 'info', badgePulse: '', chatbarImage: 'https://cdn.example/mark.png' }));
    const bar = shadow(widget).querySelector<DsChatbar>('.chatbar')!;
    expect([bar.badgePlacement, bar.badgeTone, bar.badgePulse]).toEqual(['bottom-start', 'info', true]);
    expect(bar.querySelector('img[slot="icon"]')?.getAttribute('src')).toBe('https://cdn.example/mark.png');
  });

  it('falls back to the launcher’s own glyph for a data-launcher-icon outside the registry', async () => {
    expect(launcherOf(await mount(options({ launcherIcon: 'no-such-icon' }))).icon).toBe('');
    expect(errors).toHaveBeenCalledWith('[ds-chat] data-launcher-icon "no-such-icon" is not a registry icon; showing the default.');
  });

  it('docks in the corner of data-corner', async () => {
    const widget = await mount(options({ corner: 'top-start' }));
    expect(shadow(widget).querySelector('.dock')!.getAttribute('data-corner')).toBe('top-start');
  });

  it('shows the chat bar instead of the launcher (data-trigger="chatbar"), without the hint, and opens the chat from it', async () => {
    const widget = await mount(
      options({ trigger: 'chatbar', hint: 'Questions?', chatbarText: 'Talk to us', chatbarShape: 'pill', chatbarFill: 'gradient', chatbarIcon: 'sparkles', chatbarHideOnOpen: '', chatbarTruncate: '', chatbarHoverZoom: '', chatbarFlat: '', chatbarAttention: 'wiggle' }),
    );
    expect(launcherOf(widget)).toBeNull();
    const bar = shadow(widget).querySelector<DsChatbar>('.chatbar')!;
    expect(bar.layout).toBe('bar');
    expect(bar.textContent).toBe('Talk to us');
    expect([bar.shape, bar.fill, bar.icon, bar.hideOnOpen, bar.truncate, bar.hoverZoom, bar.flat]).toEqual(['pill', 'gradient', 'sparkles', true, true, true, true]);
    expect((bar as DsChatbar & { attention: string }).attention).toBe('wiggle');
    expect(shadow(widget).textContent).not.toContain('Questions?');
    bar.dispatchEvent(new CustomEvent('ds-open-change', { detail: { open: true }, bubbles: true, composed: true }));
    await settle(widget);
    expect(bar.open).toBe(true);
    expect(frameOf(widget)).not.toBeNull();
  });

  it('shows the chat card (data-trigger="chatcard") with its copy, and never the greeting', async () => {
    const widget = await mount(
      options({ trigger: 'chatcard', chatbarText: 'Need help?', chatbarCardText: 'We reply in minutes.', chatbarCta: 'Ask us', chatbarTone: 'brand', chatbarAlign: 'center', greet: 'Hello', greetDelay: '0' }),
    );
    const card = shadow(widget).querySelector<DsChatbar>('.chatbar')!;
    expect([card.layout, card.ctaLabel, card.tone, card.align]).toEqual(['card', 'Ask us', 'brand', 'center']);
    expect(card.querySelector('[slot="text"]')!.textContent).toBe('We reply in minutes.');
    await settle(widget);
    expect(greetingOf(widget)).toBeNull();
  });

  it('shows the hint until the chat is first opened, not again after it closes', async () => {
    const widget = await mount(options({ hint: 'Questions?', hintTone: 'brand' }));
    expect(launcherOf(widget).hint).toBe('Questions?');
    expect(launcherOf(widget).hintTone).toBe('brand');
    await toggleLauncher(widget, true);
    await toggleLauncher(widget, false);
    expect(launcherOf(widget).hint).toBe('');
  });

  it('opens the greeting after its delay, and closes it while the chat is open', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const widget = await mount(options({ greet: 'Need a hand?', greetHeading: 'Hi', greetDelay: '3' }));
    const greeting = greetingOf(widget)!;
    expect(greeting.text).toBe('Need a hand?');
    expect(greeting.heading).toBe('Hi');
    expect(greeting.icon).toBe('sparkles');
    expect(greeting.open).toBe(false);

    vi.advanceTimersByTime(2999);
    await settle(widget);
    expect(greeting.open).toBe(false);
    vi.advanceTimersByTime(1);
    await settle(widget);
    expect(greeting.open).toBe(true);
  });

  it('retires the greeting when it is dismissed, moving focus to the launcher', async () => {
    const widget = await mount(options({ greet: 'Need a hand?', greetDelay: '0' }));
    const focus = vi.spyOn(launcherOf(widget), 'focus');
    greetingOf(widget)!.dispatchEvent(new CustomEvent('ds-dismiss', { bubbles: true, composed: true }));
    await settle(widget);
    expect(greetingOf(widget)).toBeNull();
    expect(focus).toHaveBeenCalled();
    expect(launcherOf(widget).open).toBe(false);
  });

  it('opens the chat from the greeting and retires it', async () => {
    const widget = await mount(options({ greet: 'Need a hand?' }));
    greetingOf(widget)!.dispatchEvent(new CustomEvent('ds-open', { bubbles: true, composed: true }));
    await settle(widget);
    expect(greetingOf(widget)).toBeNull();
    expect(launcherOf(widget).open).toBe(true);
    expect(frameOf(widget)).not.toBeNull();
  });

  it('hands a first message typed in the greeting to the panel once it is ready', async () => {
    const widget = await mount(options({ greet: 'Need a hand?', greetInput: '' }));
    greetingOf(widget)!.dispatchEvent(new CustomEvent('ds-greet-submit', { detail: { text: 'Where is my order?' }, bubbles: true, composed: true }));
    await settle(widget);
    const { panel, posted } = attachPanel(widget);

    await fromPanel(widget, panel, { type: 'ready' });
    expect(postedMessages(posted)).toEqual([{ type: 'mode', mode: 'light' }, { type: 'layout', compact: false }, { type: 'pointer-open' }, { type: 'greet-message', text: 'Where is my order?' }]);

    // Sent once only.
    posted.mockClear();
    await fromPanel(widget, panel, { type: 'ready' });
    expect(postedMessages(posted)).not.toContainEqual(expect.objectContaining({ type: 'greet-message' }));
  });

  it('retires the hint and the greeting when the visitor sends a message in the panel', async () => {
    const widget = await mount(options({ hint: 'Questions?', greet: 'Need a hand?' }));
    const { panel } = await openPanel(widget);
    await toggleLauncher(widget, false);
    await fromPanel(widget, panel, { type: 'visitor-message' });
    expect(launcherOf(widget).hint).toBe('');
    expect(greetingOf(widget)).toBeNull();
  });

  it('falls back to the sparkles icon for a data-greet-icon outside the registry', async () => {
    const widget = await mount(options({ greet: 'Need a hand?', greetIcon: 'no-such-icon' }));
    expect(greetingOf(widget)!.icon).toBe('sparkles');
    expect(errors).toHaveBeenCalledWith('[ds-chat] data-greet-icon "no-such-icon" is not a registry icon; showing "sparkles".');
  });

  it('renders data-greet-image in the greeting’s media slot', async () => {
    const widget = await mount(options({ greet: 'Need a hand?', greetImage: 'https://cdn.example/face.png' }));
    const image = greetingOf(widget)!.querySelector('img[slot="media"]');
    expect(image?.getAttribute('src')).toBe('https://cdn.example/face.png');
    expect(image?.getAttribute('alt')).toBe('');
  });
});

describe('core mode (the chat backend, called from the host page)', () => {
  const API = 'http://api.platform.localhost';
  const CORE_ATTRIBUTES = () => ({ widgetKey: 'acme.key', api: API });
  const ID = '3f2b8c1e-5a4d-4e9b-9c11-0a1b2c3d4e5f';
  let calls: { method: string; path: string; init: RequestInit; body: unknown }[];
  let stored: { clientMessageId: string; body: string } | undefined;
  /** An agent message (seq 2) in the conversation, once set. */
  let agentText: string | undefined;

  const reply = (path: string, method: string): Response => {
    if (path === '/bootstrap') return Response.json({ sessionToken: 'tok-1', expiresAt: new Date(Date.now() + 3_600_000).toISOString(), contactId: 'c-1', authenticated: false }, { status: 201 });
    if (path === '/session/revoke' || path.endsWith('/typing') || path.endsWith('/delivered-cursor') || path.endsWith('/read-cursor')) return new Response(null, { status: 204 });
    if (path === '/realtime/token') return Response.json({ token: 'rt.token', expiresAt: '2026-12-16T10:05:00Z', channels: [], endpoint: 'ws://realtime.platform.localhost/connection/websocket' });
    const conversation = { id: 'conv-1', lifecycle: path.endsWith('/close') ? 'CLOSED' : 'OPEN', handlingState: 'QUEUED', lastMessageSeq: (stored ? 1 : 0) + (agentText ? 1 : 0) };
    if (path === '/conversations' && method === 'GET') return Response.json({ items: [] });
    if (path === '/conversations') return Response.json(conversation, { status: 201 });
    if (path.includes('/messages')) {
      const items = stored ? [{ id: 'm-1', seq: 1, senderType: 'CUSTOMER', clientMessageId: stored.clientMessageId, body: stored.body, createdAt: new Date().toISOString() }] : [];
      if (agentText) items.push({ id: 'm-2', seq: 2, senderType: 'AGENT', clientMessageId: '', body: agentText, createdAt: new Date().toISOString() });
      return Response.json({ items, lastMessageSeq: items.length, hasMore: false });
    }
    return Response.json(conversation);
  };

  beforeEach(() => {
    calls = [];
    stored = undefined;
    agentText = undefined;
    vi.mocked(chime).mockClear();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith(API)) return new Response('', { status: 404 });
      const path = url.slice(`${API}/api/v1/chat/widget`.length).split('?')[0];
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, path, init: init ?? {}, body });
      if (method === 'POST' && path === '/conversations') stored = { clientMessageId: body.clientMessageId, body: body.body };
      return reply(path, method);
    });
  });

  const apiCalls = () => calls.map((c) => `${c.method} ${c.path}`);

  it('makes no call on page load, and tells the panel it is in core mode', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    await settle(widget);
    expect(calls).toEqual([]);
    await toggleLauncher(widget, true);
    expect(new URL(frameOf(widget)!.getAttribute('src')!).searchParams.get('core')).toBe('1');
    const plain = await (async () => {
      widget.remove();
      return mount(options());
    })();
    await toggleLauncher(plain, true);
    expect(new URL(frameOf(plain)!.getAttribute('src')!).searchParams.has('core')).toBe(false);
  });

  it('starts the session when the panel is first opened, from the host page with no credentials and no Origin of its own', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    await toggleLauncher(widget, true);
    await vi.waitFor(() => expect(apiCalls()).toContain('POST /bootstrap'));
    const [bootstrap] = calls;
    expect(bootstrap.body).toEqual({ widgetKey: 'acme.key' });
    expect(bootstrap.init).toMatchObject({ credentials: 'omit', method: 'POST' });
    expect(Object.keys(bootstrap.init.headers as object).map((h) => h.toLowerCase())).not.toContain('origin');
    expect(apiCalls().filter((c) => c === 'POST /bootstrap')).toHaveLength(1);
    await toggleLauncher(widget, false);
    await toggleLauncher(widget, true);
    expect(apiCalls().filter((c) => c === 'POST /bootstrap')).toHaveLength(1);
  });

  it('sends the host’s token to the API as the Keycloak bearer, and never to the panel', async () => {
    const getToken = vi.fn<GetToken>(async () => 'kc.jwt.token');
    const widget = await mount(options(CORE_ATTRIBUTES(), getToken));
    const { panel, posted } = await openPanel(widget);
    await vi.waitFor(() => expect(calls[0]?.init.headers).toMatchObject({ Authorization: 'Bearer kc.jwt.token' }));
    getToken.mockClear();
    await fromPanel(widget, panel, { type: 'token-request' });
    await fromPanel(widget, panel, { type: 'auth-refresh' });
    expect(getToken).not.toHaveBeenCalled();
    expect(postedMessages(posted).map((m) => m?.type)).not.toContain('auth');
    expect(JSON.stringify(posted.mock.calls)).not.toContain('kc.jwt.token');
  });

  it('gives a panel that was ready before the first open (prewarmed) the session once the chat is opened', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    shadow(widget).querySelector('.dock')!.dispatchEvent(new Event('pointerenter'));
    await settle(widget);
    const { panel, posted } = attachPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' }); // ready before any bridge exists
    expect(calls).toEqual([]);

    await toggleLauncher(widget, true);
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' }));
  });

  it('gives the panel the session state once it is ready', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    const { panel, posted } = await openPanel(widget);
    await vi.waitFor(() => expect(apiCalls()).toContain('GET /conversations'));
    await fromPanel(widget, panel, { type: 'ready' });
    const types = postedMessages(posted).map((m) => m?.type);
    expect(types).toEqual(expect.arrayContaining(['chat-session', 'chat-state', 'chat-messages']));
    expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' });
  });

  it('sends what the panel asks to send, opens the conversation with it and shows it back', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' }));
    await fromPanel(widget, panel, { type: 'chat-send', text: 'Where is my order?', clientMessageId: ID });
    await vi.waitFor(() => expect(apiCalls()).toContain('POST /conversations'));
    expect(calls.find((c) => c.path === '/conversations' && c.method === 'POST')!.body).toEqual({ clientMessageId: ID, body: 'Where is my order?' });
    expect(calls.find((c) => c.path === '/conversations' && c.method === 'POST')!.init.headers).toMatchObject({ 'X-Chat-Session': 'tok-1' });
    await vi.waitFor(() => {
      const last = postedMessages(posted).filter((m) => m?.type === 'chat-messages').at(-1);
      expect(last).toMatchObject({ messages: [{ id: expect.any(String), sender: 'own', text: 'Where is my order?' }] });
      expect((last as { messages: { pending?: boolean }[] }).messages[0].pending).toBeUndefined();
    });
    expect(postedMessages(posted)).toContainEqual({ type: 'chat-state', conversation: 'queued', id: expect.any(String) });
  });

  it('closes the conversation when the panel ends the chat, and reads on request', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' }));
    await fromPanel(widget, panel, { type: 'chat-send', text: 'Hi', clientMessageId: ID });
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-state', conversation: 'queued', id: expect.any(String) }));
    const before = apiCalls().filter((c) => c === 'GET /conversations/conv-1').length;
    await fromPanel(widget, panel, { type: 'chat-refresh' });
    await vi.waitFor(() => expect(apiCalls().filter((c) => c === 'GET /conversations/conv-1').length).toBeGreaterThan(before));
    await fromPanel(widget, panel, { type: 'chat-realtime-request' });
    await vi.waitFor(() => expect(apiCalls()).toContain('POST /realtime/token'));
    await fromPanel(widget, panel, { type: 'chat-end' });
    await vi.waitFor(() => expect(apiCalls()).toContain('POST /conversations/conv-1/close'));
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-state', conversation: 'closed', id: expect.any(String) }));
  });

  it('hears the realtime client: live slows the reads down', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await fromPanel(widget, panel, { type: 'chat-live', live: true });
    await fromPanel(widget, panel, { type: 'chat-live', live: false });
    expect(postedMessages(posted)).not.toContainEqual(expect.objectContaining({ type: 'chat-live' }));
  });

it('tells core when the visitor types (the panel’s chat-typing), only once there is a conversation', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' }));
    await fromPanel(widget, panel, { type: 'chat-typing', typing: true });
    expect(apiCalls().filter((c) => c.endsWith('/typing'))).toEqual([]);
    await fromPanel(widget, panel, { type: 'chat-send', text: 'Hi', clientMessageId: ID });
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-state', conversation: 'queued', id: expect.any(String) }));
    await fromPanel(widget, panel, { type: 'chat-typing', typing: true });
    await vi.waitFor(() => expect(apiCalls()).toContain('POST /conversations/conv-1/typing'));
    expect(calls.find((c) => c.path.endsWith('/typing'))!.body).toEqual({ typing: true });
  });

  describe('an agent message while the panel is closed', () => {
    async function closedWithConversation(dataset: Record<string, string> = {}) {
      const widget = await mount(options({ ...CORE_ATTRIBUTES(), ...dataset }));
      const { panel, posted } = await openPanel(widget);
      await fromPanel(widget, panel, { type: 'ready' });
      await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' }));
      await fromPanel(widget, panel, { type: 'chat-send', text: 'Hi', clientMessageId: ID });
      await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-state', conversation: 'queued', id: expect.any(String) }));
      await toggleLauncher(widget, false);
      return { widget, panel };
    }
    const agentSays = async (widget: DsChatWidget, panel: Window) => {
      agentText = 'Hello, how can I help?';
      await fromPanel(widget, panel, { type: 'chat-refresh' });
      await vi.waitFor(() => expect(launcherOf(widget).unread).toBe(1));
    };

    it('counts on the launcher’s badge, plays the chime, and clears the count when the panel opens', async () => {
      const { widget, panel } = await closedWithConversation();
      expect(launcherOf(widget).unread).toBe(0);
      await agentSays(widget, panel);
      await vi.waitFor(() => expect(chime).toHaveBeenCalledTimes(1));
      await toggleLauncher(widget, true);
      expect(launcherOf(widget).unread).toBe(0);
    });

    it('is silent with data-sound="false", but still counts', async () => {
      const { widget, panel } = await closedWithConversation({ sound: 'false' });
      await agentSays(widget, panel);
      await new Promise((done) => setTimeout(done, 20));
      expect(chime).not.toHaveBeenCalled();
    });
  });

  it('stops everything and revokes the session when the widget is removed from the page', async () => {
    const widget = await mount(options(CORE_ATTRIBUTES()));
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    await vi.waitFor(() => expect(postedMessages(posted)).toContainEqual({ type: 'chat-session', status: 'ready' }));
    widget.remove();
    await vi.waitFor(() => expect(apiCalls()).toContain('POST /session/revoke'));
    const settled = calls.length;
    posted.mockClear();
    await fromPanel(widget, panel, { type: 'chat-send', text: 'Too late', clientMessageId: ID });
    await new Promise((done) => setTimeout(done, 20));
    expect(calls).toHaveLength(settled);
    expect(posted).not.toHaveBeenCalled();
  });

  it('does nothing for chat messages without core mode (legacy mode is unchanged)', async () => {
    const widget = await mount(options());
    const { panel, posted } = await openPanel(widget);
    await fromPanel(widget, panel, { type: 'ready' });
    for (const message of [{ type: 'chat-send', text: 'Hi', clientMessageId: ID }, { type: 'chat-end' }, { type: 'chat-refresh' }, { type: 'chat-realtime-request' }, { type: 'chat-live', live: true }] as PanelMessage[]) {
      await fromPanel(widget, panel, message);
    }
    expect(calls).toEqual([]);
    expect(postedMessages(posted).map((m) => m?.type)).not.toContain('chat-session');
  });
});
