/**
 * Web fonts of the embedded design system (proposal 001 §3.4).
 *
 * `@font-face` rules don't apply inside shadow roots, so they go into the
 * document: the host page's for the launcher (its shadow tree then uses the
 * family by name), the panel's own for the panel. The rules come from the
 * version's `manifest.json` (`fonts`, optional) through `fontFaceRule`, which
 * validates every font against its system (family `ds-<system>-<name>`, file
 * `/fonts/<system>/<sha256>.woff2` on our CDN), so a manifest can't inject CSS
 * or load another system's files. Each system's rules are added once per
 * document, as a constructable stylesheet (`<style>` where those are missing).
 * Fonts are optional: any failure leaves the system font stack in place.
 */
import { adoptStyles } from '@brewflocktechnologies-ui/design-tokens/runtime/embed';
import { fontFaceRule } from '@brewflocktechnologies-ui/design-tokens';
import { isRecord, tokensUrl } from './config';

const ADDED = Symbol.for('ds-chat.v1.fonts');
type FontRegistry = Document & { [ADDED]?: Set<string> };

/** The `@font-face` rules for a manifest's fonts; invalid fonts are skipped. */
export function fontFaceCss(manifest: unknown, system: string, base: URL): string {
  const fonts = isRecord(manifest) && Array.isArray(manifest.fonts) ? manifest.fonts : [];
  const rules: string[] = [];
  for (const font of fonts) {
    try {
      rules.push(fontFaceRule(system, font, base.href));
    } catch {
      console.error(`[ds-chat] skipped an invalid web font in the ${system} manifest.`);
    }
  }
  return rules.join('\n');
}

/** Loads the design system's web fonts into `doc`, once per system. Never throws. */
export async function loadSystemFonts(doc: Document, base: URL, system: string, version: string): Promise<void> {
  const added = ((doc as FontRegistry)[ADDED] ??= new Set());
  if (added.has(system)) return;
  added.add(system);
  try {
    const response = await fetch(tokensUrl(base, system, version, 'manifest.json'), { credentials: 'omit' });
    if (!response.ok) return;
    const css = fontFaceCss(await response.json(), system, base);
    if (css) adoptStyles(doc, `fonts:${system}`, css);
  } catch {
    // No manifest, or not JSON: the system font stack stays.
  }
}
