/**
 * The conversation panel (`src/panel/panel.ts`). It starts on import (top-level
 * await), so each test re-imports it (`vi.resetModules`) into a fresh `<body>`,
 * with its own URL query and host origin, and removes the window/document
 * listeners it added afterwards.
 *
 * `@ds/lit/define` is mocked out: the chat components stay undefined elements,
 * which is all the panel's own logic needs (the attributes it renders, the
 * events it listens for). Their rendering is covered by the `@ds/lit` browser
 * tests, and the whole panel in a real frame by the embed-fixture e2e (AT-15).
 * The parent window is a light-DOM iframe's window, so `postMessage` to the
 * host and messages from it go through real windows.
 */
import type { DsChatComposer } from '@brewflocktechnologies-ui/lit-components';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { envelope, parsePanelMessage, type LoaderMessage, type PanelMessage } from '../src/protocol';

vi.mock('@brewflocktechnologies-ui/lit-components/define', () => ({}));

const PANEL_BASE = `${location.origin}/`;
const SESSION_URL = `${PANEL_BASE}api/embed/session`;
const SESSION = { sessionId: 'sid-1', tenant: 'acme', sub: 'user-1', name: 'Ada Lovelace', expiresIn: 900 };

let hosts = 0;
let fetchMock: MockInstance<typeof fetch>;
let errors: MockInstance<typeof console.error>;
let sessionResponse: () => Response;
const removeListeners: (() => void)[] = [];

/** Records listeners the panel adds, so `afterEach` can remove them (a re-import adds new ones). */
function trackListeners(target: EventTarget): void {
  const add = target.addEventListener.bind(target);
  vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
    add(type, listener, options);
    removeListeners.push(() => target.removeEventListener(type, listener, options));
  });
}

interface Panel {
  origin: string;
  parent: Window;
  posted: MockInstance<Window['postMessage']>;
}

interface StartOptions {
  query?: Record<string, string>;
  /** Leave the panel unframed (`window.parent === window`). */
  unframed?: boolean;
  /** Fire `error` instead of `load` on the tokens.css link. */
  tokensFail?: boolean;
}

/** Loads the panel as if framed by a host page on a new origin. */
async function startPanel({ query = {}, unframed = false, tokensFail = false }: StartOptions = {}): Promise<Panel> {
  const origin = `https://shop${++hosts}.example`;
  const search = new URLSearchParams({ system: 'acme', version: '2026.11.3', mode: 'light', origin, ...query });
  history.replaceState(null, '', `/embed/v1/panel.html?${search}`);
  const frame = document.createElement('iframe');
  frame.className = 'parent-stand-in';
  document.body.append(frame);
  const parent = frame.contentWindow!;
  const posted = vi.spyOn(parent, 'postMessage').mockImplementation(() => {});
  if (!unframed) vi.stubGlobal('parent', parent);

  const loaded = import('../src/panel/panel');
  if (!unframed) {
    await vi.waitFor(() => expect(tokensLink()).not.toBeNull());
    tokensLink()!.dispatchEvent(new Event(tokensFail ? 'error' : 'load'));
  }
  await loaded;
  return { origin, parent, posted };
}

const tokensLink = () => document.head.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
const $ = <E extends Element = HTMLElement>(selector: string) => document.querySelector<E>(selector);
const main = () => $('main.panel')!;
const composer = () => $<DsChatComposer>('ds-chat-composer');
const statusText = () => $('p.status')?.textContent ?? '';

/** What the panel posted to the host page, after checking each named the host's exact origin. */
function postedTo(panel: Panel): (PanelMessage | undefined)[] {
  return panel.posted.mock.calls.map(([data, targetOrigin]) => {
    expect(targetOrigin).toBe(panel.origin);
    return parsePanelMessage(data);
  });
}

async function fromHost(panel: Panel, message: LoaderMessage, from: { origin?: string; source?: Window } = {}): Promise<void> {
  window.dispatchEvent(new MessageEvent('message', { data: envelope(message), origin: from.origin ?? panel.origin, source: from.source ?? panel.parent }));
  await flush();
}

/** jsdom's Blob has no `text()`. */
function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

const flush = () => new Promise((done) => setTimeout(done, 0));

function bubbles() {
  return [...document.querySelectorAll('ds-message-bubble')].map((b) => ({
    sender: b.getAttribute('sender'),
    author: b.getAttribute('author'),
    text: b.textContent?.trim(),
  }));
}

async function fire(selector: string, type: string, detail?: unknown): Promise<void> {
  const target = $(selector);
  expect(target, selector).not.toBeNull();
  target!.dispatchEvent(new CustomEvent(type, { detail, bubbles: true }));
  await flush();
}

async function signIn(panel: Panel): Promise<void> {
  await fromHost(panel, { type: 'auth', token: 'header.payload.signature' });
  await vi.waitFor(() => expect(main().dataset.auth).toBe('authenticated'));
}

async function startChat(panel: Panel): Promise<void> {
  await signIn(panel);
  await fire('ds-welcome-card', 'ds-start');
}

const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

beforeEach(() => {
  vi.resetModules();
  document.body = document.createElement('body');
  trackListeners(window);
  trackListeners(document);
  sessionResponse = () => Response.json(SESSION);
  fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = input instanceof URL ? input.href : String(input);
    return url === SESSION_URL ? sessionResponse() : new Response('', { status: 404 });
  });
  errors = vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  for (const remove of removeListeners.splice(0)) remove();
  tokensLink()?.remove();
  for (const attribute of ['data-ds-system', 'data-ds-mode', 'dir']) document.documentElement.removeAttribute(attribute);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('startup', () => {
  it('refuses to run outside a frame', async () => {
    const panel = await startPanel({ unframed: true });
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: '[ds-chat] the panel only runs inside the chat widget' }));
    expect(tokensLink()).toBeNull();
    expect(panel.posted).not.toHaveBeenCalled();
  });

  it('refuses a parent whose real origin is not the claimed one', async () => {
    vi.spyOn(document, 'referrer', 'get').mockReturnValue('https://evil.example/page');
    vi.stubGlobal('parent', document.body.appendChild(document.createElement('iframe')).contentWindow);
    history.replaceState(null, '', '/embed/v1/panel.html?system=acme&version=2026.11.3&mode=light&origin=https://shop.example');
    await import('../src/panel/panel');
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: '[ds-chat] parent origin https://evil.example is not https://shop.example' }));
    expect(tokensLink()).toBeNull();
  });

  it('refuses invalid URL parameters', async () => {
    vi.stubGlobal('parent', document.body.appendChild(document.createElement('iframe')).contentWindow);
    history.replaceState(null, '', '/embed/v1/panel.html?system=acme&version=2026.11.3&mode=sepia&origin=https://shop.example');
    await import('../src/panel/panel');
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: '[ds-chat] invalid mode "sepia"' }));
    expect(tokensLink()).toBeNull();
  });

  it('selects the system on <html>, links its tokens.css, then tells the host it is ready', async () => {
    const panel = await startPanel({ query: { mode: 'dark', dir: 'rtl' } });
    const root = document.documentElement;
    expect([root.dataset.dsSystem, root.dataset.dsMode, root.dir]).toEqual(['acme', 'dark', 'rtl']);
    expect(tokensLink()!.href).toBe(`${PANEL_BASE}ds/acme/2026.11.3/tokens.css`);
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${PANEL_BASE}ds/acme/2026.11.3/manifest.json`);
    expect(postedTo(panel)).toEqual([{ type: 'ready' }, { type: 'resize', size: 'regular' }, { type: 'token-request' }]);
    expect(main().dataset.view).toBe('welcome');
    expect(main().dataset.auth).toBe('connecting');
    expect(statusText()).toBe('Connecting…');
    expect($('input[type="file"]')?.hidden).toBe(true);
  });

  it("gives the welcome card the snippet's background and its custom colours per mode, and nothing else", async () => {
    const css = () =>
      [
        ...[...(document.adoptedStyleSheets ?? [])].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)),
        ...[...document.querySelectorAll('style[data-ds-embed="welcome-colors"]')].map((style) => style.textContent ?? ''),
      ].join('\n');
    await startPanel({ query: { welcomeFill: 'solid', welcomeColors: 'custom', welcomeTop: '#0095ff', welcomeBottom: '#7ed0ff', welcomeTopDark: '#003a66' } });
    expect($('ds-welcome-card')!.getAttribute('fill')).toBe('solid');
    const rules = css();
    expect(rules).toMatch(/\[data-ds-mode=["']light["']\] ds-welcome-card \{[^}]*--ds-color-brand-background: #0095ff[^}]*--ds-color-brand-background-gradient-end: #7ed0ff/);
    expect(rules).toMatch(/\[data-ds-mode=["']dark["']\] ds-welcome-card \{[^}]*--ds-color-brand-background: #003a66[^}]*--ds-color-brand-background-gradient-end: #003a66/);
    expect(rules).not.toMatch(/ds-chat-panel|:root|html \{/);
  });

  it("leaves the welcome card on the design system's colours by default", async () => {
    await startPanel();
    expect($('ds-welcome-card')!.getAttribute('fill')).toBe('gradient');
    const own = [...document.querySelectorAll('style[data-ds-embed="welcome-colors"]')].map((style) => style.textContent).join('');
    const adopted = [...(document.adoptedStyleSheets ?? [])].flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)).join('');
    expect(own + adopted).not.toContain('ds-welcome-card');
  });

  it('stops when its tokens.css cannot load', async () => {
    const panel = await startPanel({ tokensFail: true });
    expect(errors).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('could not load') }));
    expect(panel.posted).not.toHaveBeenCalled();
    expect($('main')).toBeNull();
  });

  it('logs a welcome icon outside the registry and shows none', async () => {
    await startPanel({ query: { welcomeIcon: 'no-such-icon', welcomeStartIcon: 'nope-icon' } });
    expect(errors).toHaveBeenCalledWith('[ds-chat] data-welcome-icon "no-such-icon" is not a registry icon; showing none.');
    expect(errors).toHaveBeenCalledWith('[ds-chat] data-welcome-start-icon "nope-icon" is not a registry icon; showing "send".');
    expect($('ds-welcome-card')!.getAttribute('icon')).toBe('');
    expect($('ds-welcome-card')!.getAttribute('start-icon')).toBe('send');
  });
});

describe('host messages and the session', () => {
  it('exchanges the host’s token at the session endpoint and greets the visitor by first name', async () => {
    const panel = await startPanel();
    await signIn(panel);
    const [url, init] = fetchMock.mock.calls.find(([input]) => String(input) === SESSION_URL)!;
    expect(String(url)).toBe(SESSION_URL);
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer header.payload.signature');
    expect(JSON.parse(String(init?.body))).toEqual({ origin: panel.origin, system: 'acme' });
    expect($('ds-welcome-card')!.getAttribute('heading')).toBe('Hi Ada 👋');
    expect($('p.status')).toBeNull();
  });

  it('says sign-in is required when the host has no token', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'auth-unavailable' });
    expect(main().dataset.auth).toBe('unauthenticated');
    expect(statusText()).toBe('Sign-in required');
    expect($('ds-welcome-card')!.getAttribute('heading')).toBe('Hi there 👋');
  });

  it('asks the host for a fresh token when the session endpoint rejects one', async () => {
    sessionResponse = () => new Response('{"error":"invalid_token"}', { status: 401 });
    const panel = await startPanel();
    await fromHost(panel, { type: 'auth', token: 'stale.jwt.token' });
    await vi.waitFor(() => expect(postedTo(panel)).toContainEqual({ type: 'auth-refresh' }));
    expect(main().dataset.auth).toBe('connecting');
  });

  it('ignores messages from another origin, another window or outside the protocol', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'auth', token: 'header.payload.signature' }, { origin: 'https://evil.example' });
    await fromHost(panel, { type: 'auth', token: 'header.payload.signature' }, { source: window });
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'auth', token: 'x.y.z' }, origin: panel.origin, source: panel.parent }));
    await flush();
    expect(fetchMock.mock.calls.map(([input]) => String(input))).not.toContain(SESSION_URL);
    expect(main().dataset.auth).toBe('connecting');
  });

  it('limits the welcome card’s lines and the composer’s message length when asked (data-welcome-clamp, data-max-length)', async () => {
    const panel = await startPanel({ query: { welcomeClamp: 'true', maxLength: '280' } });
    expect($('ds-welcome-card')!.hasAttribute('clamp')).toBe(true);
    await startChat(panel);
    expect(composer()!.maxLength).toBe(280);
  });

  it('drops the welcome card’s shadow when asked (data-window-flat)', async () => {
    await startPanel({ query: { windowFlat: 'true' } });
    expect($('ds-welcome-card')!.hasAttribute('data-flat')).toBe(true);
  });

  it('sets no limits by default', async () => {
    const panel = await startPanel();
    expect($('ds-welcome-card')!.hasAttribute('clamp')).toBe(false);
    await startChat(panel);
    expect(composer()!.maxLength).toBeUndefined();
  });

  it('switches the colour mode on <html> without reloading', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'mode', mode: 'dark' });
    expect(document.documentElement.dataset.dsMode).toBe('dark');
  });

  it('moves focus in when opened: to the welcome card, or the composer in a conversation', async () => {
    const panel = await startPanel();
    const card = $('ds-welcome-card')!;
    const focusCard = vi.spyOn(card, 'focus');
    await fromHost(panel, { type: 'open' });
    expect(focusCard).toHaveBeenCalled();

    await startChat(panel);
    const focusComposer = vi.spyOn(composer()!, 'focus');
    await fromHost(panel, { type: 'open' });
    expect(focusComposer).toHaveBeenCalled();
  });

  it('opened with a pointer, leaves the start button unfocused (no focus ring on a button not tabbed to); the composer still takes focus', async () => {
    const panel = await startPanel();
    const card = $('ds-welcome-card')!;
    // A control still focused from before (Firefox gives the frame's last focused control its focus back): a pointer
    // open lets go of it.
    const earlier = document.body.appendChild(document.createElement('button'));
    earlier.focus();
    expect(document.activeElement).toBe(earlier);
    const focusCard = vi.spyOn(card, 'focus');
    await fromHost(panel, { type: 'pointer-open' });
    expect(focusCard).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
    earlier.remove();

    await startChat(panel);
    const focusComposer = vi.spyOn(composer()!, 'focus');
    await fromHost(panel, { type: 'pointer-open' });
    expect(focusComposer).toHaveBeenCalled();
  });
});

describe('conversation', () => {
  it('starts from the welcome card with the agent’s greeting and quick replies', async () => {
    const panel = await startPanel({ query: { agentName: 'Grace', presence: 'online', brand: 'Acme' } });
    await startChat(panel);
    expect(main().dataset.view).toBe('chat');
    expect(bubbles()).toEqual([{ sender: 'other', author: 'Grace', text: 'Hi! How can we help you today?' }]);
    expect($('ds-quick-replies')).not.toBeNull();
    const header = $('ds-chat-header')!;
    expect(header.getAttribute('heading')).toBe('Acme');
    expect(header.getAttribute('status')).toBe('Grace · Online');
    expect(header.getAttribute('presence')).toBe('online');
    expect(composer()!.hasAttribute('disabled')).toBe(false);
    expect(composer()!.getAttribute('placeholder')).toBe('Write a message…');
  });

  it('sends the visitor’s messages, telling the host about the first one only', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('ds-chat-composer', 'ds-send', { text: 'Hello' });
    await fire('ds-chat-composer', 'ds-send', { text: '   ' });
    await fire('ds-chat-composer', 'ds-send', { text: 'Anyone there?' });
    expect(bubbles().slice(1)).toEqual([
      { sender: 'own', author: 'Ada Lovelace', text: 'Hello' },
      { sender: 'own', author: 'Ada Lovelace', text: 'Anyone there?' },
    ]);
    expect(postedTo(panel).filter((m) => m?.type === 'visitor-message')).toHaveLength(1);
    expect($('ds-quick-replies')).toBeNull();
  });

  it('suggests the quick replies of data-quick-replies', async () => {
    const panel = await startPanel({ query: { quickReplies: 'Pricing|Billing, invoices' } });
    await startChat(panel);
    expect($<HTMLElement & { replies: string[] }>('ds-quick-replies')!.replies).toEqual(['Pricing', 'Billing, invoices']);
  });

  it('suggests no quick replies when data-quick-replies is empty', async () => {
    const panel = await startPanel({ query: { quickReplies: '' } });
    await startChat(panel);
    expect(bubbles()).toHaveLength(1);
    expect($('ds-quick-replies')).toBeNull();
  });

  it('shows the welcome card’s logo image and team avatars (data-welcome-logo, data-welcome-team, -photos)', async () => {
    await startPanel({
      query: { brand: 'Acme', welcomeLogo: 'https://acme.example/logo.svg', welcomeTeam: 'Sarah Chen|Omar Haddad', welcomeTeamPhotos: 'https://acme.example/sarah.jpg' },
    });
    const card = $<HTMLElement & { avatars: { name: string; src?: string }[] }>('ds-welcome-card')!;
    const logo = card.querySelector('img[slot="logo"]')!;
    expect(logo.getAttribute('src')).toBe('https://acme.example/logo.svg');
    expect(logo.getAttribute('alt')).toBe('Acme logo');
    expect(card.avatars).toEqual([{ name: 'Sarah Chen', src: 'https://acme.example/sarah.jpg' }, { name: 'Omar Haddad' }]);
    expect(card.getAttribute('avatars-label')).toBe('Acme team');
  });

  it('has no logo image or avatars by default', async () => {
    await startPanel();
    const card = $<HTMLElement & { avatars: unknown[] }>('ds-welcome-card')!;
    expect(card.querySelector('img')).toBeNull();
    expect(card.avatars).toEqual([]);
  });

  it('sends a quick reply as the visitor’s message', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('ds-quick-replies', 'ds-quick-reply', { value: 'Track my order' });
    expect(bubbles().at(-1)).toEqual({ sender: 'own', author: 'Ada Lovelace', text: 'Track my order' });
  });

  it('keeps the composer disabled and sends nothing while signed out', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'auth-unavailable' });
    await fire('ds-welcome-card', 'ds-start');
    expect(composer()!.hasAttribute('disabled')).toBe(true);
    expect(composer()!.getAttribute('placeholder')).toBe('Sign-in required');
    expect($('ds-quick-replies')).toBeNull();
    await fire('ds-chat-composer', 'ds-send', { text: 'Hello' });
    expect(bubbles()).toHaveLength(1);
    expect(postedTo(panel)).not.toContainEqual({ type: 'visitor-message' });
  });

  it('opens straight on the conversation without the welcome card', async () => {
    const panel = await startPanel({ query: { welcome: 'false' } });
    expect(main().dataset.view).toBe('chat');
    expect($('ds-welcome-card')).toBeNull();
    expect(bubbles()).toHaveLength(1);
    expect(postedTo(panel)[0]).toEqual({ type: 'ready' });
  });

  it('shows a dismissible consent note above the conversation', async () => {
    const panel = await startPanel({ query: { consent: 'Chats are recorded.' } });
    await startChat(panel);
    expect($('ds-consent-banner')!.textContent?.trim()).toBe('Chats are recorded.');
    const focusList = vi.spyOn($('ds-message-list')!, 'focus');
    await fire('ds-consent-banner', 'ds-dismiss');
    expect($('ds-consent-banner')).toBeNull();
    expect(focusList).toHaveBeenCalled();
  });

  it('the consent note is dismissed for one conversation: a new chat shows it again (as the Studio preview does)', async () => {
    const panel = await startPanel({ query: { consent: 'Chats are recorded.', welcome: 'false' } });
    await signIn(panel);
    await fire('ds-consent-banner', 'ds-dismiss');
    expect($('ds-consent-banner')).toBeNull();
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'end' });
    await fire('ds-confirm-dialog', 'ds-confirm');
    await fire('ds-chat-status', 'ds-start-new');
    expect($('ds-consent-banner')!.textContent?.trim()).toBe('Chats are recorded.');
  });

  it('shows a plain "Powered by" footer without a link', async () => {
    await startPanel({ query: { poweredBy: 'Acme Chat' } });
    expect($('ds-chat-footer')!.textContent?.trim()).toBe('Powered by Acme Chat');
    expect($('ds-chat-footer a')).toBeNull();
  });

  it('shows a "Powered by" footer, linked when data-powered-by-link is set', async () => {
    await startPanel({ query: { poweredBy: 'Acme Chat', poweredByLink: 'https://acme.example/' } });
    const link = $<HTMLAnchorElement>('ds-chat-footer a')!;
    expect([link.href, link.target, link.rel, link.textContent]).toEqual(['https://acme.example/', '_blank', 'noopener noreferrer', 'Acme Chat']);
  });
});

describe('greeting message from the host page', () => {
  it('skips the welcome card and sends it once signed in', async () => {
    const panel = await startPanel();
    await signIn(panel);
    await fromHost(panel, { type: 'greet-message', text: '  Where is my order?  ' });
    expect(main().dataset.view).toBe('chat');
    expect(bubbles().at(-1)).toEqual({ sender: 'own', author: 'Ada Lovelace', text: 'Where is my order?' });
    expect(postedTo(panel)).toContainEqual({ type: 'visitor-message' });
  });

  it('waits for the session when it arrives first', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'greet-message', text: 'Hello from the greeting' });
    expect(bubbles()).toHaveLength(1); // only the agent's greeting so far
    await signIn(panel);
    await vi.waitFor(() => expect(bubbles().at(-1)?.text).toBe('Hello from the greeting'));
  });

  it('leaves it in the composer when the visitor is signed out', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'auth-unavailable' });
    await fromHost(panel, { type: 'greet-message', text: 'Hello from the greeting' });
    expect(composer()!.value).toBe('Hello from the greeting');
    expect(bubbles()).toHaveLength(1);
  });
});

describe('header, popups and closing', () => {
  it('asks the host to close from the header, the welcome card and Escape', async () => {
    const panel = await startPanel();
    await fire('ds-welcome-card', 'ds-close');
    escape();
    await startChat(panel);
    await fire('ds-chat-header', 'ds-close');
    expect(postedTo(panel).filter((m) => m?.type === 'close')).toHaveLength(3);
  });

  it('leaves Escape to a popup that handled it', async () => {
    const panel = await startPanel();
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    event.preventDefault();
    document.dispatchEvent(event);
    expect(postedTo(panel)).not.toContainEqual({ type: 'close' });
  });

  it('expands and collapses through the host, back to regular on a new chat', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('ds-chat-header', 'ds-expand-toggle', { expanded: true });
    expect($('ds-chat-header')!.hasAttribute('expanded')).toBe(true);
    expect(postedTo(panel).at(-1)).toEqual({ type: 'resize', size: 'large' });

    // End the chat, then start a new one: the welcome view has no collapse control.
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'end' });
    await fire('ds-confirm-dialog', 'ds-confirm');
    await fire('ds-chat-status', 'ds-start-new');
    expect(postedTo(panel).at(-1)).toEqual({ type: 'resize', size: 'regular' });
    expect(main().dataset.view).toBe('welcome');
  });

  it('has no expand on a phone-sized screen (compact): an expanded panel goes back to regular', async () => {
    const panel = await startPanel();
    await startChat(panel);
    expect($('ds-chat-header')!.hasAttribute('expandable')).toBe(true);
    await fire('ds-chat-header', 'ds-expand-toggle', { expanded: true });

    await fromHost(panel, { type: 'layout', compact: true });
    expect($('ds-chat-header')!.hasAttribute('expandable')).toBe(false);
    expect($('ds-chat-header')!.hasAttribute('expanded')).toBe(false);
    expect(postedTo(panel).at(-1)).toEqual({ type: 'resize', size: 'regular' });

    await fromHost(panel, { type: 'layout', compact: false });
    expect($('ds-chat-header')!.hasAttribute('expandable')).toBe(true);
  });

  it('ends the chat after confirming in the options menu, then starts over', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('.options', 'click');
    const menu = $('ds-menu[slot="header-overlay"]')!;
    expect([...menu.querySelectorAll('ds-menu-item')].map((item) => item.getAttribute('value'))).toEqual(['transcript', 'end']);

    await fire('ds-menu', 'ds-select', { value: 'end' });
    expect($('ds-confirm-dialog')!.hasAttribute('open')).toBe(true);
    await fire('ds-confirm-dialog', 'ds-confirm');
    expect(main().dataset.view).toBe('closed');
    expect(bubbles()).toHaveLength(0); // the closed view shows the status, not the conversation
    expect($('ds-confirm-dialog')!.hasAttribute('open')).toBe(false);

    await fire('ds-chat-status', 'ds-start-new');
    expect(main().dataset.view).toBe('welcome');
    await fire('ds-welcome-card', 'ds-start');
    expect(bubbles()).toEqual([{ sender: 'other', author: 'Support', text: 'Hi! How can we help you today?' }]);
  });

  it('starts a new chat straight away after ending one without the welcome card', async () => {
    const panel = await startPanel({ query: { welcome: 'false' } });
    await signIn(panel);
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'end' });
    await fire('ds-confirm-dialog', 'ds-confirm');
    await fire('ds-chat-status', 'ds-start-new');
    expect(main().dataset.view).toBe('chat');
    expect(bubbles()).toHaveLength(1);
  });

  it('keeps the chat when ending is cancelled, returning focus to the options button', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'end' });
    const focusOptions = vi.spyOn($('.options')!, 'focus');
    await fire('ds-confirm-dialog', 'ds-cancel');
    expect($('ds-confirm-dialog')!.hasAttribute('open')).toBe(false);
    expect(main().dataset.view).toBe('chat');
    expect(focusOptions).toHaveBeenCalled();
  });

  it('has no options button when the menu would be empty', async () => {
    const panel = await startPanel({ query: { transcript: 'false', endChat: 'false' } });
    await startChat(panel);
    expect($('.options')).toBeNull();
  });

  it('closes an open popup on Escape instead of the panel, and toggles it from its trigger', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('.options', 'click');
    expect($('ds-menu')).not.toBeNull();
    await fire('.options', 'click');
    expect($('ds-menu')).toBeNull();

    await fire('.options', 'click');
    escape();
    await flush();
    expect($('ds-menu')).toBeNull();
    expect(postedTo(panel)).not.toContainEqual({ type: 'close' });
  });

  it('closes a menu on its ds-close and returns lost focus to its trigger', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('.options', 'click');
    const focusOptions = vi.spyOn($('.options')!, 'focus');
    await fire('ds-menu', 'ds-close');
    expect($('ds-menu')).toBeNull();
    expect(focusOptions).toHaveBeenCalled(); // focus was on <body>, so it goes back to the trigger
  });

  it('downloads the conversation as a plain-text transcript', async () => {
    const created: Blob[] = [];
    const revokeObjectURL = vi.fn();
    // jsdom has no object URLs.
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: (blob: Blob) => {
        created.push(blob);
        return 'blob:transcript';
      },
      revokeObjectURL,
    }));
    const clicked: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    const panel = await startPanel();
    await startChat(panel);
    await fire('ds-chat-composer', 'ds-send', { text: 'Hello' });
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'transcript' });

    expect(clicked).toEqual([{ href: 'blob:transcript', download: 'chat-transcript.txt' }]);
    expect(created[0].type).toBe('text/plain');
    const lines = (await readText(created[0])).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^\[.+\] Support: Hi! How can we help you today\?$/);
    expect(lines[1]).toMatch(/^\[.+\] Ada Lovelace: Hello$/);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:transcript');
  });
});

describe('composer tools', () => {
  it('opens the emoji picker and inserts the chosen emoji', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('ds-chat-composer', 'ds-emoji-toggle');
    expect(composer()!.hasAttribute('emoji-open')).toBe(true);
    const insertText = vi.fn();
    composer()!.insertText = insertText;
    await fire('ds-emoji-picker', 'ds-emoji', { emoji: '🎉' });
    expect(insertText).toHaveBeenCalledWith('🎉');
    expect($('ds-emoji-picker')).toBeNull();
  });

  it('opens the attach menu, whose image item opens the file picker', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await fire('ds-chat-composer', 'ds-attach');
    const menu = $('ds-menu[slot="overlay"]')!;
    expect(menu.getAttribute('label')).toBe('Attach');
    const pick = vi.spyOn($<HTMLInputElement>('input[type="file"]')!, 'click').mockImplementation(() => {});
    await fire('ds-menu[slot="overlay"]', 'ds-select', { value: 'image' });
    expect(pick).toHaveBeenCalled();
  });

  async function choose(file: File | undefined): Promise<void> {
    const input = $<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: file ? [file] : [], configurable: true });
    input.dispatchEvent(new Event('change'));
    await flush();
  }

  it('crops a chosen picture and sends it', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await choose(new File(['png bytes'], 'photo.png', { type: 'image/png' }));
    await vi.waitFor(() => expect($('ds-image-cropper')!.hasAttribute('open')).toBe(true));
    expect($('ds-image-cropper')!.getAttribute('src')).toMatch(/^data:image\/png;base64,/);

    await fire('ds-image-cropper', 'ds-crop', { dataUrl: 'data:image/png;base64,Y3JvcHBlZA==' });
    expect($('ds-image-cropper')!.hasAttribute('open')).toBe(false);
    const sent = [...document.querySelectorAll('ds-message-bubble')].at(-1)!;
    expect(sent.getAttribute('sender')).toBe('own');
    expect(sent.querySelector('img[slot="attachment"]')?.getAttribute('src')).toBe('data:image/png;base64,Y3JvcHBlZA==');
    expect(postedTo(panel)).toContainEqual({ type: 'visitor-message' });
  });

  it('sends nothing when cropping is cancelled', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await choose(new File(['png bytes'], 'photo.png', { type: 'image/png' }));
    await vi.waitFor(() => expect($('ds-image-cropper')!.hasAttribute('open')).toBe(true));
    await fire('ds-image-cropper', 'ds-cancel');
    expect($('ds-image-cropper')!.hasAttribute('open')).toBe(false);
    expect(bubbles()).toHaveLength(1);
  });

  it.each([
    ['a file that is not a picture', () => new File(['text'], 'notes.txt', { type: 'text/plain' }), 'Only pictures can be sent'],
    [
      'a picture over 10 MB',
      () => Object.defineProperty(new File(['x'], 'huge.png', { type: 'image/png' }), 'size', { value: 10 * 1024 * 1024 + 1 }),
      'Pictures can be up to 10 MB',
    ],
  ])('refuses %s with a note in the conversation', async (_case, file, note) => {
    const panel = await startPanel();
    await startChat(panel);
    await choose(file());
    expect(bubbles().at(-1)).toEqual({ sender: 'system', author: '', text: note });
    expect($('ds-image-cropper')!.hasAttribute('open')).toBe(false);
  });

  it('says so when a picture cannot be read', async () => {
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      this.dispatchEvent(new ProgressEvent('error'));
    });
    const panel = await startPanel();
    await startChat(panel);
    await choose(new File(['png bytes'], 'photo.png', { type: 'image/png' }));
    expect(bubbles().at(-1)).toEqual({ sender: 'system', author: '', text: 'That picture could not be opened' });
    expect($('ds-image-cropper')!.hasAttribute('open')).toBe(false);
  });

  it('does nothing when the file picker is dismissed', async () => {
    const panel = await startPanel();
    await startChat(panel);
    await choose(undefined);
    expect(bubbles()).toHaveLength(1);
  });
});

describe('core mode (the chat backend)', () => {
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const message = (id: string, sender: 'own' | 'other' | 'system', text: string, extra: Record<string, unknown> = {}) => ({ id, seq: 1, sender, text, at: 1_700_000_000_000, ...extra });
  const startCore = (query: Record<string, string> = {}) => startPanel({ query: { core: '1', ...query } });
  const ready = (panel: Panel) => fromHost(panel, { type: 'chat-session', status: 'ready' });
  const withMessages = (panel: Panel, messages: ReturnType<typeof message>[]) => fromHost(panel, { type: 'chat-messages', messages } as LoaderMessage);
  const sentToLoader = (panel: Panel) => postedTo(panel).filter((m) => m?.type === 'chat-send');

  it('asks nothing of the host’s session: no token request, no session endpoint', async () => {
    const panel = await startCore();
    expect(postedTo(panel)).toEqual([{ type: 'ready' }, { type: 'resize', size: 'regular' }]);
    expect(main().dataset.auth).toBe('connecting');
    expect(statusText()).toBe('Connecting…');
    await fromHost(panel, { type: 'auth', token: 'header.payload.signature' }); // not for core mode
    await fromHost(panel, { type: 'auth-unavailable' });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).not.toContain(SESSION_URL);
    expect(main().dataset.auth).toBe('connecting');
  });

  it('ignores the chat messages when it is not in core mode', async () => {
    const panel = await startPanel();
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    expect(main().dataset.auth).toBe('connecting');
  });

  it('enables the composer once the loader says the session is ready, and greets by name when told it', async () => {
    const panel = await startCore();
    await fire('ds-welcome-card', 'ds-start');
    expect(composer()!.hasAttribute('disabled')).toBe(true);
    expect(composer()!.getAttribute('placeholder')).toBe('Connecting…');
    await fromHost(panel, { type: 'chat-session', status: 'ready', name: 'Ada Lovelace' });
    expect(main().dataset.auth).toBe('authenticated');
    expect(composer()!.hasAttribute('disabled')).toBe(false);
    expect(composer()!.getAttribute('placeholder')).toBe('Write a message…');
    expect(statusText()).toBe('');
  });

  it.each([
    ['origin', 'This chat is not available from this site'],
    ['disabled', 'Chat is turned off'],
    ['sign-in', 'Sign-in required'],
    ['busy', 'Busy: try again in a minute'],
    ['error', 'Chat could not connect'],
  ] as const)('says why the chat is unavailable: %s', async (reason, text) => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-session', status: 'unavailable', reason });
    await fire('ds-welcome-card', 'ds-start');
    expect(main().dataset.auth).toBe('unauthenticated');
    expect(statusText()).toBe(text);
    expect(composer()!.hasAttribute('disabled')).toBe(true);
    expect(composer()!.getAttribute('placeholder')).toBe(text);
    await fire('ds-chat-composer', 'ds-send', { text: 'Hello' });
    expect(sentToLoader(panel)).toEqual([]);
  });

  it('shows the loader’s messages, the agent under its brand name, with a greeting bubble only while there are none', async () => {
    const panel = await startCore({ agentName: 'Grace' });
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    expect(bubbles()).toEqual([{ sender: 'other', author: 'Grace', text: 'Hi! How can we help you today?' }]);
    await withMessages(panel, [message('a', 'own', 'Where is my order?'), message('b', 'other', 'Let me look.', { seq: 2 })]);
    expect(bubbles()).toEqual([
      { sender: 'own', author: 'You', text: 'Where is my order?' },
      { sender: 'other', author: 'Grace', text: 'Let me look.' },
    ]);
    await withMessages(panel, [message('a', 'own', 'Where is my order?'), message('b', 'other', 'Let me look.', { seq: 2 }), message('c', 'other', 'Found it.', { seq: 3 })]);
    expect(bubbles().map((b) => b.text)).toEqual(['Where is my order?', 'Let me look.', 'Found it.']);
    await withMessages(panel, []);
    expect(bubbles()).toHaveLength(1);
  });

  it('names the visitor on their own messages when the loader gave a name', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-session', status: 'ready', name: 'Ada' });
    await fire('ds-welcome-card', 'ds-start');
    await withMessages(panel, [message('a', 'own', 'Hi')]);
    expect(bubbles()[0]).toMatchObject({ sender: 'own', author: 'Ada' });
  });

  it('says so under an own message that was not sent', async () => {
    const panel = await startCore();
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    await withMessages(panel, [message('a', 'own', 'Hello', { seq: 0, failed: true })]);
    expect(bubbles()).toEqual([
      { sender: 'own', author: 'You', text: 'Hello' },
      { sender: 'system', author: '', text: 'This message was not sent' },
    ]);
  });

  it('sends with chat-send, a fresh id each time, and shows nothing until the loader says so', async () => {
    const panel = await startCore();
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    await fire('ds-chat-composer', 'ds-send', { text: '  Hello  ' });
    await fire('ds-chat-composer', 'ds-send', { text: '   ' });
    await fire('ds-chat-composer', 'ds-send', { text: 'Anyone there?' });
    const sends = sentToLoader(panel) as { text: string; clientMessageId: string }[];
    expect(sends.map((m) => m.text)).toEqual(['Hello', 'Anyone there?']);
    expect(sends[0].clientMessageId).toMatch(UUID);
    expect(sends[1].clientMessageId).toMatch(UUID);
    expect(sends[0].clientMessageId).not.toBe(sends[1].clientMessageId);
    expect(postedTo(panel).filter((m) => m?.type === 'visitor-message')).toHaveLength(1);
    expect(bubbles()).toHaveLength(1); // still only the greeting: the list is the loader's
    expect($('ds-quick-replies')).toBeNull();
  });

  it('sends a quick reply, and offers none once the conversation has messages', async () => {
    const panel = await startCore({ quickReplies: 'Track my order|Talk to a human' });
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    expect($('ds-quick-replies')).not.toBeNull();
    await fire('ds-quick-replies', 'ds-quick-reply', { value: 'Track my order' });
    expect(sentToLoader(panel)).toEqual([{ type: 'chat-send', text: 'Track my order', clientMessageId: expect.stringMatching(UUID) }]);
    expect($('ds-quick-replies')).toBeNull();
  });

  it('has no attach control, and holds messages to what core takes', async () => {
    const panel = await startCore(); // no data-max-length: the composer still stops at what core takes
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    expect(composer()!.hasAttribute('attachments')).toBe(false);
    expect(composer()!.maxLength).toBe(2000);
  });

  it('keeps the attach control in legacy mode', async () => {
    const panel = await startPanel();
    await startChat(panel);
    expect(composer()!.hasAttribute('attachments')).toBe(true);
  });

  it('keeps a smaller message limit the snippet set', async () => {
    const panel = await startCore({ maxLength: '280' });
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    expect(composer()!.maxLength).toBe(280);
  });

  it('sends the host page’s greeting message once the session is ready', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'greet-message', text: '  Where is my order?  ' });
    expect(main().dataset.view).toBe('chat');
    expect(sentToLoader(panel)).toEqual([]);
    await ready(panel);
    await vi.waitFor(() => expect(sentToLoader(panel)).toEqual([{ type: 'chat-send', text: 'Where is my order?', clientMessageId: expect.stringMatching(UUID) }]));
  });

  it('keeps the greeting message in the composer when the chat is unavailable', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-session', status: 'unavailable', reason: 'busy' });
    await fromHost(panel, { type: 'greet-message', text: 'Hello from the greeting' });
    expect(composer()!.value).toBe('Hello from the greeting');
    expect(sentToLoader(panel)).toEqual([]);
  });

  it('shows the closed view when the chat was closed (by the agent), and a new chat starts empty', async () => {
    const panel = await startCore();
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    await fromHost(panel, { type: 'chat-state', conversation: 'with-agent' });
    await withMessages(panel, [message('a', 'own', 'Hi'), message('b', 'other', 'Hello', { seq: 2 })]);
    await fromHost(panel, { type: 'chat-state', conversation: 'closed' });
    expect(main().dataset.view).toBe('closed');

    await fire('ds-chat-status', 'ds-start-new');
    expect(main().dataset.view).toBe('welcome');
    await fire('ds-welcome-card', 'ds-start');
    // The loader still holds the old list until the next message: the panel does not show it.
    expect(bubbles()).toEqual([{ sender: 'other', author: 'Support', text: 'Hi! How can we help you today?' }]);
    await fire('ds-chat-composer', 'ds-send', { text: 'A new question' });
    await withMessages(panel, [message('n', 'own', 'A new question', { seq: 0, pending: true })]);
    expect(bubbles()).toEqual([{ sender: 'own', author: 'You', text: 'A new question' }]);
    expect(sentToLoader(panel)).toHaveLength(1);
  });

  it('ignores a closed state that arrives while no chat is shown', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-state', conversation: 'closed' });
    expect(main().dataset.view).toBe('welcome');
  });

  it('opens on the conversation when the loader resumed one (a signed-in customer’s), skipping the welcome card', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-state', conversation: 'queued' });
    expect(main().dataset.view).toBe('chat');
    await withMessages(panel, [message('a', 'own', 'Earlier question')]);
    expect(bubbles()).toEqual([{ sender: 'own', author: 'You', text: 'Earlier question' }]);
    expect($('ds-quick-replies')).toBeNull();
  });

  it('ends the chat through the loader after confirming, with no local line, and shows the closed view', async () => {
    const panel = await startCore();
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    await withMessages(panel, [message('a', 'own', 'Hi')]);
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'end' });
    expect(postedTo(panel)).not.toContainEqual({ type: 'chat-end' }); // not before the visitor confirms
    await fire('ds-confirm-dialog', 'ds-confirm');
    expect(postedTo(panel)).toContainEqual({ type: 'chat-end' });
    expect(main().dataset.view).toBe('closed');
    await fire('ds-chat-status', 'ds-start-new');
    await fire('ds-welcome-card', 'ds-start');
    expect(bubbles().map((b) => b.text)).toEqual(['Hi! How can we help you today?']);
  });

  it('downloads the shown messages as the transcript', async () => {
    const created: Blob[] = [];
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: (blob: Blob) => (created.push(blob), 'blob:transcript'), revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const panel = await startCore({ agentName: 'Grace' });
    await ready(panel);
    await fire('ds-welcome-card', 'ds-start');
    await withMessages(panel, [message('a', 'own', 'Hello'), message('b', 'other', 'Hi there', { seq: 2 }), message('c', 'own', 'Oops', { seq: 0, failed: true })]);
    await fire('.options', 'click');
    await fire('ds-menu', 'ds-select', { value: 'transcript' });
    const lines = (await readText(created[0])).split('\n');
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^\[.+\] You: Hello$/);
    expect(lines[1]).toMatch(/^\[.+\] Grace: Hi there$/);
    expect(lines[3]).toBe('— This message was not sent');
  });

  it('opens the realtime connection with the loader’s token (a Centrifuge client, built here only)', async () => {
    const { Centrifuge } = (await import('centrifuge')) as unknown as typeof import('./stubs/centrifuge'); // the stub (see vitest.config.ts)
    Centrifuge.created.length = 0;
    const panel = await startCore();
    await ready(panel);
    const endpoint = 'ws://realtime.platform.localhost/connection/websocket';
    await fromHost(panel, { type: 'chat-realtime', token: 'rt.token', endpoint, expiresAt: '2026-12-16T10:05:00Z' });
    await vi.waitFor(() => expect(Centrifuge.created).toHaveLength(1));
    expect(Centrifuge.created[0]).toMatchObject({ endpoint, options: { token: 'rt.token' }, client: { connected: true } });
    // A second token that nobody asked for does not open a second connection.
    await fromHost(panel, { type: 'chat-realtime', token: 'rt.token.2', endpoint, expiresAt: '2026-12-16T10:10:00Z' });
    expect(Centrifuge.created).toHaveLength(1);
  });

  it('does not open a connection for a realtime message when it is not in core mode', async () => {
    const { Centrifuge } = (await import('centrifuge')) as unknown as typeof import('./stubs/centrifuge'); // the stub (see vitest.config.ts)
    Centrifuge.created.length = 0;
    const panel = await startPanel();
    await fromHost(panel, { type: 'chat-realtime', token: 'rt.token', endpoint: 'ws://realtime.platform.localhost/x', expiresAt: '2026-12-16T10:05:00Z' });
    await flush();
    expect(Centrifuge.created).toHaveLength(0);
  });

  it('still asks the host to close from the header and Escape', async () => {
    const panel = await startCore();
    await ready(panel);
    await fire('ds-welcome-card', 'ds-close');
    escape();
    expect(postedTo(panel).filter((m) => m?.type === 'close')).toHaveLength(2);
  });
});

describe('conversation status in core mode', () => {
  const startCore = () => startPanel({ query: { core: '1' } });
  const region = () => $('p.conversation-status')!;
  const state = (panel: Panel, conversation: 'none' | 'queued' | 'with-agent' | 'closed') => fromHost(panel, { type: 'chat-state', conversation });

  it('says waiting while queued, then that an agent has joined, and nothing once closed', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    const live = region(); // there before it has text, so a screen reader hears the change
    expect([live.getAttribute('role'), live.textContent]).toEqual(['status', '']);
    await state(panel, 'queued');
    expect(region().textContent).toBe('Waiting for an agent');
    await state(panel, 'with-agent');
    expect(region().textContent).toBe('An agent has joined');
    await state(panel, 'queued');
    expect(region().textContent).toBe('Waiting for an agent');
    await state(panel, 'closed');
    expect(main().dataset.view).toBe('closed');
    expect(region().textContent).toBe('');
    await fire('ds-chat-status', 'ds-start-new');
    await fire('ds-welcome-card', 'ds-start');
    expect(region().textContent).toBe('');
    expect(region()).toBe(live);
  });

  it('keeps quiet while the session is not ready, and shows the state again after it is', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    await state(panel, 'with-agent');
    await fromHost(panel, { type: 'chat-session', status: 'unavailable', reason: 'error' });
    expect(region().textContent).toBe('');
    await fromHost(panel, { type: 'chat-session', status: 'connecting' });
    expect(region().textContent).toBe('');
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    expect(region().textContent).toBe('An agent has joined');
    await state(panel, 'none');
    expect(region().textContent).toBe('');
  });

  it('has no conversation status in legacy mode', async () => {
    const panel = await startPanel();
    await startChat(panel);
    expect($('p.conversation-status')).toBeNull();
  });
});

describe('ticks and typing in core mode', () => {
  const message = (id: string, sender: 'own' | 'other', seq: number, extra: Record<string, unknown> = {}) => ({ id, seq, sender, text: id, at: 1_700_000_000_000, ...extra });
  const startCore = (query: Record<string, string> = {}) => startPanel({ query: { core: '1', ...query } });
  const withMessages = (panel: Panel, messages: ReturnType<typeof message>[]) => fromHost(panel, { type: 'chat-messages', messages } as LoaderMessage);
  const typingPosts = (panel: Panel) => postedTo(panel).filter((m) => m?.type === 'chat-typing');
  const indicator = () => $('ds-typing-indicator');

  async function chatting(query: Record<string, string> = {}) {
    const { Centrifuge } = (await import('centrifuge')) as unknown as typeof import('./stubs/centrifuge');
    Centrifuge.created.length = 0;
    const panel = await startCore(query);
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    await fire('ds-welcome-card', 'ds-start');
    await fromHost(panel, { type: 'chat-state', conversation: 'with-agent', id: 'conv-1' });
    await fromHost(panel, { type: 'chat-realtime', token: 'rt.token', endpoint: 'ws://realtime.platform.localhost/connection/websocket', expiresAt: '2026-12-16T10:05:00Z' });
    await vi.waitFor(() => expect(Centrifuge.created).toHaveLength(1));
    const push = (data: unknown) => Centrifuge.created[0].client.emit('publication', { channel: 'c', data });
    return { panel, push };
  }

  const ticks = () => [...document.querySelectorAll('ds-message-bubble[sender="own"]')].map((b) => [b.getAttribute('delivery'), b.getAttribute('delivery-label')]);

  it('shows the ticks of own messages: sending while pending, sent, delivered, and seen (read, spoken as Seen)', async () => {
    const panel = await startCore();
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    await fire('ds-welcome-card', 'ds-start');
    await withMessages(panel, [
      message('a', 'own', 1, { status: 'seen' }),
      message('b', 'own', 2, { status: 'delivered' }),
      message('c', 'own', 3, { status: 'sent' }),
      message('d', 'own', 0, { pending: true }),
      message('e', 'other', 4),
    ]);
    expect(ticks()).toEqual([['read', 'Seen'], ['delivered', null], ['sent', null], ['sending', null]]);
    expect(document.querySelector('ds-message-bubble[sender="other"]')!.hasAttribute('delivery')).toBe(false);
  });

  it('shows no ticks when data-delivery-ticks is off', async () => {
    const panel = await startCore({ deliveryTicks: 'false' });
    await fromHost(panel, { type: 'chat-session', status: 'ready' });
    await fire('ds-welcome-card', 'ds-start');
    await withMessages(panel, [message('a', 'own', 1, { status: 'seen' })]);
    expect(ticks()).toEqual([[null, null]]);
  });

  it('shows the typing indicator, named for the agent, when the agent types in this conversation, and hides it on typing:false', async () => {
    const { push } = await chatting({ agentName: 'Grace' });
    expect(indicator()).toBeNull();
    push({ eventId: 'e1', type: 'typing', conversationId: 'conv-1', typing: true });
    expect(indicator()!.getAttribute('label')).toBe('Grace is typing…');
    push({ eventId: 'e2', type: 'typing', conversationId: 'conv-1', typing: false });
    expect(indicator()).toBeNull();
  });

  it('ignores typing in another conversation', async () => {
    const { push } = await chatting();
    push({ eventId: 'e1', type: 'typing', conversationId: 'conv-other', typing: true });
    expect(indicator()).toBeNull();
  });

  it('ignores typing when the setting is off', async () => {
    const { push } = await chatting({ typingIndicator: 'false' });
    push({ eventId: 'e1', type: 'typing', conversationId: 'conv-1', typing: true });
    expect(indicator()).toBeNull();
  });

  it('drops the indicator after 6 s without a fresh typing:true, and a fresh one keeps it', async () => {
    const { push } = await chatting();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      push({ type: 'typing', conversationId: 'conv-1', typing: true });
      vi.advanceTimersByTime(6000 - 1000);
      push({ type: 'typing', conversationId: 'conv-1', typing: true });
      vi.advanceTimersByTime(6000 - 1);
      expect(indicator()).not.toBeNull();
      vi.advanceTimersByTime(1);
      expect(indicator()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hides the indicator when an agent message arrives, and not for the visitor’s own', async () => {
    const { panel, push } = await chatting();
    await withMessages(panel, [message('a', 'other', 1)]);
    push({ type: 'typing', conversationId: 'conv-1', typing: true });
    await withMessages(panel, [message('a', 'other', 1), message('b', 'own', 2, { status: 'sent' })]);
    expect(indicator()).not.toBeNull();
    await withMessages(panel, [message('a', 'other', 1), message('b', 'own', 2), message('c', 'other', 3)]);
    expect(indicator()).toBeNull();
  });

  it('routes a typing push to the indicator and not to a read; a receipt push asks for a read', async () => {
    const { panel, push } = await chatting();
    const refreshes = () => postedTo(panel).filter((m) => m?.type === 'chat-refresh').length;
    const before = refreshes();
    push({ type: 'typing', conversationId: 'conv-1', typing: true });
    expect(refreshes()).toBe(before);
    push({ type: 'receipt.updated', conversationId: 'conv-1', seq: 2, kind: 'read' });
    expect(refreshes()).toBe(before + 1);
  });

  it('tells the loader when the visitor types (on each edit) and when the draft is empty again, and when the message is sent', async () => {
    const { panel } = await chatting();
    await fire('ds-chat-composer', 'ds-draft-change', { text: 'H' });
    await fire('ds-chat-composer', 'ds-draft-change', { text: 'Hi' });
    expect(typingPosts(panel)).toEqual([{ type: 'chat-typing', typing: true }, { type: 'chat-typing', typing: true }]);
    await fire('ds-chat-composer', 'ds-draft-change', { text: '  ' });
    await fire('ds-chat-composer', 'ds-draft-change', { text: '' });
    expect(typingPosts(panel).map((m) => m!.typing)).toEqual([true, true, false]);
    await fire('ds-chat-composer', 'ds-draft-change', { text: 'Again' });
    await fire('ds-chat-composer', 'ds-send', { text: 'Again' });
    expect(typingPosts(panel).map((m) => m!.typing)).toEqual([true, true, false, true, false]);
  });

  it('tells the loader nothing about typing when the setting is off', async () => {
    const { panel } = await chatting({ typingIndicator: 'false' });
    await fire('ds-chat-composer', 'ds-draft-change', { text: 'Hi' });
    expect(typingPosts(panel)).toEqual([]);
  });
});
