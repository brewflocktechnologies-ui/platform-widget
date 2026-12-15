import { describe, expect, it, vi } from 'vitest';
import { CoreClient, CoreError, type FetchLike } from '../src/chat/client';

const API = 'http://api.platform.localhost';
const BASE = `${API}/api/v1/chat/widget`;
const ID = '3f2b8c1e-5a4d-4e9b-9c11-0a1b2c3d4e5f';
const SESSION = { sessionToken: 'tok-1', expiresAt: '2026-12-16T10:00:00Z', contactId: 'c-1', authenticated: false };
const CONVERSATION = { id: 'conv-1', lifecycle: 'OPEN', handlingState: 'QUEUED', lastMessageSeq: 1 };
const MESSAGE = { id: 'm-1', conversationId: 'conv-1', seq: 1, senderType: 'CUSTOMER', clientMessageId: ID, body: 'Hi', createdAt: '2026-12-16T09:00:00Z' };

type Call = { url: string; init: RequestInit & { headers: Record<string, string> } };

function setup(answer: (call: Call) => Response | Promise<Response> = () => Response.json(SESSION, { status: 201 })) {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    const call = { url, init: init as Call['init'] };
    calls.push(call);
    return answer(call);
  };
  return { calls, client: new CoreClient({ api: API, widgetKey: 'acme.key', fetch }) };
}

describe('CoreClient', () => {
  it('starts a session: POST /bootstrap with the key, no session header, no credentials, no Origin of its own', async () => {
    const { client, calls } = setup();
    const session = await client.bootstrap({ displayName: 'Ada' });
    expect(session).toEqual({ sessionToken: 'tok-1', expiresAt: Date.parse(SESSION.expiresAt), contactId: 'c-1', authenticated: false });
    const [{ url, init }] = calls;
    expect(url).toBe(`${BASE}/bootstrap`);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ widgetKey: 'acme.key', displayName: 'Ada' });
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(init).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error' });
    expect(Object.keys(init.headers).map((h) => h.toLowerCase())).not.toContain('origin');
    expect(client.hasSession).toBe(true);
  });

  it('sends a signed-in customer’s Keycloak token as the bearer', async () => {
    const { client, calls } = setup();
    await client.bootstrap({ bearer: 'kc.jwt.token' });
    expect(calls[0].init.headers.Authorization).toBe('Bearer kc.jwt.token');
  });

  it('sends the session token on every later call, and a renewal presents the old one', async () => {
    const { client, calls } = setup((call) => (call.url.endsWith('/bootstrap') ? Response.json({ ...SESSION, sessionToken: `tok-${calls.length}` }, { status: 201 }) : Response.json({ items: [] })));
    await client.bootstrap();
    await client.conversations();
    expect(calls[1].init.headers['X-Chat-Session']).toBe('tok-1');
    await client.bootstrap({ renew: true });
    expect(calls[2].init.headers['X-Chat-Session']).toBe('tok-1');
    await client.conversations();
    expect(calls[3].init.headers['X-Chat-Session']).toBe('tok-3');
    await client.bootstrap(); // a plain start presents nothing
    expect(calls[4].init.headers['X-Chat-Session']).toBeUndefined();
  });

  it('calls the conversation endpoints with the documented paths, queries and bodies', async () => {
    const { client, calls } = setup(({ url, init }) => {
      if (url.endsWith('/bootstrap')) return Response.json(SESSION, { status: 201 });
      if (url.endsWith('/messages') && init.method === 'GET' ) return Response.json({ items: [MESSAGE], lastMessageSeq: 1, hasMore: false });
      if (url.includes('/messages?')) return Response.json({ items: [MESSAGE], lastMessageSeq: 1, hasMore: true });
      if (url.endsWith('/messages')) return Response.json(MESSAGE, { status: 201 });
      if (url.endsWith('/read-cursor')) return Response.json({ lastReadSeq: 1 });
      if (url.endsWith('/conversations') && init.method === 'GET') return Response.json({ items: [CONVERSATION] });
      return Response.json(CONVERSATION, { status: 201 });
    });
    await client.bootstrap();
    expect(await client.conversations()).toEqual([{ id: 'conv-1', lifecycle: 'OPEN', handlingState: 'QUEUED', lastMessageSeq: 1, peerLastReadSeq: 0, peerLastDeliveredSeq: 0 }]);
    expect((await client.createConversation(ID, 'Hello')).id).toBe('conv-1');
    expect((await client.conversation('conv-1')).lifecycle).toBe('OPEN');
    expect(await client.messages('conv-1', 7, 50)).toEqual({ items: [{ id: 'm-1', seq: 1, sender: 'CUSTOMER', clientMessageId: ID, body: 'Hi', at: Date.parse(MESSAGE.createdAt) }], lastMessageSeq: 1, hasMore: true });
    expect((await client.sendMessage('conv-1', ID, 'Again')).body).toBe('Hi');
    await client.markRead('conv-1', 5);
    await client.close('conv-1');
    const seen = calls.slice(1).map(({ url, init }) => [init.method, url.slice(BASE.length), init.body ? JSON.parse(String(init.body)) : undefined]);
    expect(seen).toEqual([
      ['GET', '/conversations', undefined],
      ['POST', '/conversations', { clientMessageId: ID, body: 'Hello' }],
      ['GET', '/conversations/conv-1', undefined],
      ['GET', '/conversations/conv-1/messages?afterSeq=7&limit=50', undefined],
      ['POST', '/conversations/conv-1/messages', { clientMessageId: ID, body: 'Again' }],
      ['PUT', '/conversations/conv-1/read-cursor', { lastReadSeq: 5 }],
      ['POST', '/conversations/conv-1/close', undefined],
    ]);
  });

  it('reads the other side’s cursors from a conversation (missing or invalid: 0)', async () => {
    const answers = [{ ...CONVERSATION, peerLastReadSeq: 3, peerLastDeliveredSeq: 5 }, CONVERSATION, { ...CONVERSATION, peerLastReadSeq: -1, peerLastDeliveredSeq: '2' }];
    const { client } = setup(({ url }) => (url.endsWith('/bootstrap') ? Response.json(SESSION, { status: 201 }) : Response.json(answers.shift())));
    await client.bootstrap();
    expect(await client.conversation('conv-1')).toMatchObject({ peerLastReadSeq: 3, peerLastDeliveredSeq: 5 });
    expect(await client.conversation('conv-1')).toMatchObject({ peerLastReadSeq: 0, peerLastDeliveredSeq: 0 });
    expect(await client.conversation('conv-1')).toMatchObject({ peerLastReadSeq: 0, peerLastDeliveredSeq: 0 });
  });

  it('puts the delivered cursor and posts typing, with their bodies, and takes the empty 204', async () => {
    const { client, calls } = setup(({ url }) => {
      if (url.endsWith('/bootstrap')) return Response.json(SESSION, { status: 201 });
      return url.endsWith('/typing') ? new Response(null, { status: 204 }) : Response.json({ conversationId: 'conv-1', lastDeliveredSeq: 4 });
    });
    await client.bootstrap();
    await expect(client.markDelivered('conv-1', 4)).resolves.toBeUndefined();
    await expect(client.typing('conv-1', true)).resolves.toBeUndefined();
    await expect(client.typing('conv-1', false)).resolves.toBeUndefined();
    expect(calls.slice(1).map(({ url, init }) => [init.method, url.slice(BASE.length), JSON.parse(String(init.body)), init.headers['X-Chat-Session']])).toEqual([
      ['PUT', '/conversations/conv-1/delivered-cursor', { lastDeliveredSeq: 4 }, 'tok-1'],
      ['POST', '/conversations/conv-1/typing', { typing: true }, 'tok-1'],
      ['POST', '/conversations/conv-1/typing', { typing: false }, 'tok-1'],
    ]);
  });

  it('reports a refused delivered cursor with the problem code', async () => {
    const { client } = setup(({ url }) => (url.endsWith('/bootstrap') ? Response.json(SESSION, { status: 201 }) : Response.json({ code: 'CHAT_CURSOR_OUT_OF_RANGE' }, { status: 422 })));
    await client.bootstrap();
    await expect(client.markDelivered('conv-1', 99)).rejects.toMatchObject({ status: 422, code: 'CHAT_CURSOR_OUT_OF_RANGE' });
  });

  it('keeps the same clientMessageId when the caller retries the same text', async () => {
    let n = 0;
    const { client, calls } = setup(({ url }) => {
      if (url.endsWith('/bootstrap')) return Response.json(SESSION, { status: 201 });
      return ++n === 1 ? new Response('', { status: 503 }) : Response.json(MESSAGE, { status: n === 2 ? 200 : 201 });
    });
    await client.bootstrap();
    await expect(client.sendMessage('conv-1', ID, 'Hi')).rejects.toMatchObject({ status: 503 });
    await client.sendMessage('conv-1', ID, 'Hi');
    expect(calls.slice(1).map((c) => JSON.parse(String(c.init.body)))).toEqual([
      { clientMessageId: ID, body: 'Hi' },
      { clientMessageId: ID, body: 'Hi' },
    ]);
  });

  it('asks for a realtime token', async () => {
    const { client, calls } = setup(({ url }) =>
      url.endsWith('/bootstrap') ? Response.json(SESSION, { status: 201 }) : Response.json({ token: 'rt', expiresAt: '2026-12-16T10:05:00Z', channels: ['c'], endpoint: 'ws://realtime.platform.localhost/connection/websocket' }),
    );
    await client.bootstrap();
    expect(await client.realtimeToken()).toEqual({ token: 'rt', expiresAt: '2026-12-16T10:05:00Z', endpoint: 'ws://realtime.platform.localhost/connection/websocket' });
    expect(calls[1].url).toBe(`${BASE}/realtime/token`);
    expect(calls[1].init.method).toBe('POST');
  });

  it('revokes the session (204) and forgets the token', async () => {
    const { client, calls } = setup(({ url }) => (url.endsWith('/revoke') ? new Response(null, { status: 204 }) : Response.json(SESSION, { status: 201 })));
    await client.revoke(); // nothing to revoke: no call
    expect(calls).toHaveLength(0);
    await client.bootstrap();
    await client.revoke();
    expect(calls[1]).toMatchObject({ url: `${BASE}/session/revoke`, init: { method: 'POST', keepalive: true } });
    expect(client.hasSession).toBe(false);
  });

  it('turns a problem response into an error with its status and code', async () => {
    const problem = { type: 'about:blank', title: 'Forbidden', status: 403, code: 'CHAT_ORIGIN_NOT_ALLOWED', detail: 'This origin is not allowed' };
    const { client } = setup(() => new Response(JSON.stringify(problem), { status: 403, headers: { 'Content-Type': 'application/problem+json' } }));
    const error = await client.bootstrap().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CoreError);
    expect(error).toMatchObject({ status: 403, code: 'CHAT_ORIGIN_NOT_ALLOWED', message: 'This origin is not allowed' });
  });

  it('copes with an error body that is not JSON, or has no code', async () => {
    const { client } = setup(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(client.bootstrap()).rejects.toMatchObject({ status: 502, code: undefined });
    const other = setup(() => Response.json({ title: 'Too many requests' }, { status: 429 }));
    await expect(other.client.bootstrap()).rejects.toMatchObject({ status: 429, message: 'Too many requests' });
  });

  it('reports no answer as status 0, without quoting the request', async () => {
    const client = new CoreClient({ api: API, widgetKey: 'k', fetch: async () => Promise.reject(new TypeError('Failed to fetch https://x/?token=secret')) });
    const error = await client.bootstrap().catch((e: unknown) => e as CoreError);
    expect(error).toMatchObject({ status: 0 });
    expect(String((error as Error).message)).not.toContain('secret');
  });

  it.each([
    ['a session without a token', { expiresAt: SESSION.expiresAt }],
    ['a session without an expiry', { sessionToken: 'x' }],
    ['a string', 'ok'],
  ])('refuses %s as a bootstrap answer', async (_case, body) => {
    const { client } = setup(() => Response.json(body, { status: 201 }));
    await expect(client.bootstrap()).rejects.toMatchObject({ code: 'CHAT_BAD_RESPONSE' });
  });

  it('refuses malformed conversations, messages and lists', async () => {
    const { client } = setup(({ url }) => {
      if (url.endsWith('/bootstrap')) return Response.json(SESSION, { status: 201 });
      if (url.endsWith('/conversations')) return Response.json({ items: [{ id: 'c', lifecycle: 'WEIRD' }] });
      if (url.includes('/messages')) return Response.json({ items: [{ id: 'm', senderType: 'BOT', body: 'x' }] });
      return Response.json({});
    });
    await client.bootstrap();
    await expect(client.conversations()).rejects.toMatchObject({ code: 'CHAT_BAD_RESPONSE' });
    await expect(client.messages('c', 0)).rejects.toMatchObject({ code: 'CHAT_BAD_RESPONSE' });
    await expect(client.conversation('c')).rejects.toMatchObject({ code: 'CHAT_BAD_RESPONSE' });
    await expect(client.realtimeToken()).rejects.toMatchObject({ code: 'CHAT_BAD_RESPONSE' });
  });

  it('escapes the conversation id in the path', async () => {
    const { client, calls } = setup(({ url }) => (url.endsWith('/bootstrap') ? Response.json(SESSION, { status: 201 }) : Response.json(CONVERSATION)));
    await client.bootstrap();
    await client.conversation('../x?y');
    expect(calls[1].url).toBe(`${BASE}/conversations/..%2Fx%3Fy`);
  });

  it('uses the global fetch by default', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(SESSION, { status: 201 }));
    await new CoreClient({ api: API, widgetKey: 'k' }).bootstrap();
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
