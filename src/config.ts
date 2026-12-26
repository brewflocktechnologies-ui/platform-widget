/**
 * Embed configuration and CDN layout, shared by the loader (host page) and
 * the panel (our origin). Everything read from a page or a URL is validated.
 *
 * CDN layout (relative to the CDN base, i.e. the directory above `embed/`):
 *   embed/v1/loader.js                 short TTL
 *   embed/v1/panel.html                short TTL
 *   embed/v1/assets/*-<hash>.js        immutable
 *   ds/<system>/current.json           { "version": … }, short TTL (60 s)
 *   ds/<system>/<version>/tokens.*     immutable
 *   api/embed/config?system=<id>       the chat widget settings (GET, 60 s): see `configUrl`
 *   api/embed/session                  the panel's session check (POST, never cached)
 */
import {
  assertValidSystemId,
  assertValidVersion,
  colorModePreferences,
  type CanonicalTokenMap,
  type ColorMode,
  type ColorModePreference,
} from '@brewflocktechnologies-ui/design-tokens';
import { assertValidOrigin, isApiOrigin, isSecureOrLocal } from './origin';

export type Direction = 'ltr' | 'rtl';

/** The loader's `data-*` attributes. */
export interface EmbedConfig {
  /** Design system id, e.g. `acme`. */
  system: string;
  /** `light`, `dark`, or `system` (follow `prefers-color-scheme`, live). Default `system`. */
  mode: ColorModePreference;
  /** Text direction of the widget. Default: inherit the page's. */
  dir?: Direction;
  /** The launcher's hint (`data-hint` and `data-hint-*`); absent without `data-hint`. */
  hint?: EmbedHint;
  /** Which trigger opens the chat, and the page corner it docks in (`data-trigger`, `data-corner`). */
  layout: EmbedLayout;
  /** The launcher itself (`data-launcher-*`), when the trigger is the launcher. */
  launcher: EmbedLauncher;
  /** The chat bar or chat card (`data-chatbar-*`), when the trigger is one of them. */
  chatbar: EmbedChatbar;
  /** The unread badge on the launcher, the chat bar and the card (`data-badge-*`). */
  badge: EmbedBadge;
  /** The greeting above the launcher (`data-greet` and `data-greet-*`); absent without a text or heading. */
  greeting?: EmbedGreeting;
  /** The chat window (the panel): `data-brand`, `data-welcome-*`, … (see `EmbedChat`). */
  chat: EmbedChat;
  /** The chat backend (`data-widget-key` and `data-api`); absent: the legacy mode (a host-signed JWT, a local conversation). */
  core?: EmbedCore;
}

/** Core mode: the customer chat API of platform-core. The host page's widget makes the calls (its origin is what core checks). */
export interface EmbedCore {
  /** The widget site's public key (`data-widget-key`). */
  widgetKey: string;
  /** The API's origin (`data-api`), e.g. `https://api.example`. */
  api: string;
}

/**
 * The launcher hint, from the loader's `data-hint-*` attributes: the same names and values as the
 * `hint-*` attributes of `ds-chat-launcher`. Its look comes from the design system's tokens. It retires
 * when the visitor first opens the chat.
 */
export interface EmbedHint {
  text: string;
  trigger: (typeof HINT_CHOICES.trigger)[number];
  placement: (typeof HINT_CHOICES.placement)[number];
  arrow: boolean;
  tone: (typeof HINT_CHOICES.tone)[number];
  shape: (typeof HINT_CHOICES.shape)[number];
  size: (typeof HINT_CHOICES.size)[number];
  outline: boolean;
  elevation: (typeof HINT_CHOICES.elevation)[number];
}

/** The allowed values of the hint's choices; the first is the default. */
export const HINT_CHOICES = {
  trigger: ['hover', 'always'],
  placement: ['start', 'end', 'top', 'bottom'],
  tone: ['inverse', 'surface', 'brand'],
  shape: ['rounded', 'bubble', 'pill'],
  size: ['sm', 'md'],
  elevation: ['medium', 'none', 'low', 'high'],
} as const;

/**
 * The hint's settings when only `data-hint` is set (what `readHint` gives; tested). Literal values, not
 * references to `HINT_CHOICES`, so the loader, which never uses them, drops them.
 */
export const HINT_DEFAULTS: Readonly<Omit<EmbedHint, 'text'>> = {
  trigger: 'hover',
  placement: 'start',
  arrow: true,
  tone: 'inverse',
  shape: 'rounded',
  size: 'sm',
  outline: false,
  elevation: 'medium',
};

/** Longest hint, in characters: a short greeting, not a message. */
export const HINT_MAX_LENGTH = 120;

/**
 * The launcher, from the loader's `data-launcher-*` attributes: the same names and values as the
 * attributes of `ds-chat-launcher` (`data-launcher-hide-on-open` is its `hide-on-open`). Its colours,
 * shadow and timing come from the design system's tokens.
 */
export interface EmbedLauncher {
  size: (typeof LAUNCHER_CHOICES.size)[number];
  shape: (typeof LAUNCHER_CHOICES.shape)[number];
  /** An outline ring in `color.brand.ring`: always, only on hover, or none. */
  ring: (typeof LAUNCHER_CHOICES.ring)[number];
  /** Hides the launcher while the chat is open (the panel's own close button and Escape close it). */
  hideOnOpen: boolean;
  /** Three moving dots replace the icon while the pointer is over the closed launcher. */
  hoverDots: boolean;
  /** No shadow under the launcher (its ring, if any, stays). */
  flat: boolean;
  /** A short motion that plays three times after load (never under reduced motion). */
  attention: (typeof LAUNCHER_CHOICES.attention)[number];
  /** Registry icon name for the closed launcher (checked against the registry by the widget); empty: the built-in chat bubble. */
  icon: string;
  /** The icon while the chat is open. */
  openIcon: (typeof LAUNCHER_CHOICES.openIcon)[number];
  /** An image (logo, photo or SVG) in the icon's place (https, http only on localhost); empty: the icon. */
  image: string;
  /** The image covers the whole launcher, clipped to its shape. */
  iconFill: boolean;
}

/** The allowed values of the launcher's choices; the first is the default. */
export const LAUNCHER_CHOICES = {
  size: ['md', 'sm', 'lg'],
  shape: ['circle', 'rounded', 'square'],
  ring: ['none', 'always', 'hover'],
  attention: ['none', 'pulse', 'bounce', 'float', 'wiggle'],
  openIcon: ['close', 'chevron-down'],
} as const;

/** The launcher's settings without any `data-launcher-*` (what `readLauncher` gives; tested; literal, like `HINT_DEFAULTS`). */
export const LAUNCHER_DEFAULTS: Readonly<EmbedLauncher> = {
  size: 'md',
  shape: 'circle',
  ring: 'none',
  hideOnOpen: false,
  hoverDots: false,
  flat: false,
  attention: 'none',
  icon: '',
  openIcon: 'close',
  image: '',
  iconFill: false,
};

/**
 * Which trigger opens the chat (`data-trigger`): the round `launcher`, the `chatbar` (a bar at the
 * bottom of the page) or the `chatcard` (a card with a heading and a call to action that collapses to
 * the bar once the chat has been opened and closed). The hint goes with the launcher only, and the
 * greeting never shows with the chat card (the card takes its place). `data-corner` is the page
 * corner the widget docks in: bottom `end` or `start` (logical: they follow the text direction), or
 * `top-end` / `top-start` (the trigger at the top, the chat opening below it).
 */
export interface EmbedLayout {
  trigger: (typeof LAYOUT_CHOICES.trigger)[number];
  corner: (typeof LAYOUT_CHOICES.corner)[number];
}

export const LAYOUT_CHOICES = {
  trigger: ['launcher', 'chatbar', 'chatcard'],
  corner: ['end', 'start', 'top-end', 'top-start'],
} as const;

export const LAYOUT_DEFAULTS: Readonly<EmbedLayout> = { trigger: 'launcher', corner: 'end' };

/**
 * The chat bar and chat card, from the loader's `data-chatbar-*` attributes: the attributes of
 * `ds-chatbar` (`data-chatbar-cta` is its `cta-label`), plus its copy. Its colours, shadows and sizes
 * come from the design system's tokens.
 */
export interface EmbedChatbar {
  /** The bar's text, and the card's heading. */
  text: string;
  /** The card's supporting line; empty: none. */
  cardText: string;
  /** The card's call to action. */
  cta: string;
  /** Registry icon name (checked by the widget): the bar's glyph and an icon above the card's heading; empty: the bar's chat bubble, no card icon. */
  icon: string;
  size: (typeof CHATBAR_CHOICES.size)[number];
  /** The bar: a `tab` docked at the page edge or a free-standing `pill`. */
  shape: (typeof CHATBAR_CHOICES.shape)[number];
  /** The card's colours. */
  tone: (typeof CHATBAR_CHOICES.tone)[number];
  /** The card's alignment. */
  align: (typeof CHATBAR_CHOICES.align)[number];
  /** A solid brand fill or the brand gradient (the bar, and the card with the brand tone). */
  fill: (typeof CHATBAR_CHOICES.fill)[number];
  /** No shadow. */
  flat: boolean;
  /** Hidden while the chat is open (the panel's close button and Escape close it). */
  hideOnOpen: boolean;
  /** The bar's text on one line, ending in … when the bar is too narrow. */
  truncate: boolean;
  /** Grows slightly on hover (never under reduced motion). */
  hoverZoom: boolean;
  /** A short motion on the icon while the chat is closed (three plays; never under reduced motion). */
  attention: (typeof CHATBAR_CHOICES.attention)[number];
  /** An image (logo or SVG) in the icon's place (https, http only on localhost); empty: the icon. */
  image: string;
}

export const CHATBAR_CHOICES = {
  size: ['md', 'sm', 'lg'],
  shape: ['tab', 'pill'],
  tone: ['surface', 'brand'],
  align: ['start', 'center'],
  fill: ['solid', 'gradient'],
  attention: ['none', 'pulse', 'bounce', 'float', 'wiggle'],
} as const;

/** The chat bar's settings without any `data-chatbar-*` (what `readChatbar` gives; tested; literal, like `HINT_DEFAULTS`). */
export const CHATBAR_DEFAULTS: Readonly<EmbedChatbar> = {
  text: 'Questions? Chat with us',
  cardText: '',
  cta: 'Chat now',
  icon: '',
  size: 'md',
  shape: 'tab',
  tone: 'surface',
  align: 'start',
  fill: 'solid',
  flat: false,
  hideOnOpen: false,
  truncate: false,
  hoverZoom: false,
  attention: 'none',
  image: '',
};

/**
 * The unread badge on the launcher, the chat bar and the card, from the loader's `data-badge-*`
 * attributes: the `badge-*` attributes of `ds-chat-launcher` and `ds-chatbar`. The unread count
 * itself comes from the chat backend; until it lands the badge has nothing to count.
 */
export interface EmbedBadge {
  placement: (typeof BADGE_CHOICES.placement)[number];
  tone: (typeof BADGE_CHOICES.tone)[number];
  /** Pulses three times when the count appears (never under reduced motion). */
  pulse: boolean;
}

export const BADGE_CHOICES = {
  placement: ['top-end', 'top-start', 'bottom-end', 'bottom-start'],
  tone: ['danger', 'brand', 'info', 'success'],
} as const;

/** The badge's settings without any `data-badge-*` (what `readBadge` gives; tested; literal, like `HINT_DEFAULTS`). */
export const BADGE_DEFAULTS: Readonly<EmbedBadge> = { placement: 'top-end', tone: 'danger', pulse: false };

/**
 * The greeting, from the loader's `data-greet-*` attributes: the same names and values as the
 * attributes of `ds-greet-window`. Its look comes from the design system's tokens. It opens `delay`
 * seconds after the widget loads and retires when the visitor opens the chat, dismisses it or sends
 * a message.
 */
export interface EmbedGreeting {
  heading: string;
  text: string;
  /** Seconds after the widget loads before the greeting opens. */
  delay: number;
  /** Registry icon name (checked against the registry by the widget). */
  icon: string;
  /** An image for the media slot instead of the icon (https, http only on localhost). */
  image?: string;
  mediaSize: (typeof GREET_CHOICES.mediaSize)[number];
  mediaAlign: (typeof GREET_CHOICES.mediaAlign)[number];
  mediaMotion: (typeof GREET_CHOICES.mediaMotion)[number];
  textAlign: (typeof GREET_CHOICES.textAlign)[number];
  dismissPlacement: (typeof GREET_CHOICES.dismissPlacement)[number];
  /** Adds a first-message field. */
  input: boolean;
  inputLayout: (typeof GREET_CHOICES.inputLayout)[number];
  inputPlacement: (typeof GREET_CHOICES.inputPlacement)[number];
  /** Seconds after the greeting opens before the field appears. */
  inputDelay: number;
  placeholder: string;
}

/** The allowed values of the greeting's choices; the first is the default. */
export const GREET_CHOICES = {
  mediaSize: ['md', 'sm', 'lg'],
  mediaAlign: ['start', 'center', 'end'],
  mediaMotion: ['none', 'pulse', 'bounce', 'float', 'wiggle'],
  textAlign: ['start', 'center', 'end'],
  dismissPlacement: ['inside', 'outside'],
  inputLayout: ['joined', 'separated'],
  inputPlacement: ['inside', 'below'],
} as const;

/** The greeting's settings when only its heading or text is set (what `readGreeting` gives; tested; literal, like `HINT_DEFAULTS`). */
export const GREET_DEFAULTS: Readonly<Omit<EmbedGreeting, 'heading' | 'text' | 'image'>> = {
  delay: 2,
  icon: 'sparkles',
  mediaSize: 'md',
  mediaAlign: 'start',
  mediaMotion: 'none',
  textAlign: 'start',
  dismissPlacement: 'inside',
  input: false,
  inputLayout: 'joined',
  inputPlacement: 'inside',
  inputDelay: 0,
  placeholder: 'Write your message…',
};

/** Longest greeting heading, text and placeholder, in characters. */
export const GREET_HEADING_MAX_LENGTH = 120;
export const GREET_TEXT_MAX_LENGTH = 200;
export const GREET_PLACEHOLDER_MAX_LENGTH = 80;
/** Longest greeting delay, in seconds. */
export const GREET_MAX_DELAY_SEC = 60;

/**
 * The chat window (the panel), from the loader's `data-*` attributes; the keys are their dataset
 * names (`agentName` is `data-agent-name`). Copy and features only: its look is the design
 * system's. Absent or empty attributes take `CHAT_DEFAULTS`.
 */
/**
 * The registry icons a page can replace everywhere they are drawn (`data-icon-close`, `data-icon-chevron-down`, …):
 * the same names as `iconNames` of `lit-components` (a test keeps them equal). Kept as a list here because the loader
 * must not import the library.
 */
export const ICON_NAMES = [
  'alert-circle', 'arrow-up', 'bell', 'camera', 'chat', 'chat-lines', 'check', 'chevron-down', 'close', 'double-check', 'download',
  'gift', 'heart', 'help-circle', 'image', 'info', 'maximize', 'message-circle', 'message-square', 'minimize', 'more-horizontal',
  'paperclip', 'phone', 'plus', 'power', 'rotate', 'send', 'smile', 'sparkles', 'star', 'video', 'volume',
] as const;
export type IconSettingName = (typeof ICON_NAMES)[number];
type Pascal<S extends string> = S extends `${infer A}-${infer B}` ? `${Capitalize<A>}${Pascal<B>}` : Capitalize<S>;
/** `chevron-down` → `iconChevronDown`: the setting's dataset name (the attribute is `data-icon-chevron-down`). */
export type IconSettingKey = `icon${Pascal<IconSettingName>}`;
export type IconSettings = { [K in IconSettingKey]: string };
const pascal = (name: string): string => name.replace(/(?:^|-)([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
/** The dataset name of an icon's setting: `iconChevronDown`. */
export const iconSettingKey = (name: IconSettingName): IconSettingKey => `icon${pascal(name)}` as IconSettingKey;
/** Every icon setting's dataset name, in registry order. */
export const ICON_SETTING_KEYS: readonly IconSettingKey[] = ICON_NAMES.map(iconSettingKey);
const NO_ICON_OVERRIDES = Object.fromEntries(ICON_SETTING_KEYS.map((key) => [key, ''])) as IconSettings;

/**
 * The chat window's settings. The icon settings (`iconClose`, …: `IconSettings`) replace one icon everywhere it is drawn,
 * in the page and in the chat window, by a registry icon name or an image address (https; http only on localhost).
 */
export interface EmbedChat extends IconSettings {
  /** Header heading and panel name; the launcher becomes "Chat with …". */
  brand: string;
  /** Author of the agent's messages, and the header's status. */
  agentName: string;
  /** The agent's status dot and text in the header. */
  presence: (typeof CHAT_CHOICES.presence)[number];
  expandable: boolean;
  /** "Download transcript" in the chat options menu. */
  transcript: boolean;
  /** "End chat" in the chat options menu, confirmed in a dialog. */
  endChat: boolean;
  endChatMessage: string;
  endChatConfirmLabel: string;
  endChatCancelLabel: string;
  /** The welcome card; off, opening goes straight to the conversation. */
  welcome: boolean;
  /** Empty: "Hi <first name> 👋" from the session, or "Hi there 👋". */
  welcomeHeading: string;
  welcomeDescription: string;
  welcomeStartHeading: string;
  welcomeStartLabel: string;
  welcomeReplyTime: string;
  welcomeLayout: (typeof CHAT_CHOICES.welcomeLayout)[number];
  welcomeAlign: (typeof CHAT_CHOICES.welcomeAlign)[number];
  /** Registry icon name for the logo place; empty: none. */
  welcomeIcon: string;
  welcomeHeadingSize: (typeof CHAT_CHOICES.welcomeHeadingSize)[number];
  welcomeStartIcon: string;
  /** The welcome heading at most three lines and the description at most two, ending in …. */
  welcomeClamp: boolean;
  /** No shadow on the chat window's frame and on the welcome card (the conversation's menus and popups keep theirs). */
  windowFlat: boolean;
  /** An image in the welcome card's logo place, instead of the icon (https, http only on localhost); empty: the icon. */
  welcomeLogo: string;
  /** The welcome card's brand fill: the layered gradient, or one plain colour. */
  welcomeFill: (typeof CHAT_CHOICES.welcomeFill)[number];
  /**
   * Where the welcome card's colours come from: the design system's brand tokens, or the four colours below
   * (`custom`), which override those tokens on the welcome card only.
   */
  welcomeColors: (typeof CHAT_CHOICES.welcomeColors)[number];
  /** `#rrggbb`. The top of the gradient (the plain fill and the start button too), in light mode; empty: the system's. */
  welcomeTop: string;
  /** `#rrggbb`. The bottom of the gradient in light mode; empty: the top colour. */
  welcomeBottom: string;
  /** `#rrggbb`. The top in dark mode; empty: the light top. */
  welcomeTopDark: string;
  /** `#rrggbb`. The bottom in dark mode; empty: the dark top. */
  welcomeBottomDark: string;
  /** The team's names for the welcome card's avatars, separated by `|` (at most 5); empty: no avatars. */
  welcomeTeam: string;
  /** Photos for those avatars, in the same order, separated by `|` (https URLs); an avatar without one shows initials. */
  welcomeTeamPhotos: string;
  /** A consent note above the conversation; empty: none. */
  consent: string;
  /** Suggested replies under the agent's first message, separated by `|` (at most 4); empty: none. */
  quickReplies: string;
  placeholder: string;
  attachments: boolean;
  emoji: boolean;
  sendIcon: (typeof CHAT_CHOICES.sendIcon)[number];
  /** The longest message the composer takes, in characters; 0: no limit. */
  maxLength: number;
  /** "Powered by …" footer; empty: none. */
  poweredBy: string;
  /** Link for the powered-by name (https, http only on localhost); empty: plain text. */
  poweredByLink: string;
  // Settings for features of the chat backend. Read and carried in the snippet now; the panel shows them once the backend lands.
  /** Dots while the agent is typing. */
  typingIndicator: boolean;
  /** Sent, delivered and seen ticks on the visitor's messages. */
  deliveryTicks: boolean;
  /** A soft chime when an agent's message arrives (core mode; the host page plays it). */
  sound: boolean;
  /** A voice call action in the header. */
  voiceCall: boolean;
  /** A video call action in the header. */
  videoCall: boolean;
  /** A form before the conversation starts (the visitor's name and email). */
  prechat: boolean;
  /** A feedback form after the chat ends. */
  postchat: boolean;
}

/** The allowed values of the chat window's choices; the first is the default. */
export const CHAT_CHOICES = {
  presence: ['none', 'online', 'away', 'busy', 'offline'],
  welcomeLayout: ['card', 'plain', 'boxed'],
  welcomeAlign: ['start', 'center'],
  welcomeFill: ['gradient', 'solid'],
  welcomeColors: ['system', 'custom'],
  welcomeHeadingSize: ['md', 'sm', 'lg'],
  sendIcon: ['send', 'arrow-up'],
} as const;

export const CHAT_DEFAULTS: Readonly<EmbedChat> = {
  ...NO_ICON_OVERRIDES,
  brand: 'Chat',
  agentName: 'Support',
  presence: 'none',
  expandable: true,
  transcript: true,
  endChat: true,
  endChatMessage: 'Are you sure you want to end this chat?',
  endChatConfirmLabel: 'End chat',
  endChatCancelLabel: 'Cancel',
  welcome: true,
  welcomeHeading: '',
  welcomeDescription: 'Ask us anything, or share your feedback.',
  welcomeStartHeading: 'Start a conversation',
  welcomeStartLabel: 'Send us a message',
  welcomeReplyTime: '',
  welcomeLayout: 'card',
  welcomeAlign: 'start',
  welcomeIcon: '',
  welcomeHeadingSize: 'md',
  welcomeStartIcon: 'send',
  welcomeClamp: false,
  windowFlat: false,
  welcomeLogo: '',
  welcomeFill: 'gradient',
  welcomeColors: 'system',
  welcomeTop: '',
  welcomeBottom: '',
  welcomeTopDark: '',
  welcomeBottomDark: '',
  welcomeTeam: '',
  welcomeTeamPhotos: '',
  consent: '',
  quickReplies: 'Track my order|Talk to a person',
  placeholder: 'Write a message…',
  attachments: true,
  emoji: true,
  sendIcon: 'send',
  maxLength: 0,
  poweredBy: '',
  poweredByLink: '',
  typingIndicator: true,
  deliveryTicks: true,
  sound: true,
  voiceCall: false,
  videoCall: false,
  prechat: false,
  postchat: false,
};

/*
 * Rules the embed and the Studio's preview share (the preview imports them, so the two cannot drift).
 */

/** The launcher's and the frame's name: "Chat", or "Chat with <brand>" (`data-brand`). */
export const launcherLabel = (brand: string): string => (brand === CHAT_DEFAULTS.brand ? brand : `Chat with ${brand}`);

/** The welcome card's heading: the tenant's (`data-welcome-heading`), else a greeting by first name when the visitor has one. */
export function welcomeHeading(heading: string, visitorName?: string): string {
  if (heading) return heading;
  const first = visitorName?.trim().split(/\s+/)[0];
  return first ? `Hi ${first} 👋` : 'Hi there 👋';
}

/** Escape that closes a popup, then the chat; never while an input method is composing text. */
export const isDismissKey = (event: { key: string; isComposing: boolean }): boolean => event.key === 'Escape' && !event.isComposing;

/** Longest names and button labels, and longest messages, in characters. */
export const CHAT_NAME_MAX_LENGTH = 60;
export const CHAT_LABEL_MAX_LENGTH = 40;
export const CHAT_TEXT_MAX_LENGTH = 200;

/** The highest `data-max-length` (the composer's message limit). */
export const CHAT_MAX_MESSAGE_LENGTH = 2000;

/** The most team avatars on the welcome card, and the most quick replies. */
export const CHAT_TEAM_MAX = 5;
export const CHAT_REPLIES_MAX = 4;

/** Splits a `|`-separated list setting into its items (empty: none). */
export const listItems = (list: string): string[] => (list ? list.split('|') : []);

/** What the panel gets in its URL. */
export interface PanelParams {
  /** Core mode: the conversation comes from the loader (`core=1`). */
  core?: boolean;
  system: string;
  version: string;
  mode: ColorMode;
  dir?: Direction;
  /** Origin of the host page, the only parent the panel talks to. */
  origin: string;
  /** The chat window's settings (only those that differ from `CHAT_DEFAULTS` are in the URL). */
  chat: EmbedChat;
}

export const EMBED_PATH = 'embed/v1/';

const isDirection = (value: unknown): value is Direction => value === 'ltr' || value === 'rtl';

function readDirection(value: string | null | undefined): Direction | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (!isDirection(value)) throw new Error(`[ds-chat] invalid dir "${value}" (ltr or rtl)`);
  return value;
}

/** One of `values` (the first is the default when the attribute is absent or empty). */
function readChoice<T extends string>(dataset: DOMStringMap, key: string, attribute: string, values: readonly T[]): T {
  const value = dataset[key];
  if (value === undefined || value === '') return values[0]!;
  if (!(values as readonly string[]).includes(value)) throw new Error(`[ds-chat] invalid ${attribute} "${value}" (${values.join(', ')})`);
  return value as T;
}

/** A widget key: what core issues (`<tenant>.<random>`), at most 100 characters of a URL-safe alphabet. */
const WIDGET_KEY = /^[A-Za-z0-9._~-]{1,100}$/;

/**
 * `data-widget-key` with `data-api`: core mode. Both absent: no core. A key without a valid API origin, or an API
 * origin without a key, is an error (the loader's lenient read drops both and warns).
 */
export function readCore(dataset: DOMStringMap): EmbedCore | undefined {
  const widgetKey = dataset.widgetKey?.trim() ?? '';
  const api = dataset.api?.trim() ?? '';
  if (!widgetKey && !api) return undefined;
  if (!WIDGET_KEY.test(widgetKey)) throw new Error('[ds-chat] invalid data-widget-key (1 to 100 letters, digits, "." "_" "~" "-"; required with data-api)');
  if (!isApiOrigin(api)) throw new Error(`[ds-chat] invalid data-api "${api}" (an https origin, http only for localhost; required with data-widget-key)`);
  return { widgetKey, api };
}

/** An opaque `#rrggbb` colour, lower-cased; absent or empty: empty. */
function readColor(dataset: DOMStringMap, key: string, attribute: string): string {
  const value = dataset[key]?.trim() ?? '';
  if (value === '') return '';
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`[ds-chat] invalid ${attribute} "${value}" (#rrggbb)`);
  return value.toLowerCase();
}

/**
 * A custom welcome colour: refused when invalid while the custom colours are in use (`data-welcome-colors="custom"`);
 * otherwise unused, so an invalid one is ignored (empty) and a valid one kept, for when they are used again. The
 * Studio's form sends its hidden colour fields too.
 */
function readWelcomeColor(dataset: DOMStringMap, key: string, attribute: string, used: boolean): string {
  if (used) return readColor(dataset, key, attribute);
  try {
    return readColor(dataset, key, attribute);
  } catch {
    return '';
  }
}

/** A boolean attribute: absent gives `fallback`; present (or `true`) is on; `false` is off. */
function readFlag(dataset: DOMStringMap, key: string, attribute: string, fallback: boolean): boolean {
  const value = dataset[key];
  if (value === undefined) return fallback;
  if (value === '' || value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`[ds-chat] invalid ${attribute} "${value}" (true or false)`);
}

function readHint(dataset: DOMStringMap): EmbedHint | undefined {
  const text = (dataset.hint ?? '').trim();
  if (!text) return undefined;
  if (text.length > HINT_MAX_LENGTH) throw new Error(`[ds-chat] data-hint is longer than ${HINT_MAX_LENGTH} characters`);
  return {
    text,
    trigger: readChoice(dataset, 'hintTrigger', 'data-hint-trigger', HINT_CHOICES.trigger),
    placement: readChoice(dataset, 'hintPlacement', 'data-hint-placement', HINT_CHOICES.placement),
    arrow: readFlag(dataset, 'hintArrow', 'data-hint-arrow', true),
    tone: readChoice(dataset, 'hintTone', 'data-hint-tone', HINT_CHOICES.tone),
    shape: readChoice(dataset, 'hintShape', 'data-hint-shape', HINT_CHOICES.shape),
    size: readChoice(dataset, 'hintSize', 'data-hint-size', HINT_CHOICES.size),
    outline: readFlag(dataset, 'hintOutline', 'data-hint-outline', false),
    elevation: readChoice(dataset, 'hintElevation', 'data-hint-elevation', HINT_CHOICES.elevation),
  };
}

function readLauncher(dataset: DOMStringMap): EmbedLauncher {
  return {
    size: readChoice(dataset, 'launcherSize', 'data-launcher-size', LAUNCHER_CHOICES.size),
    shape: readChoice(dataset, 'launcherShape', 'data-launcher-shape', LAUNCHER_CHOICES.shape),
    ring: readChoice(dataset, 'launcherRing', 'data-launcher-ring', LAUNCHER_CHOICES.ring),
    hideOnOpen: readFlag(dataset, 'launcherHideOnOpen', 'data-launcher-hide-on-open', false),
    hoverDots: readFlag(dataset, 'launcherHoverDots', 'data-launcher-hover-dots', false),
    flat: readFlag(dataset, 'launcherFlat', 'data-launcher-flat', false),
    attention: readChoice(dataset, 'launcherAttention', 'data-launcher-attention', LAUNCHER_CHOICES.attention),
    icon: readIconName(dataset, 'launcherIcon', 'data-launcher-icon', ''),
    openIcon: readChoice(dataset, 'launcherOpenIcon', 'data-launcher-open-icon', LAUNCHER_CHOICES.openIcon),
    image: readUrl(dataset, 'launcherImage', 'data-launcher-image') ?? '',
    iconFill: readFlag(dataset, 'launcherIconFill', 'data-launcher-icon-fill', false),
  };
}

function readLayout(dataset: DOMStringMap): EmbedLayout {
  return {
    trigger: readChoice(dataset, 'trigger', 'data-trigger', LAYOUT_CHOICES.trigger),
    corner: readChoice(dataset, 'corner', 'data-corner', LAYOUT_CHOICES.corner),
  };
}

function readChatbar(dataset: DOMStringMap): EmbedChatbar {
  return {
    text: readText(dataset, 'chatbarText', 'data-chatbar-text', GREET_PLACEHOLDER_MAX_LENGTH) || CHATBAR_DEFAULTS.text,
    cardText: readText(dataset, 'chatbarCardText', 'data-chatbar-card-text', CHAT_TEXT_MAX_LENGTH),
    cta: readText(dataset, 'chatbarCta', 'data-chatbar-cta', CHAT_LABEL_MAX_LENGTH) || CHATBAR_DEFAULTS.cta,
    icon: readIconName(dataset, 'chatbarIcon', 'data-chatbar-icon', ''),
    size: readChoice(dataset, 'chatbarSize', 'data-chatbar-size', CHATBAR_CHOICES.size),
    shape: readChoice(dataset, 'chatbarShape', 'data-chatbar-shape', CHATBAR_CHOICES.shape),
    tone: readChoice(dataset, 'chatbarTone', 'data-chatbar-tone', CHATBAR_CHOICES.tone),
    align: readChoice(dataset, 'chatbarAlign', 'data-chatbar-align', CHATBAR_CHOICES.align),
    fill: readChoice(dataset, 'chatbarFill', 'data-chatbar-fill', CHATBAR_CHOICES.fill),
    flat: readFlag(dataset, 'chatbarFlat', 'data-chatbar-flat', false),
    hideOnOpen: readFlag(dataset, 'chatbarHideOnOpen', 'data-chatbar-hide-on-open', false),
    truncate: readFlag(dataset, 'chatbarTruncate', 'data-chatbar-truncate', false),
    hoverZoom: readFlag(dataset, 'chatbarHoverZoom', 'data-chatbar-hover-zoom', false),
    attention: readChoice(dataset, 'chatbarAttention', 'data-chatbar-attention', CHATBAR_CHOICES.attention),
    image: readUrl(dataset, 'chatbarImage', 'data-chatbar-image') ?? '',
  };
}

function readBadge(dataset: DOMStringMap): EmbedBadge {
  return {
    placement: readChoice(dataset, 'badgePlacement', 'data-badge-placement', BADGE_CHOICES.placement),
    tone: readChoice(dataset, 'badgeTone', 'data-badge-tone', BADGE_CHOICES.tone),
    pulse: readFlag(dataset, 'badgePulse', 'data-badge-pulse', false),
  };
}

/** A whole number from 0 to `max` (absent or empty: `fallback`). */
function readCount(dataset: DOMStringMap, key: string, attribute: string, max: number, fallback: number): number {
  const value = dataset[key];
  if (value === undefined || value.trim() === '') return fallback;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 0 || count > max) throw new Error(`[ds-chat] invalid ${attribute} "${value}" (a whole number, 0 to ${max})`);
  return count;
}

/** Trimmed text, at most `max` characters (absent: `fallback`). */
function readText(dataset: DOMStringMap, key: string, attribute: string, max: number, fallback = ''): string {
  const value = dataset[key];
  if (value === undefined) return fallback;
  const text = value.trim();
  if (text.length > max) throw new Error(`[ds-chat] ${attribute} is longer than ${max} characters`);
  return text;
}

/** Seconds, from 0 to `GREET_MAX_DELAY_SEC` (absent or empty: `fallback`). */
function readSeconds(dataset: DOMStringMap, key: string, attribute: string, fallback: number): number {
  const value = dataset[key];
  if (value === undefined || value.trim() === '') return fallback;
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > GREET_MAX_DELAY_SEC) {
    throw new Error(`[ds-chat] invalid ${attribute} "${value}" (seconds, 0 to ${GREET_MAX_DELAY_SEC})`);
  }
  return seconds;
}

const ICON_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The longest icon setting: an image address. */
const ICON_VALUE_MAX_LENGTH = 2048;

/** An absolute https URL (http only on localhost); absent or empty: `undefined`. */
function readUrl(dataset: DOMStringMap, key: string, attribute: string): string | undefined {
  const value = (dataset[key] ?? '').trim();
  if (!value) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`[ds-chat] invalid ${attribute} "${value}" (an absolute URL)`);
  }
  if (!isSecureOrLocal(url)) throw new Error(`[ds-chat] invalid ${attribute} "${value}" (https only, except localhost)`);
  return url.href;
}

/**
 * A `|`-separated list of at most `maxItems` items of at most `maxLength` characters each, trimmed and
 * joined again (empty items dropped); absent: `fallback`, empty: none. `url`: every item an absolute
 * https URL (http only on localhost).
 */
function readList(dataset: DOMStringMap, key: string, attribute: string, limits: { maxItems: number; maxLength: number; url?: boolean }, fallback = ''): string {
  const value = dataset[key];
  if (value === undefined) return fallback;
  const items = value.split('|').map((item) => item.trim()).filter(Boolean);
  if (items.length > limits.maxItems) throw new Error(`[ds-chat] ${attribute} has more than ${limits.maxItems} items`);
  return items
    .map((item) => {
      if (limits.url) return readUrl({ [key]: item }, key, attribute)!;
      if (item.length > limits.maxLength) throw new Error(`[ds-chat] an item of ${attribute} is longer than ${limits.maxLength} characters`);
      return item;
    })
    .join('|');
}

/** A registry icon name (the format only; the panel and the widget check the registry); empty: `fallback`. */
function readIconName(dataset: DOMStringMap, key: string, attribute: string, fallback: string): string {
  const icon = readText(dataset, key, attribute, GREET_HEADING_MAX_LENGTH) || fallback;
  if (icon && !ICON_NAME.test(icon)) throw new Error(`[ds-chat] invalid ${attribute} "${icon}" (a registry icon name)`);
  return icon;
}

function readGreeting(dataset: DOMStringMap): EmbedGreeting | undefined {
  const heading = readText(dataset, 'greetHeading', 'data-greet-heading', GREET_HEADING_MAX_LENGTH);
  const text = readText(dataset, 'greet', 'data-greet', GREET_TEXT_MAX_LENGTH);
  if (!heading && !text) return undefined;
  const icon = readIconName(dataset, 'greetIcon', 'data-greet-icon', 'sparkles');
  const image = readUrl(dataset, 'greetImage', 'data-greet-image');
  return {
    heading,
    text,
    delay: readSeconds(dataset, 'greetDelay', 'data-greet-delay', 2),
    icon,
    ...(image ? { image } : {}),
    mediaSize: readChoice(dataset, 'greetMediaSize', 'data-greet-media-size', GREET_CHOICES.mediaSize),
    mediaAlign: readChoice(dataset, 'greetMediaAlign', 'data-greet-media-align', GREET_CHOICES.mediaAlign),
    mediaMotion: readChoice(dataset, 'greetMediaMotion', 'data-greet-media-motion', GREET_CHOICES.mediaMotion),
    textAlign: readChoice(dataset, 'greetTextAlign', 'data-greet-text-align', GREET_CHOICES.textAlign),
    dismissPlacement: readChoice(dataset, 'greetDismissPlacement', 'data-greet-dismiss-placement', GREET_CHOICES.dismissPlacement),
    input: readFlag(dataset, 'greetInput', 'data-greet-input', false),
    inputLayout: readChoice(dataset, 'greetInputLayout', 'data-greet-input-layout', GREET_CHOICES.inputLayout),
    inputPlacement: readChoice(dataset, 'greetInputPlacement', 'data-greet-input-placement', GREET_CHOICES.inputPlacement),
    inputDelay: readSeconds(dataset, 'greetInputDelay', 'data-greet-input-delay', 0),
    placeholder: readText(dataset, 'greetPlaceholder', 'data-greet-placeholder', GREET_PLACEHOLDER_MAX_LENGTH) || 'Write your message…',
  };
}

/** A registry icon name or an image address, per icon: absent or empty keeps the built-in icon. */
function readIconSettings(dataset: DOMStringMap): IconSettings {
  const settings: Record<string, string> = {};
  for (const name of ICON_NAMES) {
    const key = iconSettingKey(name);
    const attribute = `data-icon-${name}`;
    const value = (dataset[key] ?? '').trim();
    if (value.length > ICON_VALUE_MAX_LENGTH) throw new Error(`[ds-chat] ${attribute} is longer than ${ICON_VALUE_MAX_LENGTH} characters`);
    settings[key] = !value || ICON_NAME.test(value) ? value : (readUrl(dataset, key, attribute) ?? '');
  }
  return settings as IconSettings;
}

/** The icon settings that are set, as `{ registry name: replacement }` for `setIconOverrides`. */
export function iconOverridesOf(chat: Partial<IconSettings>): Record<string, string> {
  return Object.fromEntries(ICON_NAMES.flatMap((name) => { const value = chat[iconSettingKey(name)]; return value ? [[name, value]] : []; }));
}

/** Trimmed text with a default for absent or empty. */
const readCopy = (dataset: DOMStringMap, key: keyof EmbedChat, attribute: string, max: number) =>
  readText(dataset, key, attribute, max) || (CHAT_DEFAULTS[key] as string);

/**
 * Reads the chat window's `data-*` attributes (see `EmbedChat`). The panel runs it again on its URL
 * query, whose keys are the same dataset names, so a hand-made panel URL is checked the same way.
 */
export function readChat(dataset: DOMStringMap): EmbedChat {
  const welcomeColors = readChoice(dataset, 'welcomeColors', 'data-welcome-colors', CHAT_CHOICES.welcomeColors);
  const customColors = welcomeColors === 'custom';
  return {
    brand: readCopy(dataset, 'brand', 'data-brand', CHAT_NAME_MAX_LENGTH),
    agentName: readCopy(dataset, 'agentName', 'data-agent-name', CHAT_NAME_MAX_LENGTH),
    presence: readChoice(dataset, 'presence', 'data-presence', CHAT_CHOICES.presence),
    expandable: readFlag(dataset, 'expandable', 'data-expandable', true),
    transcript: readFlag(dataset, 'transcript', 'data-transcript', true),
    endChat: readFlag(dataset, 'endChat', 'data-end-chat', true),
    endChatMessage: readCopy(dataset, 'endChatMessage', 'data-end-chat-message', CHAT_TEXT_MAX_LENGTH),
    endChatConfirmLabel: readCopy(dataset, 'endChatConfirmLabel', 'data-end-chat-confirm-label', CHAT_LABEL_MAX_LENGTH),
    endChatCancelLabel: readCopy(dataset, 'endChatCancelLabel', 'data-end-chat-cancel-label', CHAT_LABEL_MAX_LENGTH),
    welcome: readFlag(dataset, 'welcome', 'data-welcome', true),
    welcomeHeading: readCopy(dataset, 'welcomeHeading', 'data-welcome-heading', GREET_HEADING_MAX_LENGTH),
    welcomeDescription: readCopy(dataset, 'welcomeDescription', 'data-welcome-description', CHAT_TEXT_MAX_LENGTH),
    welcomeStartHeading: readCopy(dataset, 'welcomeStartHeading', 'data-welcome-start-heading', GREET_PLACEHOLDER_MAX_LENGTH),
    welcomeStartLabel: readCopy(dataset, 'welcomeStartLabel', 'data-welcome-start-label', CHAT_NAME_MAX_LENGTH),
    welcomeReplyTime: readCopy(dataset, 'welcomeReplyTime', 'data-welcome-reply-time', GREET_PLACEHOLDER_MAX_LENGTH),
    welcomeLayout: readChoice(dataset, 'welcomeLayout', 'data-welcome-layout', CHAT_CHOICES.welcomeLayout),
    welcomeAlign: readChoice(dataset, 'welcomeAlign', 'data-welcome-align', CHAT_CHOICES.welcomeAlign),
    welcomeIcon: readIconName(dataset, 'welcomeIcon', 'data-welcome-icon', ''),
    welcomeHeadingSize: readChoice(dataset, 'welcomeHeadingSize', 'data-welcome-heading-size', CHAT_CHOICES.welcomeHeadingSize),
    welcomeStartIcon: readIconName(dataset, 'welcomeStartIcon', 'data-welcome-start-icon', 'send'),
    welcomeClamp: readFlag(dataset, 'welcomeClamp', 'data-welcome-clamp', false),
    windowFlat: readFlag(dataset, 'windowFlat', 'data-window-flat', false),
    welcomeLogo: readUrl(dataset, 'welcomeLogo', 'data-welcome-logo') ?? '',
    // `bands` (an earlier fill, now gone) reads as the gradient, so a snippet pasted before keeps working.
    welcomeFill: dataset.welcomeFill === 'bands' ? 'gradient' : readChoice(dataset, 'welcomeFill', 'data-welcome-fill', CHAT_CHOICES.welcomeFill),
    welcomeColors,
    welcomeTop: readWelcomeColor(dataset, 'welcomeTop', 'data-welcome-top', customColors),
    welcomeBottom: readWelcomeColor(dataset, 'welcomeBottom', 'data-welcome-bottom', customColors),
    welcomeTopDark: readWelcomeColor(dataset, 'welcomeTopDark', 'data-welcome-top-dark', customColors),
    welcomeBottomDark: readWelcomeColor(dataset, 'welcomeBottomDark', 'data-welcome-bottom-dark', customColors),
    welcomeTeam: readList(dataset, 'welcomeTeam', 'data-welcome-team', { maxItems: CHAT_TEAM_MAX, maxLength: CHAT_NAME_MAX_LENGTH }),
    welcomeTeamPhotos: readList(dataset, 'welcomeTeamPhotos', 'data-welcome-team-photos', { maxItems: CHAT_TEAM_MAX, maxLength: 0, url: true }),
    consent: readCopy(dataset, 'consent', 'data-consent', CHAT_TEXT_MAX_LENGTH),
    quickReplies: readList(dataset, 'quickReplies', 'data-quick-replies', { maxItems: CHAT_REPLIES_MAX, maxLength: CHAT_LABEL_MAX_LENGTH }, CHAT_DEFAULTS.quickReplies),
    placeholder: readCopy(dataset, 'placeholder', 'data-placeholder', GREET_PLACEHOLDER_MAX_LENGTH),
    attachments: readFlag(dataset, 'attachments', 'data-attachments', true),
    emoji: readFlag(dataset, 'emoji', 'data-emoji', true),
    sendIcon: readChoice(dataset, 'sendIcon', 'data-send-icon', CHAT_CHOICES.sendIcon),
    maxLength: readCount(dataset, 'maxLength', 'data-max-length', CHAT_MAX_MESSAGE_LENGTH, 0),
    poweredBy: readCopy(dataset, 'poweredBy', 'data-powered-by', CHAT_NAME_MAX_LENGTH),
    poweredByLink: readUrl(dataset, 'poweredByLink', 'data-powered-by-link') ?? '',
    typingIndicator: readFlag(dataset, 'typingIndicator', 'data-typing-indicator', true),
    deliveryTicks: readFlag(dataset, 'deliveryTicks', 'data-delivery-ticks', true),
    sound: readFlag(dataset, 'sound', 'data-sound', true),
    voiceCall: readFlag(dataset, 'voiceCall', 'data-voice-call', false),
    videoCall: readFlag(dataset, 'videoCall', 'data-video-call', false),
    prechat: readFlag(dataset, 'prechat', 'data-prechat', false),
    postchat: readFlag(dataset, 'postchat', 'data-postchat', false),
    ...readIconSettings(dataset),
  };
}

/**
 * Reads `data-system`, `data-mode`, `data-dir`, the hint (`data-hint`, `data-hint-*`), the
 * trigger and corner (`data-trigger`, `data-corner`), the launcher (`data-launcher-*`), the chat bar
 * (`data-chatbar-*`), the unread badge (`data-badge-*`), the greeting (`data-greet`, `data-greet-*`) and the chat window (`EmbedChat`) from the loader's
 * script element.
 */
export function readEmbedConfig(dataset: DOMStringMap): EmbedConfig {
  const system = dataset.system ?? '';
  assertValidSystemId(system);
  const mode = (dataset.mode || 'system') as ColorModePreference;
  if (!colorModePreferences.includes(mode)) throw new Error(`[ds-chat] invalid data-mode "${mode}"`);
  const core = readCore(dataset);
  return { system, mode, dir: readDirection(dataset.dir), ...readWidget(dataset), ...(core ? { core } : {}) };
}

/**
 * What a tenant customises (the Customisation page): the trigger and corner, the hint, the launcher,
 * the chat bar, the unread badge, the greeting and the chat window. `layout`, `launcher`, `chatbar` and
 * `badge` are optional only for settings stored before they existed (absent: the defaults).
 */
export type EmbedWidget = Pick<EmbedConfig, 'hint' | 'greeting' | 'chat'> & Partial<Pick<EmbedConfig, 'layout' | 'launcher' | 'chatbar' | 'badge'>>;

/** Reads every customisable setting from `data-*` dataset names (throws on any invalid value). */
export function readWidget(dataset: DOMStringMap): EmbedWidget & Pick<EmbedConfig, 'layout' | 'launcher' | 'chatbar' | 'badge'> {
  const hint = readHint(dataset);
  const greeting = readGreeting(dataset);
  return {
    layout: readLayout(dataset),
    ...(hint ? { hint } : {}),
    launcher: readLauncher(dataset),
    chatbar: readChatbar(dataset),
    badge: readBadge(dataset),
    ...(greeting ? { greeting } : {}),
    chat: readChat(dataset),
  };
}

/** An attribute a lenient read left out: its `data-…` name and why it was refused. */
export interface DroppedAttribute {
  attribute: string;
  reason: string;
}

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * `readWidget`, leaving out the attributes it refuses: each refused setting is its default, and is named in
 * `dropped`. Each reader checks one attribute alone, so trying them one at a time finds exactly the refused ones.
 * The Studio stays strict (`readWidget`); this is for what is already out there: a live snippet, a stored widget.
 */
export function readWidgetLeniently(dataset: DOMStringMap): { widget: ReturnType<typeof readWidget>; dropped: DroppedAttribute[] } {
  try {
    return { widget: readWidget(dataset), dropped: [] };
  } catch {
    // Find which ones: below.
  }
  const kept: Record<string, string> = {};
  const dropped: DroppedAttribute[] = [];
  for (const [key, value] of Object.entries(dataset)) {
    if (value === undefined) continue;
    try {
      readWidget({ ...kept, [key]: value });
      kept[key] = value;
    } catch (error) {
      dropped.push({ attribute: attributeOf(key), reason: reasonOf(error) });
    }
  }
  return { widget: readWidget(kept), dropped };
}

/**
 * The loader's reading: `readEmbedConfig`, except that an invalid `data-mode`, `data-dir` or setting is its default
 * (named in `dropped`), so one bad attribute never takes a site's chat offline. `data-system` stays strict: without a
 * valid one there is nothing to load.
 */
export function readEmbedConfigLeniently(dataset: DOMStringMap): { config: EmbedConfig; dropped: DroppedAttribute[] } {
  const system = dataset.system ?? '';
  assertValidSystemId(system);
  const dropped: DroppedAttribute[] = [];
  let mode: ColorModePreference = 'system';
  try {
    mode = readEmbedConfig({ system, mode: dataset.mode }).mode;
  } catch (error) {
    dropped.push({ attribute: 'data-mode', reason: reasonOf(error) });
  }
  let dir: Direction | undefined;
  try {
    dir = readDirection(dataset.dir);
  } catch (error) {
    dropped.push({ attribute: 'data-dir', reason: reasonOf(error) });
  }
  let core: EmbedCore | undefined;
  try {
    core = readCore(dataset);
  } catch (error) {
    // Neither is used: a key without its API (or the reverse) cannot reach the backend.
    dropped.push({ attribute: dataset.widgetKey ? 'data-widget-key' : 'data-api', reason: reasonOf(error) });
  }
  const { system: _system, mode: _mode, dir: _dir, widgetKey: _widgetKey, api: _api, ...settings } = dataset;
  const widget = readWidgetLeniently(settings);
  return { config: { system, mode, dir, ...widget.widget, ...(core ? { core } : {}) }, dropped: [...dropped, ...widget.dropped] };
}

/** `agentName` → `data-agent-name`. */
const attributeOf = (datasetKey: string) => `data-${datasetKey.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

/**
 * The chat window's settings that differ from `CHAT_DEFAULTS`, by dataset name. A setting missing from
 * `chat` (stored before it existed) is its default.
 */
function chatChanges(chat: Partial<EmbedChat>): [keyof EmbedChat, string][] {
  return (Object.keys(CHAT_DEFAULTS) as (keyof EmbedChat)[])
    .filter((key) => chat[key] !== undefined && chat[key] !== CHAT_DEFAULTS[key])
    .map((key) => [key, String(chat[key])]);
}

type WelcomeColorSettings = Pick<EmbedChat, 'welcomeColors' | 'welcomeTop' | 'welcomeBottom' | 'welcomeTopDark' | 'welcomeBottomDark'>;

/**
 * The welcome card's own colours in `mode`: `{ top, bottom }` for a `custom` source with a top colour, else undefined
 * (the design system's). An empty bottom is its mode's top; without a dark top, dark uses the light colours (and the dark
 * bottom, when set).
 */
export function welcomeColors(chat: WelcomeColorSettings, mode: ColorMode): { top: string; bottom: string } | undefined {
  if (chat.welcomeColors !== 'custom' || !chat.welcomeTop) return undefined;
  const light = { top: chat.welcomeTop, bottom: chat.welcomeBottom || chat.welcomeTop };
  if (mode === 'light' || !chat.welcomeTopDark) return { top: light.top, bottom: mode === 'dark' ? chat.welcomeBottomDark || light.bottom : light.bottom };
  return { top: chat.welcomeTopDark, bottom: chat.welcomeBottomDark || chat.welcomeTopDark };
}

/** The canonical token overrides for the welcome card in `mode` (see `welcomeColors`); empty: the design system's. */
export function welcomeColorTokens(chat: WelcomeColorSettings, mode: ColorMode): Partial<CanonicalTokenMap> {
  const colors = welcomeColors(chat, mode);
  if (!colors) return {};
  return {
    'color.brand.background': colors.top,
    'color.brand.background-hover': colors.top,
    'color.brand.background-pressed': colors.top,
    'color.brand.background-gradient-end': colors.bottom,
  };
}

/** `key` → `prefixKey` (`hint` + `tone` → `hintTone`); no prefix: `key`. */
const prefixed = (prefix: string, key: string) => (prefix ? `${prefix}${key[0]!.toUpperCase()}${key.slice(1)}` : key);

/** The settings of `group` that differ from `defaults`, by dataset name; a missing one (stored before it existed) is its default. */
function groupChanges<T extends object>(prefix: string, group: T, defaults: Readonly<Partial<T>>): [string, string][] {
  return (Object.keys(defaults) as (keyof T & string)[])
    .filter((key) => group[key] !== undefined && group[key] !== defaults[key])
    .map((key) => [prefixed(prefix, key), String(group[key])]);
}

/**
 * The loader attributes (`data-…` name, raw value) for `widget`, in a stable order: only what differs
 * from the defaults, so `readWidget` of the result gives `widget` back. Values are not HTML-escaped.
 */
export function embedAttributes(widget: EmbedWidget): [string, string][] {
  const keys: [string, string][] = [];
  const { layout, hint, launcher, chatbar, badge, greeting, chat } = widget;
  if (layout) keys.push(...groupChanges('', layout, LAYOUT_DEFAULTS));
  if (hint) keys.push(['hint', hint.text], ...groupChanges('hint', hint, HINT_DEFAULTS));
  if (launcher) keys.push(...groupChanges('launcher', launcher, LAUNCHER_DEFAULTS));
  if (chatbar) keys.push(...groupChanges('chatbar', chatbar, CHATBAR_DEFAULTS));
  if (badge) keys.push(...groupChanges('badge', badge, BADGE_DEFAULTS));
  if (greeting) {
    if (greeting.heading) keys.push(['greetHeading', greeting.heading]);
    if (greeting.text) keys.push(['greet', greeting.text]);
    keys.push(...groupChanges('greet', greeting, GREET_DEFAULTS));
    if (greeting.image) keys.push(['greetImage', greeting.image]);
  }
  keys.push(...chatChanges(chat));
  return keys.map(([key, value]) => [attributeOf(key), value]);
}

/** The CDN base: two levels above the loader (`<base>/embed/v1/loader.js`). https only, except localhost. */
export function cdnBase(loaderUrl: string): URL {
  const base = new URL('../../', loaderUrl);
  if (!isSecureOrLocal(base)) throw new Error(`[ds-chat] the embed must be served over https (got ${base.origin})`);
  return base;
}

/** The panel's session endpoint, on our origin (the panel's CSP allows `connect-src 'self'` only). */
export const sessionUrl = (base: URL) => new URL('api/embed/session', base);

export const pointerUrl =(base: URL, system: string) => new URL(`ds/${system}/current.json`, base);

/**
 * The widget settings endpoint: the chat widget settings the Studio saved for `system`, as the `data-*` attributes
 * the snippet would carry (`embedAttributes`). Public, like `current.json`; it holds no secret.
 */
export function configUrl(base: URL, system: string): URL {
  const url = new URL('api/embed/config', base);
  url.searchParams.set('system', system);
  return url;
}

/** A `data-*` attribute name as its dataset key (`data-hint-tone` → `hintTone`); undefined for any other name. */
export function datasetKeyOf(attribute: string): string | undefined {
  if (!attribute.startsWith('data-')) return undefined;
  return attribute.slice('data-'.length).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

/**
 * The response of the settings endpoint, checked: `{ "attributes": { "data-…": "…" } }` gives those attributes, and
 * `{ "attributes": null }` (the Studio never saved this system's settings) gives undefined, so the snippet's own apply.
 * Throws on any other shape: the loader then uses the snippet's attributes too.
 */
export function readWidgetSettingsResponse(body: unknown): Record<string, string> | undefined {
  if (!isRecord(body) || !('attributes' in body)) throw new Error('[ds-chat] the chat settings are not an attributes object');
  if (body.attributes === null) return undefined;
  if (!isRecord(body.attributes)) throw new Error('[ds-chat] the chat settings are not an attributes object');
  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(body.attributes)) {
    if (typeof value !== 'string' || datasetKeyOf(name) === undefined) throw new Error(`[ds-chat] the chat settings carry an invalid attribute "${name}"`);
    attributes[name] = value;
  }
  return attributes;
}

/** The snippet's own attributes: they say which system and how the widget is shown, not how it looks. */
const SNIPPET_KEYS = ['system', 'mode', 'dir', 'widgetKey', 'api'] as const;

/**
 * The dataset the loader reads its config from. Without fetched settings it is the snippet's own (the attributes are the
 * settings). With them, the fetched settings replace every look-and-feel attribute of the snippet (a setting the Studio
 * no longer sets goes back to its default, even if the snippet still carries it), and `system`, `mode` and `dir` still
 * come from the snippet.
 */
export function effectiveDataset(snippet: DOMStringMap, fetched: Readonly<Record<string, string>> | undefined): Record<string, string | undefined> {
  if (!fetched) return { ...snippet };
  const dataset: Record<string, string | undefined> = Object.fromEntries(SNIPPET_KEYS.map((key) => [key, snippet[key]]));
  for (const [attribute, value] of Object.entries(fetched)) {
    const key = datasetKeyOf(attribute);
    if (key !== undefined && !(SNIPPET_KEYS as readonly string[]).includes(key)) dataset[key] = value;
  }
  return dataset;
}

export function tokensUrl(base: URL, system: string, version: string, file: 'tokens.json' | 'tokens.css' | 'manifest.json'): URL {
  assertValidSystemId(system);
  assertValidVersion(version);
  return new URL(`ds/${system}/${version}/${file}`, base);
}

export function panelUrl(base: URL, params: PanelParams): URL {
  const url = new URL(`${EMBED_PATH}panel.html`, base);
  url.searchParams.set('system', params.system);
  url.searchParams.set('version', params.version);
  url.searchParams.set('mode', params.mode);
  if (params.dir) url.searchParams.set('dir', params.dir);
  url.searchParams.set('origin', params.origin);
  if (params.core) url.searchParams.set('core', '1');
  for (const [key, value] of chatChanges(params.chat)) url.searchParams.set(key, value);
  return url;
}

/** Where the panel learns who its parent really is. */
export interface PanelContext {
  search: string;
  /** `location.ancestorOrigins` (Chromium, WebKit). */
  ancestorOrigins?: DOMStringList;
  /** `document.referrer`: the parent's URL or origin (Firefox has no `ancestorOrigins`). */
  referrer?: string;
}

/** The parent's real origin, if the browser tells us: `ancestorOrigins`, else the referrer. */
function parentOrigin({ ancestorOrigins, referrer }: PanelContext): string | undefined {
  if (ancestorOrigins && ancestorOrigins.length > 0) return ancestorOrigins[0];
  if (!referrer) return undefined;
  try {
    return new URL(referrer).origin;
  } catch {
    return undefined;
  }
}

/**
 * Reads and validates the panel's URL parameters. The claimed host origin must
 * match the real parent (`ancestorOrigins`, or the referrer where that is
 * missing). A parent that sends no referrer (`Referrer-Policy: no-referrer`)
 * can't be checked here; `frame-ancestors` still limits the parent to the
 * tenant's allowed origins, and the session token must be bound to the
 * claimed origin (`panel/session.ts`).
 */
export function readPanelParams(context: PanelContext): PanelParams {
  const query = new URLSearchParams(context.search);
  const system = query.get('system') ?? '';
  const version = query.get('version') ?? '';
  const mode = query.get('mode');
  const origin = query.get('origin') ?? '';
  assertValidSystemId(system);
  assertValidVersion(version);
  if (mode !== 'light' && mode !== 'dark') throw new Error(`[ds-chat] invalid mode "${mode}"`);
  assertValidOrigin(origin);
  const parent = parentOrigin(context);
  if (parent !== undefined && parent !== origin) throw new Error(`[ds-chat] parent origin ${parent} is not ${origin}`);
  const core = query.get('core') === '1';
  return { system, version, mode, dir: readDirection(query.get('dir')), origin, ...(core ? { core } : {}), chat: readChat(Object.fromEntries(query)) };
}

/**
 * Same as `colorModes` in @ds/tokens. Kept local: `canonical.ts` computes
 * `canonicalTokenNames` with a top-level `.map()`, which Rollup must keep even
 * with `"sideEffects"` set, so importing `colorModes` adds the whole canonical
 * table to the loader (1.25 → 2.74 KB gz).
 */
const MODES: readonly ColorMode[] = ['light', 'dark'];

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `{ light: { name: value }, dark: { … } }` with string values; names are validated when applied. */
export function assertTokensShape(data: unknown, source: string): asserts data is Record<ColorMode, CanonicalTokenMap> {
  const valid =
    isRecord(data) &&
    MODES.every((mode) => {
      const map = data[mode];
      return isRecord(map) && Object.keys(map).length > 0 && Object.values(map).every((v) => typeof v === 'string');
    });
  if (!valid) throw new Error(`[ds-chat] ${source} is not a tokens.json (expected string maps for ${MODES.join(' and ')})`);
}
