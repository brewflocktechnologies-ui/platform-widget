import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_MESSAGES_MAX,
  CHAT_SEND_MAX_LENGTH,
  chatConversationStates,
  chatMessageStatuses,
  chatUnavailableReasons,
  envelope,
  GREET_MESSAGE_MAX_LENGTH,
  isAuthToken,
  listen,
  parseLoaderMessage,
  parsePanelMessage,
  PROTOCOL,
  PROTOCOL_VERSION,
  type LoaderMessage,
  type PanelMessage,
} from '../src/protocol';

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

describe('core mode messages', () => {
  const UUID = '3f2b8c1e-5a4d-4e9b-9c11-0a1b2c3d4e5f';
  const own = { id: UUID, seq: 0, sender: 'own', text: 'Hi', at: 1_700_000_000_000, pending: true };
  const agent = { id: 'm-2', seq: 2, sender: 'other', text: 'Hello!', at: 1_700_000_001_000 };
  const bad = (type: string, fields: Record<string, unknown>) => ({ protocol: PROTOCOL, version: 1, type, ...fields });

  it('round-trips the loader messages', () => {
    for (const message of [
      { type: 'chat-session', status: 'connecting' },
      { type: 'chat-session', status: 'ready' },
      { type: 'chat-session', status: 'ready', name: 'Ada' },
      { type: 'chat-session', status: 'unavailable', reason: 'origin' },
      { type: 'chat-state', conversation: 'with-agent' },
      { type: 'chat-state', conversation: 'queued', id: 'a5d1c2e0-0000-4000-8000-000000000001' },
      { type: 'chat-messages', messages: [] },
      { type: 'chat-messages', messages: chatMessageStatuses.map((status, i) => ({ ...own, id: 'm-' + i, seq: i + 1, pending: undefined, status })).map((m) => JSON.parse(JSON.stringify(m))) },
      { type: 'chat-messages', messages: [agent, own, { ...own, pending: undefined, failed: true }].map((m) => JSON.parse(JSON.stringify(m))) },
      { type: 'chat-realtime', token: 'a.b.c', endpoint: 'wss://realtime.example/connection/websocket', expiresAt: '2026-12-16T10:05:00Z' },
    ] as LoaderMessage[]) {
      expect(parseLoaderMessage(envelope(message))).toEqual(message);
    }
    for (const reason of chatUnavailableReasons) expect(parseLoaderMessage(envelope({ type: 'chat-session', status: 'unavailable', reason }))).toBeDefined();
    for (const conversation of chatConversationStates) expect(parseLoaderMessage(envelope({ type: 'chat-state', conversation }))).toBeDefined();
  });

  it('round-trips the panel messages', () => {
    for (const message of [
      { type: 'chat-send', text: 'Where is my order?', clientMessageId: UUID },
      { type: 'chat-end' },
      { type: 'chat-refresh' },
      { type: 'chat-realtime-request' },
      { type: 'chat-live', live: true },
      { type: 'chat-live', live: false },
      { type: 'chat-typing', typing: true },
      { type: 'chat-typing', typing: false },
    ] as PanelMessage[]) {
      expect(parsePanelMessage(envelope(message))).toEqual(message);
    }
  });

  it.each([
    ['an unknown status', bad('chat-session', { status: 'offline' })],
    ['a status without its field', bad('chat-session', {})],
    ['an unknown reason', bad('chat-session', { status: 'unavailable', reason: 'bored' })],
    ['an undefined reason', bad('chat-session', { status: 'unavailable', reason: undefined })],
    ['an empty name', bad('chat-session', { status: 'ready', name: '' })],
    ['a too long name', bad('chat-session', { status: 'ready', name: 'x'.repeat(81) })],
    ['an extra session field', bad('chat-session', { status: 'ready', html: '<b>' })],
    ['an unknown conversation state', bad('chat-state', { conversation: 'archived' })],
    ['an empty conversation id', bad('chat-state', { conversation: 'queued', id: '' })],
    ['a too long conversation id', bad('chat-state', { conversation: 'queued', id: 'x'.repeat(65) })],
    ['a conversation id that is not text', bad('chat-state', { conversation: 'queued', id: 7 })],
    ['a message with an unknown status', bad('chat-messages', { messages: [{ ...own, status: 'read' }] })],
    ['a message with a status that is not text', bad('chat-messages', { messages: [{ ...own, status: true }] })],
    ['messages that are not a list', bad('chat-messages', { messages: { length: 0 } })],
    ['too many messages', bad('chat-messages', { messages: Array.from({ length: CHAT_MESSAGES_MAX + 1 }, () => agent) })],
    ['a message without text', bad('chat-messages', { messages: [{ id: 'a', seq: 1, sender: 'other', at: 1 }] })],
    ['a message with an unknown sender', bad('chat-messages', { messages: [{ ...agent, sender: 'bot' }] })],
    ['a message with a negative seq', bad('chat-messages', { messages: [{ ...agent, seq: -1 }] })],
    ['a message with a fractional seq', bad('chat-messages', { messages: [{ ...agent, seq: 1.5 }] })],
    ['a message with an extra field', bad('chat-messages', { messages: [{ ...agent, html: '<b>' }] })],
    ['a message with a non-boolean flag', bad('chat-messages', { messages: [{ ...agent, failed: 'yes' }] })],
    ['a message with a too long id', bad('chat-messages', { messages: [{ ...agent, id: 'x'.repeat(65) }] })],
    ['a message item that is not an object', bad('chat-messages', { messages: ['hi'] })],
    ['an over-long received message', bad('chat-messages', { messages: [{ ...agent, text: 'x'.repeat(8193) }] })],
    ['a realtime token with whitespace', bad('chat-realtime', { token: 'a b', endpoint: 'wss://realtime.example', expiresAt: '2026-12-16T10:05:00Z' })],
    ['a realtime endpoint that is not a WebSocket', bad('chat-realtime', { token: 'a.b.c', endpoint: 'https://realtime.example', expiresAt: '2026-12-16T10:05:00Z' })],
    ['a plain ws endpoint on a public host', bad('chat-realtime', { token: 'a.b.c', endpoint: 'ws://realtime.example', expiresAt: '2026-12-16T10:05:00Z' })],
    ['a realtime expiry that is not a date', bad('chat-realtime', { token: 'a.b.c', endpoint: 'wss://realtime.example', expiresAt: 'soon' })],
    ['a panel-only type', bad('chat-send', { text: 'Hi', clientMessageId: UUID })],
  ])('the panel rejects %s', (_case, data) => {
    expect(parseLoaderMessage(data)).toBeUndefined();
  });

  it.each([
    ['a blank text', bad('chat-send', { text: '  ', clientMessageId: UUID })],
    ['a too long text', bad('chat-send', { text: 'x'.repeat(CHAT_SEND_MAX_LENGTH + 1), clientMessageId: UUID })],
    ['a missing id', bad('chat-send', { text: 'Hi' })],
    ['an id that is not a uuid', bad('chat-send', { text: 'Hi', clientMessageId: 'abc' })],
    ['a non-string text', bad('chat-send', { text: 42, clientMessageId: UUID })],
    ['an extra field', bad('chat-send', { text: 'Hi', clientMessageId: UUID, conversationId: UUID })],
    ['an end with a field', bad('chat-end', { force: true })],
    ['a live flag that is not a boolean', bad('chat-live', { live: 'true' })],
    ['a live flag missing', bad('chat-live', {})],
    ['a typing flag that is not a boolean', bad('chat-typing', { typing: 'yes' })],
    ['a typing flag missing', bad('chat-typing', {})],
    ['an extra field on typing', bad('chat-typing', { typing: true, conversationId: 'c' })],
    ['a loader-only type', bad('chat-state', { conversation: 'none' })],
  ])('the loader rejects %s', (_case, data) => {
    expect(parsePanelMessage(data)).toBeUndefined();
  });

  it('accepts the longest send, and ignores properties from the prototype', () => {
    expect(parsePanelMessage(envelope({ type: 'chat-send', text: 'x'.repeat(CHAT_SEND_MAX_LENGTH), clientMessageId: UUID }))).toBeDefined();
    const inherited = Object.assign(Object.create({ clientMessageId: UUID }), { protocol: PROTOCOL, version: 1, type: 'chat-send', text: 'Hi' });
    expect(parsePanelMessage(inherited)).toBeUndefined();
  });

  it('keeps the existing messages strict: no optional fields appeared for them', () => {
    expect(parseLoaderMessage({ protocol: PROTOCOL, version: 1, type: 'mode', mode: 'dark', extra: 1 })).toBeUndefined();
    expect(parseLoaderMessage({ protocol: PROTOCOL, version: 1, type: 'mode' })).toBeUndefined();
  });
});
