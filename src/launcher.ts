/**
 * Launcher chunk: defines `<ds-chat-widget-v1>` (the only global tag; its
 * internals are scoped) and mounts it for the loader.
 *
 * Fonts: `@font-face` does not apply inside shadow roots, so the design
 * system's web fonts (from its manifest, served from our CDN, namespaced
 * `ds-<system>-<name>`) are added once to the host document here
 * (`./fonts`), alongside mounting. This lives in the launcher chunk, not the
 * loader, to keep the loader small.
 */
import { loadSystemFonts } from './fonts';
import { DsChatWidget, WIDGET_TAG, type WidgetOptions } from './widget';

export type { GetToken } from './widget';
export type { WidgetOptions };

/** Mounts the widget, once per page: a second call returns the existing one. */
export function mountChatWidget(options: WidgetOptions): DsChatWidget {
  const existing = document.querySelector(WIDGET_TAG);
  if (existing) return existing;
  void loadSystemFonts(document, new URL(options.base), options.system, options.version);
  if (!customElements.get(WIDGET_TAG)) customElements.define(WIDGET_TAG, DsChatWidget);
  const widget = document.createElement(WIDGET_TAG);
  widget.options = options;
  document.body.append(widget);
  return widget;
}
