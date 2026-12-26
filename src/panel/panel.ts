/**
 * Conversation panel (`embed/v1/panel.html?system=&version=&mode=&dir=&origin=`),
 * framed by the loader on the host page.
 *
 * It renders the same `@ds/lit` components as the launcher, from the same
 * design-system version: `tokens.css` is linked and selected on <html> with
 * `data-ds-system` / `data-ds-mode`, so its tokens equal the launcher's.
 * It talks only to its parent window, on the origin named in its URL (checked
 * against `location.ancestorOrigins`, or the referrer in Firefox), over the
 * typed protocol. Served with a strict CSP: no inline scripts or styles. The
 * design system's web fonts are added to its document (`../fonts`).
 *
 * Screens, composed from the chat components in a `ds-chat-panel` shell:
 * welcome (`ds-welcome-card`) → conversation (header with an options menu and
 * expand, message list, composer with emoji and image attachments cropped in
 * `ds-image-cropper`) → closed (`ds-chat-status`, after `ds-confirm-dialog`
 * confirms "End chat") → welcome again. The host's backend already identified
 * the visitor (the session's `name`), so there is no pre-chat form. A first
 * message typed in the host page's greeting (`greet-message`) skips the welcome
 * card and is sent once the session is authenticated.
 *
 * Its copy and features come from the loader's `data-*` attributes, passed in
 * the URL (`params.chat`, see `EmbedChat`): the brand and agent names, the
 * agent's presence, expand, the options menu items, the end-chat dialog's copy,
 * the welcome card (or none) with its logo image and team avatars, a consent
 * note, the quick replies under the agent's first message, the composer's
 * placeholder and tools, and a "Powered by" footer. In core mode the typing
 * indicator and delivery ticks are live (`data-typing-indicator`,
 * `data-delivery-ticks`); the settings for calls and pre- and post-chat forms
 * are read but wait for the backend.
 *
 * Two modes. Without the backend (`params.core` unset) the conversation is local and
 * the composer is enabled only while the host-signed session is authenticated
 * (`./session`); signed out, the panel says "Sign-in required". In core mode (`core=1`
 * in the URL) the loader on the host page owns the conversation and makes every call
 * to the chat backend: the panel shows what `chat-session`, `chat-state` and `chat-messages`
 * say, sends with `chat-send` (a fresh `clientMessageId` each) and `chat-end`, and keeps
 * the realtime connection (`./live`). No attachments in core mode.
 */
import '@brewflocktechnologies-ui/lit-components/define';
import { isIconName, setIconOverrides, type CropDetail, type DsChatComposer, type DsChatStatus, type DsWelcomeCard, type ExpandDetail, type IconName, type MessageDelivery, type MessageSender, type SendDetail } from '@brewflocktechnologies-ui/lit-components';
import { applySelection } from '@brewflocktechnologies-ui/design-tokens/runtime';
import { adoptStyles, embedTokenRule } from '@brewflocktechnologies-ui/design-tokens/runtime/embed';
import { html, nothing, render, type TemplateResult } from 'lit';
import { repeat } from 'lit/directives/repeat.js';
import {
  cdnBase,
  CHAT_DEFAULTS,
  isDismissKey,
  listItems,
  iconOverridesOf,
  readPanelParams,
  sessionUrl,
  tokensUrl,
  welcomeColorTokens,
  welcomeHeading,
  type EmbedChat,
  type PanelParams,
} from '../config';
import { loadSystemFonts } from '../fonts';
import { CHAT_SEND_MAX_LENGTH, envelope, listen, parseLoaderMessage, type ChatConversationState, type ChatMessageView, type LoaderMessage, type PanelMessage } from '../protocol';
import { authOf, CORE_CONNECTING, type CoreAuth } from './core-session';
import { createLive, type Live } from './live';
import { PanelSession, type AuthState } from './session';
import './panel.css';

interface ChatMessage {
  id: number | string;
  sender: MessageSender;
  author: string;
  text: string;
  time: string;
  /** A picture the visitor sent (a PNG data URL from the cropper). */
  image?: string;
  /** Core mode: the ticks of an own message. */
  delivery?: MessageDelivery;
}

/** The agent's typing indicator goes after this long without a fresh `typing: true`. */
export const AGENT_TYPING_MS = 6000;
/** Ticks, as the kit's bubble names them: a message the agent has seen is `read`, which we call Seen. */
const lastAgentSeq = (messages: ChatMessageView[]): number => messages.reduce((top, m) => (m.sender === 'other' ? Math.max(top, m.seq) : top), 0);
const DELIVERY: Record<NonNullable<ChatMessageView['status']>, MessageDelivery> = { sent: 'sent', delivered: 'delivered', seen: 'read' };

type View = 'welcome' | 'chat' | 'closed';
type Overlay = '' | 'options' | 'attach' | 'emoji';

// Placeholder conversation content until the chat backend lands.
const GREETING = 'Hi! How can we help you today?';
/** Pictures larger than this are refused before they are read. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const STATUS_TEXT: Record<AuthState['status'], string> = {
  connecting: 'Connecting…',
  authenticated: '',
  unauthenticated: 'Sign-in required',
};

/** Core mode: what the visitor is told about an open conversation. No name: the assigned agent's is not known here. */
const CONVERSATION_TEXT: Record<ChatConversationState, string> = { none: '', queued: 'Waiting for an agent', 'with-agent': 'An agent has joined', closed: '' };

const PRESENCE_TEXT: Record<Exclude<EmbedChat['presence'], 'none'>, string> = { online: 'Online', away: 'Away', busy: 'Busy', offline: 'Offline' };

/** A registry icon name from the URL, else `fallback` (logged: the loader checks only the format). */
function iconOr(name: string, attribute: string, fallback: IconName | ''): IconName | '' {
  if (!name || isIconName(name)) return name as IconName | '';
  const shown = fallback ? `showing "${fallback}"` : 'showing none';
  console.error(`[ds-chat] ${attribute} "${name}" is not a registry icon; ${shown}.`);
  return fallback;
}

const time = (at = Date.now()) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
/** Shown after an own message the loader gave up sending. */
const NOT_SENT = 'This message was not sent';

function post(params: PanelParams, message: PanelMessage): void {
  window.parent.postMessage(envelope(message), params.origin);
}

/** Links the version's tokens.css (resolves once loaded) and adds its web fonts (in the background). */
function loadTokens(params: PanelParams): Promise<void> {
  const base = cdnBase(location.href);
  void loadSystemFonts(document, base, params.system, params.version);
  const root = document.documentElement;
  applySelection(root, params.system, params.mode);
  if (params.dir) root.dir = params.dir;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = tokensUrl(base, params.system, params.version, 'tokens.css').href;
  const loaded = new Promise<void>((resolve, reject) => {
    link.onload = () => resolve();
    link.onerror = () => reject(new Error(`[ds-chat] could not load ${link.href}`));
  });
  document.head.append(link);
  return loaded;
}

/**
 * The welcome card's own colours (a `custom` colour source), per mode: they override the brand tokens on the card only.
 * The rules follow the document's `data-ds-mode`, so a mode switch needs no new sheet.
 */
function applyWelcomeColors(chat: EmbedChat): void {
  const rules = (['light', 'dark'] as const).map((mode) =>
    embedTokenRule(`[data-ds-mode='${mode}'] ds-welcome-card`, welcomeColorTokens(chat, mode)),
  );
  adoptStyles(document, 'welcome-colors', rules.join('\n'));
}

/** Reads a picture the visitor chose as a data URL (the panel's CSP allows `data:` images). */
function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('[ds-chat] could not read the picture'));
    reader.readAsDataURL(file);
  });
}

function start(params: PanelParams): void {
  const { chat } = params;
  const welcomeIcon = iconOr(chat.welcomeIcon, 'data-welcome-icon', '');
  const welcomeStartIcon = iconOr(chat.welcomeStartIcon, 'data-welcome-start-icon', CHAT_DEFAULTS.welcomeStartIcon as IconName) || 'send';
  const optionsMenu = chat.transcript || chat.endChat;
  const replies = listItems(chat.quickReplies);
  const photos = listItems(chat.welcomeTeamPhotos);
  const team = listItems(chat.welcomeTeam).map((name, i) => (photos[i] ? { name, src: photos[i] } : { name }));
  const state = {
    view: 'welcome' as View,
    messages: [] as ChatMessage[],
    replies: [] as string[],
    overlay: '' as Overlay,
    expanded: false,
    /** A phone-sized screen (the loader's `layout`): the panel fills it, so it has no expand. */
    compact: false,
    confirmOpen: false,
    cropSrc: '',
    consentDismissed: false,
  };
  let nextId = 0;
  /** The first message the visitor typed in the greeting on the host page, until `deliverGreet` hands it on. */
  let pendingGreet = '';

  /** Core mode: the conversation is the loader's; this is what it last said. */
  const core = Boolean(params.core);
  let coreAuth: CoreAuth = CORE_CONNECTING;
  const coreChat = { messages: [] as ChatMessageView[], conversation: 'none' as ChatConversationState, id: '', hidden: new Set<string>() };
  let live: Live | undefined;
  /** The agent is typing (a `typing` push for the shown conversation, fresh within `AGENT_TYPING_MS`). */
  let agentTyping = false;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last `chat-typing` sent to the loader. */
  let visitorTyping = false;
  const typingOn = core && chat.typingIndicator;
  const setAgentTyping = (on: boolean) => {
    clearTimeout(typingTimer);
    if (on) typingTimer = setTimeout(() => setAgentTyping(false), AGENT_TYPING_MS);
    if (on === agentTyping) return;
    agentTyping = on;
    update();
  };
  const tellTyping = (typing: boolean) => {
    if (!typingOn || (!typing && !visitorTyping)) return;
    visitorTyping = typing;
    post(params, { type: 'chat-typing', typing });
  };
  let sentOnce = false;

  const onAuthChange = () => {
    update();
    if (pendingGreet) deliverGreet();
    if (authStatus() === 'authenticated' && composerFocusPending && document.hasFocus()) void moveFocusIn();
  };
  const session = core
    ? undefined
    : new PanelSession({
        endpoint: sessionUrl(cdnBase(location.href)),
        origin: params.origin,
        system: params.system,
        requestToken: (refresh) => post(params, { type: refresh ? 'auth-refresh' : 'token-request' }),
        onChange: onAuthChange,
      });
  const authStatus = (): AuthState['status'] => (core ? coreAuth.status : session!.state.status);
  const statusText = () => (core ? coreAuth.text : STATUS_TEXT[authStatus()]);
  const signedIn = () => authStatus() === 'authenticated';
  const visitorName = () => {
    if (core) return coreAuth.name;
    return session!.state.status === 'authenticated' ? session!.state.session.name : undefined;
  };
  const greeting = (): ChatMessage => ({ id: 'greeting', sender: 'other', author: chat.agentName, text: GREETING, time: time() });
  /** Core mode: the loader's messages, except those of a chat the visitor left (started a new one after). */
  const coreVisible = () => coreChat.messages.filter((m) => !coreChat.hidden.has(m.id));
  /** What the conversation shows: the local one, or the loader's (a greeting bubble while there is none). */
  const messagesShown = (): ChatMessage[] => {
    if (!core) return state.messages;
    const shown = coreVisible().flatMap((m): ChatMessage[] => {
      const sender: MessageSender = m.sender;
      const delivery = chat.deliveryTicks && sender === 'own' ? (m.pending ? 'sending' : m.status ? DELIVERY[m.status] : undefined) : undefined;
      const bubble: ChatMessage = { id: m.id, sender, author: sender === 'own' ? (visitorName() ?? 'You') : sender === 'other' ? chat.agentName : '', text: m.text, time: time(m.at), delivery };
      return m.failed ? [bubble, { id: `${m.id}:failed`, sender: 'system', author: '', text: NOT_SENT, time: '' }] : [bubble];
    });
    return shown.length ? shown : [greeting()];
  };

  // Opening moves focus into the panel: to the welcome card's start button, the
  // closed view's "Start a new chat" (opened with the keyboard only: a button the
  // visitor did not tab to would show its focus ring after a click; opened with a
  // pointer, focus stays on the panel's document), or in the conversation to the composer
  // (until the session token arrives and enables it, to the conversation, then
  // on to the composer). WebKit ignores
  // programmatic focus inside a cross-origin frame without user activation in
  // it: there the frame itself is focused (the loader focuses it) and Tab
  // continues into the panel.
  let composerFocusPending = false;
  const moveFocusIn = async (keyboard = true) => {
    if ((state.view === 'welcome' || state.view === 'closed') && !keyboard) {
      // Some browsers (Firefox) give the frame's last focused control its focus back: let go of it (the control
      // itself, inside the components' shadow roots: blurring their hosts does nothing).
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      (focused as HTMLElement | null)?.blur();
      return;
    }
    if (state.view === 'welcome') {
      const card = document.querySelector<DsWelcomeCard>('ds-welcome-card');
      await card?.updateComplete;
      card?.focus();
      return;
    }
    if (state.view === 'closed') {
      const status = document.querySelector<DsChatStatus>('ds-chat-status');
      await status?.updateComplete;
      status?.focus();
      return;
    }
    const composer = document.querySelector<DsChatComposer>('ds-chat-composer');
    if (!composer) return;
    await composer.updateComplete;
    composerFocusPending = composer.disabled;
    (composerFocusPending ? document.querySelector<HTMLElement>('ds-message-list')! : composer).focus();
  };

  const push = (message: Omit<ChatMessage, 'id' | 'time'>) => {
    state.messages = [...state.messages, { ...message, id: nextId++, time: time() }];
  };

  const send = (text: string, image?: string) => {
    if (!signedIn() || (!text.trim() && !image)) return;
    if (core) {
      if (image) return; // the backend takes text only
      if (!sentOnce) {
        sentOnce = true;
        post(params, { type: 'visitor-message' });
      }
      tellTyping(false);
      post(params, { type: 'chat-send', text: text.trim(), clientMessageId: crypto.randomUUID() });
      state.replies = [];
      update();
      return;
    }
    // The first one retires the launcher's hint on the host page.
    if (!state.messages.some((m) => m.sender === 'own')) post(params, { type: 'visitor-message' });
    push({ sender: 'own', author: visitorName() ?? 'You', text, image });
    state.replies = [];
    update();
  };

  // Sent once the session is authenticated; signed out, it waits in the composer.
  const deliverGreet = () => {
    if (signedIn()) {
      const text = pendingGreet;
      pendingGreet = '';
      send(text);
    } else if (authStatus() === 'unauthenticated') {
      const composer = document.querySelector<DsChatComposer>('ds-chat-composer');
      if (composer) composer.value = pendingGreet;
      pendingGreet = '';
    }
  };

  const setView = (view: View) => {
    state.view = view;
    state.overlay = '';
    update();
    void moveFocusIn();
  };

  const seedConversation = () => {
    if (core) {
      if (!coreVisible().length) state.replies = replies;
      return;
    }
    if (!state.messages.length) {
      push({ sender: 'other', author: chat.agentName, text: GREETING });
      state.replies = replies;
    }
  };

  const startChat = () => {
    seedConversation();
    setView('chat');
  };

  const endChat = () => {
    state.confirmOpen = false;
    if (core) post(params, { type: 'chat-end' });
    else push({ sender: 'system', author: '', text: 'You ended the chat' });
    setView('closed');
  };

  const setExpanded = (expanded: boolean) => {
    state.expanded = expanded;
    post(params, { type: 'resize', size: expanded ? 'large' : 'regular' });
    update();
  };

  const restart = () => {
    state.messages = [];
    for (const m of coreChat.messages) coreChat.hidden.add(m.id); // the loader opens a new conversation with the next message
    state.replies = [];
    // The consent note is dismissed for one conversation: a new one shows it again.
    state.consentDismissed = false;
    // The welcome view has no header, so no collapse control: it always shows in the regular frame.
    if (state.expanded) setExpanded(false);
    // Without the welcome card (`data-welcome="false"`), a new chat starts straight away.
    if (chat.welcome) setView('welcome');
    else startChat();
  };

  const toggleOverlay = (overlay: Exclude<Overlay, ''>) => {
    state.overlay = state.overlay === overlay ? '' : overlay;
    update();
  };

  /** Returns focus to the control that opened a popup: the options button, or the composer (attach, emoji). */
  const focusTrigger = (overlay: Overlay) => {
    if (overlay === 'options') document.querySelector<HTMLElement>('.options')?.focus();
    else if (overlay) document.querySelector<DsChatComposer>('ds-chat-composer')?.focus();
  };

  /**
   * Closes the open popup. Focus inside it (Escape, a chosen item) would be lost
   * with it, so it goes back to the popup's trigger; after a click elsewhere it
   * stays where that click put it.
   */
  const closeOverlay = () => {
    const overlay = state.overlay;
    const popup = document.querySelector('[slot="overlay"], [slot="header-overlay"]');
    const focusLost = Boolean(popup?.matches(':focus-within')) || document.activeElement === document.body;
    state.overlay = '';
    update();
    if (focusLost) focusTrigger(overlay);
  };

  /** The conversation as plain text, saved by the visitor's browser (nothing leaves the panel). */
  const downloadTranscript = () => {
    const lines = messagesShown().map((m) => (m.sender === 'system' ? `— ${m.text}` : `[${m.time}] ${m.author}: ${m.text || '(picture)'}`));
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'chat-transcript.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.hidden = true;
  /** Tells the visitor why a picture was not sent (a system line in the conversation). */
  const refuseImage = (text: string) => {
    push({ sender: 'system', author: '', text });
    update();
    focusTrigger('attach');
  };
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return refuseImage('Only pictures can be sent');
    if (file.size > MAX_IMAGE_BYTES) return refuseImage('Pictures can be up to 10 MB');
    try {
      state.cropSrc = await readImage(file);
    } catch {
      return refuseImage('That picture could not be opened');
    }
    update();
  });

  // A menu asks to close on a choice (its `ds-close` comes before `ds-select`), so it is already gone here.
  /** Hides the consent note for this conversation; focus, on its close button, moves to the conversation. */
  const dismissConsent = () => {
    state.consentDismissed = true;
    update();
    document.querySelector<HTMLElement>('ds-message-list')?.focus();
  };

  const onOptionsSelect = (value: string) => {
    if (value === 'transcript') downloadTranscript();
    else if (value === 'end') {
      // The confirm dialog takes focus; cancelling returns it to the options button.
      state.confirmOpen = true;
      update();
    }
  };

  const renderHeader = (chatting: boolean): TemplateResult => html`<ds-chat-header
    slot="header"
    heading=${chat.brand}
    status=${chatting && chat.presence !== 'none' ? `${chat.agentName} · ${PRESENCE_TEXT[chat.presence]}` : ''}
    presence=${chatting && chat.presence !== 'none' ? chat.presence : ''}
    ?expandable=${chat.expandable && !state.compact}
    ?expanded=${state.expanded}
    @ds-expand-toggle=${(e: CustomEvent<ExpandDetail>) => setExpanded(e.detail.expanded)}
    @ds-close=${() => post(params, { type: 'close' })}
  >
    ${chatting && optionsMenu
      ? html`<ds-icon-button
          slot="actions"
          class="options"
          variant="subtle"
          label="Chat options"
          .expanded=${state.overlay === 'options'}
          @click=${() => toggleOverlay('options')}
          ><ds-icon name="more-horizontal"></ds-icon
        ></ds-icon-button>`
      : nothing}
  </ds-chat-header>`;

  const renderBody = (): TemplateResult => {
    switch (state.view) {
      case 'welcome': {
        return html`<ds-welcome-card
          heading=${welcomeHeading(chat.welcomeHeading, visitorName())}
          description=${chat.welcomeDescription}
          start-heading=${chat.welcomeStartHeading}
          start-label=${chat.welcomeStartLabel}
          reply-time=${chat.welcomeReplyTime}
          layout=${chat.welcomeLayout}
          fill=${chat.welcomeFill}
          align=${chat.welcomeAlign}
          icon=${welcomeIcon}
          heading-size=${chat.welcomeHeadingSize}
          ?clamp=${chat.welcomeClamp}
          ?data-flat=${chat.windowFlat}
          start-icon=${welcomeStartIcon}
          .avatars=${team}
          avatars-label=${team.length ? `${chat.brand} team` : ''}
          @ds-start=${startChat}
          @ds-close=${() => post(params, { type: 'close' })}
          >${chat.welcomeLogo ? html`<img slot="logo" src=${chat.welcomeLogo} alt=${`${chat.brand} logo`} />` : nothing}</ds-welcome-card
        >`;
      }
      case 'closed':
        return html`<ds-chat-status state="closed" @ds-start-new=${restart}></ds-chat-status>`;
      default:
        return html`<ds-message-list class="messages" label="Conversation">
          ${chat.consent && !state.consentDismissed
            ? html`<ds-consent-banner @ds-dismiss=${dismissConsent}><span>${chat.consent}</span></ds-consent-banner>`
            : nothing}
          ${repeat(
            messagesShown(),
            (m) => m.id,
            (m) => html`<ds-message-bubble sender=${m.sender} author=${m.author} time=${m.sender === 'system' ? '' : m.time}
              delivery=${m.delivery ?? nothing} delivery-label=${m.delivery === 'read' ? 'Seen' : nothing}
              >${m.image ? html`<img slot="attachment" src=${m.image} alt="Picture you sent" />` : nothing}${m.text}</ds-message-bubble
            >`,
          )}
          ${agentTyping ? html`<ds-typing-indicator label="${chat.agentName} is typing…"></ds-typing-indicator>` : nothing}
        </ds-message-list>`;
    }
  };

  const renderOverlay = (): TemplateResult | typeof nothing => {
    switch (state.overlay) {
      case 'options':
        return html`<ds-menu slot="header-overlay" open label="Chat options" @ds-close=${closeOverlay}
          @ds-select=${(e: CustomEvent<{ value: string }>) => onOptionsSelect(e.detail.value)}>
          ${chat.transcript ? html`<ds-menu-item value="transcript"><ds-icon slot="icon" name="download"></ds-icon>Download transcript</ds-menu-item>` : nothing}
          ${chat.endChat ? html`<ds-menu-item value="end"><ds-icon slot="icon" name="power"></ds-icon>End chat</ds-menu-item>` : nothing}
        </ds-menu>`;
      case 'attach':
        return html`<ds-menu slot="overlay" open label="Attach" @ds-close=${closeOverlay}
          @ds-select=${(e: CustomEvent<{ value: string }>) => e.detail.value === 'image' && fileInput.click()}>
          <ds-menu-item value="image"><ds-icon slot="icon" name="image"></ds-icon>Send an image</ds-menu-item>
        </ds-menu>`;
      case 'emoji':
        return html`<ds-emoji-picker slot="overlay" open @ds-close=${closeOverlay}
          @ds-emoji=${(e: CustomEvent<{ emoji: string }>) => {
            closeOverlay();
            document.querySelector<DsChatComposer>('ds-chat-composer')?.insertText(e.detail.emoji);
          }}></ds-emoji-picker>`;
      default:
        return nothing;
    }
  };

  const renderFooter = (): TemplateResult | typeof nothing => {
    if (!chat.poweredBy) return nothing;
    const by = chat.poweredByLink
      ? html`<a href=${chat.poweredByLink} target="_blank" rel="noopener noreferrer">${chat.poweredBy}</a>`
      : chat.poweredBy;
    return html`<ds-chat-footer slot="footer">Powered by ${by}</ds-chat-footer>`;
  };

  const update = () => {
    const status = statusText();
    const chatting = state.view === 'chat';
    render(
      html`<main class="panel" data-auth=${authStatus()} data-view=${state.view}>
          <ds-chat-panel open fill label=${chat.brand}>
            ${state.view === 'welcome' ? nothing : renderHeader(chatting)} ${renderBody()} ${renderOverlay()}
            ${core
              ? // Always there, so a screen reader hears it change. Silent while the session is not ready: the footer says why.
                html`<p slot="header" class="conversation-status" role="status">${chatting && signedIn() ? CONVERSATION_TEXT[coreChat.conversation] : ''}</p>`
              : nothing}
            ${chatting && state.replies.length && signedIn() && (!core || !coreVisible().length)
              ? html`<ds-quick-replies slot="composer" class="replies" .replies=${state.replies}
                  @ds-quick-reply=${(e: CustomEvent<{ value: string }>) => send(e.detail.value)}></ds-quick-replies>`
              : nothing}
            ${chatting
              ? html`<ds-chat-composer
                  slot="composer"
                  ?disabled=${!signedIn()}
                  placeholder=${status || chat.placeholder}
                  send-icon=${chat.sendIcon}
                  .maxLength=${(core ? Math.min(chat.maxLength || CHAT_SEND_MAX_LENGTH, CHAT_SEND_MAX_LENGTH) : chat.maxLength) || undefined}
                  ?attachments=${chat.attachments && !core}
                  ?emoji=${chat.emoji}
                  ?emoji-open=${state.overlay === 'emoji'}
                  @ds-send=${(e: CustomEvent<{ text: string }>) => send(e.detail.text)}
                  @ds-draft-change=${(e: CustomEvent<SendDetail>) => tellTyping(Boolean(e.detail.text.trim()))}
                  @ds-attach=${() => toggleOverlay('attach')}
                  @ds-emoji-toggle=${() => toggleOverlay('emoji')}
                ></ds-chat-composer>`
              : nothing}
            ${status ? html`<p slot="footer" class="status" role="status">${status}</p>` : nothing}
            ${renderFooter()}
          </ds-chat-panel>
        </main>
        <ds-confirm-dialog
          ?open=${state.confirmOpen}
          heading=${chat.endChatConfirmLabel}
          message=${chat.endChatMessage}
          confirm-label=${chat.endChatConfirmLabel}
          cancel-label=${chat.endChatCancelLabel}
          @ds-cancel=${() => {
            state.confirmOpen = false;
            update();
            focusTrigger('options');
          }}
          @ds-confirm=${endChat}
        ></ds-confirm-dialog>
        <ds-image-cropper
          ?open=${Boolean(state.cropSrc)}
          src=${state.cropSrc}
          @ds-cancel=${() => {
            state.cropSrc = '';
            update();
            focusTrigger('attach');
          }}
          @ds-crop=${(e: CustomEvent<CropDetail>) => {
            state.cropSrc = '';
            send('', e.detail.dataUrl);
            focusTrigger('attach');
          }}
        ></ds-image-cropper>`,
      document.body,
    );
  };

  listen({ origin: params.origin, source: () => window.parent }, parseLoaderMessage, (message: LoaderMessage) => {
    switch (message.type) {
      case 'open':
        void moveFocusIn();
        break;
      case 'pointer-open':
        void moveFocusIn(false);
        break;
      case 'mode':
        applySelection(document.documentElement, params.system, message.mode);
        break;
      case 'auth':
        void session?.accept(message.token);
        break;
      case 'auth-unavailable':
        session?.unavailable();
        break;
      case 'chat-session':
        if (!core) break;
        coreAuth = authOf(message);
        onAuthChange();
        break;
      case 'chat-state':
        if (!core) break;
        coreChat.conversation = message.conversation;
        if (message.id !== coreChat.id || message.conversation === 'closed') setAgentTyping(false);
        coreChat.id = message.id ?? '';
        // An open conversation found at the start (a signed-in customer's) skips the welcome card; a closed one ends the chat.
        if (message.conversation === 'closed' && state.view === 'chat') setView('closed');
        else if ((message.conversation === 'queued' || message.conversation === 'with-agent') && state.view === 'welcome') startChat();
        else update();
        break;
      case 'chat-messages':
        if (!core) break;
        // An agent message ends the typing indicator.
        if (agentTyping && lastAgentSeq(message.messages) > lastAgentSeq(coreChat.messages)) setAgentTyping(false);
        coreChat.messages = message.messages;
        update();
        break;
      case 'chat-realtime':
        if (!core) break;
        live ??= createLive({
          send: (out) => post(params, out),
          onTyping: ({ conversationId, typing }) => {
            if (typingOn && coreChat.id && conversationId === coreChat.id) setAgentTyping(typing);
          },
        });
        live.accept(message);
        break;
      case 'layout':
        state.compact = message.compact;
        // Back to the regular size: a compact panel fills the screen and cannot expand.
        if (state.compact && state.expanded) setExpanded(false);
        else update();
        break;
      case 'greet-message':
        // Straight into the conversation, past the welcome card, as if the visitor had typed it here.
        if (state.view !== 'chat') startChat();
        pendingGreet = message.text.trim();
        deliverGreet();
        break;
    }
  });

  document.addEventListener('keydown', (event) => {
    // Popups and dialogs handle their own Escape (menus stop it; a modal dialog cancels itself).
    if (!isDismissKey(event) || event.defaultPrevented || state.confirmOpen || state.cropSrc) return;
    if (state.overlay) {
      closeOverlay();
      return;
    }
    post(params, { type: 'close' });
  });

  // Without the welcome card the panel opens on the conversation (focus moves in when it opens).
  if (!chat.welcome) {
    seedConversation();
    state.view = 'chat';
  }
  update();
  document.body.append(fileInput);
  post(params, { type: 'ready' });
  post(params, { type: 'resize', size: 'regular' });
  session?.start();
}

async function main(): Promise<void> {
  if (window.parent === window) throw new Error('[ds-chat] the panel only runs inside the chat widget');
  const params = readPanelParams({ search: location.search, ancestorOrigins: location.ancestorOrigins, referrer: document.referrer });
  await loadTokens(params);
  applyWelcomeColors(params.chat);
  setIconOverrides(iconOverridesOf(params.chat));
  start(params);
}

try {
  await main();
} catch (error: unknown) {
  console.error(error);
}
