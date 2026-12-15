/**
 * The panel's realtime connection (`src/panel/live.ts`) with a fake Centrifuge client: no WebSocket is opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLive, FINAL_DISCONNECT_CODE, RECONNECT_ATTEMPTS, RECONNECT_BASE_MS, TOKEN_TIMEOUT_MS, type LiveClient, type LiveFactory } from '../src/panel/live';
import type { PanelMessage } from '../src/protocol';

const ENDPOINT = 'ws://realtime.platform.localhost/connection/websocket';

class FakeClient implements LiveClient {
  listeners = new Map<string, ((context: unknown) => void)[]>();
  connects = 0;
  disconnects = 0;
  tokens: string[] = [];
  getToken!: () => Promise<string>;
  constructor(
    readonly endpoint: string,
    readonly options: { token: string; getToken: () => Promise<string> },
  ) {
    this.getToken = options.getToken;
  }
  on(event: string, listener: (context: any) => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  }
  connect(): void {
    this.connects++;
  }
  disconnect(): void {
    this.disconnects++;
  }
  setToken(token: string): void {
    this.tokens.push(token);
  }
  emit(event: string, context?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(context);
  }
}

let sent: PanelMessage[];
let client: FakeClient | undefined;
let factory: ReturnType<typeof vi.fn<LiveFactory>>;

const settle = () => vi.advanceTimersByTimeAsync(0);
const types = () => sent.map((m) => m.type);

function start() {
  const live = createLive({ send: (m) => sent.push(m), factory });
  live.accept({ token: 'first.token', endpoint: ENDPOINT });
  return live;
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  client = undefined;
  factory = vi.fn<LiveFactory>(async (endpoint, options) => (client = new FakeClient(endpoint, options)));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the realtime connection', () => {
  it('connects with the token and the address the loader gave, and nothing else is sent yet', async () => {
    start();
    await settle();
    expect(factory).toHaveBeenCalledOnce();
    expect(client!.endpoint).toBe(ENDPOINT);
    expect(client!.options.token).toBe('first.token');
    expect(client!.connects).toBe(1);
    expect(sent).toEqual([]);
  });

  it('opens one connection, however many tokens arrive unasked', async () => {
    const live = start();
    live.accept({ token: 'another', endpoint: ENDPOINT });
    await settle();
    live.accept({ token: 'again', endpoint: ENDPOINT });
    await settle();
    expect(factory).toHaveBeenCalledOnce();
  });

  it('refuses an address that is not a WebSocket address', async () => {
    const live = createLive({ send: (m) => sent.push(m), factory });
    live.accept({ token: 't', endpoint: 'https://realtime.example' });
    live.accept({ token: 't', endpoint: 'ws://realtime.example/x' });
    await settle();
    expect(factory).not.toHaveBeenCalled();
  });

  it('tells the loader when it is live, and when it is not (connecting, disconnected)', async () => {
    start();
    await settle();
    client!.emit('connecting');
    expect(sent).toEqual([]); // not live yet, and the loader was never told otherwise
    client!.emit('connected');
    expect(sent).toEqual([{ type: 'chat-live', live: true }, { type: 'chat-refresh' }]);
    sent.length = 0;
    client!.emit('connected'); // no repeat of the same news (a read is still asked for: pushes may have been missed)
    expect(types()).toEqual(['chat-refresh']);
    sent.length = 0;
    client!.emit('connecting');
    expect(sent).toEqual([{ type: 'chat-live', live: false }]);
    client!.emit('disconnected', { code: 4000, reason: 'x' });
    expect(sent).toEqual([{ type: 'chat-live', live: false }]); // still only once
  });

  it('asks the loader to read again for every push with a type', async () => {
    start();
    await settle();
    client!.emit('publication', { channel: 'c', data: { type: 'message.created', seq: 4 } });
    client!.emit('publication', { channel: 'c', data: { type: 'conversation.updated' } });
    expect(sent).toEqual([{ type: 'chat-refresh' }, { type: 'chat-refresh' }]);
  });

  it.each([
    ['text', 'message.created'],
    ['a list', [{ type: 'message.created' }]],
    ['no type', { seq: 1 }],
    ['a type that is not a string', { type: 7 }],
    ['nothing', undefined],
    ['null', null],
  ])('ignores a push with %s', async (_case, data) => {
    start();
    await settle();
    client!.emit('publication', { channel: 'c', data });
    client!.emit('publication', undefined);
    expect(sent).toEqual([]);
  });

  it('asks the loader for a token when the client needs one, and uses the next chat-realtime as the answer', async () => {
    const live = start();
    await settle();
    const answer = client!.getToken();
    expect(sent).toEqual([{ type: 'chat-realtime-request' }]);
    live.accept({ token: 'second.token', endpoint: ENDPOINT });
    await expect(answer).resolves.toBe('second.token');
    expect(factory).toHaveBeenCalledOnce(); // an answer, not a second connection
  });

  it(`gives up on a token the loader does not send within ${TOKEN_TIMEOUT_MS / 1000} s (the client then retries itself)`, async () => {
    start();
    await settle();
    const answer = client!.getToken();
    const outcome = expect(answer).rejects.toThrow(/no realtime token/);
    await vi.advanceTimersByTimeAsync(TOKEN_TIMEOUT_MS);
    await outcome;
  });

  it('answers only the latest of two requests', async () => {
    const live = start();
    await settle();
    const first = client!.getToken();
    const firstOutcome = expect(first).rejects.toThrow(/replaced/);
    const second = client!.getToken();
    live.accept({ token: 'latest', endpoint: ENDPOINT });
    await firstOutcome;
    await expect(second).resolves.toBe('latest');
  });

  it('after the server ends the connection for good, asks for a fresh token and reconnects after a growing delay', async () => {
    const live = start();
    await settle();
    client!.emit('connected');
    sent.length = 0;
    client!.emit('disconnected', { code: FINAL_DISCONNECT_CODE, reason: 'unauthorized' });
    expect(sent).toEqual([{ type: 'chat-live', live: false }]);
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS - 1);
    expect(types()).not.toContain('chat-realtime-request');
    await vi.advanceTimersByTimeAsync(1);
    expect(types()).toContain('chat-realtime-request');
    live.accept({ token: 'fresh.token', endpoint: ENDPOINT });
    await settle();
    expect(client!.tokens).toEqual(['fresh.token']);
    expect(client!.connects).toBe(2);

    sent.length = 0;
    client!.emit('disconnected', { code: 3500 + 1, reason: 'again' }); // the second one waits twice as long
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS * 2 - 1);
    expect(types()).not.toContain('chat-realtime-request');
    await vi.advanceTimersByTimeAsync(1);
    expect(types()).toContain('chat-realtime-request');
  });

  it('does not reconnect by itself for a code the client retries on its own', async () => {
    start();
    await settle();
    client!.emit('disconnected', { code: 3000 });
    client!.emit('disconnected', { code: 4000 });
    client!.emit('disconnected', { code: 4499 });
    client!.emit('disconnected', {});
    client!.emit('disconnected');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(types()).toEqual([]);
    expect(client!.connects).toBe(1);
  });

  it('treats 4500 and up as final too', async () => {
    start();
    await settle();
    client!.emit('disconnected', { code: 4500 });
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS);
    expect(types()).toContain('chat-realtime-request');
  });

  it('tries again when no token comes for a reconnect, and stops after a few attempts', async () => {
    start();
    await settle();
    client!.emit('connected');
    sent.length = 0;
    client!.emit('disconnected', { code: 3500 });
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(sent.filter((m) => m.type === 'chat-realtime-request')).toHaveLength(RECONNECT_ATTEMPTS);
    expect(client!.connects).toBe(1);
  });

  it('starts counting again after a connection succeeds', async () => {
    const live = start();
    await settle();
    client!.emit('disconnected', { code: 3500 });
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS);
    live.accept({ token: 'fresh', endpoint: ENDPOINT });
    await settle();
    client!.emit('connected');
    sent.length = 0;
    client!.emit('disconnected', { code: 3500 });
    await vi.advanceTimersByTimeAsync(RECONNECT_BASE_MS);
    expect(types()).toContain('chat-realtime-request'); // the first delay again, not the third
  });

  it('keeps the chat polling when the client cannot start', async () => {
    factory.mockRejectedValueOnce(new Error('no module'));
    const live = createLive({ send: (m) => sent.push(m), factory });
    live.accept({ token: 't', endpoint: ENDPOINT });
    await settle();
    expect(console.error).toHaveBeenCalled();
    expect(sent).toEqual([]);
    live.accept({ token: 't2', endpoint: ENDPOINT }); // a new token tries again
    await settle();
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('stops: disconnects, drops pending timers and a client that was still loading', async () => {
    const live = start();
    await settle();
    client!.emit('disconnected', { code: 3500 });
    live.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(client!.disconnects).toBe(1);
    expect(types()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);

    let finish!: (client: LiveClient) => void;
    factory.mockImplementationOnce(() => new Promise<LiveClient>((resolve) => (finish = resolve)));
    const late = createLive({ send: (m) => sent.push(m), factory });
    late.accept({ token: 't', endpoint: ENDPOINT });
    late.stop();
    const stray = new FakeClient(ENDPOINT, { token: 't', getToken: async () => 't' });
    finish(stray);
    await settle();
    expect(stray.connects).toBe(0);
    late.accept({ token: 't', endpoint: ENDPOINT });
    await settle();
    expect(factory).toHaveBeenCalledTimes(2);
  });
});

describe('the default client', () => {
  it('is Centrifuge, built with the address, the token and a token source, and loaded only when a connection is made', async () => {
    const { Centrifuge } = (await import('centrifuge')) as unknown as typeof import('./stubs/centrifuge'); // the stub (see vitest.config.ts)
    Centrifuge.created.length = 0;
    const live = createLive({ send: (m) => sent.push(m) });
    live.accept({ token: 't', endpoint: 'https://not-a-websocket.example' });
    await settle();
    expect(Centrifuge.created).toHaveLength(0);
    live.accept({ token: 'real.token', endpoint: ENDPOINT });
    await settle();
    expect(Centrifuge.created).toHaveLength(1);
    expect(Centrifuge.created[0]).toMatchObject({ endpoint: ENDPOINT, options: { token: 'real.token', getToken: expect.any(Function) }, client: { connected: true } });
    live.stop();
    expect(Centrifuge.created[0].client.connected).toBe(false);
  });
});

describe('typing and receipt pushes', () => {
  it('routes a typing push to onTyping, never to a read', async () => {
    const typing: unknown[] = [];
    const live = createLive({ send: (m) => sent.push(m), factory, onTyping: (e) => typing.push(e) });
    live.accept({ token: 'first.token', endpoint: ENDPOINT });
    await settle();
    client!.emit('publication', { channel: 'c', data: { eventId: 'e1', type: 'typing', conversationId: 'conv-1', typing: true } });
    client!.emit('publication', { channel: 'c', data: { eventId: 'e2', type: 'typing', conversationId: 'conv-1', typing: false } });
    expect(typing).toEqual([{ conversationId: 'conv-1', typing: true }, { conversationId: 'conv-1', typing: false }]);
    expect(sent).toEqual([]);
  });

  it.each([
    ['no conversation', { type: 'typing', typing: true }],
    ['an empty conversation id', { type: 'typing', conversationId: '', typing: true }],
    ['an over-long conversation id', { type: 'typing', conversationId: 'x'.repeat(65), typing: true }],
    ['a typing flag that is not a boolean', { type: 'typing', conversationId: 'conv-1', typing: 'yes' }],
    ['no typing flag', { type: 'typing', conversationId: 'conv-1' }],
  ])('ignores a typing push with %s', async (_case, data) => {
    const typing: unknown[] = [];
    const live = createLive({ send: (m) => sent.push(m), factory, onTyping: (e) => typing.push(e) });
    live.accept({ token: 'first.token', endpoint: ENDPOINT });
    await settle();
    client!.emit('publication', { channel: 'c', data });
    expect(typing).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('asks for a read on a receipt update, for either kind', async () => {
    start();
    await settle();
    client!.emit('publication', { channel: 'c', data: { eventId: 'e1', type: 'receipt.updated', conversationId: 'conv-1', seq: 4, kind: 'read' } });
    client!.emit('publication', { channel: 'c', data: { eventId: 'e2', type: 'receipt.updated', conversationId: 'conv-1', seq: 5, kind: 'delivered' } });
    expect(sent).toEqual([{ type: 'chat-refresh' }, { type: 'chat-refresh' }]);
  });

  it.each([
    ['an unknown kind', { type: 'receipt.updated', conversationId: 'conv-1', seq: 4, kind: 'seen' }],
    ['a fractional seq', { type: 'receipt.updated', conversationId: 'conv-1', seq: 1.5, kind: 'read' }],
    ['no seq', { type: 'receipt.updated', conversationId: 'conv-1', kind: 'read' }],
    ['no conversation', { type: 'receipt.updated', seq: 4, kind: 'read' }],
  ])('ignores a receipt update with %s', async (_case, data) => {
    start();
    await settle();
    client!.emit('publication', { channel: 'c', data });
    expect(sent).toEqual([]);
  });

  it('works without an onTyping listener', async () => {
    start();
    await settle();
    client!.emit('publication', { channel: 'c', data: { type: 'typing', conversationId: 'conv-1', typing: true } });
    expect(sent).toEqual([]);
  });
});
