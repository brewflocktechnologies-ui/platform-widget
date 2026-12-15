// @vitest-environment node
import { afterAll, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanonicalResolver, embedFileHeaders, IMMUTABLE, panelCsp, PANEL_PATH, SHORT_TTL } from '../src/server';

describe('embed static serving', () => {
  const root = mkdtempSync(join(tmpdir(), 'ds-embed-dist-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'v1', 'assets'), { recursive: true });
  writeFileSync(join(root, 'v1', 'loader.js'), '');
  writeFileSync(join(root, 'v1', 'panel.html'), '');
  writeFileSync(join(root, 'v1', 'assets', 'launcher-abc123.js'), '');
  const resolve = createCanonicalResolver([{ prefix: '/embed/', dir: root }]);

  it('serves files only in their one canonical spelling', () => {
    expect(resolve('/embed/v1/loader.js')).toMatch(/loader\.js$/);
    expect(resolve(PANEL_PATH)).toMatch(/panel\.html$/);
    for (const path of [
      '/embed/v1/%70anel.html',
      '/embed/v1/Panel.html',
      '/embed/v1/../v1/panel.html',
      '/embed/v1//panel.html',
      '/embed/v1/./panel.html',
      '/embed/v1/',
      '/embed/v1/missing.js',
      '/other/v1/loader.js',
      'embed/v1/loader.js',
    ]) {
      expect(resolve(path), path).toBeUndefined();
    }
  });

  it('caches assets immutably, the loader briefly, the panel never; all CORS-readable', () => {
    expect(embedFileHeaders('/embed/v1/assets/launcher-abc123.js', 'x.js')).toMatchObject({ 'Cache-Control': IMMUTABLE, 'Content-Type': 'text/javascript; charset=utf-8' });
    expect(embedFileHeaders('/embed/v1/loader.js', 'loader.js')['Cache-Control']).toBe(SHORT_TTL);
    expect(embedFileHeaders(PANEL_PATH, 'panel.html')).toMatchObject({ 'Cache-Control': 'private, no-store', 'Content-Type': 'text/html; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  });

  it('the panel CSP allows only our origin and the given frame ancestors', () => {
    expect(panelCsp("'none'")).toBe(
      "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    );
  });

  it('adds the given connect sources (the realtime WebSocket) after \'self\', and nothing else changes', () => {
    const csp = panelCsp("'none'", ['wss://realtime.example', 'ws://realtime.platform.localhost']);
    expect(csp).toContain("connect-src 'self' wss://realtime.example ws://realtime.platform.localhost; frame-ancestors 'none'");
    expect(csp.replace(/connect-src [^;]*/, "connect-src 'self'")).toBe(panelCsp("'none'"));
    expect(panelCsp("'none'", [])).toBe(panelCsp("'none'"));
  });

  it.each(['*', "'unsafe-inline'", 'ws://realtime.example', 'http://api.example', 'wss://realtime.example/path', 'https://a.example; script-src *', 'data:', ''])(
    'refuses the connect source %j',
    (source) => expect(() => panelCsp("'none'", [source])).toThrow(/invalid connect source/),
  );
});
