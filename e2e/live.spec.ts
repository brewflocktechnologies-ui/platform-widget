/**
 * The widget against the real local stack: platform-core, Centrifugo, the widget host and the test host page.
 * A real browser loads the widget on `http://chat-sim.platform.localhost/embed.html`; a stand-in agent (agent01 of the
 * chat fixture, through the staff API) accepts and answers. Skipped when the stack is not running.
 *
 *   in platform-infra:   bash scripts/up-local.sh --all ; docker compose --profile chat-sim up -d
 *                        node tests/chat-setup.mjs            (writes tests/chat-setup.local.json)
 *   in platform-tenanthemes:  pnpm build      here: pnpm build
 *   then:                     pnpm test:live  (CDN_ORIGIN: the widget's origin, default http://widget.platform.localhost;
 *                             the host page must load the widget from it)
 */
import { expect, test, type FrameLocator } from '@playwright/test';
import dns from 'node:dns';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Node on Windows does not resolve *.localhost names; the gateway listens on 127.0.0.1 (the browser resolves them itself)
const lookup = dns.lookup;
// @ts-expect-error the overloads of dns.lookup are wider than this wrapper needs
dns.lookup = (host: string, options: unknown, callback: unknown) => lookup(host.endsWith('.localhost') ? '127.0.0.1' : host, options as never, callback as never);

const INFRA_TESTS = process.env.PLATFORM_INFRA_TESTS ?? resolve(import.meta.dirname, '../../../../INFRA/platform-infra/tests');
const HOST = 'http://chat-sim.platform.localhost';
const WIDGET = process.env.CDN_ORIGIN ?? 'http://widget.platform.localhost';
const CENTRIFUGO_METRICS = 'http://127.0.0.1:8000/metrics';

type Json = Record<string, any>;
let call: (method: string, path: string, options?: Json) => Promise<{ status: number; data: any }>;
let bearer = '';
let adminToken: () => Promise<string>;
let fixture: { tenantId: string; workspaceId: string; widgetKey: string };
let beat: ReturnType<typeof setInterval> | undefined;

const reachable = async (url: string) => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2000) })).status < 500;
  } catch {
    return false;
  }
};

const staff = (method: string, path: string, body?: Json) =>
  call(method, `/api/v1/chat${path}`, { bearer, tenant: fixture.tenantId, body });

/** Waits for the next offer to the agent, accepts it and returns its conversation id. */
async function acceptOffer(): Promise<string> {
  for (let i = 0; i < 40; i++) {
    const offers = await staff('GET', '/agents/me/offers');
    const offer = offers.data?.items?.[0];
    if (offer) {
      const accepted = await staff('POST', `/workspaces/${fixture.workspaceId}/assignments/${offer.id}/accept`);
      expect(accepted.status).toBe(200);
      return offer.conversationId;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('no offer reached the agent');
}

const say = (conversation: string, body: string) =>
  staff('POST', `/workspaces/${fixture.workspaceId}/conversations/${conversation}/messages`, { clientMessageId: randomUUID(), body });

async function customerMessages(conversation: string): Promise<string[]> {
  const page = await staff('GET', `/workspaces/${fixture.workspaceId}/conversations/${conversation}/messages?limit=100`);
  return (page.data.items as Json[]).filter((m) => m.senderType === 'CUSTOMER').map((m) => m.body);
}

/** Centrifugo clients, or undefined when its metrics are not reachable. */
async function liveClients(): Promise<number | undefined> {
  try {
    const text = await (await fetch(CENTRIFUGO_METRICS, { signal: AbortSignal.timeout(2000) })).text();
    return Number(/^centrifugo_node_num_clients (\d+)/m.exec(text)?.[1]);
  } catch {
    return undefined;
  }
}

async function visitorSends(panel: FrameLocator, text: string) {
  const composer = panel.getByRole('textbox');
  await composer.fill(text);
  await composer.press('Enter');
}

test.beforeAll(async () => {
  test.skip(!(await reachable(`${WIDGET}/embed/v1/loader.js`)) || !(await reachable(`${HOST}/embed.html`)), 'the local widget host and test page are not running');
  // The helper checks process.argv[1] to tell a command line run from an import; a test worker has none
  process.argv[1] ??= resolve(INFRA_TESTS, 'not-the-helper');
  const helper = await import(pathToFileURL(resolve(INFRA_TESTS, 'chat-setup.mjs')).href);
  call = helper.call;
  fixture = JSON.parse(readFileSync(resolve(INFRA_TESTS, 'chat-setup.local.json'), 'utf8'));
  bearer = await helper.token('agent01');
  adminToken = () => helper.token('admin');
  // Chats left open or waiting by an earlier run would take offers and the agent's capacity: the supervisor closes them
  const admin = await helper.token('admin');
  const left = await call('GET', `/api/v1/chat/workspaces/${fixture.workspaceId}/conversations?lifecycle=OPEN&limit=100`, { bearer: admin, tenant: fixture.tenantId });
  for (const c of (left.data?.items ?? []) as Json[]) {
    await call('POST', `/api/v1/chat/workspaces/${fixture.workspaceId}/conversations/${c.id}/close`, { bearer: admin, tenant: fixture.tenantId });
  }
  // Available, with a live session, so that offers reach the agent
  expect((await staff('PUT', '/agents/me/status', { status: 'AVAILABLE' })).status).toBe(200);
  const session = randomUUID();
  const heartbeat = () => staff('PUT', `/agents/me/sessions/${session}`);
  await heartbeat();
  beat = setInterval(() => void heartbeat(), 5000);
});

test.afterAll(() => clearInterval(beat));

test('a visitor chats with an agent through the real widget, live, and ends the chat', async ({ page }) => {
  await page.goto(`${HOST}/embed.html?key=${encodeURIComponent(fixture.widgetKey)}`);
  await page.locator('ds-chat-launcher').click();
  const panel = page.frameLocator('iframe');
  await panel.getByRole('button', { name: /Send us a message/ }).click();

  // The visitor writes; the agent gets the offer, sees the text and answers
  await visitorSends(panel, 'Hello from the e2e visitor');
  await expect(panel.getByText('Waiting for an agent')).toBeVisible({ timeout: 10_000 });
  const first = await acceptOffer();
  await expect(panel.getByText('An agent has joined')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => customerMessages(first), { timeout: 10_000 }).toContain('Hello from the e2e visitor');
  await say(first, 'Hi, the agent is here');
  await expect(panel.getByText('Hi, the agent is here')).toBeVisible({ timeout: 10_000 });

  // Live: with the socket connected the widget reads every 30 s, so a message seen within seconds was pushed
  const clients = await liveClients();
  test.skip(clients === undefined, 'Centrifugo metrics are not reachable: skipping the live part');
  await expect.poll(liveClients, { timeout: 15_000 }).toBeGreaterThan(0);
  await say(first, 'Pushed, not polled');
  await expect(panel.getByText('Pushed, not polled')).toBeVisible({ timeout: 3000 });

  // The agent closes: the widget says the chat ended
  expect((await staff('POST', `/workspaces/${fixture.workspaceId}/conversations/${first}/close`)).status).toBe(200);
  await expect(panel.getByText('This chat has ended')).toBeVisible({ timeout: 10_000 });
  await expect(panel.getByText('An agent has joined')).toBeHidden();

  // A new chat, ended by the visitor: core closes it
  await panel.getByRole('button', { name: /Start a new chat/ }).click();
  await panel.getByRole('button', { name: /Send us a message/ }).click();
  await visitorSends(panel, 'Second chat');
  const second = await acceptOffer();
  expect(second).not.toBe(first);
  await panel.getByRole('button', { name: 'Chat options' }).click();
  await panel.getByRole('menuitem', { name: 'End chat' }).click();
  await panel.getByRole('button', { name: 'End chat' }).click();
  await expect(panel.getByText('This chat has ended')).toBeVisible({ timeout: 10_000 });
  await expect
    .poll(async () => (await staff('GET', `/workspaces/${fixture.workspaceId}/conversations/${second}`)).data?.lifecycle, { timeout: 10_000 })
    .toBe('CLOSED');
});

test('a page whose origin the site does not list is refused and the panel says so', async ({ page }) => {
  // A widget site of its own that lists only another origin (made once by the supervisor, reused by later runs)
  const admin = await adminToken();
  const sites = await call('GET', `/api/v1/chat/workspaces/${fixture.workspaceId}/widget-sites`, { bearer: admin, tenant: fixture.tenantId });
  let site = (sites.data.items as Json[]).find((s) => s.name === 'e2e other origin');
  if (!site) {
    const inboxes = await call('GET', `/api/v1/chat/workspaces/${fixture.workspaceId}/inboxes`, { bearer: admin, tenant: fixture.tenantId });
    const created = await call('POST', `/api/v1/chat/workspaces/${fixture.workspaceId}/widget-sites`, {
      bearer: admin,
      tenant: fixture.tenantId,
      body: { inboxId: inboxes.data.items[0].id, name: 'e2e other origin', allowedOrigins: ['https://elsewhere.example'], allowAnonymous: true },
    });
    expect(created.status).toBeLessThan(300);
    site = created.data;
  }
  await page.goto(`${HOST}/embed.html?key=${encodeURIComponent(site!.publicKey)}`);
  await page.locator('ds-chat-launcher').click();
  const panel = page.frameLocator('iframe');
  await panel.getByRole('button', { name: /Send us a message/ }).click();
  await expect(panel.getByText(/not available from this site/i)).toBeVisible({ timeout: 10_000 });
});

test('ticks and typing: the visitor sees delivered and seen, the agent typing, and the widget reports delivery and typing', async ({ page }) => {
  await page.goto(`${HOST}/embed.html?key=${encodeURIComponent(fixture.widgetKey)}`);
  await page.locator('ds-chat-launcher').click();
  const panel = page.frameLocator('iframe');
  await panel.getByRole('button', { name: /Send us a message/ }).click();

  // The visitor typing is reported by the host page (not the panel) to core
  const typing = page.waitForRequest((r) => /\/widget\/conversations\/[^/]+\/typing$/.test(r.url()) || /\/typing$/.test(r.url()), { timeout: 3000 }).catch(() => undefined);
  await panel.getByRole('textbox').pressSequentially('hel', { delay: 50 });
  // No conversation yet: typing is only sent once there is one, so send the first message
  await panel.getByRole('textbox').press('Enter');
  const conversation = await acceptOffer();
  await typing;

  // The visitor's message is stored: one tick ("Sent") until the agent's side moves its cursors
  await expect(panel.getByText('Sent', { exact: true })).toBeVisible({ timeout: 10_000 });
  const cursor = `/workspaces/${fixture.workspaceId}/conversations/${conversation}`;
  const seq = (await staff('GET', cursor)).data.lastMessageSeq as number;
  expect((await staff('PUT', `${cursor}/delivered-cursor`, { lastDeliveredSeq: seq })).status).toBe(200);
  await expect(panel.getByText('Delivered', { exact: true })).toBeVisible({ timeout: 10_000 });
  expect((await staff('PUT', `${cursor}/read-cursor`, { lastReadSeq: seq })).status).toBe(200);
  await expect(panel.getByText('Seen', { exact: true })).toBeVisible({ timeout: 10_000 });

  // The agent typing shows, and goes away
  expect((await staff('POST', `${cursor}/typing`, { typing: true })).status).toBe(204);
  await expect(panel.getByText(/is typing/i)).toBeVisible({ timeout: 5000 });
  expect((await staff('POST', `${cursor}/typing`, { typing: false })).status).toBe(204);
  await expect(panel.getByText(/is typing/i)).toBeHidden({ timeout: 5000 });

  // An agent message: the widget reports it (a read counts as delivered when the panel is open) and the agent can see it
  const reported = page.waitForRequest((r) => /(delivered|read)-cursor$/.test(r.url()), { timeout: 10_000 });
  const sent = await say(conversation, 'Ticks please');
  await reported;
  await expect.poll(async () => (await staff('GET', cursor)).data.peerLastDeliveredSeq, { timeout: 10_000 }).toBe(sent.data.seq);
  await staff('POST', `${cursor}/close`);
});
