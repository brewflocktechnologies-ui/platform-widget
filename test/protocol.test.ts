import { afterEach, describe, expect, it, vi } from 'vitest';
import { envelope, GREET_MESSAGE_MAX_LENGTH, isAuthToken, listen, parseLoaderMessage, parsePanelMessage, PROTOCOL, PROTOCOL_VERSION } from '../src/protocol';

describe('protocol schema', () => {
  it('round-trips every message type', () => {
    expect(parseLoaderMessage(envelope({ type: 'open' }))).toEqual({ type: 'open' });
    expect(parseLoaderMessage(envelope({ type: 'pointer-open' }))).toEqual({ type: 'pointer-open' });
    expect(parseLoaderMessage(envelope({ type: 'mode', mode: 'dark' }))).toEqual({ type: 'mode', mode: 'dark' });
    expect(parseLoaderMessage(envelope({ type: 'auth', token: 'eyJhbGciOi.payload.sig' }))).toEqual({ type: 'auth', token: 'eyJhbGciOi.payload.sig' });
    expect(parsePanelMessage(envelope({ type: 'ready' }))).toEqual({ type: 'ready' });
    expect(parsePanelMessage(envelope({ type: 'close' }))).toEqual({ type: 'close' });
    expect(parsePanelMessage(envelope({ type: 'resize', size: 'large' }))).toEqual({ type: 'resize', size: 'large' });
    expect(parsePanelMessage(envelope({ type: 'token-request' }))).toEqual({ type: 'token-request' });
    expect(parsePanelMessage(envelope({ type: 'auth-refresh' }))).toEqual({ type: 'auth-refresh' });
    expect(parsePanelMessage(envelope({ type: 'visitor-message' }))).toEqual({ type: 'visitor-message' });
    expect(parseLoaderMessage(envelope({ type: 'auth-unavailable' }))).toEqual({ type: 'auth-unavailable' });
    expect(parseLoaderMessage(envelope({ type: 'greet-message', text: 'Where is my order?' }))).toEqual({ type: 'greet-message', text: 'Where is my order?' });
    expect(parseLoaderMessage(envelope({ type: 'greet-message', text: 'x'.repeat(GREET_MESSAGE_MAX_LENGTH) }))).toBeDefined();
    expect(parseLoaderMessage(envelope({ type: 'layout', compact: true }))).toEqual({ type: 'layout', compact: true });
    expect(parseLoaderMessage(envelope({ type: 'layout', compact: false }))).toEqual({ type: 'layout', compact: false });
  });

  it('stamps the protocol name and version', () => {
    expect(envelope({ type: 'open' })).toEqual({ protocol: PROTOCOL, version: PROTOCOL_VERSION, type: 'open' });
  });

  it.each([
    ['not an object', 'open'],
    ['null', null],
    ['an array', [PROTOCOL, PROTOCOL_VERSION, 'open']],
    ['no protocol', { version: 1, type: 'open' }],
    ['another protocol', { protocol: 'other', version: 1, type: 'open' }],
    ['another version', { protocol: PROTOCOL, version: 2, type: 'open' }],
    ['a string version', { protocol: PROTOCOL, version: '1', type: 'open' }],
    ['an unknown type', { protocol: PROTOCOL, version: 1, type: 'eval' }],
    ['an inherited type', { protocol: PROTOCOL, version: 1, type: 'toString' }],
    ['a missing field', { protocol: PROTOCOL, version: 1, type: 'mode' }],
    ['a pointer open with a field', { protocol: PROTOCOL, version: 1, type: 'pointer-open', keyboard: false }],
    ['an invalid mode', { protocol: PROTOCOL, version: 1, type: 'mode', mode: 'purple' }],
    ['an extra field', { protocol: PROTOCOL, version: 1, type: 'open', html: '<img>' }],
    ['an empty token', { protocol: PROTOCOL, version: 1, type: 'auth', token: '' }],
    ['a token with whitespace', { protocol: PROTOCOL, version: 1, type: 'auth', token: 'a b' }],
    ['a non-string token', { protocol: PROTOCOL, version: 1, type: 'auth', token: 42 }],
    ['a panel-only type', { protocol: PROTOCOL, version: 1, type: 'ready' }],
    ['a greet message without text', { protocol: PROTOCOL, version: 1, type: 'greet-message' }],
    ['a blank greet message', { protocol: PROTOCOL, version: 1, type: 'greet-message', text: '   ' }],
    ['a non-string greet message', { protocol: PROTOCOL, version: 1, type: 'greet-message', text: 42 }],
    ['a layout without compact', { protocol: PROTOCOL, version: 1, type: 'layout' }],
    ['a non-boolean layout', { protocol: PROTOCOL, version: 1, type: 'layout', compact: 'yes' }],
    ['a too long greet message', { protocol: PROTOCOL, version: 1, type: 'greet-message', text: 'x'.repeat(GREET_MESSAGE_MAX_LENGTH + 1) }],
    ['a greet message with an extra field', { protocol: PROTOCOL, version: 1, type: 'greet-message', text: 'Hi', send: true }],
  ])('the panel rejects %s', (_case, data) => {
    expect(parseLoaderMessage(data)).toBeUndefined();
  });

  it.each([
    ['an unknown size', { protocol: PROTOCOL, version: 1, type: 'resize', size: 'huge' }],
    ['a pixel size', { protocol: PROTOCOL, version: 1, type: 'resize', size: 384 }],
    ['pixel fields', { protocol: PROTOCOL, version: 1, type: 'resize', inlineSize: 384, blockSize: 576 }],
    ['a loader-only type', { protocol: PROTOCOL, version: 1, type: 'auth', token: 'x' }],
    ['a loader-only greet message', { protocol: PROTOCOL, version: 1, type: 'greet-message', text: 'Hi' }],
    ['a refresh carrying a token', { protocol: PROTOCOL, version: 1, type: 'auth-refresh', token: 'x' }],
  ])('the loader rejects %s', (_case, data) => {
    expect(parsePanelMessage(data)).toBeUndefined();
  });

  it('ignores a polluted Object.prototype: envelope fields must be own properties', () => {
    const proto = Object.prototype as Record<string, unknown>;
    Object.assign(proto, { protocol: PROTOCOL, version: PROTOCOL_VERSION, type: 'close' });
    try {
      expect(parsePanelMessage({})).toBeUndefined();
      expect(parseLoaderMessage({ type: 'mode' })).toBeUndefined();
      expect(parsePanelMessage(envelope({ type: 'ready' }))).toEqual({ type: 'ready' });
    } finally {
      for (const key of ['protocol', 'version', 'type']) delete proto[key];
    }
  });

  it('accepts only bounded, printable tokens', () => {
    expect(isAuthToken('abc.def-ghi_jkl')).toBe(true);
    expect(isAuthToken('x'.repeat(8193))).toBe(false);
    expect(isAuthToken('tab\there')).toBe(false);
    expect(isAuthToken(undefined)).toBe(false);
  });
});

describe('listen', () => {
  let stop: (() => void) | undefined;
  afterEach(() => stop?.());

  const dispatch = (init: MessageEventInit) => window.dispatchEvent(new MessageEvent('message', init));

  it('delivers only valid messages from the expected origin and window', () => {
    const frame = {} as Window;
    const onMessage = vi.fn();
    stop = listen({ origin: 'https://cdn.example', source: () => frame }, parsePanelMessage, onMessage);
    const valid = envelope({ type: 'close' });

    dispatch({ data: valid, origin: 'https://evil.example', source: frame as MessageEventSource });
    dispatch({ data: valid, origin: 'https://cdn.example', source: window });
    dispatch({ data: valid, origin: 'https://cdn.example', source: null });
    dispatch({ data: { ...valid, type: 'nope' }, origin: 'https://cdn.example', source: frame as MessageEventSource });
    expect(onMessage).not.toHaveBeenCalled();

    dispatch({ data: valid, origin: 'https://cdn.example', source: frame as MessageEventSource });
    expect(onMessage).toHaveBeenCalledWith({ type: 'close' });
  });

  it('ignores everything while the expected window does not exist yet', () => {
    const onMessage = vi.fn();
    stop = listen({ origin: 'https://cdn.example', source: () => null }, parsePanelMessage, onMessage);
    dispatch({ data: envelope({ type: 'ready' }), origin: 'https://cdn.example', source: null });
    expect(onMessage).not.toHaveBeenCalled();
  });

  it('stops listening', () => {
    const frame = {} as Window;
    const onMessage = vi.fn();
    listen({ origin: 'https://cdn.example', source: () => frame }, parsePanelMessage, onMessage)();
    dispatch({ data: envelope({ type: 'ready' }), origin: 'https://cdn.example', source: frame as MessageEventSource });
    expect(onMessage).not.toHaveBeenCalled();
  });
});
