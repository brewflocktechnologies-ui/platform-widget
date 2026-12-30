/**
 * The customer ("widget") API of platform-core, `/api/v1/chat/widget/**`, as plain typed calls.
 *
 * It runs on the HOST page, never in the panel: core checks the request's `Origin` header on every call against the
 * widget site's allowed origins, and only the host page's requests carry that origin. The browser sets the header
 * itself; nothing here sends or fakes it. No credentials (cookies) are sent: the session is the `X-Chat-Session` token,
 * kept in memory only (never logged, stored or put in a URL).
 *
 * Failures are `CoreError`s: `status` (0: no answer) and the RFC 9457 problem's `code` (`CHAT_SESSION_INVALID`, …).
 * Retrying (with the same `clientMessageId`) is the caller's business.
 */

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class CoreError extends Error {
  constructor(
    /** HTTP status; 0 when there was no answer (offline, blocked by CORS, timed out). */
    readonly status: number,
    /** The problem's `code`, e.g. `CHAT_ORIGIN_NOT_ALLOWED`. */
    readonly code?: string,
    detail?: string,
  ) {
    super(detail || code || `HTTP ${status}`);
    this.name = 'CoreError';
  }
}

export interface ChatSession {
  sessionToken: string;
  expiresAt: number;
  contactId: string;
  authenticated: boolean;
}

export interface ChatConversation {
  id: string;
  lifecycle: 'OPEN' | 'CLOSED';
  handlingState: string;
  lastMessageSeq: number;
  /** The highest message seq the agent side has read / received (0: none or an older core). */
  peerLastReadSeq: number;
  peerLastDeliveredSeq: number;
}

export interface ChatMessage {
  id: string;
  seq: number;
  sender: 'CUSTOMER' | 'AGENT';
  clientMessageId: string;
  body: string;
  at: number;
}

export interface ChatMessagePage {
  items: ChatMessage[];
  lastMessageSeq: number;
  hasMore: boolean;
}

export interface ChatRealtimeToken {
  token: string;
  endpoint: string;
  expiresAt: string;
}

/** One request gives up after this long, so a hung connection never blocks the chat. */
export const REQUEST_TIMEOUT_MS = 15_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const instant = (v: unknown): number => {
  const at = typeof v === 'string' ? Date.parse(v) : Number.NaN;
  return Number.isNaN(at) ? Date.now() : at;
};

function invalid(what: string): never {
  throw new CoreError(502, 'CHAT_BAD_RESPONSE', `unexpected ${what} from the chat API`);
}

function toSession(body: unknown): ChatSession {
  if (!isObject(body) || !str(body.sessionToken) || typeof body.expiresAt !== 'string') return invalid('session');
  return { sessionToken: body.sessionToken as string, expiresAt: instant(body.expiresAt), contactId: str(body.contactId), authenticated: body.authenticated === true };
}

function toConversation(body: unknown): ChatConversation {
  if (!isObject(body) || !str(body.id) || (body.lifecycle !== 'OPEN' && body.lifecycle !== 'CLOSED')) return invalid('conversation');
  return { id: body.id as string, lifecycle: body.lifecycle, handlingState: str(body.handlingState), lastMessageSeq: count(body.lastMessageSeq), peerLastReadSeq: count(body.peerLastReadSeq), peerLastDeliveredSeq: count(body.peerLastDeliveredSeq) };
}

function toMessage(body: unknown): ChatMessage {
  if (!isObject(body) || !str(body.id) || typeof body.body !== 'string' || (body.senderType !== 'CUSTOMER' && body.senderType !== 'AGENT')) return invalid('message');
  return { id: body.id as string, seq: count(body.seq), sender: body.senderType, clientMessageId: str(body.clientMessageId), body: body.body, at: instant(body.createdAt) };
}

export interface CoreClientOptions {
  /** The API's origin (`https://api.example`). */
  api: string;
  widgetKey: string;
  fetch?: FetchLike;
}

export class CoreClient {
  readonly #base: string;
  readonly #widgetKey: string;
  readonly #fetch: FetchLike;
  /** The session token: in memory only. */
  #token: string | undefined;

  constructor({ api, widgetKey, fetch: send }: CoreClientOptions) {
    this.#base = `${api}/api/v1/chat/widget`;
    this.#widgetKey = widgetKey;
    this.#fetch = send ?? ((input, init) => fetch(input, init));
  }

  get hasSession(): boolean {
    return this.#token !== undefined;
  }

  forget(): void {
    this.#token = undefined;
  }

  async #call(method: string, path: string, { body, headers, keepalive }: { body?: unknown; headers?: Record<string, string>; keepalive?: boolean } = {}): Promise<unknown> {
    const all: Record<string, string> = { ...headers };
    if (this.#token && !all['X-Chat-Session']) all['X-Chat-Session'] = this.#token;
    if (body !== undefined) all['Content-Type'] = 'application/json';
    let response: Response;
    try {
      response = await this.#fetch(`${this.#base}${path}`, {
        method,
        headers: all,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        keepalive,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      // The error may quote the request (and with it the token), so it is not kept.
      throw new CoreError(0);
    }
    if (response.status === 204) return undefined;
    let data: unknown;
    try {
      data = await response.json();
    } catch {
      data = undefined;
    }
    if (!response.ok) {
      const problem = isObject(data) ? data : {};
      throw new CoreError(response.status, typeof problem.code === 'string' ? problem.code : undefined, str(problem.detail) || str(problem.title));
    }
    return data;
  }

  /**
   * Starts a session. `bearer`: a Keycloak access token of a signed-in customer. `renew`: keeps the contact of the
   * current session (core revokes the old token). Replaces the session held here.
   */
  async bootstrap({ bearer, renew, displayName }: { bearer?: string; renew?: boolean; displayName?: string } = {}): Promise<ChatSession> {
    const headers: Record<string, string> = bearer ? { Authorization: `Bearer ${bearer}` } : {};
    if (!renew) this.#token = undefined; // a plain start sends no session; a renewal sends the current one (see `#call`)
    const session = toSession(await this.#call('POST', '/bootstrap', { body: { widgetKey: this.#widgetKey, displayName }, headers }));
    this.#token = session.sessionToken;
    return session;
  }

  async revoke(): Promise<void> {
    if (!this.#token) return;
    try {
      await this.#call('POST', '/session/revoke', { keepalive: true });
    } finally {
      this.#token = undefined;
    }
  }

  async realtimeToken(): Promise<ChatRealtimeToken> {
    const body = await this.#call('POST', '/realtime/token');
    if (!isObject(body) || !str(body.token) || !str(body.endpoint)) return invalid('realtime token');
    return { token: body.token as string, endpoint: body.endpoint as string, expiresAt: str(body.expiresAt) };
  }

  async conversations(): Promise<ChatConversation[]> {
    const body = await this.#call('GET', '/conversations');
    if (!isObject(body) || !Array.isArray(body.items)) return invalid('conversation list');
    return body.items.map(toConversation);
  }

  async conversation(id: string): Promise<ChatConversation> {
    return toConversation(await this.#call('GET', `/conversations/${encodeURIComponent(id)}`));
  }

  async createConversation(clientMessageId: string, body: string): Promise<ChatConversation> {
    return toConversation(await this.#call('POST', '/conversations', { body: { clientMessageId, body } }));
  }

  async messages(id: string, afterSeq: number, limit = 100): Promise<ChatMessagePage> {
    const body = await this.#call('GET', `/conversations/${encodeURIComponent(id)}/messages?afterSeq=${afterSeq}&limit=${limit}`);
    if (!isObject(body) || !Array.isArray(body.items)) return invalid('message page');
    return { items: body.items.map(toMessage), lastMessageSeq: count(body.lastMessageSeq), hasMore: body.hasMore === true };
  }

  async sendMessage(id: string, clientMessageId: string, body: string): Promise<ChatMessage> {
    return toMessage(await this.#call('POST', `/conversations/${encodeURIComponent(id)}/messages`, { body: { clientMessageId, body } }));
  }

  async markRead(id: string, lastReadSeq: number): Promise<void> {
    await this.#call('PUT', `/conversations/${encodeURIComponent(id)}/read-cursor`, { body: { lastReadSeq } });
  }

  /** The highest message received on this device. Core: 422 `CHAT_CURSOR_OUT_OF_RANGE` above the latest seq. */
  async markDelivered(id: string, lastDeliveredSeq: number): Promise<void> {
    await this.#call('PUT', `/conversations/${encodeURIComponent(id)}/delivered-cursor`, { body: { lastDeliveredSeq } });
  }

  /** The visitor started or stopped typing (best effort; answered 204). */
  async typing(id: string, typing: boolean): Promise<void> {
    await this.#call('POST', `/conversations/${encodeURIComponent(id)}/typing`, { body: { typing } });
  }

  async close(id: string): Promise<ChatConversation> {
    return toConversation(await this.#call('POST', `/conversations/${encodeURIComponent(id)}/close`));
  }
}
