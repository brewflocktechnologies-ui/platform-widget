/**
 * The chat bridge (`src/chat/bridge.ts`) against an in-memory stand-in for the customer API (`FakeCore`), with
 * fake timers. What the panel would receive is read from the `post` callback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatBridge, DELIVERED_EVERY_MS, POLL_CLOSED_MS, POLL_HIDDEN_MS, POLL_LIVE_MS, POLL_MS, reasonOf, RENEW_SHARE, RETRY_MS, SEND_ATTEMPTS, SOUND_EVERY_MS, TYPING_EVERY_MS, TYPING_IDLE_MS, type ChatApi } from '../src/chat/bridge';
import { CoreError, type ChatConversation, type ChatMessage, type ChatMessagePage, type ChatSession } from '../src/chat/client';
import type { ChatMessageView, LoaderMessage } from '../src/protocol';

const ID_A = '3f2b8c1e-5a4d-4e9b-9c11-0a1b2c3d4e5f';
const ID_B = '9a8b7c6d-1111-4222-8333-444455556666';
const LIFETIME_MS = 3_600_000;

/** A customer API in memory. `fail(name, error, times)` makes the next calls of one method throw. */
class FakeCore implements ChatApi {
  hasSession = false;
  log: { name: string; args: unknown[] }[] = [];
  sessions = 0;
  thread: ChatConversation | undefined;
  texts: ChatMessage[] = [];
  /** Does the server take a Keycloak token? */
  acceptsBearer = true;
  readCursor = 0;
  deliveredCursor = 0;
  /** The agent side's cursors, as the conversation reports them. */
  peer = { read: 0, delivered: 0 };
  typed: boolean[] = [];
  realtime = { token: 'rt.token', endpoint: 'ws://realtime.platform.localhost/connection/websocket', expiresAt: '2026-12-16T10:05:00Z' };
  readonly #failures = new Map<string, unknown[]>();

  fail(name: string, error: unknown, times = 1): void {
    this.#failures.set(name, [...(this.#failures.get(name) ?? []), ...Array<unknown>(times).fill(error)]);
  }

  calls(name: string): unknown[][] {
    return this.log.filter((c) => c.name === name).map((c) => c.args);
  }

  #enter(name: string, ...args: unknown[]): void {
    this.log.push({ name, args });
    const queue = this.#failures.get(name);
    if (queue?.length) throw queue.shift();
  }

  /** A conversation that already exists (the contact's), with `texts` from the agent. */
  seed(texts: string[] = [], handlingState = 'HUMAN_ACTIVE'): void {
    this.thread = { id: 'conv-1', lifecycle: 'OPEN', handlingState, lastMessageSeq: 0, peerLastReadSeq: 0, peerLastDeliveredSeq: 0 };
    this.texts = [];
    for (const text of texts) this.say(text);
  }

  say(text: string, sender: ChatMessage['sender'] = 'AGENT', clientMessageId = ''): ChatMessage {
    const message: ChatMessage = { id: `m-${this.texts.length + 1}`, seq: this.texts.length + 1, sender, clientMessageId, body: text, at: Date.now() };
    this.texts.push(message);
    this.thread!.lastMessageSeq = message.seq;
    return message;
  }

  async bootstrap(options: { bearer?: string; renew?: boolean } = {}): Promise<ChatSession> {
    this.#enter('bootstrap', options);
    if (options.bearer && !this.acceptsBearer) throw new CoreError(401, 'CHAT_INVALID_TOKEN');
    this.hasSession = true;
    return { sessionToken: `tok-${++this.sessions}`, expiresAt: Date.now() + LIFETIME_MS, contactId: 'contact-1', authenticated: Boolean(options.bearer) };
  }

  async revoke(): Promise<void> {
    this.#enter('revoke');
    this.hasSession = false;
  }

  async realtimeToken() {
    this.#enter('realtimeToken');
    return this.realtime;
  }

  async conversations(): Promise<ChatConversation[]> {
    this.#enter('conversations');
    return this.thread ? [{ ...this.thread }] : [];
  }

  async conversation(id: string): Promise<ChatConversation> {
    this.#enter('conversation', id);
    return { ...this.thread!, peerLastReadSeq: this.peer.read, peerLastDeliveredSeq: this.peer.delivered };
  }

  async createConversation(clientMessageId: string, body: string): Promise<ChatConversation> {
    this.#enter('createConversation', clientMessageId, body);
    if (!this.texts.some((m) => m.clientMessageId === clientMessageId)) {
      this.thread = { id: 'conv-1', lifecycle: 'OPEN', handlingState: 'QUEUED', lastMessageSeq: 0, peerLastReadSeq: 0, peerLastDeliveredSeq: 0 };
      this.texts = [];
      this.say(body, 'CUSTOMER', clientMessageId);
    }
    return { ...this.thread! };
  }

  async messages(id: string, afterSeq: number, limit = 100): Promise<ChatMessagePage> {
    this.#enter('messages', id, afterSeq);
    const rest = this.texts.filter((m) => m.seq > afterSeq);
    return { items: rest.slice(0, limit), lastMessageSeq: this.thread?.lastMessageSeq ?? 0, hasMore: rest.length > limit };
  }

  async sendMessage(id: string, clientMessageId: string, body: string): Promise<ChatMessage> {
    this.#enter('sendMessage', id, clientMessageId, body);
    if (this.thread?.lifecycle === 'CLOSED') throw new CoreError(409, 'CHAT_CONVERSATION_CLOSED');
    return this.texts.find((m) => m.clientMessageId === clientMessageId) ?? this.say(body, 'CUSTOMER', clientMessageId);
  }

  async markRead(id: string, lastReadSeq: number): Promise<void> {
    this.#enter('markRead', id, lastReadSeq);
    this.readCursor = lastReadSeq;
  }

  async markDelivered(id: string, lastDeliveredSeq: number): Promise<void> {
    this.#enter('markDelivered', id, lastDeliveredSeq);
    this.deliveredCursor = lastDeliveredSeq;
  }

  async typing(id: string, typing: boolean): Promise<void> {
    this.#enter('typing', id, typing);
    this.typed.push(typing);
  }

  async close(id: string): Promise<ChatConversation> {
    this.#enter('close', id);
    this.thread = { ...this.thread!, lifecycle: 'CLOSED' };
    return { ...this.thread };
  }
}

let visible = true;
let core: FakeCore;
let posted: LoaderMessage[];
let bridge: ChatBridge | undefined;
let getToken: (refresh: boolean) => Promise<string | undefined>;

function make(): ChatBridge {
  bridge = new ChatBridge({ api: core, getToken: (refresh) => getToken(refresh), post: (m) => posted.push(m), isVisible: () => visible });
  return bridge;
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const ofType = <T extends LoaderMessage['type']>(type: T) => posted.filter((m): m is Extract<LoaderMessage, { type: T }> => m.type === type);
const shown = (): Pick<ChatMessageView, 'sender' | 'text' | 'pending' | 'failed'>[] =>
  (ofType('chat-messages').at(-1)?.messages ?? []).map(({ sender, text, pending, failed }) => ({ sender, text, ...(pending ? { pending } : {}), ...(failed ? { failed } : {}) }));
const states = () => ofType('chat-state').map((m) => m.conversation);
const sessions = () => ofType('chat-session').map((m) => (m.reason ? `${m.status}:${m.reason}` : m.status));

/** The panel is open and ready (the usual order: opened, then its document says ready). */
async function openAndReady(b: ChatBridge = make()): Promise<ChatBridge> {
  b.setOpen(true);
  b.panelReady();
  await settle();
  return b;
}

beforeEach(() => {
  vi.useFakeTimers();
  visible = true;
  core = new FakeCore();
  posted = [];
  bridge = undefined;
  getToken = async () => undefined;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  bridge?.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('starting', () => {
  it('does nothing until the panel is first opened, and starts a session once', async () => {
    const b = make();
    await advance(60_000);
    expect(core.log).toEqual([]);
    b.setOpen(true);
    await settle();
    expect(core.calls('bootstrap')).toEqual([[{ bearer: undefined, renew: false }]]);
    b.setOpen(false);
    b.setOpen(true);
    await settle();
    expect(core.calls('bootstrap')).toHaveLength(1);
  });

  it('posts nothing into a panel that is not ready, and the whole picture once it is', async () => {
    const b = make();
    b.setOpen(true);
    await settle();
    expect(posted).toEqual([]);
    b.panelReady();
    expect(sessions()).toEqual(['ready']);
    expect(states()).toEqual(['none']);
    expect(shown()).toEqual([]);
  });

  it('shows connecting while the session starts', async () => {
    const b = make();
    b.panelReady();
    b.setOpen(true);
    expect(sessions()).toEqual(['connecting']);
    await settle();
    expect(sessions()).toEqual(['connecting', 'ready']);
  });

  it('resumes the contact’s open conversation', async () => {
    core.seed(['Hello, I am Sam', 'How can I help?']);
    await openAndReady();
    expect(states()).toEqual(['none', 'with-agent']); // the panel was told "none" before the conversation was found
    expect(shown()).toEqual([
      { sender: 'other', text: 'Hello, I am Sam' },
      { sender: 'other', text: 'How can I help?' },
    ]);
    expect(core.readCursor).toBe(2);
  });

  it('does not resume a closed conversation', async () => {
    core.seed(['old']);
    core.thread = { ...core.thread!, lifecycle: 'CLOSED' };
    await openAndReady();
    expect(states()).toEqual(['none']);
    expect(shown()).toEqual([]);
  });

  it('reads a long history page by page, and shows the most recent 200', async () => {
    core.seed(Array.from({ length: 230 }, (_, i) => `m${i + 1}`));
    await openAndReady();
    expect(core.calls('messages').map(([, afterSeq]) => afterSeq)).toEqual([0, 100, 200]);
    const messages = ofType('chat-messages').at(-1)!.messages;
    expect(messages).toHaveLength(200);
    expect(messages[0].text).toBe('m31');
    expect(messages.at(-1)!.text).toBe('m230');
  });
});

describe('the customer’s identity', () => {
  it('sends the host’s token as the Keycloak bearer', async () => {
    getToken = async () => 'kc.jwt.token';
    await openAndReady();
    expect(core.calls('bootstrap')).toEqual([[{ bearer: 'kc.jwt.token', renew: false }]]);
  });

  it.each([
    ['has no token', async () => undefined],
    ['fails', async () => Promise.reject(new Error('boom'))],
    ['returns something that is not a token', async () => 'has spaces'],
  ])('is anonymous when the host %s', async (_case, token) => {
    getToken = token;
    await openAndReady();
    expect(core.calls('bootstrap')).toEqual([[{ bearer: undefined, renew: false }]]);
    expect(sessions()).toEqual(['connecting', 'ready']);
  });

  it('falls back to anonymous when core refuses the token', async () => {
    getToken = async () => 'kc.expired.token';
    core.acceptsBearer = false;
    await openAndReady();
    expect(core.calls('bootstrap')).toEqual([[{ bearer: 'kc.expired.token', renew: false }], [{ renew: false }]]);
    expect(sessions()).toEqual(['connecting', 'ready']);
  });

  it('is unavailable (sign-in) when the site needs a signed-in customer', async () => {
    getToken = async () => 'kc.expired.token';
    core.fail('bootstrap', new CoreError(401, 'CHAT_INVALID_TOKEN'));
    core.fail('bootstrap', new CoreError(401, 'CHAT_SIGN_IN_REQUIRED'));
    await openAndReady();
    expect(sessions()).toEqual(['connecting', 'unavailable:sign-in']);
  });
});

describe('why the chat is unavailable', () => {
  it.each([
    [new CoreError(403, 'CHAT_ORIGIN_NOT_ALLOWED'), 'origin'],
    [new CoreError(403, 'CHAT_NOT_ENABLED'), 'disabled'],
    [new CoreError(404, 'CHAT_WIDGET_NOT_AVAILABLE'), 'disabled'],
    [new CoreError(401, 'CHAT_SIGN_IN_REQUIRED'), 'sign-in'],
    [new CoreError(429, 'CHAT_SITE_BUSY'), 'busy'],
    [new CoreError(429), 'busy'],
    [new CoreError(500), 'error'],
    [new CoreError(0), 'error'],
    [new CoreError(403, 'SOMETHING_NEW'), 'error'],
    [new Error('boom'), 'error'],
  ])('maps %s to %s', async (error, reason) => {
    expect(reasonOf(error)).toBe(reason);
    core.fail('bootstrap', error);
    await openAndReady();
    expect(sessions()).toEqual(['connecting', `unavailable:${reason}`]);
  });

  it('starts again at the next opening', async () => {
    core.fail('bootstrap', new CoreError(500));
    const b = await openAndReady();
    expect(sessions().at(-1)).toBe('unavailable:error');
    b.setOpen(false);
    b.setOpen(true);
    await settle();
    expect(sessions().at(-1)).toBe('ready');
  });
});

describe('sending', () => {
  it('opens the conversation with the first message, showing it at once and settling it when stored', async () => {
    const b = await openAndReady();
    b.send('Where is my order?', ID_A);
    expect(shown()).toEqual([{ sender: 'own', text: 'Where is my order?', pending: true }]);
    await settle();
    expect(core.calls('createConversation')).toEqual([[ID_A, 'Where is my order?']]);
    expect(shown()).toEqual([{ sender: 'own', text: 'Where is my order?' }]);
    expect(states().at(-1)).toBe('queued');
  });

  it('sends later messages into the conversation, once each', async () => {
    const b = await openAndReady();
    b.send('One', ID_A);
    await settle();
    b.send('Two', ID_B);
    await settle();
    expect(core.calls('sendMessage')).toEqual([['conv-1', ID_B, 'Two']]);
    expect(shown().map((m) => m.text)).toEqual(['One', 'Two']);
    await advance(POLL_MS * 3);
    expect(shown().map((m) => m.text)).toEqual(['One', 'Two']);
  });

  it('keeps the order of messages sent one right after the other', async () => {
    const b = await openAndReady();
    b.send('One', ID_A);
    b.send('Two', ID_B);
    expect(shown().map((m) => m.text)).toEqual(['One', 'Two']);
    await settle();
    expect(core.log.filter((c) => c.name === 'createConversation' || c.name === 'sendMessage').map((c) => c.args.at(-1))).toEqual(['One', 'Two']);
  });

  it('ignores the same clientMessageId sent twice', async () => {
    const b = await openAndReady();
    b.send('One', ID_A);
    b.send('One', ID_A);
    await settle();
    expect(core.calls('createConversation')).toHaveLength(1);
    expect(shown()).toHaveLength(1);
  });

  it('retries with the SAME clientMessageId, after 1 s and 2 s, and stores the message once', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(0), 2);
    b.send('Please help', ID_A);
    await settle();
    expect(core.calls('sendMessage')).toHaveLength(1);
    expect(shown().at(-1)).toEqual({ sender: 'own', text: 'Please help', pending: true });
    await advance(RETRY_MS);
    expect(core.calls('sendMessage')).toHaveLength(2);
    await advance(RETRY_MS * 2);
    expect(core.calls('sendMessage').map((args) => args[1])).toEqual([ID_A, ID_A, ID_A]);
    expect(shown()).toEqual([
      { sender: 'other', text: 'Hi' },
      { sender: 'own', text: 'Please help' },
    ]);
    expect(core.texts.filter((m) => m.sender === 'CUSTOMER')).toHaveLength(1);
  });

  it('retries a lost first message with the same id: the server answers the replay', async () => {
    const b = await openAndReady();
    core.fail('createConversation', new CoreError(503));
    b.send('First', ID_A);
    await advance(RETRY_MS + 10);
    expect(core.calls('createConversation').map((args) => args[0])).toEqual([ID_A, ID_A]);
    expect(shown()).toEqual([{ sender: 'own', text: 'First' }]);
  });

  it(`marks the message failed after ${SEND_ATTEMPTS} attempts, and keeps the chat usable`, async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(500), SEND_ATTEMPTS);
    b.send('Lost', ID_A);
    await advance(RETRY_MS * 10);
    expect(core.calls('sendMessage')).toHaveLength(SEND_ATTEMPTS);
    expect(shown().at(-1)).toEqual({ sender: 'own', text: 'Lost', failed: true });
    b.send('Next', ID_B);
    await settle();
    expect(shown().map((m) => [m.text, m.failed ?? false])).toEqual([
      ['Hi', false],
      ['Next', false],
      ['Lost', true],
    ]);
  });

  it('does not retry what a retry cannot fix', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(413, 'CHAT_MESSAGE_TOO_LARGE'));
    b.send('Too big', ID_A);
    await advance(RETRY_MS * 10);
    expect(core.calls('sendMessage')).toHaveLength(1);
    expect(shown().at(-1)).toMatchObject({ failed: true });
  });

  it('learns the conversation was closed when a send finds it so', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.thread = { ...core.thread!, lifecycle: 'CLOSED' };
    b.send('Anyone?', ID_A);
    await settle();
    expect(shown().at(-1)).toMatchObject({ failed: true });
    expect(states().at(-1)).toBe('closed');
  });

  it('starts the session first when a message is sent while it is still starting', async () => {
    const b = make();
    b.panelReady();
    b.setOpen(true);
    b.send('Early', ID_A);
    await settle();
    expect(core.calls('createConversation')).toEqual([[ID_A, 'Early']]);
    expect(shown()).toEqual([{ sender: 'own', text: 'Early' }]);
  });

  it('marks the message failed when the chat cannot start', async () => {
    core.fail('bootstrap', new CoreError(403, 'CHAT_ORIGIN_NOT_ALLOWED'), 4);
    const b = make();
    b.panelReady();
    b.setOpen(true);
    b.send('Hello', ID_A);
    await advance(RETRY_MS * 10);
    expect(core.calls('createConversation')).toEqual([]);
    expect(shown()).toEqual([{ sender: 'own', text: 'Hello', failed: true }]);
  });

  it('opens a new conversation, with an empty list, for the first message after the old one was closed', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.thread = { ...core.thread!, lifecycle: 'CLOSED' };
    await advance(POLL_MS);
    expect(states().at(-1)).toBe('closed');
    b.send('A new question', ID_A);
    expect(states().at(-1)).toBe('none');
    expect(shown()).toEqual([{ sender: 'own', text: 'A new question', pending: true }]);
    await settle();
    expect(core.calls('createConversation')).toEqual([[ID_A, 'A new question']]);
    expect(shown()).toEqual([{ sender: 'own', text: 'A new question' }]);
    expect(states().at(-1)).toBe('queued');
  });

  it('opens a new conversation when the old one is not this contact’s any more', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(404, 'CHAT_NOT_FOUND'));
    b.send('Hello again', ID_A);
    await settle();
    expect(core.calls('createConversation')).toEqual([[ID_A, 'Hello again']]);
    expect(shown()).toEqual([{ sender: 'own', text: 'Hello again' }]);
  });
});

describe('reading the conversation', () => {
  it(`reads every ${POLL_MS / 1000} s while the panel is open, and asks for messages only when there are new ones`, async () => {
    core.seed(['Hi']);
    await openAndReady();
    const reads = () => core.calls('conversation').length;
    const before = reads();
    const fetched = core.calls('messages').length;
    await advance(POLL_MS - 1);
    expect(reads()).toBe(before);
    await advance(1);
    expect(reads()).toBe(before + 1);
    await advance(POLL_MS * 2);
    expect(reads()).toBe(before + 3);
    expect(core.calls('messages')).toHaveLength(fetched);
    core.say('Are you there?');
    await advance(POLL_MS);
    expect(core.calls('messages').at(-1)).toEqual(['conv-1', 1]);
    expect(shown().map((m) => m.text)).toEqual(['Hi', 'Are you there?']);
  });

  it('follows the state: queued, with an agent, closed by the agent (and then stops)', async () => {
    core.seed(['Hi'], 'QUEUED');
    await openAndReady();
    expect(states().at(-1)).toBe('queued');
    core.thread = { ...core.thread!, handlingState: 'HUMAN_ACTIVE' };
    await advance(POLL_MS);
    expect(states().slice(-2)).toEqual(['queued', 'with-agent']);
    core.thread = { ...core.thread!, lifecycle: 'CLOSED' };
    await advance(POLL_MS);
    expect(states().at(-1)).toBe('closed');
    const reads = core.calls('conversation').length;
    await advance(POLL_MS * 5);
    expect(core.calls('conversation')).toHaveLength(reads);
  });

  it('reads only slowly while the panel is closed, and catches up at once when it opens again', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.setOpen(false);
    const reads = core.calls('conversation').length;
    await advance(POLL_MS * 4);
    expect(core.calls('conversation')).toHaveLength(reads);
    core.say('While you were away');
    b.setOpen(true);
    await settle();
    expect(shown().map((m) => m.text)).toEqual(['Hi', 'While you were away']);
  });

  it(`reads only every ${POLL_HIDDEN_MS / 1000} s while the page is hidden, and at once (and at the fast pace) when it is shown`, async () => {
    core.seed(['Hi']);
    await openAndReady();
    visible = false;
    document.dispatchEvent(new Event('visibilitychange'));
    const reads = core.calls('conversation').length;
    await advance(POLL_MS * 5);
    expect(core.calls('conversation')).toHaveLength(reads); // not at the fast pace
    core.say('Hello?');
    await advance(POLL_HIDDEN_MS);
    expect(core.calls('conversation').length).toBeGreaterThan(reads);
    expect(shown().map((m) => m.text)).toEqual(['Hi', 'Hello?']); // found while hidden
    const hiddenReads = core.calls('conversation').length;
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(core.calls('conversation').length).toBeGreaterThan(hiddenReads); // at once
    await advance(POLL_MS);
    expect(core.calls('conversation').length).toBeGreaterThan(hiddenReads + 1); // fast again
  });

  it(`reads every ${POLL_LIVE_MS / 1000} s while realtime is live, a push (refresh) reads at once, and drops back to ${POLL_MS / 1000} s`, async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.setLive(true);
    const reads = () => core.calls('conversation').length;
    const before = reads();
    await advance(POLL_MS * 5);
    expect(reads()).toBe(before);
    core.say('Pushed');
    b.refresh();
    await settle();
    expect(reads()).toBe(before + 1);
    expect(shown().at(-1)!.text).toBe('Pushed');
    await advance(POLL_LIVE_MS);
    expect(reads()).toBe(before + 2);
    b.setLive(false);
    await advance(POLL_MS);
    expect(reads()).toBe(before + 3);
  });

  it('runs one read at a time: refreshes during a read cause one more after it', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const original = core.conversation.bind(core);
    let running = 0;
    let most = 0;
    let calls = 0;
    core.conversation = async (id: string) => {
      calls++;
      most = Math.max(most, ++running);
      await held;
      running--;
      return original(id);
    };
    b.refresh();
    b.refresh();
    b.refresh();
    release();
    await settle();
    expect(most).toBe(1);
    expect(calls).toBe(2);
  });

  it('moves the read cursor forward only while the panel is open and the page visible', async () => {
    core.seed(['One']);
    const b = await openAndReady();
    expect(core.readCursor).toBe(1);
    visible = false;
    core.say('Two');
    b.refresh();
    await settle();
    expect(core.readCursor).toBe(1);
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(core.readCursor).toBe(2);
    b.setOpen(false);
    core.say('Three');
    b.refresh();
    await settle();
    expect(core.readCursor).toBe(2);
    expect(core.calls('markRead').map((args) => args[1])).toEqual([1, 2]);
  });

  it('forgets a conversation that is not the contact’s any more', async () => {
    core.seed(['Hi']);
    await openAndReady();
    core.fail('conversation', new CoreError(404, 'CHAT_NOT_FOUND'));
    await advance(POLL_MS);
    expect(states().at(-1)).toBe('none');
    expect(shown()).toEqual([]);
  });

  it('keeps trying after a read fails', async () => {
    core.seed(['Hi']);
    await openAndReady();
    core.fail('conversation', new CoreError(0), 2);
    await advance(POLL_MS * 2);
    core.say('Back');
    await advance(POLL_MS);
    expect(shown().at(-1)!.text).toBe('Back');
  });
});

describe('ending the chat', () => {
  it('closes the conversation, says so, and stops reading', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.end();
    await settle();
    expect(core.calls('close')).toEqual([['conv-1']]);
    expect(states().at(-1)).toBe('closed');
    const reads = core.calls('conversation').length;
    await advance(POLL_MS * 5);
    expect(core.calls('conversation')).toHaveLength(reads);
  });

  it('waits for a message still being sent', async () => {
    const b = await openAndReady();
    b.send('Last words', ID_A);
    b.end();
    await settle();
    expect(core.log.map((c) => c.name).filter((n) => ['createConversation', 'close'].includes(n))).toEqual(['createConversation', 'close']);
    expect(states().at(-1)).toBe('closed');
  });

  it('does nothing when there is no conversation', async () => {
    const b = await openAndReady();
    b.end();
    await settle();
    expect(core.calls('close')).toEqual([]);
  });

  it('leaves the conversation open when closing fails', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('close', new CoreError(500));
    b.end();
    await settle();
    expect(states().at(-1)).toBe('with-agent');
  });
});

describe('realtime', () => {
  it('sends the connection token when the panel is open and there is a conversation', async () => {
    core.seed(['Hi']);
    await openAndReady();
    expect(ofType('chat-realtime')).toEqual([{ type: 'chat-realtime', token: 'rt.token', endpoint: core.realtime.endpoint, expiresAt: core.realtime.expiresAt }]);
  });

  it('sends nothing without a conversation, then sends once the first message opened one', async () => {
    const b = await openAndReady();
    expect(core.calls('realtimeToken')).toHaveLength(0);
    b.send('Hi', ID_A);
    await settle();
    expect(ofType('chat-realtime')).toHaveLength(1);
  });

  it('sends a fresh token whenever the panel asks', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.realtime = { ...core.realtime, token: 'rt.token.2' };
    b.realtimeRequested();
    await settle();
    expect(ofType('chat-realtime').map((m) => m.token)).toEqual(['rt.token', 'rt.token.2']);
  });

  it('leaves polling on when the token cannot be had', async () => {
    core.seed(['Hi']);
    core.fail('realtimeToken', new CoreError(503, 'CHAT_REALTIME_UNAVAILABLE'));
    await openAndReady();
    expect(ofType('chat-realtime')).toEqual([]);
    core.say('Still polling');
    await advance(POLL_MS);
    expect(shown().at(-1)!.text).toBe('Still polling');
  });

  it('never forwards a token or endpoint the protocol would refuse', async () => {
    core.seed(['Hi']);
    core.realtime = { token: 'a b', endpoint: 'https://evil.example', expiresAt: 'x' };
    const b = await openAndReady();
    b.realtimeRequested();
    await settle();
    expect(ofType('chat-realtime')).toEqual([]);
  });

  it('gives the token a valid expiry when core sent none', async () => {
    core.seed(['Hi']);
    core.realtime = { ...core.realtime, expiresAt: '' };
    await openAndReady();
    expect(Number.isNaN(Date.parse(ofType('chat-realtime')[0].expiresAt))).toBe(false);
  });
});

describe('the session', () => {
  it(`is renewed at ${RENEW_SHARE * 100} % of its lifetime, keeping the contact`, async () => {
    core.seed(['Hi']);
    await openAndReady();
    await advance(LIFETIME_MS * RENEW_SHARE - 1000);
    expect(core.calls('bootstrap')).toHaveLength(1);
    await advance(1000);
    expect(core.calls('bootstrap')).toEqual([[{ bearer: undefined, renew: false }], [{ bearer: undefined, renew: true }]]);
    await advance(LIFETIME_MS * RENEW_SHARE);
    expect(core.calls('bootstrap')).toHaveLength(3);
  });

  it('renews with a fresh Keycloak token for a signed-in customer', async () => {
    const tokens: boolean[] = [];
    getToken = async (refresh) => {
      tokens.push(refresh);
      return 'kc.jwt.token';
    };
    await openAndReady();
    await advance(LIFETIME_MS * RENEW_SHARE);
    expect(tokens).toEqual([false, true]);
    expect(core.calls('bootstrap').at(-1)).toEqual([{ bearer: 'kc.jwt.token', renew: true }]);
  });

  it('tries a failed renewal again soon', async () => {
    await openAndReady();
    core.fail('bootstrap', new CoreError(0));
    await advance(LIFETIME_MS * RENEW_SHARE);
    expect(core.calls('bootstrap')).toHaveLength(2);
    await advance(10_000);
    expect(core.calls('bootstrap')).toHaveLength(3);
  });

  it('starts a new session once on a 401 CHAT_SESSION_INVALID, and repeats the call', async () => {
    core.seed(['Hi']);
    await openAndReady();
    core.fail('conversation', new CoreError(401, 'CHAT_SESSION_INVALID'));
    core.say('After the new session');
    await advance(POLL_MS);
    expect(core.calls('bootstrap')).toHaveLength(2);
    expect(core.calls('bootstrap')[1]).toEqual([{ bearer: undefined, renew: false }]);
    expect(core.calls('conversation')).toHaveLength(2);
    expect(shown().at(-1)!.text).toBe('After the new session');
    expect(sessions().at(-1)).toBe('ready');
  });

  it('shares one new session between calls that found the old one invalid', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(401, 'CHAT_SESSION_INVALID'));
    core.fail('conversation', new CoreError(401, 'CHAT_SESSION_INVALID'));
    b.send('Hello', ID_A);
    b.refresh();
    await settle();
    expect(core.calls('bootstrap')).toHaveLength(2);
  });

  it('gives up (unavailable) when the new session is refused too, without looping', async () => {
    core.seed(['Hi']);
    await openAndReady();
    core.fail('conversation', new CoreError(401, 'CHAT_SESSION_INVALID'), 2);
    await advance(POLL_MS);
    expect(core.calls('bootstrap')).toHaveLength(2);
    expect(sessions().at(-1)).toBe('unavailable:error');
    const calls = core.log.length;
    await advance(POLL_MS * 10);
    expect(core.log).toHaveLength(calls);
  });
});

describe('stopping', () => {
  it('stops every timer, revokes the session and posts nothing more', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(0), 5);
    b.send('Never delivered', ID_A);
    await settle();
    const sent = posted.length;
    b.dispose();
    await advance(LIFETIME_MS * 2);
    expect(core.calls('revoke')).toHaveLength(1);
    expect(core.hasSession).toBe(false);
    expect(posted).toHaveLength(sent);
    expect(core.calls('sendMessage')).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores the visibility of the page and every call after it', async () => {
    const b = await openAndReady();
    b.dispose();
    const calls = core.log.length;
    document.dispatchEvent(new Event('visibilitychange'));
    b.setOpen(true);
    b.send('Too late', ID_A);
    b.refresh();
    b.end();
    await advance(POLL_MS * 5);
    expect(core.log).toHaveLength(calls);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not go on when it is disposed while the session is starting', async () => {
    const b = make();
    b.panelReady();
    b.setOpen(true);
    b.dispose();
    await advance(POLL_MS * 5);
    expect(core.calls('conversations')).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

const statuses = () => (ofType('chat-messages').at(-1)?.messages ?? []).map((m) => (m.pending ? 'pending' : (m.status ?? '-')));

describe('ticks', () => {
  it('gives own stored messages sent, delivered or seen from the agent’s cursors, and none to the agent’s', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.send('One', ID_A);
    await settle();
    b.send('Two', ID_B);
    await settle();
    expect(statuses()).toEqual(['-', 'sent', 'sent']);
    core.peer = { read: 0, delivered: 2 };
    b.refresh();
    await settle();
    expect(statuses()).toEqual(['-', 'delivered', 'sent']);
    core.peer = { read: 2, delivered: 2 };
    b.refresh();
    await settle();
    expect(statuses()).toEqual(['-', 'seen', 'sent']);
    core.peer = { read: 3, delivered: 0 }; // a read counts as delivered, whatever the other cursor says
    b.refresh();
    await settle();
    expect(statuses()).toEqual(['-', 'seen', 'seen']);
  });

  it('shows a message still being sent as pending, without a status', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    core.fail('sendMessage', new CoreError(0), 1);
    b.send('Wait', ID_A);
    expect(statuses()).toEqual(['-', 'pending']);
    await settle();
  });
});

describe('the delivered cursor', () => {
  it('sends the highest agent seq once, never the same value twice, and never for the visitor’s own messages', async () => {
    core.seed(['Hi', 'Hello']);
    const b = await openAndReady();
    await settle();
    // The panel is open: the read cursor (2) covers it, which core counts as delivered.
    expect(core.calls('markDelivered')).toEqual([]);
    b.setOpen(false);
    core.say('Third');
    b.refresh();
    await settle();
    expect(core.calls('markDelivered').map((a) => a[1])).toEqual([3]);
    b.refresh();
    await advance(POLL_CLOSED_MS);
    expect(core.calls('markDelivered')).toHaveLength(1);
    core.say('mine', 'CUSTOMER');
    b.refresh();
    await settle();
    expect(core.calls('markDelivered')).toHaveLength(1);
  });

  it('is throttled: a quick second message waits for the window, and only the latest value is sent', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.setOpen(false);
    core.say('A');
    b.refresh();
    await settle();
    core.say('B');
    b.refresh();
    await settle();
    core.say('C');
    b.refresh();
    await settle();
    expect(core.calls('markDelivered').map((a) => a[1])).toEqual([2]);
    await advance(DELIVERED_EVERY_MS);
    expect(core.calls('markDelivered').map((a) => a[1])).toEqual([2, 4]);
  });

  it('tries the same value again after a failed call that was no refusal', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.setOpen(false);
    core.fail('markDelivered', new CoreError(0));
    core.say('A');
    b.refresh();
    await settle();
    await advance(DELIVERED_EVERY_MS);
    b.refresh();
    await settle();
    expect(core.calls('markDelivered').map((a) => a[1])).toEqual([2, 2]);
  });

  it('does not try a refused value again (422)', async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.setOpen(false);
    core.fail('markDelivered', new CoreError(422, 'CHAT_CURSOR_OUT_OF_RANGE'));
    core.say('A');
    b.refresh();
    await settle();
    await advance(DELIVERED_EVERY_MS);
    b.refresh();
    await settle();
    expect(core.calls('markDelivered')).toHaveLength(1);
  });
});

describe('the visitor typing', () => {
  const open = async () => {
    core.seed(['Hi']);
    return openAndReady();
  };

  it('tells core at most every 2 s while typing, and false after 4 s idle', async () => {
    const b = await open();
    b.typing(true);
    b.typing(true);
    await advance(1000);
    b.typing(true);
    expect(core.typed).toEqual([true]);
    await advance(1000);
    b.typing(true);
    expect(core.typed).toEqual([true, true]);
    await advance(TYPING_IDLE_MS - 1);
    expect(core.typed).toEqual([true, true]);
    await advance(1);
    expect(core.typed).toEqual([true, true, false]);
    await advance(TYPING_IDLE_MS * 3);
    expect(core.typed).toEqual([true, true, false]);
  });

  it('says false when the message is sent, and when the panel closes, but not when it never said true', async () => {
    const b = await open();
    b.typing(false);
    expect(core.typed).toEqual([]);
    b.typing(true);
    b.send('Done', ID_A);
    await settle();
    expect(core.typed).toEqual([true, false]);
    b.typing(true);
    b.setOpen(false);
    expect(core.typed).toEqual([true, false, true, false]);
  });

  it('sends nothing without a conversation, before the session is ready, or after dispose', async () => {
    const b = make();
    b.typing(true);
    b.setOpen(true);
    b.panelReady();
    await settle();
    b.typing(true); // ready, but no conversation yet
    expect(core.typed).toEqual([]);
    core.seed(['x']);
    const c = await open();
    c.dispose();
    c.typing(true);
    expect(core.typed).toEqual([]);
  });

  it('ignores a failing call', async () => {
    const b = await open();
    core.fail('typing', new CoreError(500), 2);
    b.typing(true);
    await advance(TYPING_EVERY_MS);
    b.typing(true);
    await settle();
    expect(core.calls('typing')).toHaveLength(2);
    expect(posted.at(-1)).toBeDefined();
  });

  it('sends the conversation id with chat-state', async () => {
    await open();
    expect(ofType('chat-state').at(-1)).toEqual({ type: 'chat-state', conversation: 'with-agent', id: 'conv-1' });
  });
});

describe('sound and the unread badge', () => {
  let chimes: number;
  let unread: number[];
  const listen = (): ChatBridge => {
    chimes = 0;
    unread = [];
    bridge = new ChatBridge({
      api: core,
      getToken: async () => undefined,
      post: (m) => posted.push(m),
      isVisible: () => visible,
      sound: () => void chimes++,
      onUnread: (n) => unread.push(n),
    });
    return bridge;
  };

  it('is silent for the history loaded on open, and for the visitor’s own messages', async () => {
    core.seed(['Old 1', 'Old 2']);
    const b = listen();
    await openAndReady(b);
    b.send('Mine', ID_A);
    await settle();
    expect(chimes).toBe(0);
    expect(unread).toEqual([]);
  });

  const hide = () => {
    visible = false;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const show = () => {
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('chimes in a hidden tab: the slow read finds the agent message, counts it unread when the panel is closed, and turns the delivered tick', async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    b.setOpen(false);
    hide();
    core.say('While you were in another tab');
    await advance(POLL_HIDDEN_MS);
    expect(chimes).toBe(1);
    expect(unread.at(-1)).toBe(1);
    expect(core.calls('markDelivered').at(-1)?.[1]).toBe(2);
    show();
    await settle();
    expect(chimes).toBe(1); // not again for the same message
  });

  it('chimes in a hidden tab with the panel open, but does not mark it read until the page is shown', async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    expect(core.readCursor).toBe(1);
    hide();
    core.say('Reply');
    await advance(POLL_HIDDEN_MS);
    expect(chimes).toBe(1);
    expect(core.readCursor).toBe(1);
    show();
    await settle();
    expect(core.readCursor).toBe(2);
    expect(chimes).toBe(1);
  });

  it('a realtime push chimes at once in a hidden tab, without waiting for the slow read', async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    b.setLive(true);
    hide();
    core.say('Pushed');
    b.refresh();
    await settle();
    expect(chimes).toBe(1);
    expect(core.calls('markDelivered').at(-1)?.[1]).toBe(2);
    expect(core.readCursor).toBe(1);
  });

  it(`keeps reading every ${POLL_HIDDEN_MS / 1000} s while hidden, and stops when the conversation is closed`, async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    hide();
    const reads = core.calls('conversation').length;
    await advance(POLL_HIDDEN_MS * 3);
    expect(core.calls('conversation').length).toBeGreaterThanOrEqual(reads + 3);
    core.thread = { ...core.thread!, lifecycle: 'CLOSED' };
    await advance(POLL_HIDDEN_MS);
    const closed = core.calls('conversation').length;
    await advance(POLL_HIDDEN_MS * 4);
    expect(core.calls('conversation')).toHaveLength(closed);
  });

  it('chimes once for each new agent message, open or closed, and never twice for the same one', async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    core.say('News');
    b.refresh();
    await settle();
    expect(chimes).toBe(1);
    b.refresh();
    await settle();
    expect(chimes).toBe(1);
    b.setOpen(false);
    await advance(SOUND_EVERY_MS);
    core.say('More');
    b.refresh();
    await settle();
    expect(chimes).toBe(2);
  });

  it('chimes at most once per 1.5 s, however many arrive', async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    core.say('A');
    b.refresh();
    await settle();
    await advance(500);
    core.say('B');
    core.say('C');
    b.refresh();
    await settle();
    expect(chimes).toBe(1);
    await advance(SOUND_EVERY_MS);
    core.say('D');
    b.refresh();
    await settle();
    expect(chimes).toBe(2);
  });

  it('counts the agent’s messages while the panel is closed, and clears the count when it opens', async () => {
    core.seed(['Old']);
    const b = listen();
    await openAndReady(b);
    core.say('While open');
    b.refresh();
    await settle();
    expect(unread).toEqual([]);
    b.setOpen(false);
    core.say('One');
    b.refresh();
    await settle();
    core.say('Two');
    core.say('Three');
    b.refresh();
    await settle();
    expect(unread).toEqual([1, 3]);
    b.setOpen(true);
    expect(unread).toEqual([1, 3, 0]);
  });

  it('takes the first agent message of a new conversation as news', async () => {
    const b = listen();
    await openAndReady(b);
    b.send('Hello', ID_A);
    await settle();
    expect(chimes).toBe(0);
    core.say('Hi, I am here');
    b.setOpen(false);
    b.refresh();
    await settle();
    expect(chimes).toBe(1);
    expect(unread).toEqual([1]);
  });
});

describe('reading while the panel is closed', () => {
  it(`reads every ${POLL_CLOSED_MS / 1000} s, and a push reads at once`, async () => {
    core.seed(['Hi']);
    const b = await openAndReady();
    b.setOpen(false);
    const reads = () => core.calls('conversation').length;
    const before = reads();
    await advance(POLL_CLOSED_MS - 1);
    expect(reads()).toBe(before);
    await advance(1);
    expect(reads()).toBe(before + 1);
    b.setLive(true);
    b.refresh();
    await settle();
    expect(reads()).toBe(before + 2);
    await advance(POLL_CLOSED_MS * 1.5);
    expect(reads()).toBe(before + 2);
    await advance(POLL_LIVE_MS);
    expect(reads()).toBe(before + 3);
  });

  it('does not read before the first opening, or when the conversation is closed', async () => {
    core.seed(['Hi']);
    const b = make();
    await advance(POLL_CLOSED_MS * 3);
    expect(core.calls('conversations')).toEqual([]);
    b.setOpen(true);
    b.panelReady();
    await settle();
    b.setOpen(false);
    visible = false;
    document.dispatchEvent(new Event('visibilitychange'));
    const reads = core.calls('conversation').length;
    await advance(POLL_CLOSED_MS); // hidden: slower than the closed-panel pace
    expect(core.calls('conversation')).toHaveLength(reads);
    await advance(POLL_HIDDEN_MS);
    expect(core.calls('conversation').length).toBeGreaterThan(reads);
    visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    core.thread = { ...core.thread!, lifecycle: 'CLOSED' };
    b.refresh();
    await settle();
    const closed = core.calls('conversation').length;
    await advance(POLL_CLOSED_MS * 5);
    expect(core.calls('conversation')).toHaveLength(closed);
  });
});
