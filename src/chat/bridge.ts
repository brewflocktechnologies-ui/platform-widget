/**
 * The chat bridge: the host-page half of core mode. It owns the conversation, the panel only shows it.
 *
 * It runs in the launcher chunk on the HOST origin (core checks that origin on every call, see `./client`) and talks
 * to the panel through the typed protocol only: `chat-session`, `chat-state`, `chat-messages` and `chat-realtime` to
 * it; `chat-send`, `chat-end`, `chat-refresh`, `chat-realtime-request` and `chat-live` from it.
 *
 * - It starts on the first open, not on page load: a session (anonymous, or with the host's Keycloak token when
 *   `getToken` has one) and the contact's open conversation, if any.
 * - It keeps the one canonical message list: server messages by `seq`, own messages still being sent (optimistic,
 *   by `clientMessageId`) after them. A send is retried (3 attempts) with the SAME `clientMessageId`, so the server
 *   stores it once; after that it is marked failed.
 * - It reads the conversation every 3 s while the panel is open and the page visible, every 30 s while the panel's
 *   realtime connection is live (a push asks for a read right away), and never while the page is hidden.
 * - The session is renewed at 80 % of its lifetime; a 401 `CHAT_SESSION_INVALID` starts a new session once and
 *   repeats the call. The token lives in `CoreClient`, in memory only.
 * - `dispose()` stops every timer and listener and revokes the session.
 */
import { CHAT_MESSAGES_MAX, isAuthToken, type ChatConversationState, type ChatMessageView, type ChatUnavailableReason, type LoaderMessage } from '../protocol';
import { isRealtimeEndpoint } from '../origin';
import { CoreError, type ChatConversation, type ChatMessage, type CoreClient } from './client';

export type ChatApi = Pick<
  CoreClient,
  'bootstrap' | 'revoke' | 'realtimeToken' | 'conversations' | 'conversation' | 'createConversation' | 'messages' | 'sendMessage' | 'markRead' | 'close' | 'hasSession'
>;

export const POLL_MS = 3000;
export const POLL_LIVE_MS = 30_000;
export const SEND_ATTEMPTS = 3;
/** The wait before the 2nd attempt; the 3rd waits twice as long. */
export const RETRY_MS = 1000;
/** A session is renewed after this share of its lifetime. */
export const RENEW_SHARE = 0.8;
const RENEW_RETRY_MS = 10_000;
const MAX_HISTORY_PAGES = 10;

/** How a failed start reads in the panel. */
export function reasonOf(error: unknown): ChatUnavailableReason {
  const code = error instanceof CoreError ? error.code : undefined;
  if (code === 'CHAT_ORIGIN_NOT_ALLOWED') return 'origin';
  if (code === 'CHAT_NOT_ENABLED' || code === 'CHAT_WIDGET_NOT_AVAILABLE') return 'disabled';
  if (code === 'CHAT_SIGN_IN_REQUIRED') return 'sign-in';
  if (code === 'CHAT_SITE_BUSY' || (error instanceof CoreError && error.status === 429)) return 'busy';
  return 'error';
}

const is = (error: unknown, code: string): boolean => error instanceof CoreError && error.code === code;
/** Worth another try with the same id: no answer, a server error, a timeout or a busy conversation. */
const retryable = (error: unknown): boolean => error instanceof CoreError && (error.status === 0 || error.status >= 500 || error.status === 408 || error.code === 'CHAT_BUSY');

interface Pending {
  /** The `clientMessageId`. */
  id: string;
  text: string;
  at: number;
  failed: boolean;
}

type Phase = 'idle' | 'connecting' | 'ready' | 'unavailable';

export interface BridgeOptions {
  api: ChatApi;
  /** The host's Keycloak access token for a signed-in customer; `refresh`: the last one was refused or is old. */
  getToken: (refresh: boolean) => Promise<string | undefined>;
  /** Posts to the panel (the widget drops it while the panel is not ready; `panelReady()` re-posts everything). */
  post: (message: LoaderMessage) => void;
  isVisible?: () => boolean;
}

export class ChatBridge {
  readonly #options: BridgeOptions;
  #phase: Phase = 'idle';
  #reason: ChatUnavailableReason | undefined;
  #open = false;
  #panelReady = false;
  #live = false;
  #disposed = false;
  #authenticated = false;

  #conversation: ChatConversation | undefined;
  readonly #server = new Map<number, ChatMessage>();
  #pending: Pending[] = [];
  /** The last `seq` read from the server in order: the next read asks for what comes after it. */
  #lastSeq = 0;
  #readSeq = 0;

  #pollTimer: ReturnType<typeof setTimeout> | undefined;
  #renewTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #sleeping = new Set<ReturnType<typeof setTimeout>>();
  #connecting: Promise<boolean> | undefined;
  #rebooting: Promise<void> | undefined;
  #polling: Promise<void> | undefined;
  #pollAgain = false;
  /** Sends and closes, one after the other, so messages keep their order. */
  #chain: Promise<void> = Promise.resolve();
  #realtimeAsked = false;
  #lastMessages = '';
  #lastState = '';

  constructor(options: BridgeOptions) {
    this.#options = options;
    document.addEventListener('visibilitychange', this.#onVisibility);
  }

  // ---- what the widget tells the bridge ----

  /** The panel opened or closed. The first opening starts the session. */
  setOpen(open: boolean): void {
    if (this.#disposed) return;
    this.#open = open;
    if (!open) {
      clearTimeout(this.#pollTimer);
      return;
    }
    if (this.#phase === 'idle' || this.#phase === 'unavailable') void this.#connect();
    else if (this.#phase === 'ready') {
      void this.#pollNow();
      void this.#sendRealtime(false);
    }
  }

  /** The panel's document is up: it gets the whole current picture. */
  panelReady(): void {
    this.#panelReady = true;
    this.#postSession();
    this.#postState(true);
    this.#postMessages(true);
    void this.#sendRealtime(false);
  }

  send(text: string, clientMessageId: string): void {
    if (this.#disposed || this.#pending.some((p) => p.id === clientMessageId)) return;
    if (this.#conversation?.lifecycle === 'CLOSED') this.#forgetConversation(true); // a new chat after a closed one
    this.#pending.push({ id: clientMessageId, text, at: Date.now(), failed: false });
    this.#postMessages();
    this.#enqueue(() => this.#deliver(clientMessageId));
  }

  /** The visitor ends the chat. */
  end(): void {
    this.#enqueue(async () => {
      const conversation = this.#conversation;
      if (!conversation || conversation.lifecycle === 'CLOSED') return;
      try {
        const closed = await this.#call(() => this.#options.api.close(conversation.id));
        if (this.#conversation?.id !== conversation.id) return;
        this.#conversation = closed;
        this.#postState();
        clearTimeout(this.#pollTimer);
      } catch {
        // Still open as far as we know: the next read tells.
      }
    });
  }

  /** A realtime push arrived. */
  refresh(): void {
    void this.#pollNow();
  }

  /** The realtime connection is up or down: polling slows down or comes back. */
  setLive(live: boolean): void {
    this.#live = live;
    this.#schedulePoll();
  }

  /** The panel's realtime client needs a fresh connection token. */
  realtimeRequested(): void {
    void this.#sendRealtime(true);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    document.removeEventListener('visibilitychange', this.#onVisibility);
    clearTimeout(this.#pollTimer);
    clearTimeout(this.#renewTimer);
    for (const timer of this.#sleeping) clearTimeout(timer);
    this.#sleeping.clear();
    if (this.#options.api.hasSession) void this.#options.api.revoke().catch(() => {});
  }

  // ---- session ----

  #connect(): Promise<boolean> {
    this.#connecting ??= this.#start().finally(() => (this.#connecting = undefined));
    return this.#connecting;
  }

  async #start(): Promise<boolean> {
    this.#setPhase('connecting');
    try {
      await this.#newSession(false);
      if (this.#disposed) return false;
      this.#setPhase('ready');
      await this.#resume();
      if (this.#disposed) return false;
      this.#schedulePoll();
      void this.#sendRealtime(false);
      return true;
    } catch (error) {
      if (!this.#disposed) this.#unavailable(error);
      return false;
    }
  }

  /** The host's token, if it has a valid one; the host failing to give one is not an error here. */
  async #bearer(refresh: boolean): Promise<string | undefined> {
    try {
      const token = await this.#options.getToken(refresh);
      return isAuthToken(token) ? token : undefined;
    } catch {
      return undefined;
    }
  }

  /** A new session, or (`renew`) the current one's successor with the same contact. A refused token means anonymous. */
  async #newSession(renew: boolean): Promise<void> {
    const { api } = this.#options;
    const bearer = !renew || this.#authenticated ? await this.#bearer(renew) : undefined;
    let session;
    try {
      session = await api.bootstrap({ bearer, renew });
    } catch (error) {
      if (!bearer || !(error instanceof CoreError) || error.status !== 401) throw error;
      session = await api.bootstrap({ renew }); // the token was refused: anonymous, unless the site needs sign-in
    }
    if (this.#disposed) return;
    this.#authenticated = session.authenticated;
    this.#scheduleRenewal(session.expiresAt);
  }

  #scheduleRenewal(expiresAt: number): void {
    clearTimeout(this.#renewTimer);
    this.#renewTimer = setTimeout(() => void this.#renew(), Math.max((expiresAt - Date.now()) * RENEW_SHARE, 1000));
  }

  async #renew(): Promise<void> {
    if (this.#disposed || this.#phase !== 'ready') return;
    try {
      await this.#newSession(true);
    } catch (error) {
      if (this.#disposed) return;
      if (is(error, 'CHAT_SESSION_INVALID')) await this.#rebootstrap().catch(() => {});
      else this.#renewTimer = setTimeout(() => void this.#renew(), RENEW_RETRY_MS);
    }
  }

  /** One new session at a time, shared by every call that found the old one invalid. */
  #rebootstrap(): Promise<void> {
    this.#rebooting ??= this.#newSession(false).finally(() => (this.#rebooting = undefined));
    return this.#rebooting;
  }

  /** A call; if the session was refused (401), a new session and the call once more. */
  async #call<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (!is(error, 'CHAT_SESSION_INVALID') || this.#disposed) throw error;
    }
    await this.#rebootstrap();
    try {
      return await call();
    } catch (error) {
      if (is(error, 'CHAT_SESSION_INVALID') && !this.#disposed) this.#unavailable(error);
      throw error;
    }
  }

  #setPhase(phase: Phase, reason?: ChatUnavailableReason): void {
    this.#phase = phase;
    this.#reason = reason;
    this.#postSession();
  }

  #unavailable(error: unknown): void {
    clearTimeout(this.#pollTimer);
    clearTimeout(this.#renewTimer);
    const reason = reasonOf(error);
    console.warn(`[ds-chat] the chat is not available (${reason}${error instanceof CoreError && error.code ? `, ${error.code}` : ''}).`);
    this.#setPhase('unavailable', reason);
  }

  // ---- the conversation ----

  /** The contact's open conversation, if there is one. */
  async #resume(): Promise<void> {
    const items = await this.#call(() => this.#options.api.conversations());
    const open = items.find((c) => c.lifecycle === 'OPEN');
    if (!open) return;
    this.#forgetConversation();
    this.#conversation = open;
    await this.#loadMessages(open.id);
    this.#postState();
    this.#postMessages();
    await this.#markRead(open.id).catch(() => {});
  }

  /** No conversation: the next send opens one. Own messages still being sent stay, unless `dropPending` (a new chat). */
  #forgetConversation(dropPending = false): void {
    this.#conversation = undefined;
    this.#server.clear();
    if (dropPending) this.#pending = [];
    this.#lastSeq = 0;
    this.#readSeq = 0;
    this.#postState();
    this.#postMessages();
  }

  /** Reads what came after `#lastSeq` (all pages) and merges it. */
  async #loadMessages(id: string): Promise<void> {
    for (let pages = 0; pages < MAX_HISTORY_PAGES; pages++) {
      const page = await this.#call(() => this.#options.api.messages(id, this.#lastSeq));
      if (this.#conversation?.id !== id || this.#disposed) return;
      this.#merge(page.items, true);
      if (!page.hasMore || !page.items.length) return;
    }
  }

  /** `advance`: the items are a read in order (they move `#lastSeq`); a sent message's answer is not. */
  #merge(items: ChatMessage[], advance: boolean): void {
    for (const message of items) {
      this.#server.set(message.seq, message);
      if (advance) this.#lastSeq = Math.max(this.#lastSeq, message.seq);
      this.#pending = this.#pending.filter((p) => p.id !== message.clientMessageId);
    }
  }

  #conversationState(): ChatConversationState {
    const conversation = this.#conversation;
    if (!conversation) return 'none';
    if (conversation.lifecycle === 'CLOSED') return 'closed';
    return conversation.handlingState === 'HUMAN_ACTIVE' ? 'with-agent' : 'queued';
  }

  #view(): ChatMessageView[] {
    const stored = [...this.#server.values()]
      .sort((a, b) => a.seq - b.seq)
      .map((m): ChatMessageView => ({ id: m.id, seq: m.seq, sender: m.sender === 'CUSTOMER' ? 'own' : 'other', text: m.body, at: m.at }));
    const pending = this.#pending.map((p): ChatMessageView => ({ id: p.id, seq: 0, sender: 'own', text: p.text, at: p.at, ...(p.failed ? { failed: true } : { pending: true }) }));
    return [...stored, ...pending].slice(-CHAT_MESSAGES_MAX);
  }

  // ---- reading ----

  get #visible(): boolean {
    return (this.#options.isVisible ?? (() => document.visibilityState !== 'hidden'))();
  }

  /** Reading makes sense: a session, an open conversation, a visible page. */
  get #active(): boolean {
    return !this.#disposed && this.#phase === 'ready' && this.#conversation?.lifecycle === 'OPEN' && this.#visible;
  }

  #schedulePoll(): void {
    clearTimeout(this.#pollTimer);
    if (!this.#open || !this.#active) return;
    this.#pollTimer = setTimeout(() => void this.#pollNow(), this.#live ? POLL_LIVE_MS : POLL_MS);
  }

  /** One read at a time; a call during a read causes one more after it. */
  #pollNow(): Promise<void> {
    if (this.#polling) {
      this.#pollAgain = true;
      return this.#polling;
    }
    this.#polling = (async () => {
      do {
        this.#pollAgain = false;
        await this.#pollOnce();
      } while (this.#pollAgain && !this.#disposed);
    })().finally(() => {
      this.#polling = undefined;
      this.#schedulePoll();
    });
    return this.#polling;
  }

  async #pollOnce(): Promise<void> {
    const before = this.#conversation;
    if (!before || !this.#active) return;
    try {
      const fresh = await this.#call(() => this.#options.api.conversation(before.id));
      if (this.#conversation?.id !== before.id || this.#disposed) return;
      this.#conversation = fresh;
      if (fresh.lastMessageSeq > this.#lastSeq) await this.#loadMessages(before.id);
      if (this.#conversation?.id !== before.id) return;
      this.#postState();
      this.#postMessages();
      await this.#markRead(before.id);
    } catch (error) {
      if (is(error, 'CHAT_NOT_FOUND') && this.#conversation?.id === before.id) this.#forgetConversation();
      // Anything else: the next read tries again.
    }
  }

  /** Moves the read cursor forward while the visitor can see the conversation. */
  async #markRead(id: string): Promise<void> {
    const seq = this.#lastSeq;
    if (!this.#open || !this.#visible || seq <= this.#readSeq) return;
    await this.#options.api.markRead(id, seq);
    if (this.#conversation?.id === id) this.#readSeq = Math.max(this.#readSeq, seq);
  }

  readonly #onVisibility = (): void => {
    if (this.#visible) {
      void this.#pollNow();
      this.#schedulePoll();
    } else clearTimeout(this.#pollTimer);
  };

  // ---- sending ----

  #enqueue(task: () => Promise<void>): void {
    this.#chain = this.#chain.then(task).catch(() => {});
  }

  #sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#sleeping.delete(timer);
        resolve();
      }, ms);
      this.#sleeping.add(timer);
    });
  }

  /** Sends one pending message, trying up to `SEND_ATTEMPTS` times with the same `clientMessageId`. */
  async #deliver(id: string): Promise<void> {
    const item = this.#pending.find((p) => p.id === id);
    if (!item) return;
    for (let attempt = 1; attempt <= SEND_ATTEMPTS && !this.#disposed; attempt++) {
      try {
        if (this.#phase !== 'ready' && !(await this.#connect())) throw new CoreError(0);
        await this.#call(() => this.#transmit(item));
        return;
      } catch (error) {
        if (this.#disposed) return;
        if (!retryable(error) || attempt === SEND_ATTEMPTS) {
          this.#fail(item, error);
          return;
        }
        await this.#sleep(RETRY_MS * attempt);
      }
    }
  }

  async #transmit(item: Pending): Promise<void> {
    const { api } = this.#options;
    const conversation = this.#conversation;
    if (conversation) {
      try {
        const message = await api.sendMessage(conversation.id, item.id, item.text);
        if (this.#conversation?.id !== conversation.id) return;
        this.#merge([message], false);
        this.#postMessages();
        void this.#pollNow(); // the agent's side, and the conversation's state
        return;
      } catch (error) {
        if (!is(error, 'CHAT_NOT_FOUND')) throw error;
        this.#forgetConversation(); // not this contact's any more (a new anonymous session): open a new one
      }
    }
    const created = await api.createConversation(item.id, item.text);
    this.#conversation = created;
    this.#postState();
    try {
      await this.#loadMessages(created.id);
    } catch {
      // Stored: the next read finds it.
    }
    this.#postMessages();
    this.#schedulePoll();
    void this.#sendRealtime(false);
  }

  #fail(item: Pending, error: unknown): void {
    item.failed = true;
    if (is(error, 'CHAT_CONVERSATION_CLOSED') && this.#conversation) this.#conversation = { ...this.#conversation, lifecycle: 'CLOSED' };
    this.#postState();
    this.#postMessages();
  }

  // ---- realtime ----

  /** A connection token for the panel's realtime client: once per open conversation, again when it asks. A failure leaves polling on. */
  async #sendRealtime(asked: boolean): Promise<void> {
    if (!asked && (this.#realtimeAsked || !this.#open)) return;
    if (!this.#panelReady || this.#phase !== 'ready' || this.#conversation?.lifecycle !== 'OPEN') return;
    this.#realtimeAsked = true;
    try {
      const token = await this.#call(() => this.#options.api.realtimeToken());
      if (this.#disposed || !isAuthToken(token.token) || !isRealtimeEndpoint(token.endpoint)) return;
      const expiresAt = Number.isNaN(Date.parse(token.expiresAt)) ? new Date(Date.now() + 300_000).toISOString() : token.expiresAt;
      this.#post({ type: 'chat-realtime', token: token.token, endpoint: token.endpoint, expiresAt });
    } catch {
      this.#realtimeAsked = false; // tried again on the next open; polling carries on meanwhile
    }
  }

  // ---- the panel ----

  #post(message: LoaderMessage): void {
    if (this.#panelReady && !this.#disposed) this.#options.post(message);
  }

  #postSession(): void {
    if (this.#phase === 'idle') return;
    if (this.#phase === 'unavailable') this.#post({ type: 'chat-session', status: 'unavailable', reason: this.#reason ?? 'error' });
    else this.#post({ type: 'chat-session', status: this.#phase === 'ready' ? 'ready' : 'connecting' });
  }

  #postState(force = false): void {
    const conversation = this.#conversationState();
    if (!force && conversation === this.#lastState) return;
    this.#lastState = conversation;
    this.#post({ type: 'chat-state', conversation });
  }

  #postMessages(force = false): void {
    const messages = this.#view();
    const signature = JSON.stringify(messages);
    if (!force && signature === this.#lastMessages) return;
    this.#lastMessages = signature;
    this.#post({ type: 'chat-messages', messages });
  }
}
