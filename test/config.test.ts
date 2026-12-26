import { describe, expect, it } from 'vitest';
import {
  assertTokensShape,
  BADGE_CHOICES,
  BADGE_DEFAULTS,
  cdnBase,
  listItems,
  CHAT_DEFAULTS,
  CHAT_LABEL_MAX_LENGTH,
  CHAT_NAME_MAX_LENGTH,
  CHAT_TEXT_MAX_LENGTH,
  GREET_HEADING_MAX_LENGTH,
  GREET_MAX_DELAY_SEC,
  GREET_PLACEHOLDER_MAX_LENGTH,
  GREET_TEXT_MAX_LENGTH,
  CHAT_CHOICES,
  embedAttributes,
  welcomeColors,
  welcomeColorTokens,
  GREET_CHOICES,
  GREET_DEFAULTS,
  HINT_CHOICES,
  HINT_DEFAULTS,
  HINT_MAX_LENGTH,
  CHAT_MAX_MESSAGE_LENGTH,
  CHATBAR_CHOICES,
  CHATBAR_DEFAULTS,
  LAUNCHER_CHOICES,
  LAUNCHER_DEFAULTS,
  LAYOUT_CHOICES,
  LAYOUT_DEFAULTS,
  readWidget,
  readWidgetLeniently,
  readEmbedConfigLeniently,
  launcherLabel,
  welcomeHeading,
  isDismissKey,
  type EmbedChat,
  type EmbedWidget,
  panelUrl, pointerUrl, readEmbedConfig, readPanelParams, sessionUrl, tokensUrl } from '../src/config';

const list = (...origins: string[]) => Object.assign([...origins], { contains: (o: string) => origins.includes(o), item: (i: number) => origins[i] ?? null }) as unknown as DOMStringList;

describe('loader config (data-* attributes)', () => {
  it('reads system, mode and dir, defaulting mode to system', () => {
    expect(readEmbedConfig({ system: 'acme' })).toEqual({
      system: 'acme',
      mode: 'system',
      dir: undefined,
      layout: LAYOUT_DEFAULTS,
      launcher: LAUNCHER_DEFAULTS,
      chatbar: CHATBAR_DEFAULTS,
      badge: BADGE_DEFAULTS,
      chat: CHAT_DEFAULTS,
    });
    expect(readEmbedConfig({ system: 'default', mode: 'dark', dir: 'rtl' })).toMatchObject({ system: 'default', mode: 'dark', dir: 'rtl', chat: CHAT_DEFAULTS });
  });

  it('reads the launcher (data-launcher-*), rejecting values the component does not have', () => {
    const dataset = {
      system: 'acme',
      launcherSize: 'lg',
      launcherShape: 'square',
      launcherRing: 'hover',
      launcherHideOnOpen: '',
      launcherHoverDots: 'true',
      launcherFlat: '',
      launcherAttention: 'wiggle',
      launcherIcon: 'help-circle',
      launcherOpenIcon: 'chevron-down',
      launcherImage: ' https://acme.example/logo.svg ',
      launcherIconFill: '',
    };
    expect(readEmbedConfig(dataset).launcher).toEqual({
      size: 'lg',
      shape: 'square',
      ring: 'hover',
      hideOnOpen: true,
      hoverDots: true,
      flat: true,
      attention: 'wiggle',
      icon: 'help-circle',
      openIcon: 'chevron-down',
      image: 'https://acme.example/logo.svg',
      iconFill: true,
    });
    expect(() => readEmbedConfig({ system: 'acme', launcherImage: 'javascript:alert(1)' })).toThrow(/data-launcher-image/);
    expect(() => readEmbedConfig({ system: 'acme', launcherImage: 'http://acme.example/a.png' })).toThrow(/https only/);
    expect(readEmbedConfig({ system: 'acme', launcherHideOnOpen: 'false' }).launcher.hideOnOpen).toBe(false);
    expect(() => readEmbedConfig({ system: 'acme', launcherSize: 'xl' })).toThrow('[ds-chat] invalid data-launcher-size "xl" (md, sm, lg)');
    expect(() => readEmbedConfig({ system: 'acme', launcherRing: 'glow' })).toThrow(/data-launcher-ring/);
    expect(() => readEmbedConfig({ system: 'acme', launcherHoverDots: 'yes' })).toThrow(/data-launcher-hover-dots/);
    expect(() => readEmbedConfig({ system: 'acme', launcherFlat: 'yes' })).toThrow(/data-launcher-flat/);
    expect(() => readEmbedConfig({ system: 'acme', launcherIcon: '<svg>' })).toThrow(/data-launcher-icon/);
  });

  it('reads the trigger and the corner (data-trigger, data-corner)', () => {
    expect(readEmbedConfig({ system: 'acme', trigger: 'chatcard', corner: 'top-start' }).layout).toEqual({ trigger: 'chatcard', corner: 'top-start' });
    expect(() => readEmbedConfig({ system: 'acme', trigger: 'bubble' })).toThrow('[ds-chat] invalid data-trigger "bubble" (launcher, chatbar, chatcard)');
    expect(() => readEmbedConfig({ system: 'acme', corner: 'left' })).toThrow(/data-corner/);
  });

  it('reads the chat bar and card (data-chatbar-*), with default copy for empty text', () => {
    const dataset = {
      system: 'acme',
      chatbarText: ' Talk to us ',
      chatbarCardText: 'We reply in minutes.',
      chatbarCta: 'Start',
      chatbarIcon: 'sparkles',
      chatbarSize: 'lg',
      chatbarShape: 'pill',
      chatbarTone: 'brand',
      chatbarAlign: 'center',
      chatbarFill: 'gradient',
      chatbarFlat: '',
      chatbarHideOnOpen: 'true',
      chatbarTruncate: '',
      chatbarHoverZoom: 'true',
      chatbarAttention: 'bounce',
      chatbarImage: 'https://acme.example/mark.png',
    };
    expect(readEmbedConfig(dataset).chatbar).toEqual({
      text: 'Talk to us',
      cardText: 'We reply in minutes.',
      cta: 'Start',
      icon: 'sparkles',
      size: 'lg',
      shape: 'pill',
      tone: 'brand',
      align: 'center',
      fill: 'gradient',
      flat: true,
      hideOnOpen: true,
      truncate: true,
      hoverZoom: true,
      attention: 'bounce',
      image: 'https://acme.example/mark.png',
    });
    expect(readEmbedConfig({ system: 'acme', chatbarText: '  ', chatbarCta: '' }).chatbar).toEqual(CHATBAR_DEFAULTS);
    expect(() => readEmbedConfig({ system: 'acme', chatbarImage: 'logo.png' })).toThrow(/data-chatbar-image/);
    expect(() => readEmbedConfig({ system: 'acme', chatbarAttention: 'spin' })).toThrow(/data-chatbar-attention/);
  });

  it('reads the unread badge (data-badge-*) for every trigger', () => {
    expect(readEmbedConfig({ system: 'acme' }).badge).toEqual(BADGE_DEFAULTS);
    expect(readEmbedConfig({ system: 'acme', badgePlacement: 'bottom-start', badgeTone: 'info', badgePulse: '' }).badge).toEqual({
      placement: 'bottom-start',
      tone: 'info',
      pulse: true,
    });
    expect(() => readEmbedConfig({ system: 'acme', badgePlacement: 'top-left' })).toThrow(/data-badge-placement/);
    expect(() => readEmbedConfig({ system: 'acme', badgeTone: 'pink' })).toThrow(/data-badge-tone/);
    expect(() => readEmbedConfig({ system: 'acme', badgePulse: 'yes' })).toThrow(/data-badge-pulse/);
    expect(() => readEmbedConfig({ system: 'acme', chatbarShape: 'square' })).toThrow(/data-chatbar-shape/);
    expect(() => readEmbedConfig({ system: 'acme', chatbarCta: 'x'.repeat(CHAT_LABEL_MAX_LENGTH + 1) })).toThrow(/data-chatbar-cta/);
  });

  it.each([
    [{}],
    [{ system: '../../etc' }],
    [{ system: 'Acme' }],
    [{ system: 'acme', mode: 'sepia' }],
    [{ system: 'acme', dir: 'auto' }],
    [{ system: 'acme', hint: 'Hi', hintTone: 'pink' }],
    [{ system: 'acme', hint: 'Hi', hintTrigger: 'click' }],
    [{ system: 'acme', hint: 'Hi', hintPlacement: 'left' }],
    [{ system: 'acme', hint: 'Hi', hintOutline: 'yes' }],
    [{ system: 'acme', hint: 'x'.repeat(HINT_MAX_LENGTH + 1) }],
  ])('rejects %j', (dataset) => {
    expect(() => readEmbedConfig(dataset as DOMStringMap)).toThrow();
  });

  it('reads the launcher hint from data-hint and data-hint-*, with the launcher defaults', () => {
    expect(readEmbedConfig({ system: 'acme' }).hint).toBeUndefined();
    expect(readEmbedConfig({ system: 'acme', hint: '   ' }).hint).toBeUndefined();
    expect(readEmbedConfig({ system: 'acme', hint: ' Chat with us ' }).hint).toEqual({
      text: 'Chat with us',
      trigger: 'hover',
      placement: 'start',
      arrow: true,
      tone: 'inverse',
      shape: 'rounded',
      size: 'sm',
      outline: false,
      elevation: 'medium',
    });
    const dataset = {
      system: 'acme',
      hint: 'Hi! Questions?',
      hintTrigger: 'always',
      hintPlacement: 'top',
      hintArrow: 'false',
      hintTone: 'surface',
      hintShape: 'bubble',
      hintSize: 'md',
      hintOutline: '',
      hintElevation: 'high',
    };
    expect(readEmbedConfig(dataset).hint).toEqual({
      text: 'Hi! Questions?',
      trigger: 'always',
      placement: 'top',
      arrow: false,
      tone: 'surface',
      shape: 'bubble',
      size: 'md',
      outline: true,
      elevation: 'high',
    });
  });

  it.each([
    [{ greet: 'Hi', greetMediaMotion: 'wave' }],
    [{ greet: 'Hi', greetMediaSize: 'xl' }],
    [{ greet: 'Hi', greetMediaAlign: 'left' }],
    [{ greet: 'Hi', greetTextAlign: 'justify' }],
    [{ greet: 'Hi', greetDismissPlacement: 'top' }],
    [{ greet: 'Hi', greetInput: 'yes' }],
    [{ greet: 'Hi', greetInputLayout: 'integrated' }],
    [{ greet: 'Hi', greetInputPlacement: 'above' }],
    [{ greet: 'Hi', greetDelay: '-1' }],
    [{ greet: 'Hi', greetDelay: 'soon' }],
    [{ greet: 'Hi', greetDelay: String(GREET_MAX_DELAY_SEC + 1) }],
    [{ greet: 'Hi', greetInputDelay: 'Infinity' }],
    [{ greet: 'Hi', greetIcon: 'Sparkles' }],
    [{ greet: 'Hi', greetIcon: '../x' }],
    [{ greet: 'Hi', greetImage: 'javascript:alert(1)' }],
    [{ greet: 'Hi', greetImage: 'http://example.com/a.png' }],
    [{ greet: 'Hi', greetImage: 'images/a.png' }],
    [{ greet: 'x'.repeat(GREET_TEXT_MAX_LENGTH + 1) }],
    [{ greetHeading: 'x'.repeat(GREET_HEADING_MAX_LENGTH + 1) }],
    [{ greet: 'Hi', greetPlaceholder: 'x'.repeat(GREET_PLACEHOLDER_MAX_LENGTH + 1) }],
  ])('rejects the greeting %j', (greeting) => {
    expect(() => readEmbedConfig({ system: 'acme', ...greeting } as DOMStringMap)).toThrow(/data-greet/);
  });

  it('reads the greeting from data-greet and data-greet-*, with the greet window defaults', () => {
    expect(readEmbedConfig({ system: 'acme' }).greeting).toBeUndefined();
    expect(readEmbedConfig({ system: 'acme', greet: '  ', greetHeading: '' }).greeting).toBeUndefined();
    const defaults = {
      heading: '',
      text: 'Need help?',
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
    expect(readEmbedConfig({ system: 'acme', greet: ' Need help? ' }).greeting).toEqual(defaults);
    expect(readEmbedConfig({ system: 'acme', greetHeading: 'Welcome' }).greeting).toEqual({ ...defaults, heading: 'Welcome', text: '' });
    const dataset = {
      system: 'acme',
      greet: 'Need help with your order?',
      greetHeading: 'Welcome 👋',
      greetDelay: '3.5',
      greetIcon: 'chat',
      greetImage: 'https://cdn.example.com/hi.gif',
      greetMediaSize: 'lg',
      greetMediaAlign: 'center',
      greetMediaMotion: 'wiggle',
      greetTextAlign: 'center',
      greetDismissPlacement: 'outside',
      greetInput: '',
      greetInputLayout: 'separated',
      greetInputPlacement: 'below',
      greetInputDelay: '1',
      greetPlaceholder: 'Ask us anything',
    };
    expect(readEmbedConfig(dataset).greeting).toEqual({
      heading: 'Welcome 👋',
      text: 'Need help with your order?',
      delay: 3.5,
      icon: 'chat',
      image: 'https://cdn.example.com/hi.gif',
      mediaSize: 'lg',
      mediaAlign: 'center',
      mediaMotion: 'wiggle',
      textAlign: 'center',
      dismissPlacement: 'outside',
      input: true,
      inputLayout: 'separated',
      inputPlacement: 'below',
      inputDelay: 1,
      placeholder: 'Ask us anything',
    });
    expect(readEmbedConfig({ system: 'acme', greet: 'Hi', greetDelay: '0', greetImage: 'http://localhost:5174/a.png' }).greeting).toMatchObject({
      delay: 0,
      image: 'http://localhost:5174/a.png',
    });
  });
});

describe('lenient reading (a live site keeps its chat when one attribute is invalid)', () => {
  it('drops only the invalid attributes, naming each, and keeps every valid one', () => {
    const { widget, dropped } = readWidgetLeniently({ brand: 'Acme', hint: 'Hi', launcherShape: 'hexagon', presence: 'asleep', launcherSize: 'lg' });
    expect(widget.chat.brand).toBe('Acme');
    expect(widget.hint?.text).toBe('Hi');
    expect(widget.launcher).toEqual({ ...LAUNCHER_DEFAULTS, size: 'lg' });
    expect(widget.chat.presence).toBe(CHAT_DEFAULTS.presence);
    expect(dropped.map((d) => d.attribute)).toEqual(['data-launcher-shape', 'data-presence']);
    expect(dropped[0]!.reason).toMatch(/invalid data-launcher-shape "hexagon"/);
  });

  it('drops nothing, and reads exactly as readWidget, when every attribute is valid', () => {
    const dataset = { brand: 'Acme', launcherShape: 'square', greet: 'Hello', greetDelay: '0' };
    expect(readWidgetLeniently(dataset)).toEqual({ widget: readWidget(dataset), dropped: [] });
  });

  it('the loader: an invalid mode, dir or setting is its default; an invalid data-system still refuses', () => {
    const { config, dropped } = readEmbedConfigLeniently({ system: 'acme', mode: 'sepia', dir: 'up', brand: 'Acme', badgeTone: 'neon' });
    expect(config).toMatchObject({ system: 'acme', mode: 'system', dir: undefined, chat: { ...CHAT_DEFAULTS, brand: 'Acme' }, badge: BADGE_DEFAULTS });
    expect(dropped.map((d) => d.attribute)).toEqual(['data-mode', 'data-dir', 'data-badge-tone']);
    expect(() => readEmbedConfigLeniently({ system: '../../etc', brand: 'Acme' })).toThrow(/system/i);
    // The strict reader the Studio checks with is unchanged.
    expect(() => readEmbedConfig({ system: 'acme', badgeTone: 'neon' })).toThrow(/invalid data-badge-tone/);
  });
});

describe('CDN layout', () => {
  const base = cdnBase('https://cdn.example/embed/v1/loader.js');

  it('resolves the base from the loader URL', () => {
    expect(base.href).toBe('https://cdn.example/');
    expect(cdnBase('https://cdn.example/sub/embed/v1/loader.js?x=1').href).toBe('https://cdn.example/sub/');
    expect(cdnBase('http://localhost:5175/embed/v1/loader.js').href).toBe('http://localhost:5175/');
    expect(() => cdnBase('http://cdn.example/embed/v1/loader.js')).toThrow(/https/);
  });

  it('builds pointer, token and panel URLs', () => {
    expect(pointerUrl(base, 'acme').href).toBe('https://cdn.example/ds/acme/current.json');
    expect(sessionUrl(base).href).toBe('https://cdn.example/api/embed/session');
    expect(tokensUrl(base, 'acme', '1.2.3', 'tokens.json').href).toBe('https://cdn.example/ds/acme/1.2.3/tokens.json');
    expect(() => tokensUrl(base, 'acme', '../x', 'tokens.css')).toThrow();
    const url = panelUrl(base, { system: 'acme', version: '1.2.3', mode: 'dark', dir: 'rtl', origin: 'https://shop.example', chat: CHAT_DEFAULTS });
    expect(url.origin + url.pathname).toBe('https://cdn.example/embed/v1/panel.html');
    expect(Object.fromEntries(url.searchParams)).toEqual({ system: 'acme', version: '1.2.3', mode: 'dark', dir: 'rtl', origin: 'https://shop.example' });
  });
});

describe('chat window config (data-brand, data-welcome-*, …)', () => {
  const chat = (dataset: DOMStringMap) => readEmbedConfig({ system: 'acme', ...dataset }).chat;

  it('defaults to the current panel: every feature on, the built-in copy, no presence, consent or footer', () => {
    expect(chat({})).toEqual(CHAT_DEFAULTS);
    expect(chat({ brand: '', placeholder: '  ', welcomeHeading: '' })).toEqual(CHAT_DEFAULTS);
  });

  it('reads every attribute', () => {
    const full: DOMStringMap = {
      brand: ' Acme ', agentName: 'Sarah', presence: 'online', expandable: 'false', transcript: 'false', endChat: '',
      endChatMessage: 'End it?', endChatConfirmLabel: 'Yes', endChatCancelLabel: 'No', welcome: 'false',
      welcomeHeading: 'Welcome', welcomeDescription: 'We reply fast.', welcomeStartHeading: 'Talk to us', welcomeStartLabel: 'Start',
      welcomeReplyTime: 'Replies in minutes', welcomeLayout: 'boxed', welcomeAlign: 'center', welcomeFill: 'solid', welcomeColors: 'custom',
      welcomeTop: '#0095FF', welcomeBottom: '#7ed0ff', welcomeTopDark: '#003a66', welcomeBottomDark: '#0f5e99',
      welcomeIcon: 'sparkles', welcomeHeadingSize: 'lg', welcomeStartIcon: 'arrow-up', consent: 'By chatting you agree.',
      placeholder: 'Ask away', attachments: 'false', emoji: 'false', sendIcon: 'arrow-up', poweredBy: 'Acme',
      poweredByLink: 'https://acme.example/about', welcomeClamp: '', windowFlat: '', maxLength: '500',
      welcomeLogo: 'https://acme.example/logo.svg', welcomeTeam: ' Sarah Chen | Omar Haddad |', welcomeTeamPhotos: 'https://acme.example/sarah.jpg',
      quickReplies: 'Pricing | Talk to sales', typingIndicator: '', deliveryTicks: 'true', sound: 'false', voiceCall: '', videoCall: 'true', prechat: '', postchat: 'true',
    };
    expect(chat(full)).toEqual({
      ...CHAT_DEFAULTS, // the icon settings: all empty here
      brand: 'Acme', agentName: 'Sarah', presence: 'online', expandable: false, transcript: false, endChat: true,
      endChatMessage: 'End it?', endChatConfirmLabel: 'Yes', endChatCancelLabel: 'No', welcome: false,
      welcomeHeading: 'Welcome', welcomeDescription: 'We reply fast.', welcomeStartHeading: 'Talk to us', welcomeStartLabel: 'Start',
      welcomeReplyTime: 'Replies in minutes', welcomeLayout: 'boxed', welcomeAlign: 'center', welcomeFill: 'solid', welcomeColors: 'custom',
      welcomeTop: '#0095ff', welcomeBottom: '#7ed0ff', welcomeTopDark: '#003a66', welcomeBottomDark: '#0f5e99',
      welcomeIcon: 'sparkles', welcomeHeadingSize: 'lg', welcomeStartIcon: 'arrow-up', consent: 'By chatting you agree.',
      placeholder: 'Ask away', attachments: false, emoji: false, sendIcon: 'arrow-up', poweredBy: 'Acme',
      poweredByLink: 'https://acme.example/about', welcomeClamp: true, windowFlat: true, maxLength: 500,
      welcomeLogo: 'https://acme.example/logo.svg', welcomeTeam: 'Sarah Chen|Omar Haddad', welcomeTeamPhotos: 'https://acme.example/sarah.jpg',
      quickReplies: 'Pricing|Talk to sales', typingIndicator: true, deliveryTicks: true, sound: false, voiceCall: true, videoCall: true, prechat: true, postchat: true,
    });
  });

  it('reads data-sound (default on) and the on-by-default typing and ticks', () => {
    expect(chat({}).sound).toBe(true);
    expect(chat({ sound: 'false' }).sound).toBe(false);
    expect(chat({ sound: '' }).sound).toBe(true);
    expect(chat({}).typingIndicator).toBe(true);
    expect(chat({ deliveryTicks: 'false' }).deliveryTicks).toBe(false);
  });

  it('reads lists separated by |: no quick replies when empty, the built-in ones when absent', () => {
    expect(chat({}).quickReplies).toBe('Track my order|Talk to a person');
    expect(chat({ quickReplies: '' }).quickReplies).toBe('');
    expect(chat({ quickReplies: ' | ' }).quickReplies).toBe('');
    expect(listItems(chat({ quickReplies: 'Yes, please|No' }).quickReplies)).toEqual(['Yes, please', 'No']);
    expect(listItems('')).toEqual([]);
  });

  it('reads the welcome background: the gradient by default, solid, and the old bands as the gradient', () => {
    expect(chat({}).welcomeFill).toBe('gradient');
    expect(chat({ welcomeFill: 'solid' }).welcomeFill).toBe('solid');
    // A snippet pasted before bands went keeps working.
    expect(chat({ welcomeFill: 'bands' }).welcomeFill).toBe('gradient');
  });

  it("reads the welcome card's colours: the design system's by default, or custom #rrggbb (lower-cased)", () => {
    expect(chat({})).toMatchObject({ welcomeColors: 'system', welcomeTop: '', welcomeBottom: '', welcomeTopDark: '', welcomeBottomDark: '' });
    const custom = chat({ welcomeColors: 'custom', welcomeTop: '#0095FF', welcomeBottom: ' #7ed0ff ', welcomeTopDark: '#003a66', welcomeBottomDark: '#0f5e99' });
    expect(custom).toMatchObject({ welcomeColors: 'custom', welcomeTop: '#0095ff', welcomeBottom: '#7ed0ff', welcomeTopDark: '#003a66', welcomeBottomDark: '#0f5e99' });
  });

  it('gives the welcome card its custom colours per mode, with empty ones falling back', () => {
    const settings = (extra: Partial<EmbedChat>) => ({ ...CHAT_DEFAULTS, welcomeColors: 'custom' as const, ...extra });
    // The system's: no override, also custom without a top colour.
    expect(welcomeColors(CHAT_DEFAULTS, 'light')).toBeUndefined();
    expect(welcomeColors(settings({ welcomeBottom: '#7ed0ff' }), 'light')).toBeUndefined();
    expect(welcomeColorTokens({ ...CHAT_DEFAULTS, welcomeTop: '#0095ff' }, 'dark')).toEqual({});
    // A top only: one colour, in both modes.
    expect(welcomeColors(settings({ welcomeTop: '#0095ff' }), 'light')).toEqual({ top: '#0095ff', bottom: '#0095ff' });
    expect(welcomeColors(settings({ welcomeTop: '#0095ff' }), 'dark')).toEqual({ top: '#0095ff', bottom: '#0095ff' });
    // Light colours only: dark uses them (and a dark bottom alone, when set).
    const light = settings({ welcomeTop: '#0095ff', welcomeBottom: '#7ed0ff' });
    expect(welcomeColors(light, 'dark')).toEqual({ top: '#0095ff', bottom: '#7ed0ff' });
    expect(welcomeColors({ ...light, welcomeBottomDark: '#123456' }, 'dark')).toEqual({ top: '#0095ff', bottom: '#123456' });
    // A dark top: its own bottom, or the dark top.
    expect(welcomeColors({ ...light, welcomeTopDark: '#003a66' }, 'dark')).toEqual({ top: '#003a66', bottom: '#003a66' });
    const both = { ...light, welcomeTopDark: '#003a66', welcomeBottomDark: '#0f5e99' };
    expect(welcomeColors(both, 'light')).toEqual({ top: '#0095ff', bottom: '#7ed0ff' });
    expect(welcomeColorTokens(both, 'dark')).toEqual({
      'color.brand.background': '#003a66',
      'color.brand.background-hover': '#003a66',
      'color.brand.background-pressed': '#003a66',
      'color.brand.background-gradient-end': '#0f5e99',
    });
  });

  it('writes the welcome background and colours back as attributes that read the same', () => {
    const widget = readWidget({ welcomeFill: 'solid', welcomeColors: 'custom', welcomeTop: '#0095ff', welcomeTopDark: '#003a66' });
    expect(embedAttributes(widget)).toEqual([
      ['data-welcome-fill', 'solid'],
      ['data-welcome-colors', 'custom'],
      ['data-welcome-top', '#0095ff'],
      ['data-welcome-top-dark', '#003a66'],
    ]);
    expect(readWidget(Object.fromEntries(embedAttributes(widget).map(([k, v]) => [k.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), v]))).chat).toEqual(widget.chat);
  });

  it.each([
    [{ presence: 'idle' }, /data-presence/],
    [{ welcomeLayout: 'glassy' }, /data-welcome-layout/],
    [{ welcomeAlign: 'end' }, /data-welcome-align/],
    [{ welcomeFill: 'glass' }, /data-welcome-fill/],
    [{ welcomeColors: 'brand' }, /data-welcome-colors/],
    [{ welcomeColors: 'custom', welcomeTop: 'blue' }, /data-welcome-top "blue" \(#rrggbb\)/],
    [{ welcomeColors: 'custom', welcomeBottom: '#fff' }, /data-welcome-bottom/],
    [{ welcomeColors: 'custom', welcomeTopDark: '#0095ff80' }, /data-welcome-top-dark/],
    [{ welcomeColors: 'custom', welcomeBottomDark: 'red;}' }, /data-welcome-bottom-dark/],
    [{ welcomeHeadingSize: 'xl' }, /data-welcome-heading-size/],
    [{ sendIcon: 'arrow' }, /data-send-icon/],
    [{ welcome: 'no' }, /data-welcome/],
    [{ attachments: '0' }, /data-attachments/],
    [{ welcomeIcon: '<svg>' }, /data-welcome-icon/],
    [{ welcomeStartIcon: 'Send Icon' }, /data-welcome-start-icon/],
    [{ brand: 'x'.repeat(CHAT_NAME_MAX_LENGTH + 1) }, /data-brand/],
    [{ agentName: 'x'.repeat(CHAT_NAME_MAX_LENGTH + 1) }, /data-agent-name/],
    [{ endChatConfirmLabel: 'x'.repeat(CHAT_LABEL_MAX_LENGTH + 1) }, /data-end-chat-confirm-label/],
    [{ consent: 'x'.repeat(CHAT_TEXT_MAX_LENGTH + 1) }, /data-consent/],
    [{ poweredByLink: 'javascript:alert(1)' }, /data-powered-by-link/],
    [{ poweredByLink: 'http://acme.example/' }, /https only/],
    [{ poweredByLink: '/about' }, /absolute URL/],
    [{ maxLength: '-1' }, /data-max-length/],
    [{ maxLength: '12.5' }, /whole number/],
    [{ maxLength: String(CHAT_MAX_MESSAGE_LENGTH + 1) }, /data-max-length/],
    [{ welcomeClamp: 'yes' }, /data-welcome-clamp/],
    [{ windowFlat: 'yes' }, /data-window-flat/],
    [{ welcomeLogo: 'data:image/png;base64,AAAA' }, /data-welcome-logo/],
    [{ welcomeTeam: 'a|b|c|d|e|f' }, /more than 5 items/],
    [{ welcomeTeam: 'x'.repeat(CHAT_NAME_MAX_LENGTH + 1) }, /data-welcome-team/],
    [{ welcomeTeamPhotos: 'https://a.example/1.jpg|javascript:alert(1)' }, /data-welcome-team-photos/],
    [{ quickReplies: 'a|b|c|d|e' }, /more than 4 items/],
    [{ quickReplies: 'x'.repeat(CHAT_LABEL_MAX_LENGTH + 1) }, /data-quick-replies/],
    [{ typingIndicator: 'on' }, /data-typing-indicator/],
    [{ sound: 'off' }, /data-sound/],
    [{ prechat: '1' }, /data-prechat/],
  ])('rejects %o', (dataset, error) => {
    expect(() => chat(dataset as DOMStringMap)).toThrow(error);
  });

  it('allows an http powered-by link on localhost', () => {
    expect(chat({ poweredByLink: 'http://localhost:5174/about' }).poweredByLink).toBe('http://localhost:5174/about');
  });

  it('puts only the changed settings in the panel URL, and the panel reads them back', () => {
    const base = new URL('https://cdn.example/');
    const settings = chat({ brand: 'Acme', welcome: 'false', presence: 'busy', poweredByLink: 'https://acme.example/' });
    const url = panelUrl(base, { system: 'acme', version: '1.2.3', mode: 'light', origin: 'https://shop.example', chat: settings });
    expect(Object.fromEntries(url.searchParams)).toEqual({
      system: 'acme', version: '1.2.3', mode: 'light', origin: 'https://shop.example',
      brand: 'Acme', welcome: 'false', presence: 'busy', poweredByLink: 'https://acme.example/',
    });
    expect(readPanelParams({ search: url.search, ancestorOrigins: list('https://shop.example') }).chat).toEqual(settings);
  });

  it('validates a hand-made panel URL like the attributes', () => {
    const search = '?system=acme&version=1.2.3&mode=light&origin=https%3A%2F%2Fshop.example';
    expect(() => readPanelParams({ search: `${search}&poweredByLink=javascript%3Aalert(1)` })).toThrow(/data-powered-by-link/);
    expect(() => readPanelParams({ search: `${search}&welcomeLayout=glassy` })).toThrow(/data-welcome-layout/);
    expect(() => readPanelParams({ search: `${search}&brand=${'x'.repeat(CHAT_NAME_MAX_LENGTH + 1)}` })).toThrow(/data-brand/);
  });
});

describe('widget attributes (the Studio snippet)', () => {
  /** The attributes as the loader's dataset sees them. */
  const datasetOf = (attributes: [string, string][]) =>
    Object.fromEntries(attributes.map(([name, value]) => [name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()), value]));

  const full: EmbedWidget = {
    hint: { text: 'Need help?', trigger: 'always', placement: 'top', arrow: false, tone: 'brand', shape: 'pill', size: 'md', outline: true, elevation: 'high' },
    layout: { trigger: 'chatcard', corner: 'start' },
    launcher: {
      size: 'lg',
      shape: 'rounded',
      ring: 'always',
      hideOnOpen: true,
      hoverDots: true,
      flat: true,
      attention: 'pulse',
      icon: 'help-circle',
      openIcon: 'chevron-down',
      image: 'https://acme.example/logo.svg',
      iconFill: true,
    },
    chatbar: { ...CHATBAR_DEFAULTS, text: 'Talk to us', cardText: 'Fast replies', tone: 'brand', hoverZoom: true, image: 'https://acme.example/mark.png' },
    badge: { placement: 'bottom-start', tone: 'brand', pulse: true },
    greeting: {
      heading: 'Welcome',
      text: 'Questions about your order?',
      delay: 5,
      icon: 'chat',
      mediaSize: 'lg',
      mediaAlign: 'center',
      mediaMotion: 'wiggle',
      textAlign: 'center',
      dismissPlacement: 'outside',
      input: true,
      inputLayout: 'separated',
      inputPlacement: 'below',
      inputDelay: 1.5,
      placeholder: 'Ask us',
      image: 'https://acme.example/wave.gif',
    },
    chat: {
      ...CHAT_DEFAULTS,
      brand: 'Acme',
      presence: 'online',
      welcome: false,
      welcomeLayout: 'boxed',
      attachments: false,
      poweredByLink: 'https://acme.example/',
      welcomeClamp: true,
      windowFlat: true,
      maxLength: 300,
      welcomeLogo: 'https://acme.example/logo.svg',
      welcomeTeam: 'Sarah Chen|Omar Haddad',
      welcomeTeamPhotos: 'https://acme.example/sarah.jpg',
      quickReplies: 'Pricing|Billing, invoices|Talk to sales',
      typingIndicator: false,
      deliveryTicks: false,
      sound: false,
      voiceCall: true,
      videoCall: true,
      prechat: true,
      postchat: true,
    },
  };

  it('is empty for the defaults', () => {
    expect(embedAttributes({ chat: CHAT_DEFAULTS })).toEqual([]);
    expect(embedAttributes(readWidget({}))).toEqual([]);
    expect(embedAttributes({ layout: LAYOUT_DEFAULTS, launcher: LAUNCHER_DEFAULTS, chatbar: CHATBAR_DEFAULTS, chat: CHAT_DEFAULTS })).toEqual([]);
  });

  it('round-trips through the loader readers', () => {
    expect(readWidget(datasetOf(embedAttributes(full)))).toEqual(full);
  });

  it('writes only what differs from the defaults, as data-* names', () => {
    expect(embedAttributes({ chat: { ...CHAT_DEFAULTS, agentName: 'Sarah' } })).toEqual([['data-agent-name', 'Sarah']]);
    expect(embedAttributes({ hint: { text: 'Hi', ...HINT_DEFAULTS }, chat: CHAT_DEFAULTS })).toEqual([['data-hint', 'Hi']]);
    expect(embedAttributes({ greeting: { heading: '', text: 'Hello', ...GREET_DEFAULTS }, chat: CHAT_DEFAULTS })).toEqual([['data-greet', 'Hello']]);
    expect(embedAttributes({ launcher: { ...LAUNCHER_DEFAULTS, hideOnOpen: true }, chat: CHAT_DEFAULTS })).toEqual([['data-launcher-hide-on-open', 'true']]);
    const names = embedAttributes(full).map(([name]) => name);
    expect(names).toContain('data-hint-elevation');
    expect(names).toContain('data-greet-input-delay');
    expect(names).toContain('data-launcher-hover-dots');
    expect(names).toEqual(expect.arrayContaining(['data-trigger', 'data-corner', 'data-chatbar-card-text', 'data-chatbar-hover-zoom', 'data-max-length', 'data-welcome-clamp']));
    expect(names).toEqual(
      expect.arrayContaining([
        'data-launcher-image', 'data-launcher-icon-fill', 'data-chatbar-image', 'data-badge-placement', 'data-badge-tone', 'data-badge-pulse',
        'data-greet-image', 'data-welcome-logo', 'data-welcome-team', 'data-welcome-team-photos', 'data-quick-replies',
        'data-typing-indicator', 'data-delivery-ticks', 'data-sound', 'data-voice-call', 'data-video-call', 'data-prechat', 'data-postchat',
      ]),
    );
    expect(embedAttributes({ layout: { ...LAYOUT_DEFAULTS, trigger: 'chatbar' }, chat: CHAT_DEFAULTS })).toEqual([['data-trigger', 'chatbar']]);
    expect(names).toContain('data-welcome-layout');
    expect(names).not.toContain('data-agent-name');
    expect(new Set(names).size).toBe(names.length);
  });

  it('keeps values raw (the snippet escapes them)', () => {
    const brand = '"><script>alert(1)</script> & co';
    expect(embedAttributes({ chat: { ...CHAT_DEFAULTS, brand } })).toEqual([['data-brand', brand]]);
  });

  it('the exported defaults are what the readers give', () => {
    expect(readWidget({ hint: 'Hi' }).hint).toEqual({ text: 'Hi', ...HINT_DEFAULTS });
    expect(readWidget({ greet: 'Hello' }).greeting).toEqual({ heading: '', text: 'Hello', ...GREET_DEFAULTS });
    expect(readWidget({}).chat).toEqual(CHAT_DEFAULTS);
    expect(readWidget({}).launcher).toEqual(LAUNCHER_DEFAULTS);
    expect(readWidget({}).layout).toEqual(LAYOUT_DEFAULTS);
    expect(readWidget({}).chatbar).toEqual(CHATBAR_DEFAULTS);
    expect(readWidget({}).badge).toEqual(BADGE_DEFAULTS);
  });

  it('exports the choices the readers accept, the first being the default', () => {
    const cases: [string, readonly string[], (value: string) => unknown][] = [
      ...Object.entries(HINT_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ hint: 'x', [`hint${k[0]!.toUpperCase()}${k.slice(1)}`]: v }).hint![k as keyof typeof HINT_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
      ...Object.entries(GREET_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ greet: 'x', [`greet${k[0]!.toUpperCase()}${k.slice(1)}`]: v }).greeting![k as keyof typeof GREET_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
      ...Object.entries(LAUNCHER_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ [`launcher${k[0]!.toUpperCase()}${k.slice(1)}`]: v }).launcher[k as keyof typeof LAUNCHER_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
      ...Object.entries(LAYOUT_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ [k]: v }).layout[k as keyof typeof LAYOUT_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
      ...Object.entries(BADGE_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ [`badge${k[0]!.toUpperCase()}${k.slice(1)}`]: v }).badge[k as keyof typeof BADGE_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
      ...Object.entries(CHATBAR_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ [`chatbar${k[0]!.toUpperCase()}${k.slice(1)}`]: v }).chatbar[k as keyof typeof CHATBAR_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
      ...Object.entries(CHAT_CHOICES).map(([k, values]) => [k, values, (v: string) => readWidget({ [k]: v }).chat[k as keyof typeof CHAT_CHOICES]] as [string, readonly string[], (value: string) => unknown]),
    ];
    for (const [key, values, read] of cases) {
      for (const value of values) expect(read(value), key).toBe(value);
      expect(read(''), key).toBe(values[0]);
      expect(() => read('nope'), key).toThrow(/invalid data-/);
    }
  });
});

describe('panel params', () => {
  const search = '?system=acme&version=1.2.3&mode=light&origin=https%3A%2F%2Fshop.example';

  it('reads and validates the URL, checking the claimed origin against the real parent', () => {
    expect(readPanelParams({ search, ancestorOrigins: list('https://shop.example') })).toEqual({
      system: 'acme',
      version: '1.2.3',
      mode: 'light',
      dir: undefined,
      origin: 'https://shop.example',
      chat: CHAT_DEFAULTS,
    });
    expect(() => readPanelParams({ search, ancestorOrigins: list('https://evil.example') })).toThrow(/parent origin/);
  });

  it('falls back to the referrer when the browser has no ancestorOrigins (Firefox)', () => {
    expect(readPanelParams({ search, referrer: 'https://shop.example/checkout?x=1' }).origin).toBe('https://shop.example');
    expect(readPanelParams({ search, referrer: 'https://shop.example/' }).origin).toBe('https://shop.example');
    expect(() => readPanelParams({ search, referrer: 'https://evil.example/' })).toThrow(/parent origin/);
    expect(() => readPanelParams({ search, ancestorOrigins: list(), referrer: 'https://evil.example/' })).toThrow(/parent origin/);
    // No referrer at all (no-referrer policy): can't be checked here; frame-ancestors still applies.
    expect(readPanelParams({ search, referrer: '' }).origin).toBe('https://shop.example');
  });

  it('requires https origins, except on localhost', () => {
    const local = '?system=acme&version=1.2.3&mode=light&origin=http%3A%2F%2Flocalhost%3A5174';
    expect(readPanelParams({ search: local }).origin).toBe('http://localhost:5174');
    expect(() => readPanelParams({ search: search.replace('https', 'http') })).toThrow(/https/);
  });

  it.each([
    ['a bad system', search.replace('acme', 'ACME')],
    ['a bad version', search.replace('1.2.3', 'latest')],
    ['mode=system (the loader resolves it)', search.replace('light', 'system')],
    ['an origin with a path', search.replace('shop.example', 'shop.example%2Fpath')],
    ['a non-http origin', search.replace('https%3A%2F%2Fshop.example', 'javascript%3Aalert(1)')],
    ['a missing origin', '?system=acme&version=1.2.3&mode=light'],
  ])('rejects %s', (_case, query) => {
    expect(() => readPanelParams({ search: query })).toThrow();
  });
});

describe('tokens.json shape', () => {
  it('accepts string maps for both modes', () => {
    const map = { 'color.brand.background': '#0f6cbd' };
    expect(() => assertTokensShape({ light: map, dark: map }, 'tokens.json')).not.toThrow();
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a missing mode', { light: { a: 'b' } }],
    ['an empty mode', { light: { a: 'b' }, dark: {} }],
    ['a non-string value', { light: { a: 'b' }, dark: { a: 1 } }],
    ['an HTML error page', '<html>404</html>'],
  ])('rejects %s with a clear error', (_case, data) => {
    expect(() => assertTokensShape(data, '/ds/acme/1.0.0/tokens.json')).toThrow(/\/ds\/acme\/1\.0\.0\/tokens\.json is not a tokens\.json/);
  });
});

describe('rules the embed and the Studio preview share', () => {
  it('the launcher label names the brand unless it is the default', () => {
    expect(launcherLabel('Chat')).toBe('Chat');
    expect(launcherLabel('Acme')).toBe('Chat with Acme');
  });

  it('the welcome heading: the tenant’s, else the visitor’s first name, else a plain greeting', () => {
    expect(welcomeHeading('Welcome to Acme', 'Ada Lovelace')).toBe('Welcome to Acme');
    expect(welcomeHeading('', ' Ada  Lovelace ')).toBe('Hi Ada 👋');
    expect(welcomeHeading('', undefined)).toBe('Hi there 👋');
    expect(welcomeHeading('', '  ')).toBe('Hi there 👋');
  });

  it('Escape dismisses, except while an input method is composing', () => {
    expect(isDismissKey({ key: 'Escape', isComposing: false })).toBe(true);
    expect(isDismissKey({ key: 'Escape', isComposing: true })).toBe(false);
    expect(isDismissKey({ key: 'Enter', isComposing: false })).toBe(false);
  });
});

describe('custom welcome colours not in use', () => {
  it('are ignored when invalid while the design system’s colours are used; refused when they are used', () => {
    const bad = { welcomeTop: 'blue', welcomeBottom: '#12345', welcomeTopDark: '#000000', welcomeBottomDark: '' };
    const chat = readWidget({ ...bad, welcomeColors: 'system' }).chat;
    expect(chat).toMatchObject({ welcomeColors: 'system', welcomeTop: '', welcomeBottom: '', welcomeTopDark: '#000000', welcomeBottomDark: '' });
    expect(readWidget(bad).chat.welcomeTop).toBe('');
    expect(() => readWidget({ ...bad, welcomeColors: 'custom' })).toThrow(/data-welcome-top/);
  });
});

describe('core mode attributes (data-widget-key, data-api)', () => {
  const core = { system: 'acme', widgetKey: 'acme-shop.abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM_-0', api: 'http://api.platform.localhost' };

  it('is off without either attribute', () => {
    expect(readEmbedConfig({ system: 'acme' }).core).toBeUndefined();
    expect('core' in readEmbedConfig({ system: 'acme' })).toBe(false);
  });

  it('reads the key and the API origin', () => {
    expect(readEmbedConfig(core).core).toEqual({ widgetKey: core.widgetKey, api: core.api });
    expect(readEmbedConfig({ ...core, api: ' https://api.example ' }).core?.api).toBe('https://api.example');
  });

  it.each([
    ['a key without an API origin', { widgetKey: 'k.abc' }, /data-api/],
    ['an API origin without a key', { api: 'https://api.example' }, /data-widget-key/],
    ['a key with a space', { widgetKey: 'k abc', api: 'https://api.example' }, /data-widget-key/],
    ['a key that is too long', { widgetKey: 'k'.repeat(101), api: 'https://api.example' }, /data-widget-key/],
    ['a plain http API', { widgetKey: 'k.abc', api: 'http://api.example' }, /data-api/],
    ['an API with a path', { widgetKey: 'k.abc', api: 'https://api.example/v1' }, /data-api/],
    ['a wildcard API', { widgetKey: 'k.abc', api: 'https://*.example' }, /data-api/],
    ['a WebSocket as the API', { widgetKey: 'k.abc', api: 'wss://api.example' }, /data-api/],
  ])('refuses %s', (_case, attributes, message) => {
    expect(() => readEmbedConfig({ system: 'acme', ...attributes })).toThrow(message);
  });

  it('the lenient read drops both and says why, leaving the rest of the config alone', () => {
    const { config, dropped } = readEmbedConfigLeniently({ system: 'acme', brand: 'Acme', widgetKey: 'k.abc', api: 'http://api.example' });
    expect(config.core).toBeUndefined();
    expect(config.chat.brand).toBe('Acme');
    expect(dropped).toHaveLength(1);
    expect(dropped[0]).toMatchObject({ attribute: 'data-widget-key' });
    expect(readEmbedConfigLeniently({ system: 'acme', api: 'https://api.example' }).dropped[0]).toMatchObject({ attribute: 'data-api' });
    expect(readEmbedConfigLeniently(core)).toMatchObject({ config: { core: { api: core.api } }, dropped: [] });
  });

  it('puts core=1 in the panel URL, and reads it back, only when set', () => {
    const base = new URL('https://cdn.example/');
    const params = { system: 'acme', version: '1.2.3', mode: 'light' as const, origin: 'https://shop.example', chat: CHAT_DEFAULTS };
    expect(panelUrl(base, params).searchParams.has('core')).toBe(false);
    expect(panelUrl(base, { ...params, core: false }).searchParams.has('core')).toBe(false);
    const url = panelUrl(base, { ...params, core: true });
    expect(url.searchParams.get('core')).toBe('1');
    const context = { search: url.search, ancestorOrigins: list('https://shop.example') };
    expect(readPanelParams(context).core).toBe(true);
    expect('core' in readPanelParams({ ...context, search: panelUrl(base, params).search })).toBe(false);
    expect(readPanelParams({ ...context, search: `${panelUrl(base, params).search}&core=yes` }).core).toBeUndefined();
  });
});
