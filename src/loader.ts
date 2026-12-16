/**
 * Chat embed loader (`embed/v1/loader.js`): a small classic script.
 *
 *   <script src="https://cdn.example/embed/v1/loader.js"
 *           data-system="acme" data-mode="system" data-dir="ltr" async></script>
 *
 * Reads its `data-*` config, finds the CDN base from its own `src`, and in
 * parallel (1) resolves the published design-system version
 * (`ds/<system>/current.json`) and fetches its `tokens.json`, (2) imports
 * the launcher chunk, and (3) fetches the Studio's saved widget settings
 * (`api/embed/config`). Once the Studio has saved the system's settings they replace
 * the snippet's look-and-feel attributes; otherwise, or when the request fails, the snippet's attributes apply.
 * Then it mounts one `<ds-chat-widget-v1>`. The panel
 * loads only when opened. Nothing on the host page is patched (no polyfills).
 *
 * Auth: the host page defines
 *   window.dsChat = { getToken: ({ refresh }) => token | undefined | Promise<…> }
 * returning a short-lived JWT its backend got from our token endpoint (never
 * the tenant secret). It is called when the panel needs a token, with
 * `refresh: true` when the last one was rejected or is about to expire.
 * `undefined` means the visitor isn't signed in: the panel says so.
 *
 * Core mode: with `data-widget-key` and `data-api` (the chat backend's origin) the widget talks to
 * platform-core's customer chat API from the host page (see `./chat`), and `getToken` returns the
 * customer's Keycloak access token for the API instead (or `undefined`: an anonymous visitor).
 */
import { assertValidSystemId, assertValidVersion } from '@brewflocktechnologies-ui/design-tokens/ids';
import { assertTokensShape, cdnBase, configUrl, effectiveDataset, isRecord, pointerUrl, readEmbedConfigLeniently, readWidgetSettingsResponse, tokensUrl } from './config';
import type * as Launcher from './launcher';

/** Hashed launcher chunk path relative to the loader, injected at build time from the Vite manifest. */
declare const __DS_LAUNCHER_CHUNK__: string;

declare global {
  interface Window {
    dsChat?: { getToken?: Launcher.GetToken };
  }
}

/** Set once per page, so a snippet pasted twice (or two loader versions of v1) mounts one widget. */
const BOOTED = Symbol.for('ds-chat.v1.loader');

/** The settings request gives up after this long, so a slow endpoint never holds the chat back. */
const SETTINGS_TIMEOUT_MS = 3000;

async function fetchJson(url: URL): Promise<unknown> {
  const response = await fetch(url, { credentials: 'omit' });
  if (!response.ok) throw new Error(`[ds-chat] ${url.pathname}: HTTP ${response.status}`);
  return response.json();
}

/**
 * The Studio's saved widget settings for `system`, or undefined when the snippet's own attributes apply: the endpoint
 * does not know the system (404), or the request fails or times out (one warning). Never rejects.
 */
async function fetchWidgetSettings(base: URL, system: string): Promise<Record<string, string> | undefined> {
  try {
    const response = await fetch(configUrl(base, system), { credentials: 'omit', signal: AbortSignal.timeout(SETTINGS_TIMEOUT_MS) });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`[ds-chat] api/embed/config: HTTP ${response.status}`);
    return readWidgetSettingsResponse(await response.json());
  } catch (error) {
    console.warn("[ds-chat] the chat settings could not be loaded: the snippet's attributes are used.", error);
    return undefined;
  }
}

async function boot(script: HTMLScriptElement): Promise<void> {
  // The system names the design system and the settings to fetch; an invalid one stops the loader (as before).
  const system = script.dataset.system ?? '';
  assertValidSystemId(system);
  const base = cdnBase(script.src);

  const settingsReady = fetchWidgetSettings(base, system);
  const systemReady = fetchJson(pointerUrl(base, system)).then(async (pointer) => {
    const version = isRecord(pointer) ? pointer.version : undefined;
    if (typeof version !== 'string') throw new Error(`[ds-chat] ${system}/current.json has no version`);
    assertValidVersion(version);
    const url = tokensUrl(base, system, version, 'tokens.json');
    const tokens = await fetchJson(url);
    assertTokensShape(tokens, url.pathname);
    return { version, tokens };
  });
  const launcherReady = import(/* @vite-ignore */ new URL(__DS_LAUNCHER_CHUNK__, script.src).href) as Promise<typeof Launcher>;

  const [settings, { version, tokens }, { mountChatWidget }] = await Promise.all([settingsReady, systemReady, launcherReady]);
  // An invalid setting is its default, with a warning: one bad attribute never takes the site's chat offline.
  const { config, dropped } = readEmbedConfigLeniently(effectiveDataset(script.dataset, settings) as DOMStringMap);
  for (const { reason } of dropped) console.warn(`${reason}: ignored, the default is used.`);
  mountChatWidget({
    ...config,
    version,
    tokens,
    base: base.href,
    getToken: (request) => window.dsChat?.getToken?.(request),
  });
}

const script = document.currentScript;
const registry = window as unknown as Record<symbol, boolean>;
if (script instanceof HTMLScriptElement && !registry[BOOTED]) {
  registry[BOOTED] = true;
  boot(script).catch((error: unknown) => console.error('[ds-chat] the chat widget could not start.', error));
}
