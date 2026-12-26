/**
 * `<ds-chat-widget-v1>`: the in-page part of the chat embed.
 *
 * - Shadow DOM, with the design system's tokens and an `all: initial` reset
 *   applied to an inner `.ds-root` (`@ds/engine/embed`), never to `:host`, so
 *   host rules on the tag can't restyle it. Its internals (the launcher and
 *   its icon button) are scoped elements.
 * - Mode: `light` / `dark`, or `system`, which follows `prefers-color-scheme`
 *   live; changes are re-applied here and sent to the panel.
 * - The conversation panel is an iframe on our origin, created on first open.
 *   Messages to and from it use the typed protocol (exact origin and window).
 *   If it isn't ready within `PANEL_READY_TIMEOUT_MS`, the widget closes again.
 * - Keyboard: the launcher opens with Enter or Space and focus moves into the
 *   panel; Escape (in the page or the panel) closes it and focus returns to
 *   the launcher.
 * - No inline styles: the panel's size is a `data-size` class styled here.
 * - Phone-sized screens (`compact`: narrower than the panel beside its
 *   margins, measured from the tokens, as no media query may hold a length):
 *   smaller margins, and the open panel fills the screen above the trigger,
 *   without expand (the panel hears `layout`), as the old widget's mobile view.
 * - The trigger (`data-trigger`) is the launcher, the chat bar or the chat
 *   card (`ds-chatbar`, from `data-chatbar-*`; the card collapses to the bar
 *   once the chat has been opened and closed). `data-corner` docks the widget
 *   in a bottom or top corner.
 * - The launcher's size, shape, ring, hover dots, attention motion, icons, image
 *   (`data-launcher-image`, filling it with `data-launcher-icon-fill`) and
 *   hide-on-open come from `data-launcher-*`; the hint goes with the launcher
 *   only, and the greeting never shows with the chat card. The chat bar's and
 *   card's image is `data-chatbar-image`. The unread badge's place, tone and
 *   pulse (`data-badge-*`) are set on the trigger; its count is the agent messages that
 *   arrived while the panel was closed (core mode), cleared when it opens.
 * - The launcher's hint (`data-hint`, `data-hint-*`) shows until the visitor
 *   first opens the chat; it stays hidden after the panel closes again.
 * - Core mode (`data-widget-key` and `data-api`): a `ChatBridge` (`./chat/bridge`) makes every call to the chat
 *   backend from here, on the host's origin, and the panel only shows the conversation (the `chat-*` messages).
 *   It starts when the panel is first opened and stops with the element.
 * - The greeting (`data-greet`, `data-greet-*`) opens above the launcher
 *   `delay` seconds after load. It retires for the page view when the visitor
 *   opens the chat (from the launcher or the greeting), dismisses it (focus
 *   returns to the launcher) or sends a message. A first message typed in it
 *   opens the chat and goes to the panel (`greet-message`) once it is ready.
 */
import { css, LitElement, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { property, query, state } from 'lit/decorators.js';
import { html } from 'lit/static-html.js';
import { getSystemMode, resolveMode, watchSystemMode } from '@brewflocktechnologies-ui/design-tokens/runtime';
import { applyEmbedTokens, EMBED_ROOT_CLASS } from '@brewflocktechnologies-ui/design-tokens/runtime/embed';
import { DsChatbar, DsChatLauncher, DsGreetWindow, isIconName, ScopedElementsMixin, setIconOverrides, type IconName, type OpenChangeDetail } from '@brewflocktechnologies-ui/lit-components';
import type { CanonicalTokenMap, ColorMode } from '@brewflocktechnologies-ui/design-tokens';
import { ChatBridge } from './chat/bridge';
import { chime } from './chat/chime';
import { CoreClient } from './chat/client';
import { iconOverridesOf, isDismissKey, launcherLabel, panelUrl, type EmbedConfig } from './config';
import { envelope, isAuthToken, listen, parsePanelMessage, type LoaderMessage, type PanelMessage, type PanelSize } from './protocol';

export const WIDGET_TAG = 'ds-chat-widget-v1';
export const PANEL_READY_TIMEOUT_MS = 8000;
/** The panel is loaded when the browser is idle after the page has loaded; at the latest this long after (and without `requestIdleCallback`, this long after the load). */
export const IDLE_PREWARM_MS = 2000;

/** Passed to the host's `getToken()`. `refresh`: the last token was rejected or is about to expire, so don't return a cached one. */
export interface TokenRequest {
  refresh: boolean;
}

export type GetToken = (request: TokenRequest) => string | undefined | Promise<string | undefined>;

export interface WidgetOptions extends EmbedConfig {
  /** Published design-system version (from `current.json`). */
  version: string;
  tokens: Record<ColorMode, CanonicalTokenMap>;
  /** CDN base URL; the panel is served from its origin. */
  base: string;
  /** The host's session token source: a short-lived JWT its backend gets from our token endpoint. */
  getToken?: GetToken;
}

export class DsChatWidget extends ScopedElementsMixin(LitElement) {
  static override readonly scopedElements = { 'ds-chat-launcher': DsChatLauncher, 'ds-chatbar': DsChatbar, 'ds-greet-window': DsGreetWindow };
  static override readonly styles = css`
    :host {
      display: contents;
    }
    /* Covers the viewport (inset by the margin) without catching pointer events,
       so the panel can shrink to fit any viewport without viewport units. */
    .dock {
      position: fixed;
      inset: var(--ds-spacing-xxl);
      z-index: 2147483000;
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      justify-content: flex-end;
      gap: var(--ds-spacing-m);
      pointer-events: none;
    }
    .dock[data-corner='start'],
    .dock[data-corner='top-start'] {
      align-items: flex-start;
    }
    /* Top corners: the trigger at the top, the greeting and the panel below it. */
    .dock[data-corner='top-end'],
    .dock[data-corner='top-start'] {
      flex-direction: column-reverse;
    }
    /* data-launcher-flat: the launcher's only shadow is the shadow.16 token, so it is set to none on this element. */
    .launcher[data-flat] {
      --ds-shadow-16: 0 0 0 transparent;
    }
    .dock > * {
      flex-shrink: 0;
      pointer-events: auto;
    }
    .dock > .panel {
      display: block;
      flex-shrink: 1;
      inline-size: calc(var(--ds-spacing-xxxl) * 12);
      block-size: calc(var(--ds-spacing-xxxl) * 18);
      min-block-size: 0;
      max-inline-size: 100%;
      border: var(--ds-stroke-width-thin) solid var(--ds-color-stroke-2);
      border-radius: var(--ds-radius-surface);
      box-shadow: var(--ds-shadow-16);
      background-color: var(--ds-color-surface-canvas);
    }
    /* data-window-flat: the frame's shadow (the welcome card's is dropped inside the panel). */
    .dock > .panel[data-flat] {
      box-shadow: none;
    }
    /* Expanded is wider only: the height stays, as in ds-chat-panel's own expanded state. */
    .dock > .panel[data-size='large'] {
      inline-size: calc(var(--ds-spacing-xxxl) * 20);
    }
    /* A phone-sized screen (compact): smaller margins, and the open panel fills the screen above
       the trigger, with no frame of its own. After the size rules, so they give way. */
    .dock[data-compact] {
      inset: var(--ds-spacing-m);
    }
    .dock[data-compact] > .panel {
      position: fixed;
      inset: 0;
      z-index: 1;
      inline-size: 100%;
      block-size: 100%;
      max-inline-size: none;
      border-style: none;
      border-radius: 0;
      box-shadow: none;
    }
    .dock[data-compact][data-open] > .trigger {
      visibility: hidden;
    }
    /* The compact breakpoint: the panel's full width beside its regular margins (measured, never shown). */
    .measure {
      position: fixed;
      inset-block-start: 0;
      inset-inline-start: 0;
      inline-size: calc(var(--ds-spacing-xxxl) * 12 + var(--ds-spacing-xxl) * 2);
      visibility: hidden;
      pointer-events: none;
    }
    /* A closed greeting is invisible: its box must not catch clicks meant for the page. */
    .dock > .greet:not([open]) {
      pointer-events: none;
    }
    [hidden] {
      display: none !important;
    }
  `;

  @property({ attribute: false }) accessor options!: WidgetOptions;

  @state() private accessor open = false;
  @state() private accessor mode: ColorMode = 'light';
  /** The panel iframe's URL, set on first open; the frame then stays (with its conversation). */
  @state() private accessor panelSrc: string | undefined = undefined;
  @state() private accessor panelReady = false;
  @state() private accessor panelSize: PanelSize = 'regular';
  /** A phone-sized screen: the open panel fills it. */
  @state() private accessor compact = false;
  /** The visitor has opened the chat (or sent a message): the hint is retired. */
  @state() private accessor hintRetired = false;
  /** The greeting's delay has passed. */
  @state() private accessor greetingDue = false;
  /** The visitor has opened the chat, dismissed the greeting or sent a message: the greeting is gone for this page view. */
  @state() private accessor greetingRetired = false;
  /** Core mode: agent messages that arrived while the panel was closed (the trigger's badge). */
  @state() private accessor unread = 0;

  @query('iframe') private accessor frame!: HTMLIFrameElement | null;
  @query('.measure') private accessor measure!: HTMLElement | null;
  /** The trigger: the launcher, or the chat bar / card. */
  @query('.dock > .trigger') private accessor launcher!: DsChatLauncher | DsChatbar | null;

  #panelOrigin = '';
  #readyTimer: ReturnType<typeof setTimeout> | undefined;
  #greetingTimer: ReturnType<typeof setTimeout> | undefined;
  /** A first message typed in the greeting, posted to the panel once it is ready. */
  #pendingGreet = '';
  /** `data-greet-icon` if it is a registry icon, else the greeting's default. */
  #greetingIcon: IconName = 'sparkles';
  /** `data-launcher-icon` / `data-chatbar-icon` if a registry icon, else none (the trigger's own glyph). */
  #launcherIcon: IconName | '' = '';
  #chatbarIcon: IconName | '' = '';
  readonly #cleanup: (() => void)[] = [];
  /** Numbers the panel's token requests, so only the latest answer reaches it. */
  #tokenRequests = 0;
  /** Core mode: the conversation, kept on this page's origin. Created when the panel is first opened. */
  #bridge: ChatBridge | undefined;

  override connectedCallback(): void {
    super.connectedCallback();
    // Icons the tenant replaced (data-icon-*), in the launcher, the bar and the greeting; the panel applies the same in its own document.
    setIconOverrides(iconOverridesOf(this.options.chat));
    const { mode, base } = this.options;
    this.#panelOrigin = new URL(base).origin;
    this.mode = resolveMode(mode, getSystemMode());
    if (mode === 'system') this.#cleanup.push(watchSystemMode((systemMode) => (this.mode = systemMode)));
    this.#cleanup.push(
      listen({ origin: this.#panelOrigin, source: () => this.frame?.contentWindow }, parsePanelMessage, (message) => this.#onPanelMessage(message)),
    );
    this.addEventListener('keydown', this.#onKeydown);
    this.addEventListener('keydown', this.#onInput, true);
    this.addEventListener('pointerdown', this.#onInput, true);
    // The dock is fixed to the screen: its size changes with the screen's (a resize, a rotation, a zoom).
    const layout = new ResizeObserver(() => this.#measureLayout());
    void this.updateComplete.then(() => {
      const dock = this.renderRoot.querySelector('.dock');
      if (dock && this.isConnected) layout.observe(dock);
    });
    this.#cleanup.push(() => layout.disconnect());
    const greeting = this.#greeting;
    this.#launcherIcon = this.#registryIcon(this.options.launcher.icon, 'data-launcher-icon');
    this.#chatbarIcon = this.#registryIcon(this.options.chatbar.icon, 'data-chatbar-icon');
    if (greeting) {
      if (isIconName(greeting.icon)) this.#greetingIcon = greeting.icon;
      else console.error(`[ds-chat] data-greet-icon "${greeting.icon}" is not a registry icon; showing "sparkles".`);
    }
    if (greeting && !this.greetingRetired && !this.greetingDue) {
      this.#greetingTimer = setTimeout(() => {
        this.greetingDue = true;
        this.#prewarm();
      }, greeting.delay * 1000);
    }
    this.#prewarmWhenIdle();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    for (const stop of this.#cleanup.splice(0)) stop();
    this.removeEventListener('keydown', this.#onKeydown);
    this.removeEventListener('keydown', this.#onInput, true);
    this.removeEventListener('pointerdown', this.#onInput, true);
    clearTimeout(this.#readyTimer);
    clearTimeout(this.#greetingTimer);
    this.#bridge?.dispose();
    this.#bridge = undefined;
  }

  /** The greeting, unless the trigger is the chat card (the card is the first view and takes its place). */
  get #greeting() {
    return this.options.layout.trigger === 'chatcard' ? undefined : this.options.greeting;
  }

  #registryIcon(icon: string, attribute: string): IconName | '' {
    if (!icon || isIconName(icon)) return icon as IconName | '';
    console.error(`[ds-chat] ${attribute} "${icon}" is not a registry icon; showing the default.`);
    return '';
  }

  protected override willUpdate(changed: PropertyValues): void {
    if (changed.has('mode') || changed.has('options')) {
      applyEmbedTokens(this.renderRoot as ShadowRoot, this.options.tokens[this.mode], this.mode);
    }
  }

  protected override updated(changed: PropertyValues): void {
    if (changed.has('mode') && this.panelReady) this.#post({ type: 'mode', mode: this.mode });
    if (changed.has('compact') && this.panelReady) this.#post({ type: 'layout', compact: this.compact });
  }

  /** Compact while the screen is narrower than the panel at its full width beside its margins. */
  #measureLayout(): void {
    const width = this.measure?.getBoundingClientRect().width;
    if (width) this.compact = window.innerWidth < width;
  }

  protected override render(): TemplateResult {
    return html`<div class=${EMBED_ROOT_CLASS} dir=${this.options.dir ?? nothing}>
      <span class="measure" aria-hidden="true"></span>
      <div
        class="dock"
        data-corner=${this.options.layout.corner}
        ?data-compact=${this.compact}
        ?data-open=${this.open}
        @pointerenter=${this.#prewarm}
        @focusin=${this.#prewarm}
      >
        ${this.panelSrc
          ? html`<iframe
              class="panel"
              title=${this.#label}
              src=${this.panelSrc}
              data-size=${this.panelSize}
              ?data-flat=${this.options.chat.windowFlat}
              ?hidden=${!(this.open && this.panelReady)}
            ></iframe>`
          : nothing}
        ${this.#renderGreeting()} ${this.#renderLauncher()}
      </div>
    </div>`;
  }

  #renderLauncher(): TemplateResult {
    if (this.options.layout.trigger !== 'launcher') return this.#renderChatbar();
    const launcher = this.scopedTag('ds-chat-launcher');
    const hint = this.hintRetired ? undefined : this.options.hint;
    const { size, shape, ring, hideOnOpen, hoverDots, flat, attention, openIcon, image, iconFill } = this.options.launcher;
    const { placement, tone, pulse } = this.options.badge;
    return html`<${launcher}
      class="trigger launcher"
      ?data-flat=${flat}
      .label=${this.#label}
      .open=${this.open}
      .size=${size}
      .shape=${shape}
      .ring=${ring}
      .hideOnOpen=${hideOnOpen}
      .hoverDots=${hoverDots}
      .attention=${attention}
      .icon=${this.#launcherIcon}
      .openIcon=${openIcon}
      .hint=${hint?.text ?? ''}
      .hintTrigger=${hint?.trigger ?? 'hover'}
      .hintPlacement=${hint?.placement ?? 'start'}
      .hintArrow=${hint?.arrow ?? true}
      .hintTone=${hint?.tone ?? 'inverse'}
      .hintShape=${hint?.shape ?? 'rounded'}
      .hintSize=${hint?.size ?? 'sm'}
      .hintOutline=${hint?.outline ?? false}
      .hintElevation=${hint?.elevation ?? 'medium'}
      .iconFill=${iconFill}
      .badgePlacement=${placement}
      .badgeTone=${tone}
      .badgePulse=${pulse}
      .unread=${this.unread}
      @ds-open-change=${this.#onOpenChange}
      >${image ? html`<img slot="icon" src=${image} alt="" />` : nothing}</${launcher}
    >`;
  }

  /** The chat bar, or the chat card (which collapses to the bar by itself once the chat has been opened and closed). */
  #renderChatbar(): TemplateResult {
    const chatbar = this.scopedTag('ds-chatbar');
    const { text, cardText, cta, size, shape, tone, align, fill, flat, hideOnOpen, truncate, hoverZoom, attention, image } = this.options.chatbar;
    const badge = this.options.badge;
    const card = this.options.layout.trigger === 'chatcard';
    return html`<${chatbar}
      class="trigger chatbar"
      layout=${card ? 'card' : 'bar'}
      .open=${this.open}
      .ctaLabel=${cta}
      .icon=${this.#chatbarIcon}
      .size=${size}
      .shape=${shape}
      .tone=${tone}
      .align=${align}
      .fill=${fill}
      .flat=${flat}
      .hideOnOpen=${hideOnOpen}
      .truncate=${truncate}
      .hoverZoom=${hoverZoom}
      .attention=${attention}
      .badgePlacement=${badge.placement}
      .badgeTone=${badge.tone}
      .badgePulse=${badge.pulse}
      .unread=${this.unread}
      @ds-open-change=${this.#onOpenChange}
      >${text}${card && cardText ? html`<span slot="text">${cardText}</span>` : nothing}${image
        ? html`<img slot="icon" src=${image} alt="" />`
        : nothing}</${chatbar}
    >`;
  }

  #renderGreeting(): TemplateResult | typeof nothing {
    const greeting = this.#greeting;
    if (!greeting || this.greetingRetired) return nothing;
    const greet = this.scopedTag('ds-greet-window');
    return html`<${greet}
      class="greet"
      .open=${this.greetingDue && !this.open}
      .heading=${greeting.heading}
      .text=${greeting.text}
      .icon=${this.#greetingIcon}
      .mediaSize=${greeting.mediaSize}
      .mediaAlign=${greeting.mediaAlign}
      .mediaMotion=${greeting.mediaMotion}
      .textAlign=${greeting.textAlign}
      .dismissPlacement=${greeting.dismissPlacement}
      .input=${greeting.input}
      .inputLayout=${greeting.inputLayout}
      .inputPlacement=${greeting.inputPlacement}
      .inputDelay=${greeting.inputDelay}
      .placeholder=${greeting.placeholder}
      @ds-open=${this.#onGreetingOpen}
      @ds-dismiss=${this.#onGreetingDismiss}
      @ds-greet-submit=${this.#onGreetingSubmit}
      >${greeting.image ? html`<img slot="media" src=${greeting.image} alt="" />` : nothing}</${greet}
    >`;
  }

  #onGreetingOpen(event: Event): void {
    event.stopPropagation();
    void this.#open();
  }

  #onGreetingDismiss(event: Event): void {
    event.stopPropagation();
    this.greetingRetired = true;
    // The close button goes with the greeting: focus moves to the launcher instead of the page.
    this.launcher?.focus();
  }

  #onGreetingSubmit(event: CustomEvent<{ text: string }>): void {
    event.stopPropagation();
    this.#pendingGreet = event.detail.text;
    void this.#open();
  }

  /** The launcher's and the frame's name: "Chat", or "Chat with <brand>" (`data-brand`). */
  get #label(): string {
    return launcherLabel(this.options.chat.brand);
  }

  /** Later mode changes go over the protocol: changing `src` would reload the conversation. */
  #createPanelSrc(): string {
    const { system, version, dir, base, chat, core } = this.options;
    return panelUrl(new URL(base), { system, version, mode: this.mode, dir, origin: location.origin, chat, core: Boolean(core) }).href;
  }

  #post(message: LoaderMessage): void {
    this.frame?.contentWindow?.postMessage(envelope(message), this.#panelOrigin);
  }

  /**
   * How the visitor last used the widget: a key, or a pointer. Opening with the keyboard moves focus to the panel's
   * first control with its focus ring; opening with a pointer leaves no ring on a button the visitor did not tab to.
   */
  #keyboardInput = false;
  readonly #onInput = (event: Event): void => {
    this.#keyboardInput = event.type === 'keydown';
  };

  #onOpenChange(event: CustomEvent<OpenChangeDetail>): void {
    event.stopPropagation();
    if (event.detail.open) void this.#open();
    else void this.#close();
  }

  readonly #onKeydown = (event: KeyboardEvent): void => {
    if (isDismissKey(event) && this.open) {
      event.stopPropagation();
      void this.#close();
    }
  };

  /** Core mode: the bridge, made on first use. */
  #chat(): ChatBridge | undefined {
    const { core, getToken } = this.options;
    if (!core) return undefined;
    const first = !this.#bridge;
    this.#bridge ??= new ChatBridge({
      api: new CoreClient(core),
      getToken: async (refresh) => {
        try {
          return await getToken?.({ refresh });
        } catch {
          console.error('[ds-chat] the host page could not provide a session token (getToken failed).');
          return undefined;
        }
      },
      post: (message) => this.#post(message),
      onUnread: (count) => (this.unread = count),
      sound: this.options.chat.sound ? chime : undefined,
    });
    // The prewarmed panel may have said `ready` before the bridge existed: without this the bridge would never
    // post to it and the composer would stay on "Connecting…". (Loads the panel's state only; makes no call.)
    if (first && this.panelReady) this.#bridge.panelReady();
    return this.#bridge;
  }

  #prewarmed = false;

  /**
   * Loads the panel in its hidden frame before the visitor opens it, once: on the first hover or focus of the widget, or
   * when the greeting appears. The first open (a message typed in the greeting, a click) then finds it ready instead of
   * waiting for the page, scripts and styles. The frame only loads; nothing starts until the panel is opened, and a
   * panel that fails to load is not retried here (the next open does that, with its timeout).
   */
  readonly #prewarm = (): void => {
    if (this.#prewarmed) return;
    this.#prewarmed = true;
    this.panelSrc ??= this.#createPanelSrc();
  };

  /**
   * Also loads the panel once the page has loaded and the browser is idle, so a first tap (no hover before it) finds it
   * ready too. Not for a visitor who asked to save data.
   */
  #prewarmWhenIdle(): void {
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const schedule = (): void => {
      if (typeof window.requestIdleCallback === 'function') {
        const id = window.requestIdleCallback(() => this.#prewarm(), { timeout: IDLE_PREWARM_MS });
        this.#cleanup.push(() => window.cancelIdleCallback?.(id));
      } else {
        const id = setTimeout(() => this.#prewarm(), IDLE_PREWARM_MS);
        this.#cleanup.push(() => clearTimeout(id));
      }
    };
    if (document.readyState === 'complete') {
      schedule();
    } else {
      window.addEventListener('load', schedule, { once: true });
      this.#cleanup.push(() => window.removeEventListener('load', schedule));
    }
  }

  async #open(): Promise<void> {
    this.open = true;
    this.#chat()?.setOpen(true);
    this.hintRetired = true; // the hint led the visitor here; it does not come back when the panel closes
    this.#retireGreeting();
    if (this.panelReady) {
      await this.#focusPanel();
      this.#sendPendingGreet();
      return;
    }
    this.panelSrc ??= this.#createPanelSrc();
    this.#readyTimer ??= setTimeout(() => this.#panelFailed(), PANEL_READY_TIMEOUT_MS);
  }

  #retireGreeting(): void {
    this.greetingRetired = true;
    clearTimeout(this.#greetingTimer);
  }

  /** Hands the first message typed in the greeting to the panel (which is ready). */
  #sendPendingGreet(): void {
    if (!this.#pendingGreet) return;
    this.#post({ type: 'greet-message', text: this.#pendingGreet });
    this.#pendingGreet = '';
  }

  async #close(): Promise<void> {
    this.open = false;
    this.#bridge?.setOpen(false);
    // A launcher hidden while open (`data-launcher-hide-on-open`) can take focus only once it is shown again.
    await this.updateComplete;
    await this.launcher?.updateComplete;
    this.launcher?.focus();
  }

  /** The panel never became ready (blocked, offline, CSP): close, and drop the frame so the next open retries. */
  #panelFailed(): void {
    this.#readyTimer = undefined;
    console.error(`[ds-chat] the conversation panel did not load within ${PANEL_READY_TIMEOUT_MS / 1000} s.`);
    this.panelSrc = undefined;
    if (this.open) void this.#close();
  }

  async #focusPanel(): Promise<void> {
    await this.updateComplete; // the iframe is visible
    this.frame?.focus();
    // WebKit only moves focus into a cross-origin frame through its window.
    this.frame?.contentWindow?.focus();
    // A panel from before `pointer-open` ignores it: focus then stays on its frame, with no ring.
    this.#post({ type: this.#keyboardInput ? 'open' : 'pointer-open' });
  }

  async #onPanelMessage(message: PanelMessage): Promise<void> {
    switch (message.type) {
      case 'ready':
        clearTimeout(this.#readyTimer);
        this.#readyTimer = undefined;
        this.panelReady = true;
        this.#post({ type: 'mode', mode: this.mode }); // in case it changed while the panel loaded
        this.#post({ type: 'layout', compact: this.compact });
        this.#bridge?.panelReady();
        if (this.open) await this.#focusPanel();
        this.#sendPendingGreet();
        break;
      case 'resize':
        this.panelSize = message.size;
        break;
      case 'close':
        await this.#close();
        break;
      case 'visitor-message':
        this.hintRetired = true;
        this.#retireGreeting();
        break;
      case 'token-request':
      case 'auth-refresh':
        // Core mode: the host's token never goes to the panel; the bridge sends it to the API.
        if (!this.options.core) await this.#sendToken({ refresh: message.type === 'auth-refresh' });
        break;
      case 'chat-send':
        this.#bridge?.send(message.text, message.clientMessageId);
        break;
      case 'chat-end':
        this.#bridge?.end();
        break;
      case 'chat-refresh':
        this.#bridge?.refresh();
        break;
      case 'chat-realtime-request':
        this.#bridge?.realtimeRequested();
        break;
      case 'chat-live':
        this.#bridge?.setLive(message.live);
        break;
      case 'chat-typing':
        this.#bridge?.typing(message.typing);
        break;
    }
  }

  /**
   * Hands the host's token to the panel, or tells it there is none. Only the
   * answer to the latest request is forwarded: a slow `getToken()` that
   * resolves after a newer one is dropped. The token is never logged or stored here.
   */
  async #sendToken(request: TokenRequest): Promise<void> {
    const sequence = ++this.#tokenRequests;
    let token: unknown;
    try {
      token = await this.options.getToken?.(request);
    } catch {
      if (sequence === this.#tokenRequests) console.error('[ds-chat] the host page could not provide a session token (getToken failed).');
    }
    if (sequence !== this.#tokenRequests) return;
    this.#post(isAuthToken(token) ? { type: 'auth', token } : { type: 'auth-unavailable' });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    [WIDGET_TAG]: DsChatWidget;
  }
}
