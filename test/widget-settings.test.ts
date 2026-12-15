/**
 * The chat widget settings endpoint, as the loader reads it: the URL, the attribute names, the response check, and
 * how fetched settings combine with the snippet's own attributes (`effectiveDataset`).
 */
import { describe, expect, it } from 'vitest';
import {
  configUrl,
  datasetKeyOf,
  effectiveDataset,
  embedAttributes,
  readEmbedConfigLeniently,
  readWidget,
  readWidgetSettingsResponse,
} from '../src/config';

const BASE = new URL('https://cdn.example/');

/** A snippet's dataset, as the browser exposes it. */
const snippet = (attributes: Record<string, string>) => attributes as unknown as DOMStringMap;

/** The `data-*` attributes the endpoint would send for `widget`, read back as the loader does. */
const served = (widget: Parameters<typeof embedAttributes>[0]) => Object.fromEntries(embedAttributes(widget));

describe('configUrl', () => {
  it('names the system on our origin, under api/embed/config', () => {
    expect(configUrl(BASE, 'acme').href).toBe('https://cdn.example/api/embed/config?system=acme');
  });
});

describe('datasetKeyOf', () => {
  it.each([
    ['data-hint-tone', 'hintTone'],
    ['data-greet-image', 'greetImage'],
    ['data-brand', 'brand'],
  ])('%s is %s', (attribute, key) => {
    expect(datasetKeyOf(attribute)).toBe(key);
  });

  it('is undefined for a name that is not a data attribute', () => {
    expect(datasetKeyOf('class')).toBeUndefined();
  });
});

describe('readWidgetSettingsResponse', () => {
  it('returns the attributes of a well-formed response', () => {
    expect(readWidgetSettingsResponse({ attributes: { 'data-brand': 'Acme' } })).toEqual({ 'data-brand': 'Acme' });
  });

  it('reads a null answer as "never saved": undefined, so the snippet applies', () => {
    expect(readWidgetSettingsResponse({ attributes: null })).toBeUndefined();
  });

  it.each([
    ['no attributes object', { settings: {} }],
    ['an array', { attributes: ['data-brand'] }],
    ['a non-string value', { attributes: { 'data-brand': 1 } }],
    ['a name that is not a data attribute', { attributes: { brand: 'Acme' } }],
    ['not an object at all', 'Acme'],
  ])('refuses %s', (_case, body) => {
    expect(() => readWidgetSettingsResponse(body)).toThrow(/chat settings/);
  });
});

describe('effectiveDataset', () => {
  it('without fetched settings, is the snippet itself (the attributes are the settings)', () => {
    const dataset = snippet({ system: 'acme', brand: 'Snippet', mode: 'dark' });
    expect(effectiveDataset(dataset, undefined)).toEqual({ system: 'acme', brand: 'Snippet', mode: 'dark' });
  });

  it('with fetched settings, replaces every look-and-feel attribute, keeping system, mode and dir from the snippet', () => {
    const dataset = snippet({ system: 'acme', mode: 'dark', dir: 'rtl', brand: 'Snippet', hint: 'Old hint' });
    const fetched = { 'data-brand': 'Saved', 'data-launcher-size': 'lg', 'data-system': 'other', 'data-mode': 'light' };
    expect(effectiveDataset(dataset, fetched)).toEqual({ system: 'acme', mode: 'dark', dir: 'rtl', brand: 'Saved', launcherSize: 'lg' });
  });

  it('drops a snippet setting the Studio no longer sets, so it goes back to its default', () => {
    const dataset = snippet({ system: 'acme', hint: 'Old hint' });
    const config = readEmbedConfigLeniently(effectiveDataset(dataset, {})).config;
    expect(config.hint).toBeUndefined();
  });
});

describe('settings round trip', () => {
  it('what the endpoint sends reads back to the stored settings, through the snippet-free dataset', () => {
    const stored = readWidget({ brand: 'Acme', launcherSize: 'lg', hint: 'Need help?', hintTone: 'brand', greet: 'Hi there' });
    const fetched = readWidgetSettingsResponse({ attributes: served(stored) });
    const { config, dropped } = readEmbedConfigLeniently(effectiveDataset(snippet({ system: 'acme' }), fetched) as DOMStringMap);
    expect(dropped).toEqual([]);
    expect(config.chat.brand).toBe('Acme');
    expect(config.launcher.size).toBe('lg');
    expect(config.hint?.text).toBe('Need help?');
    expect(config.hint?.tone).toBe('brand');
    expect(config.greeting?.text).toBe('Hi there');
  });
});

describe('effectiveDataset and core mode', () => {
  it('keeps data-widget-key and data-api from the snippet: the saved settings never set them', () => {
    const dataset = snippet({ system: 'acme', widgetKey: 'k.abc', api: 'https://api.example' });
    const fetched = { 'data-brand': 'Saved', 'data-widget-key': 'other.key', 'data-api': 'https://evil.example' };
    const effective = effectiveDataset(dataset, fetched);
    expect(effective).toMatchObject({ widgetKey: 'k.abc', api: 'https://api.example', brand: 'Saved' });
    expect(readEmbedConfigLeniently(effective as DOMStringMap).config.core).toEqual({ widgetKey: 'k.abc', api: 'https://api.example' });
  });
});
