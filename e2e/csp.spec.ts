/**
 * A customer site with a strict CSP: the page allows only the CDN origin (and the API origin in `connect-src`), loads
 * the widget and opens the chat with no violation, no console error and every CDN response a 200.
 *
 * The page is `fixtures/strict-host.html`, answered by the test itself on the host's origin (nothing has to serve it);
 * that origin must be one the widget site allows, so that the session starts. Skipped when the CDN, the API or a widget
 * key is missing. No message is sent.
 *
 *   CDN_ORIGIN     default http://widget.platform.localhost
 *   API_ORIGIN     default http://api.platform.localhost
 *   HOST_ORIGIN    default http://chat-sim.platform.localhost
 *   WIDGET_KEY     default: the one in platform-infra/tests/chat-setup.local.json (PLATFORM_INFRA_TESTS)
 *   WIDGET_SYSTEM  default "default"
 */
import { expect, test } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { reachable } from './localhost';

const CDN = process.env.CDN_ORIGIN ?? 'http://widget.platform.localhost';
const API = process.env.API_ORIGIN ?? 'http://api.platform.localhost';
const HOST = process.env.HOST_ORIGIN ?? 'http://chat-sim.platform.localhost';
const SYSTEM = process.env.WIDGET_SYSTEM ?? 'default';
const INFRA_TESTS = process.env.PLATFORM_INFRA_TESTS ?? resolve(import.meta.dirname, '../../../../INFRA/platform-infra/tests');
const SETUP = resolve(INFRA_TESTS, 'chat-setup.local.json');
const KEY: string | undefined = process.env.WIDGET_KEY ?? (existsSync(SETUP) ? JSON.parse(readFileSync(SETUP, 'utf8')).widgetKey : undefined);

/** The allow-list policy of a strict customer site (MVPDS `docs/integration/embed-csp.md`), plus the API. */
const CSP = [
  "default-src 'self'",
  `script-src ${CDN}`,
  `connect-src ${CDN} ${API}`,
  `frame-src ${CDN}`,
  `font-src ${CDN}`,
  "style-src 'self'",
  "img-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
].join('; ');

test.beforeAll(async () => {
  test.skip(!KEY, 'no widget key: set WIDGET_KEY or run platform-infra/tests/chat-setup.mjs');
  test.skip(!(await reachable(`${CDN}/embed/v1/loader.js`)), `the widget is not served at ${CDN}`);
  // core answers an unknown key in JSON; the gateway's own 404 (core not running) is plain text
  const fromCore = (response: Response) => /json/.test(response.headers.get('content-type') ?? '');
  test.skip(!(await reachable(`${API}/api/v1/chat/widget/config?key=unknown`, fromCore)), `the API is not running at ${API}`);
});

test('a host page with a strict CSP loads the widget and opens the chat without a violation', async ({ page, context, browserName }) => {
  // The page is answered by the test, so Chromium counts it as public and would ask before it reaches a local stack
  if (browserName === 'chromium') await context.grantPermissions(['local-network-access'], { origin: HOST });
  const violations: string[] = [];
  const errors: string[] = [];
  const failed: string[] = [];
  // In every frame, the panel's too
  await page.exposeFunction('cspViolation', (violation: string) => violations.push(violation));
  await page.addInitScript(() =>
    addEventListener('securitypolicyviolation', (e) =>
      (window as unknown as { cspViolation: (v: string) => void }).cspViolation(`${location.href}: ${e.violatedDirective} ${e.blockedURI}`),
    ),
  );
  page.on('console', (message) => message.type() === 'error' && errors.push(`${message.text()} ${message.location().url}`));
  page.on('pageerror', (error) => errors.push(error.message));
  const fromCdn: string[] = [];
  page.on('response', (response) => {
    if (new URL(response.url()).origin !== CDN) return;
    fromCdn.push(response.url());
    if (response.status() !== 200) failed.push(`${response.status()} ${response.url()}`);
  });
  page.on('requestfailed', (request) => failed.push(`${request.failure()?.errorText} ${request.url()}`));

  const html = readFileSync(resolve(import.meta.dirname, 'fixtures/strict-host.html'), 'utf8')
    .replace('__CDN__', CDN)
    .replace('__API__', API)
    .replace('__SYSTEM__', SYSTEM)
    .replace('__KEY__', KEY!);
  // Only this page and the favicon are the host's own; neither needs a server
  await page.route(`${HOST}/**`, (route) =>
    route.request().url() === `${HOST}/strict-host.html`
      ? route.fulfill({ contentType: 'text/html', headers: { 'Content-Security-Policy': CSP }, body: html })
      : route.fulfill({ status: 204 }),
  );
  await page.goto(`${HOST}/strict-host.html`);

  const launcher = page.locator('ds-chat-launcher');
  await expect(launcher).toBeVisible({ timeout: 10_000 });
  await launcher.click();
  const panel = page.frameLocator('iframe');
  await panel.getByRole('button', { name: /Send us a message/ }).click();
  // Enabled once the session is ready: the API calls passed the page's policy
  await expect(panel.getByRole('textbox')).toBeEnabled({ timeout: 10_000 });
  await page.waitForLoadState('networkidle');

  expect(violations).toEqual([]);
  expect(errors).toEqual([]);
  expect(failed).toEqual([]);
  expect(fromCdn).toContain(`${CDN}/embed/v1/loader.js`);
  expect(fromCdn.some((url) => url.startsWith(`${CDN}/embed/v1/panel.html`))).toBe(true);
});
