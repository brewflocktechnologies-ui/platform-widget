# platform-widget (`@ds/embed`)

The customer chat widget of the platform: a tiny loader script, an in-page launcher and an iframe conversation panel. It is built from the design-system packages `@brewflocktechnologies-ui/design-tokens` and `@brewflocktechnologies-ui/lit-components` (GitHub Packages; their repositories are `platform-designtokens` and `platform-litcomponents`). Its look comes from the design system's tokens, published on the CDN as `ds/<system>/...` by `platform-tenanthemes`.

Two modes, chosen by the snippet:

- **Core mode** (`data-widget-key` present): the conversation is real. The widget talks to the customer chat API of platform-core (`/api/v1/chat/widget/**`) and to its realtime service (Centrifugo).
- **MVPDS mode** (no `data-widget-key`): the original behaviour. A host-signed JWT (`window.dsChat.getToken`) is exchanged at the MVPDS session endpoint and the conversation is local to the panel.

## The snippet

```html
<script
  src="https://cdn.example/embed/v1/loader.js"
  data-system="acme"
  data-widget-key="acme-shop.k3J9..."
  data-api="https://api.example"
  async
></script>
```

| Attribute | Meaning |
|---|---|
| `data-system` | The design system (tokens, fonts, saved look-and-feel settings), required. |
| `data-widget-key` | The widget site's public key from platform-core. Turns core mode on. Letters, digits and `. _ ~ -`, at most 100 characters. |
| `data-api` | The API's origin, e.g. `https://api.example` (https; `http` only for `localhost` and `*.localhost`, such as `http://api.platform.localhost`). No path. Required with `data-widget-key`. |
| `data-sound` | `true` (default) or `false`. Core mode: a soft chime when an agent's message arrives (also with the panel closed, after the first opening). `false` turns it off; the unread badge stays. |
| `data-typing-indicator`, `data-delivery-ticks` | `true` (default) or `false`. Core mode: the agent's typing indicator (and sending the visitor's own typing), and the sent / delivered / seen ticks on the visitor's messages. |
| `data-mode`, `data-dir`, `data-hint`, `data-greet`, `data-launcher-*`, `data-brand`, `data-agent-name`, ... | Look and feel, as before (see `src/config.ts`). |

`data-widget-key` and `data-api` come from the snippet only: saved settings never replace them (nor `data-system`, `data-mode`, `data-dir`). An invalid value is dropped with a console warning (both go together: a key without its API origin, or the reverse, leaves the widget in MVPDS mode).

Optionally the host page tells the widget who the customer is:

```js
window.dsChat = { getToken: async ({ refresh }) => keycloakAccessToken /* or undefined */ };
```

In core mode the result is the customer's Keycloak access token. It is sent only to the API, as `Authorization: Bearer`, when the session starts (and renews), never to the panel. No token, or one core refuses, means an anonymous visitor, unless the site requires sign-in (the panel then says "Sign-in required"). In MVPDS mode `getToken` returns the MVPDS JWT as before.

### Saved settings

The loader also asks for the saved look-and-feel settings (3 s at most). In core mode it is `GET <data-api>/api/v1/chat/widget/config?key=<widget key>` on platform-core, answered `{ "attributes": { "data-…": "…" } | null }`; without `data-widget-key` it is the Studio's `api/embed/config` on the widget's origin. Saved attributes replace the snippet's look-and-feel ones. `null`, a 404, any failure or a timeout leaves the snippet's attributes in force. With a key or `data-api` that is not usable, nothing is asked.

A host page with a strict CSP needs the widget's origin in `script-src`, `connect-src`, `frame-src` and `font-src`, and the API's origin in `connect-src` (`e2e/csp.spec.ts`).

## Architecture

```
HOST PAGE  (origin https://shop.example)
  loader.js            classic script: reads data-*, fetches tokens and settings, mounts the widget
  launcher chunk       <ds-chat-widget-v1>: launcher, greeting, panel frame
    ChatBridge         the conversation: session, polling, optimistic sends, retries, read cursor
    CoreClient         fetch calls to platform-core (Origin = the host page's origin)
       |  ^
       |  |  postMessage, typed protocol (exact origin and window)
       v  |
PANEL IFRAME  (our origin, strict CSP: connect-src 'self' [+ the realtime origin])
  panel.ts             shows chat-session / chat-state / chat-messages, sends chat-send / chat-end ...
  live.ts              Centrifuge client (lazy chunk), opened with the token the bridge sends

CoreClient --HTTPS, X-Chat-Session--------> platform-core  /api/v1/chat/widget/**
live.ts    --WebSocket, token from core---> Centrifugo     (events: identifiers only)
platform-core ------publishes events------> Centrifugo
```

### Why the host page makes the API calls

Core checks the `Origin` header of **every** customer call against the widget site's allowed origins, and that origin must be the **host page's**. The panel is an iframe on the widget's own origin, so its requests would carry the wrong `Origin`. Therefore the launcher chunk, which runs on the host origin, makes all API calls (`CoreClient`), and the panel only shows what the loader tells it over the typed postMessage protocol. The panel's CSP stays `connect-src 'self'` for REST. The one exception is the realtime WebSocket (below). The browser sets `Origin`; the widget never sets or fakes it, and sends no cookies (`credentials: 'omit'`).

### The bridge (`src/chat/bridge.ts`)

- Starts on the first open of the panel, not on page load: bootstrap (anonymous, or with the Keycloak bearer), then resumes the contact's open conversation if `GET /conversations` shows one.
- Keeps the canonical message list: server messages by `seq`, then the visitor's own messages still being sent (optimistic, by `clientMessageId`), deduplicated by both. It sends the last 200 to the panel.
- Sends are idempotent: up to 3 attempts with the **same** `clientMessageId` (after 1 s, then 2 s) for no answer, 5xx, 408 and `CHAT_BUSY`; then the message is marked failed. Anything else (413, 409 closed, ...) fails at once. A replay is answered by core with 200 and stored once.
- Reads the conversation (`GET /conversations/{id}`, plus the messages after the last `seq` only when there are new ones) every 3 s while the panel is open and a conversation is active, every 15 s while the panel is closed (after the first opening), every 30 s while the panel's realtime connection is live (a push asks for a read at once), and not at all while the page is hidden or the conversation is closed. The read cursor moves forward only while the panel is open and the page visible.
- **Ticks.** Each own stored message carries a `status` from the conversation's `peerLastReadSeq` / `peerLastDeliveredSeq` (missing: 0): `seen` when `seq <= peerLastReadSeq`, `delivered` when `seq <= peerLastDeliveredSeq`, else `sent`. The panel shows them with the kit's own bubble support (`ds-message-bubble delivery`: one tick, two ticks, two at full strength for seen; spoken as Sent, Delivered, Seen); a message still being sent shows `sending` (no tick). Off with `data-delivery-ticks=false`.
- **Delivered cursor.** After a read, the highest agent `seq` the page holds goes to `PUT /widget/conversations/{id}/delivered-cursor` `{lastDeliveredSeq}`: forward only, never twice for the same value, at most every 2 s (a newer value waits for the window), skipped when the read cursor already covers it (a read counts as delivered on the server). A failure without an answer (or a 5xx) is tried again with the next read; a refusal (422 `CHAT_CURSOR_OUT_OF_RANGE`) is not.
- **Visitor typing.** The panel posts `chat-typing` on each edit of the composer draft (`ds-draft-change`); the bridge calls `POST /widget/conversations/{id}/typing` `{typing}` (204, no body) at most every 2 s while typing, `false` when the message is sent, when the panel closes, or after 4 s without an edit. Only with a ready session and an open conversation; failures are ignored.
- **Sound and badge.** An agent message that is news (never the history loaded on open or resume, never the visitor's own; each `seq` once) plays the chime from this page (`src/chat/chime.ts`, Web Audio, no asset; one `AudioContext`, made on first use; at most one per 1.5 s), whether the panel is open or closed. While the panel is closed, the count of such messages shows on the trigger's badge (`unread` of the launcher or the chat bar; place, tone and pulse from `data-badge-*`), cleared when the panel opens.
- Renews the session at 80 % of its lifetime (bootstrap again with the old `X-Chat-Session`, keeping the contact). On `401 CHAT_SESSION_INVALID` it starts one new session and repeats the call once; a second refusal makes the chat unavailable.
- Errors map to the panel's reasons: `CHAT_ORIGIN_NOT_ALLOWED` is `origin`, `CHAT_NOT_ENABLED` and `CHAT_WIDGET_NOT_AVAILABLE` are `disabled`, `CHAT_SIGN_IN_REQUIRED` is `sign-in`, 429 and `CHAT_SITE_BUSY` are `busy`, anything else is `error`. The next opening tries again.
- Stops every timer and listener, and revokes the session, when the widget element is removed from the page.
- The session token is kept in memory only: never logged, stored or put in a URL.

### Realtime

When the panel is open and a conversation exists, the bridge fetches `POST /widget/realtime/token` and sends `chat-realtime {token, endpoint, expiresAt}` to the panel (again whenever the panel asks with `chat-realtime-request`). The panel (`src/panel/live.ts`, the only importer of `centrifuge`, in a lazily loaded chunk) connects to the `ws://` or `wss://` address with that token. The channels are in the token (server-side subscriptions); events carry identifiers only. A push (`message.created`, `conversation.updated`, `receipt.updated` `{conversationId, seq, kind: read|delivered}`, ...) just makes the panel send `chat-refresh` and the bridge re-reads over REST (a `receipt.updated` that is not well formed is ignored); this is how the ticks update without polling. A `typing` push `{eventId, type: 'typing', conversationId, typing}` is not a read: the panel shows the typing indicator when it is for the shown conversation (the `id` of `chat-state`), and hides it on `typing: false`, after 6 s without a fresh `typing: true`, or when an agent message arrives. `chat-live {live}` tells the bridge whether the connection is up, which slows polling down or brings it back. If the token cannot be had, or the connection fails, polling simply carries on. After a final disconnect (codes 3500 to 3999 and 4500 and up) the panel asks for a fresh token and reconnects with a growing delay, a few times.

For this to work in a deployment:

- the panel's CSP must allow the WebSocket origin: `panelCsp(frameAncestors, ['wss://realtime.example'])` from `@ds/embed/server` (each source must be an http(s) or ws(s) origin, plain `http`/`ws` only on a local host);
- the WebSocket is opened by the panel, so its `Origin` is the **widget's own origin** (where `panel.html` is served), not the host page's: Centrifugo's allowed origins must include it.

## The loader <-> panel protocol (`src/protocol.ts`)

Flat, typed, versioned messages `{ protocol: 'ds-chat', version: 1, type, ...fields }`. A receiver accepts a message only from the exact expected origin and window, with own properties only, exactly the fields of its schema (optional ones may be absent), within the stated bounds. Anything else is ignored. Senders always name the exact target origin.

Core mode messages (the existing ones are unchanged; in core mode `auth`, `auth-unavailable`, `token-request` and `auth-refresh` are not used):

| Direction | Message | Fields |
|---|---|---|
| loader to panel | `chat-session` | `status`: `connecting`, `ready` or `unavailable`; optional `reason`: `origin`, `disabled`, `sign-in`, `busy`, `error`; optional `name` (at most 80 characters) |
| loader to panel | `chat-state` | `conversation`: `none`, `queued`, `with-agent` or `closed`; optional `id` (the conversation's, at most 64 characters: matches typing pushes) |
| loader to panel | `chat-messages` | `messages`: the full current list, at most 200 items `{ id, seq, sender: own/other/system, text, at (epoch ms), pending?, failed?, status?: sent/delivered/seen }` (`id` is the `clientMessageId` of an own message still pending or failed, `seq` 0 until stored) |
| loader to panel | `chat-realtime` | `token`, `endpoint` (`wss:`, or `ws:` on a local host), `expiresAt` |
| panel to loader | `chat-send` | `text` (not blank, at most 2000 characters), `clientMessageId` (uuid); the first one opens the conversation |
| panel to loader | `chat-end` | the visitor ends the chat |
| panel to loader | `chat-refresh` | a push arrived: read now |
| panel to loader | `chat-realtime-request` | the realtime client needs a fresh token |
| panel to loader | `chat-live` | `live`: the realtime connection is up or down |
| panel to loader | `chat-typing` | `typing`: the visitor started (or goes on) typing, or stopped; the loader throttles what reaches core |

The panel in core mode: a greeting bubble while there is no conversation; under the header a `role="status"` line says "Waiting for an agent" (`queued`) or "An agent has joined" (`with-agent`), without a name, and nothing otherwise or while the session is not `ready`; the agent's messages under the brand's `data-agent-name`; a failed own message is followed by a system line "This message was not sent"; `chat-state: closed` (closed by the agent or the visitor) shows the closed view with "Start a new chat", whose next message opens a new conversation; "End chat" asks the loader to close the conversation; the transcript download uses the shown messages; the composer is enabled while the session is `ready`, otherwise the status line says why ("This chat is not available from this site", "Chat is turned off", "Sign-in required", "Busy: try again in a minute", "Chat could not connect").

## Build and test

Package manager: pnpm 10.19.0 (`npx pnpm@10.19.0 ...`). The `@brewflocktechnologies-ui/*` packages come from GitHub Packages: put the scope's registry and your token in your **user-level** npm config, never in this repository.

```
@brewflocktechnologies-ui:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=<a token with read:packages>
```

To rehearse against the local registry instead, set `NPM_CONFIG_USERCONFIG` to `release-sim/npmrc.local` of `platform-infra` (its README, "Rehearsing a release locally"). Until `0.1.0` is on GitHub Packages, `pnpm-lock.yaml` holds the rehearsal versions, so this is the only way to install; regenerate the lockfile once it is.

```
npx pnpm@10.19.0 install          # after changing dependencies (centrifuge 5.8.0)
npx pnpm@10.19.0 typecheck        # tsc
npx pnpm@10.19.0 exec vitest run  # unit tests (Vitest 3 + jsdom)
npx pnpm@10.19.0 build            # dist/embed/v1: loader.js, panel.html, assets/*
npx pnpm@10.19.0 exec size-limit  # loader and launcher chunk budgets (gzip)
npx pnpm@10.19.0 test:e2e         # strict host CSP in Chromium, Firefox, WebKit (once: exec playwright install)
```

`test:e2e` needs the widget served and platform-core running, and skips itself otherwise; `CDN_ORIGIN`, `API_ORIGIN`, `HOST_ORIGIN` (an origin the widget site allows), `WIDGET_KEY` and `WIDGET_SYSTEM` point it elsewhere (see `e2e/csp.spec.ts`).

## Deploying

`scripts/deploy-cdn.sh <rclone-remote:bucket>` copies `dist/embed/v1` to the CDN bucket: hashed assets first (immutable: a changed file under an existing name fails the deploy), then `panel.html` and `loader.js`, then `PURGE_CMD` for those two. It never deletes, so old loaders keep working. `scripts/verify-cdn.sh <base-url> dist [cache-status-header]` checks the hostname against the build. The manual `deploy.yml` workflow runs both for `stage` or `production`; to roll back, run it with `ref` set to the previous commit.

```
```

The tests use `test/stubs/centrifuge.ts` in place of the real client (`vitest.config.ts`): no test opens a WebSocket. The live module is tested with a fake client.

On the CDN the panel's CSP is one response-header rule. `src/server.ts` (`createCanonicalResolver`, `embedFileHeaders`, `panelCsp`) is for serving `dist/embed/v1` from a Node server instead.

## Running it locally with the platform

1. In `../platform-tenanthemes`: `npx pnpm@10.19.0 install && npx pnpm@10.19.0 build` (design-system files, served as `ds/...`).
2. Here: `npx pnpm@10.19.0 install && npx pnpm@10.19.0 build`.
3. In `INFRA/platform-infra`: `bash scripts/up-local.sh --all`, start platform-core and the BFF, `docker compose --profile chat-sim up -d` (this starts `widget-host`, which serves `dist/embed` and those design-system files at <http://widget.platform.localhost>, and the test page host), then `node tests/chat-setup.mjs` for a demo tenant, workspace, inbox, widget site and agents.
4. Open <http://chat-sim.platform.localhost/embed.html?key=KEY> with the site's widget key (the dashboard's Chat setup shows it with the tag to copy). The page's origin must be one of the site's allowed origins.
5. `npx pnpm@10.19.0 test:live` runs the live end-to-end spec (`e2e/live.spec.ts`) in a real browser: a visitor chats through the widget, a stand-in agent (agent01, through the staff API) accepts and answers, a message is pushed within seconds, the agent closes, a second chat is ended by the visitor, and a page whose origin the site does not list is refused. It skips itself when the stack is not running; `CDN_ORIGIN` names the origin the test page loads the widget from. Not covered by it: the polling fallback when Centrifugo is stopped (checked by hand: the widget keeps receiving within seconds).

Size budget: the loader is limited to 15 kB and the launcher chunk to 45 kB gzip; they measure 5.65 kB and 38.59 kB. (While the design-system packages were linked from a sibling checkout the build held two copies of Lit, about 6 kB.) size-limit counts a lazily imported chunk too.

## Limits

- The session lives in memory: a page reload starts a new anonymous visitor (a signed-in customer keeps their contact through the Keycloak token). Within one page view the conversation survives closing and reopening the panel.
- No attachments or images in core mode (core takes text only, up to 8192 bytes): the attach control is hidden. In MVPDS mode they work as before.
- Agents are shown under the brand's `data-agent-name`, not their own names.
- Before the first opening nothing is read (the session starts on the first open). After it, while the panel is closed the conversation is read every 15 s (or on a realtime push), so the chime and the unread badge work; the page being hidden pauses the reading, and the news is found when it is shown again.
- The chime needs a user gesture before the browser lets a page make sound: the visitor's opening of the chat is one. A page that blocks audio gets the badge only.
- The seen tick is the kit's full-strength tick, not a colour of its own (the kit's bubble has no accent colour for it).
- Ticks and typing follow the first agent that reads or types (core reports the highest agent cursor); several agents are not told apart.
- Plain text only; messages are rendered as text, never as markup.

## Security notes

- Everything from a page, a URL, the API or the other window is validated before use: attributes (`config.ts`), origins (`origin.ts`), protocol messages (`protocol.ts`, strict and bounded), API answers (`chat/client.ts`).
- The API origin must be https (http only on a local development host). No wildcard, no path, no credentials.
- The session token is in memory only, in a request header, never in a URL, a log or storage. The Keycloak token goes only to the API, never to the panel.
- The panel runs with a strict CSP (no inline script or style, `connect-src 'self'` plus the realtime origin you pass to `panelCsp`) and is framed only by the allowed ancestors.
- The host page's `Origin` is what core trusts; the widget never forges it. An origin core does not allow gets `CHAT_ORIGIN_NOT_ALLOWED`, and the panel says so.
- Realtime events carry identifiers only; message content is always read over the authenticated REST API.
- The typing and delivered-cursor calls are made by the host page like every other call, so core checks the host page's `Origin` on them too; the panel makes no new call and its CSP is unchanged. `chat-typing` is a strict boolean-only message; `chat-state` and `chat-messages` only gained optional bounded fields.
