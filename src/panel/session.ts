/**
 * The panel's session: the one place it decides whether the visitor is signed
 * in. The protocol has already checked the sender (exact parent origin and
 * window) and the token's shape; the server checks the token itself.
 *
 * Each token from the loader is exchanged once at our session endpoint (same
 * origin), with the parent origin the panel bound at startup. The server
 * verifies the JWT (signature, issuer, audience, expiry, tenant, and that its
 * `origin` claim equals that bound origin), accepts each token only once, and
 * returns an opaque `sessionId` for later API calls plus `expiresIn`, measured
 * by the server's clock. All timing here is relative to that answer: the
 * browser's clock may be off by any amount and never meets `exp`.
 *
 * Refresh: shortly before the session expires, the panel asks the loader for a
 * new token (`auth-refresh`, which calls the host's `getToken({ refresh: true })`).
 * A rejected token (401: expired, already used, mis-bound; or a network
 * failure) or one that is about to expire triggers another refresh, with
 * backoff, at most `MAX_REFRESH_ATTEMPTS` times until a fresh token arrives;
 * then the panel is signed out. A host reusing a cached token (e.g. after a
 * panel reload) gets 401 for it, and the refresh asks for a new one.
 *
 * The token and the session id are kept in memory only: never logged, put in
 * a URL, or stored.
 */
import { isRecord } from '../config';

export interface SessionInfo {
  /** Opaque, for the panel's API calls. */
  sessionId: string;
  tenant: string;
  sub: string;
  name?: string;
  /** Seconds the session had left when the server answered. */
  expiresIn: number;
}

export type AuthState = { status: 'connecting' } | { status: 'authenticated'; session: SessionInfo } | { status: 'unauthenticated' };

/** How long before expiry the panel asks for a new token. A token with less left than this isn't fresh. */
export const REFRESH_BEFORE_EXPIRY_MS = 60_000;
/** Refreshes without getting a fresh token before the panel gives up. */
export const MAX_REFRESH_ATTEMPTS = 3;
/** Delay before the 2nd refresh attempt; doubles for each further one. The 1st is immediate. */
export const REFRESH_BACKOFF_MS = 1_000;

export interface PanelSessionOptions {
  /** Our session endpoint (same origin as the panel). */
  endpoint: URL;
  /** The parent origin the panel verified at startup. */
  origin: string;
  /** The panel's design system: the server derives the expected tenant from it. */
  system: string;
  /** Asks the loader for a token: `token-request`, or `auth-refresh` when `refresh`. */
  requestToken: (refresh: boolean) => void;
  onChange: (state: AuthState) => void;
  fetch?: typeof fetch;
}

function isSessionInfo(value: unknown): value is SessionInfo {
  return (
    isRecord(value) &&
    typeof value.sessionId === 'string' &&
    typeof value.tenant === 'string' &&
    typeof value.sub === 'string' &&
    typeof value.expiresIn === 'number' &&
    Number.isFinite(value.expiresIn) &&
    value.expiresIn >= 0 &&
    (value.name === undefined || typeof value.name === 'string')
  );
}

export class PanelSession {
  #state: AuthState = { status: 'connecting' };
  /** Bumped by every token, so a slow exchange for an older token can't overwrite a newer one's outcome. */
  #generation = 0;
  /** Refreshes asked for since the last fresh token. */
  #attempts = 0;
  /** The current session is still valid (its expiry timer hasn't fired). */
  #valid = false;
  #refreshTimer: ReturnType<typeof setTimeout> | undefined;
  #expiryTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #options: PanelSessionOptions;

  constructor(options: PanelSessionOptions) {
    this.#options = options;
  }

  get state(): AuthState {
    return this.#state;
  }

  /** Asks the loader for the first token. */
  start(): void {
    this.#options.requestToken(false);
  }

  /** A token arrived from the loader. */
  async accept(token: string): Promise<void> {
    const generation = ++this.#generation;
    const session = await this.#exchange(token);
    if (generation !== this.#generation) return;
    if (!session) {
      this.#refresh();
      return;
    }
    const lifetime = session.expiresIn * 1000;
    clearTimeout(this.#expiryTimer);
    this.#valid = true;
    this.#expiryTimer = setTimeout(() => this.#expire(), lifetime);
    this.#set({ status: 'authenticated', session });
    if (lifetime > REFRESH_BEFORE_EXPIRY_MS) {
      // Fresh: the next refresh is due shortly before it expires.
      this.#attempts = 0;
      this.#schedule(lifetime - REFRESH_BEFORE_EXPIRY_MS);
    } else {
      this.#refresh(); // about to expire: still counts as an attempt, with backoff
    }
  }

  /** The host has no token for this visitor. A still-valid session stays until it expires. */
  unavailable(): void {
    clearTimeout(this.#refreshTimer);
    this.#attempts = MAX_REFRESH_ATTEMPTS; // nothing to retry until a token arrives
    if (!this.#valid) this.#signOut();
  }

  async #exchange(token: string): Promise<SessionInfo | undefined> {
    const { endpoint, origin, system, fetch: send = fetch } = this.#options;
    try {
      const response = await send(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ origin, system }),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
      });
      if (!response.ok) return undefined;
      const body: unknown = await response.json();
      return isSessionInfo(body) ? body : undefined;
    } catch {
      return undefined; // network failure: handled like a rejection; the error may quote the request, so it isn't logged
    }
  }

  /** Asks for a new token, with backoff; signs out (once nothing valid is left) after too many attempts. */
  #refresh(): void {
    if (this.#attempts >= MAX_REFRESH_ATTEMPTS) {
      if (!this.#valid) this.#signOut();
      return;
    }
    const delay = this.#attempts === 0 ? 0 : REFRESH_BACKOFF_MS * 2 ** (this.#attempts - 1);
    this.#attempts++;
    this.#schedule(delay);
  }

  #schedule(delay: number): void {
    clearTimeout(this.#refreshTimer);
    this.#refreshTimer = setTimeout(() => this.#options.requestToken(true), delay);
  }

  /** The session ran out. A token exchange still in flight may yet bring a new one. */
  #expire(): void {
    this.#valid = false;
    if (this.#attempts >= MAX_REFRESH_ATTEMPTS) {
      this.#signOut();
      return;
    }
    this.#set({ status: 'connecting' });
    this.#refresh();
  }

  #signOut(): void {
    clearTimeout(this.#refreshTimer);
    clearTimeout(this.#expiryTimer);
    this.#valid = false;
    this.#set({ status: 'unauthenticated' });
  }

  #set(state: AuthState): void {
    this.#state = state;
    this.#options.onChange(state);
  }
}
