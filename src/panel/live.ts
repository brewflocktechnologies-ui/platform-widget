/**
 * The panel's realtime connection (Centrifugo) in core mode.
 *
 * The loader sends a connection token and the WebSocket address (`chat-realtime`); the channels are in the token
 * (server-side subscriptions), so there is nothing to subscribe to here. A push carries identifiers only
 * (`message.created`, `conversation.updated`, `receipt.updated`, ...): it just tells the loader to read the conversation again
 * (`chat-refresh`), and the loader reads over REST. A `receipt.updated` must be well formed (conversation, seq, kind),
 * else it is ignored. A `typing` push is not a read: it goes to `onTyping` (the panel's indicator). Delivery is best effort, so a (re)connection also asks for a read.
 *
 * `chat-live` tells the loader whether the connection is up: it polls every 30 s instead of every 3 s while it is.
 * A token the client needs again (expiry, reconnect) is asked from the loader (`chat-realtime-request`) and
 * answered by the next `chat-realtime`; no answer in 10 s is an error, which the client retries itself. When the
 * server ends the connection for good (code 3500 to 3999 or 4500 and up: e.g. the session was revoked), a fresh token is asked for and
 * the connection is reopened after a growing delay, a few times.
 *
 * `centrifuge` is imported here and only here, and only when a connection is made: it is a separate panel
 * chunk, never part of the launcher chunk.
 */
import { isRealtimeEndpoint } from '../origin';
import type { PanelMessage } from '../protocol';

/** The parts of the Centrifuge client this module uses (the tests give it a fake). */
export interface LiveClient {
  on(event: 'connected' | 'connecting' | 'disconnected' | 'publication' | 'error', listener: (context: any) => void): unknown;
  connect(): void;
  disconnect(): void;
  setToken(token: string): void;
}

export type LiveFactory = (endpoint: string, options: { token: string; getToken: () => Promise<string> }) => LiveClient | Promise<LiveClient>;

export const TOKEN_TIMEOUT_MS = 10_000;
export const RECONNECT_BASE_MS = 1000;
export const RECONNECT_MAX_MS = 30_000;
export const RECONNECT_ATTEMPTS = 6;
/** Centrifugo's "do not reconnect by yourself" disconnect codes: 3500 to 3999, and 4500 and up (4000 to 4499 reconnect on their own). */
export const FINAL_DISCONNECT_CODE = 3500;
const isFinal = (code: unknown): boolean => typeof code === 'number' && ((code >= FINAL_DISCONNECT_CODE && code < 4000) || code >= 4500);

const defaultFactory: LiveFactory = async (endpoint, options) => {
  const { Centrifuge } = await import('centrifuge');
  return new Centrifuge(endpoint, options) as unknown as LiveClient;
};

export interface Live {
  /** A `chat-realtime` message arrived: the answer to a token request, or the first token (which opens the connection). */
  accept(message: { token: string; endpoint: string }): void;
  stop(): void;
}

export interface LiveOptions {
  send: (message: PanelMessage) => void;
  factory?: LiveFactory;
  /** The agent started or stopped typing in a conversation (the panel checks it is the shown one). */
  onTyping?: (event: { conversationId: string; typing: boolean }) => void;
}

type Push = { type?: unknown; conversationId?: unknown; typing?: unknown; seq?: unknown; kind?: unknown };
const isRecord = (data: unknown): data is Push => typeof data === 'object' && data !== null && !Array.isArray(data);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64;
/** Any typed push means 'read again' (message.created, conversation.closed, ...), but a `receipt.updated` must carry what core sends. */
const isRefresh = (data: Push): boolean =>
  typeof data.type === 'string' && (data.type !== 'receipt.updated' || (isId(data.conversationId) && Number.isSafeInteger(data.seq) && (data.kind === 'read' || data.kind === 'delivered')));

export function createLive({ send, factory = defaultFactory, onTyping }: LiveOptions): Live {
  let client: LiveClient | undefined;
  let starting = false;
  let stopped = false;
  let live = false;
  let attempts = 0;
  let waiting: { resolve: (token: string) => void; reject: (error: Error) => void } | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  const setLive = (value: boolean) => {
    if (value === live) return;
    live = value;
    send({ type: 'chat-live', live });
  };

  /** Asks the loader for a token; the next `accept` answers. */
  const requestToken = (): Promise<string> =>
    new Promise((resolve, reject) => {
      waiting?.reject(new Error('[ds-chat] the realtime token request was replaced'));
      const timer = setTimeout(() => {
        waiting = undefined;
        reject(new Error('[ds-chat] no realtime token from the host page'));
      }, TOKEN_TIMEOUT_MS);
      waiting = {
        resolve: (token) => {
          clearTimeout(timer);
          waiting = undefined;
          resolve(token);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
      send({ type: 'chat-realtime-request' });
    });

  /** After a final disconnect: a fresh token and a new connection, later each time. */
  const reconnectLater = (connection: LiveClient) => {
    if (stopped || attempts >= RECONNECT_ATTEMPTS) return;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempts++, RECONNECT_MAX_MS);
    retryTimer = setTimeout(async () => {
      try {
        connection.setToken(await requestToken());
        if (!stopped) connection.connect();
      } catch {
        reconnectLater(connection);
      }
    }, delay);
  };

  const wire = (connection: LiveClient) => {
    connection.on('connected', () => {
      attempts = 0;
      setLive(true);
      send({ type: 'chat-refresh' }); // pushes sent while it was down are lost: read once
    });
    connection.on('connecting', () => setLive(false));
    connection.on('disconnected', (context: { code?: number }) => {
      setLive(false);
      if (isFinal(context?.code)) reconnectLater(connection);
    });
    connection.on('publication', (context: { data?: unknown }) => {
      const data = context?.data;
      if (!isRecord(data)) return;
      if (data.type === 'typing') {
        if (isId(data.conversationId) && typeof data.typing === 'boolean') onTyping?.({ conversationId: data.conversationId, typing: data.typing });
      } else if (isRefresh(data)) send({ type: 'chat-refresh' });
    });
  };

  return {
    accept({ token, endpoint }) {
      if (stopped) return;
      if (waiting) {
        waiting.resolve(token);
        return;
      }
      if (client || starting || !isRealtimeEndpoint(endpoint)) return;
      starting = true;
      void (async () => {
        try {
          const connection = await factory(endpoint, { token, getToken: requestToken });
          if (stopped) return;
          client = connection;
          wire(connection);
          connection.connect();
        } catch (error) {
          console.error('[ds-chat] the realtime connection could not start; the chat keeps polling.', error);
        } finally {
          starting = false;
        }
      })();
    },
    stop() {
      stopped = true;
      clearTimeout(retryTimer);
      waiting?.reject(new Error('[ds-chat] stopped'));
      client?.disconnect();
    },
  };
}
