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
import type { ColorMode } from '@ds/tokens';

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
  | { type: 'layout'; compact: boolean }; // compact: a phone-sized screen, where the panel fills it (no expand)

/** Panel → loader. */
export type PanelMessage =
  | { type: 'ready' } // tokens applied and UI rendered
  | { type: 'close' } // user closed the panel (button or Escape)
  | { type: 'resize'; size: PanelSize } // the size class the panel wants
  | { type: 'token-request' } // needs a session token (the host may return one it has cached)
  | { type: 'auth-refresh' } // the last token was rejected or is about to expire: needs a new one
  | { type: 'visitor-message' }; // the visitor sent their first message (the launcher's hint retires)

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

const loaderSchema: Schema<LoaderMessage> = {
  open: {},
  'pointer-open': {},
  mode: { mode: isMode },
  auth: { token: isAuthToken },
  'auth-unavailable': {},
  'greet-message': { text: isGreetText },
  layout: { compact: (v) => typeof v === 'boolean' },
};

const panelSchema: Schema<PanelMessage> = {
  ready: {},
  close: {},
  resize: { size: isPanelSize },
  'token-request': {},
  'auth-refresh': {},
  'visitor-message': {},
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
  if (keys.length !== Object.keys(fields).length) return undefined;
  if (!keys.every((key) => hasOwn(fields, key) && fields[key](message[key]))) return undefined;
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
