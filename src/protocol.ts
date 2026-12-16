/**
 * Loader ⇄ panel postMessage protocol (versioned).
 *
 * The in-page loader (host origin) and the conversation panel (an iframe on
 * our origin) exchange flat, typed messages:
 *
 *   { protocol: 'ds-chat', version: 1, type: 'mode', mode: 'dark' }
 *
 * Receivers accept a message only when it comes from the exact expected origin
 * AND window (`event.source`), and it matches the schema for its type exactly:
 * own properties only (a polluted `Object.prototype` can't supply fields), no
 * unknown types, no missing or extra fields. Anything else is ignored.
 * Senders always name the exact target origin, never `*`.
 */
import type { ColorMode } from '@brewflocktechnologies-ui/design-tokens/canonical';
import { isRealtimeEndpoint } from './origin';

export const PROTOCOL = 'ds-chat';
export const PROTOCOL_VERSION = 1;

/** Panel size classes; their dimensions come from the design system's tokens, in the widget's CSS. */
export const panelSizes = ['regular', 'large'] as const;
export type PanelSize = (typeof panelSizes)[number];

/** Loader → panel. */
export type LoaderMessage =
  | { type: 'open' } // the panel was opened with the keyboard: move focus to its first control
  | { type: 'pointer-open' } // opened with a pointer: focus in, on no control (no focus ring the visitor did not tab to)
  | { type: 'mode'; mode: ColorMode } // resolved colour mode changed
  | { type: 'auth'; token: string } // session token: a short-lived, origin-bound JWT from the host's getToken()
  | { type: 'auth-unavailable' } // the host has no token for this visitor (signed out, or getToken failed)
  | { type: 'greet-message'; text: string } // the visitor's first message, typed in the greeting on the host page
  | { type: 'layout'; compact: boolean } // compact: a phone-sized screen, where the panel fills it (no expand)
  // Core mode (the chat backend): the host page's widget makes every API call and tells the panel the outcome.
  | { type: 'chat-session'; status: ChatSessionStatus; reason?: ChatUnavailableReason; name?: string }
  | { type: 'chat-state'; conversation: ChatConversationState; id?: string } // id: the conversation's, to match its typing events
  | { type: 'chat-messages'; messages: ChatMessageView[] } // the full current list (the last `CHAT_MESSAGES_MAX`)
  | { type: 'chat-realtime'; token: string; endpoint: string; expiresAt: string }; // a connection token for the realtime service

/** Panel → loader. */
export type PanelMessage =
  | { type: 'ready' } // tokens applied and UI rendered
  | { type: 'close' } // user closed the panel (button or Escape)
  | { type: 'resize'; size: PanelSize } // the size class the panel wants
  | { type: 'token-request' } // needs a session token (the host may return one it has cached)
  | { type: 'auth-refresh' } // the last token was rejected or is about to expire: needs a new one
  | { type: 'visitor-message' } // the visitor sent their first message (the launcher's hint retires)
  | { type: 'chat-send'; text: string; clientMessageId: string } // send (the first one opens the conversation); a retry carries the same id
  | { type: 'chat-end' } // the visitor ends the chat
  | { type: 'chat-refresh' } // a realtime push arrived: read the conversation now
  | { type: 'chat-realtime-request' } // the realtime client needs a fresh connection token
  | { type: 'chat-live'; live: boolean } // the realtime connection is up (polling can slow down) or down
  | { type: 'chat-typing'; typing: boolean }; // the visitor started or stopped typing (the loader throttles what it sends to core)

export const chatSessionStatuses = ['connecting', 'ready', 'unavailable'] as const;
export type ChatSessionStatus = (typeof chatSessionStatuses)[number];
/** Why the chat is unavailable: the site's origin is not allowed, the chat is off, sign-in is needed, the site is busy, or anything else. */
export const chatUnavailableReasons = ['origin', 'disabled', 'sign-in', 'busy', 'error'] as const;
export type ChatUnavailableReason = (typeof chatUnavailableReasons)[number];
export const chatConversationStates = ['none', 'queued', 'with-agent', 'closed'] as const;
export type ChatConversationState = (typeof chatConversationStates)[number];

/** One message of the conversation as the panel shows it. `seq` is 0 for a message the server has not stored yet. */
export interface ChatMessageView {
  /** The `clientMessageId` of an own message still pending or failed, else the server's id. */
  id: string;
  seq: number;
  sender: 'own' | 'other' | 'system';
  text: string;
  /** Epoch milliseconds. */
  at: number;
  pending?: boolean;
  failed?: boolean;
  /** An own stored message: stored (one tick), received by the agent's device (two) or seen (two, accented). */
  status?: ChatMessageStatus;
}

export const chatMessageStatuses = ['sent', 'delivered', 'seen'] as const;
export type ChatMessageStatus = (typeof chatMessageStatuses)[number];

/** The longest message list the loader sends (the most recent messages). */
export const CHAT_MESSAGES_MAX = 200;
/** Longest message text the visitor sends, in characters (core takes 8192 bytes: 2000 characters stay below it). */
export const CHAT_SEND_MAX_LENGTH = 2000;
/** Longest message text received from an agent, in characters. */
const CHAT_RECEIVED_MAX_LENGTH = 8192;

export type Envelope<M> = M & { protocol: typeof PROTOCOL; version: typeof PROTOCOL_VERSION };

type FieldCheck = (value: unknown) => boolean;
type Schema<M extends { type: string }> = { [T in M['type']]: Record<Exclude<keyof Extract<M, { type: T }>, 'type'>, FieldCheck> };

/** Bearer token (a JWT, opaque to the loader): printable ASCII, no whitespace, bounded. */
export const isAuthToken = (value: unknown): value is string => typeof value === 'string' && /^[\x21-\x7e]{1,8192}$/.test(value);
const isMode: FieldCheck = (v) => v === 'light' || v === 'dark';
/** Longest first message typed in the greeting, in characters. */
export const GREET_MESSAGE_MAX_LENGTH = 2000;
/** A non-blank string of at most `GREET_MESSAGE_MAX_LENGTH` characters. */
const isGreetText: FieldCheck = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= GREET_MESSAGE_MAX_LENGTH;
const isPanelSize: FieldCheck = (v) => panelSizes.includes(v as PanelSize);

/** A field that may be absent. */
const optional = (check: FieldCheck): FieldCheck => Object.assign((v: unknown) => check(v), { optional: true });
const oneOf = (values: readonly string[]): FieldCheck => (v) => typeof v === 'string' && values.includes(v);
const isBool: FieldCheck = (v) => typeof v === 'boolean';
const isUuid: FieldCheck = (v) => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isSendText: FieldCheck = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= CHAT_SEND_MAX_LENGTH;
const isVisitorName: FieldCheck = (v) => typeof v === 'string' && v.length > 0 && v.length <= 80;
const isInstant: FieldCheck = (v) => typeof v === 'string' && v.length <= 64 && !Number.isNaN(Date.parse(v));
const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** The fields of one message item: exact, own properties only, like a protocol message. */
const messageFields: Record<keyof ChatMessageView, FieldCheck> = {
  id: (v) => typeof v === 'string' && v.length > 0 && v.length <= 64,
  seq: isCount,
  sender: oneOf(['own', 'other', 'system']),
  text: (v) => typeof v === 'string' && v.length <= CHAT_RECEIVED_MAX_LENGTH,
  at: isCount,
  pending: optional(isBool),
  failed: optional(isBool),
  status: optional(oneOf(chatMessageStatuses)),
};

function hasFields(value: Record<string, unknown>, fields: Record<string, FieldCheck>): boolean {
  const keys = Object.keys(value);
  const required = Object.keys(fields).filter((key) => !(fields[key] as { optional?: boolean }).optional);
  return required.every((key) => keys.includes(key)) && keys.every((key) => hasOwn(fields, key) && fields[key](value[key]));
}

const isMessageList: FieldCheck = (v) =>
  Array.isArray(v) &&
  v.length <= CHAT_MESSAGES_MAX &&
  v.every((item) => typeof item === 'object' && item !== null && !Array.isArray(item) && hasFields(item as Record<string, unknown>, messageFields));

const loaderSchema: Schema<LoaderMessage> = {
  open: {},
  'pointer-open': {},
  mode: { mode: isMode },
  auth: { token: isAuthToken },
  'auth-unavailable': {},
  'greet-message': { text: isGreetText },
  layout: { compact: (v) => typeof v === 'boolean' },
  'chat-session': { status: oneOf(chatSessionStatuses), reason: optional(oneOf(chatUnavailableReasons)), name: optional(isVisitorName) },
  'chat-state': { conversation: oneOf(chatConversationStates), id: optional((v) => typeof v === 'string' && v.length > 0 && v.length <= 64) },
  'chat-messages': { messages: isMessageList },
  'chat-realtime': { token: isAuthToken, endpoint: isRealtimeEndpoint, expiresAt: isInstant },
};

const panelSchema: Schema<PanelMessage> = {
  ready: {},
  close: {},
  resize: { size: isPanelSize },
  'token-request': {},
  'auth-refresh': {},
  'visitor-message': {},
  'chat-send': { text: isSendText, clientMessageId: isUuid },
  'chat-end': {},
  'chat-refresh': {},
  'chat-realtime-request': {},
  'chat-live': { live: isBool },
  'chat-typing': { typing: isBool },
};

const ENVELOPE_KEYS = ['protocol', 'version', 'type'];
const hasOwn = (object: object, key: string) => Object.hasOwn(object, key);

function parse<M extends { type: string }>(schema: Schema<M>, data: unknown): M | undefined {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined;
  const message = data as Record<string, unknown>;
  if (!ENVELOPE_KEYS.every((key) => hasOwn(message, key))) return undefined;
  if (message.protocol !== PROTOCOL || message.version !== PROTOCOL_VERSION) return undefined;
  if (typeof message.type !== 'string' || !hasOwn(schema, message.type)) return undefined;
  const fields = schema[message.type as M['type']] as Record<string, FieldCheck>;
  const keys = Object.keys(message).filter((key) => !ENVELOPE_KEYS.includes(key));
  const body = Object.fromEntries(keys.map((key) => [key, message[key]]));
  if (!hasFields(body, fields)) return undefined;
  const result: Record<string, unknown> = { type: message.type };
  for (const key of keys) result[key] = message[key];
  return result as M;
}

/** Validates a message the panel received. */
export const parseLoaderMessage = (data: unknown): LoaderMessage | undefined => parse(loaderSchema, data);
/** Validates a message the loader received. */
export const parsePanelMessage = (data: unknown): PanelMessage | undefined => parse(panelSchema, data);

export function envelope<M extends { type: string }>(message: M): Envelope<M> {
  return { protocol: PROTOCOL, version: PROTOCOL_VERSION, ...message };
}

/**
 * Listens for protocol messages from exactly one window on exactly one origin.
 * `source` is read per message (an iframe's `contentWindow` changes on reload).
 * Returns a function that stops listening.
 */
export function listen<M>(
  from: { origin: string; source: () => MessageEventSource | null | undefined },
  parseMessage: (data: unknown) => M | undefined,
  onMessage: (message: M) => void,
): () => void {
  const handler = (event: MessageEvent) => {
    const source = from.source();
    if (!source || event.source !== source || event.origin !== from.origin) return;
    const message = parseMessage(event.data);
    if (message) onMessage(message);
  };
  window.addEventListener('message', handler);
  return () => window.removeEventListener('message', handler);
}
