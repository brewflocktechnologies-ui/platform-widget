/**
 * The panel's view of the chat session in core mode: what the loader's `chat-session` message means for the
 * composer and the status line. (In the legacy mode `./session` decides it.)
 */
import type { ChatUnavailableReason, LoaderMessage } from '../protocol';

export interface CoreAuth {
  /** `authenticated`: the composer is enabled. */
  status: 'connecting' | 'authenticated' | 'unauthenticated';
  /** What the status line says; empty while the chat is usable. */
  text: string;
  name?: string;
}

export const CONNECTING_TEXT = 'Connecting…';

export const UNAVAILABLE_TEXT: Record<ChatUnavailableReason, string> = {
  origin: 'This chat is not available from this site',
  disabled: 'Chat is turned off',
  'sign-in': 'Sign-in required',
  busy: 'Busy: try again in a minute',
  error: 'Chat could not connect',
};

export const CORE_CONNECTING: CoreAuth = { status: 'connecting', text: CONNECTING_TEXT };

export function authOf(message: Extract<LoaderMessage, { type: 'chat-session' }>): CoreAuth {
  switch (message.status) {
    case 'ready':
      return { status: 'authenticated', text: '', name: message.name };
    case 'unavailable':
      return { status: 'unauthenticated', text: UNAVAILABLE_TEXT[message.reason ?? 'error'] };
    default:
      return CORE_CONNECTING;
  }
}
