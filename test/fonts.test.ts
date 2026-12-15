import { afterEach, describe, expect, it, vi } from 'vitest';
import { fontFaceCss, loadSystemFonts } from '../src/fonts';

const BASE = new URL('https://cdn.example/');
const SHA = 'a'.repeat(64);
const font = { family: 'ds-acme-sans', src: `/fonts/acme/${SHA}.woff2`, weight: '400', display: 'swap' };

/** Every CSS text the document has: adopted sheets and `<style>` elements (jsdom has no constructable sheets). */
const documentCss = (doc: Document) =>
  [...(doc.adoptedStyleSheets ?? []).flatMap((sheet) => [...sheet.cssRules].map((rule) => rule.cssText)), ...[...doc.querySelectorAll('style')].map((s) => s.textContent)].join('\n');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fontFaceCss', () => {
  it("emits one @font-face per valid font, from our CDN", () => {
    expect(fontFaceCss({ fonts: [font] }, 'acme', BASE)).toBe(
      `@font-face{font-family:"ds-acme-sans";src:url("https://cdn.example/fonts/acme/${SHA}.woff2") format("woff2");font-weight:400;font-display:swap}`,
    );
  });

  it("skips fonts that aren't the system's own, or would inject CSS", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const css = fontFaceCss(
      {
        fonts: [
          { ...font, family: 'ds-globex-sans' }, // another system's family
          { ...font, src: `/fonts/globex/${SHA}.woff2` }, // another system's file
          { ...font, src: 'https://evil.example/x.woff2' },
          { ...font, family: 'ds-acme-sans"}body{color:red' },
          { ...font, display: 'swap;}*{' },
          font,
        ],
      },
      'acme',
      BASE,
    );
    expect(css.match(/@font-face/g)).toHaveLength(1);
    expect(css).not.toMatch(/evil|globex|color/);
    expect(error).toHaveBeenCalledTimes(5);
  });

  it('is empty for a manifest without fonts', () => {
    expect(fontFaceCss({ id: 'acme' }, 'acme', BASE)).toBe('');
    expect(fontFaceCss(null, 'acme', BASE)).toBe('');
  });
});

describe('loadSystemFonts', () => {
  it('adds the rules to the document once per system, from the version manifest', async () => {
    const fetch = vi.fn(async () => Response.json({ fonts: [font] }));
    vi.stubGlobal('fetch', fetch);
    const doc = document.implementation.createHTMLDocument('host');
    await loadSystemFonts(doc, BASE, 'acme', '1.2.3');
    await loadSystemFonts(doc, BASE, 'acme', '1.2.3');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toBe('https://cdn.example/ds/acme/1.2.3/manifest.json');
    expect(documentCss(doc).match(/ds-acme-sans/g)).toHaveLength(1);
  });

  it('never throws: a missing or broken manifest leaves the document alone', async () => {
    const doc = document.implementation.createHTMLDocument('host');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not found', { status: 404 })));
    await loadSystemFonts(doc, BASE, 'acme', '1.0.0');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 200 })));
    await loadSystemFonts(doc, BASE, 'globex', '1.0.0');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
    await loadSystemFonts(doc, BASE, 'initech', '1.0.0');
    expect(documentCss(doc)).toBe('');
  });
});
