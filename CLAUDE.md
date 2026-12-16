# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Read `README.md` first: snippet, architecture, protocol, build and test, limits.

## What matters

- **Core mode makes the API calls from the host page, never from the panel.** platform-core checks the request `Origin` on every customer call against the widget site's allowed origins; the panel iframe is on the widget's own origin. Do not add API calls (or a wider `connect-src`) to the panel except the realtime socket.
- **Never put a token in a URL, in storage or in a log.** The session token lives in memory in `ChatBridge`; the Keycloak token from `window.dsChat.getToken` goes only to the API, never to the panel.
- Everything crossing `postMessage` is validated by the strict schemas in `src/protocol.ts` (exact origin and window, own properties only, bounded). A new message needs a schema and a test in `test/protocol.test.ts`.
- Messages are rendered as text, never as markup.
- `@brewflocktechnologies-ui/design-tokens` and `@brewflocktechnologies-ui/lit-components` come from the registry: a change to them goes to `platform-designtokens` or `platform-litcomponents`, which publish a new version. Never commit a registry line or a token (the README says where they go).
- Settings come from platform-core in core mode (`GET /api/v1/chat/widget/config`) and must never hold the widget back or replace `data-system`, `data-mode`, `data-dir`, `data-widget-key`, `data-api`.
- Published hashed assets are immutable: `scripts/deploy-cdn.sh` never syncs or overwrites them.
- MVPDS mode (no `data-widget-key`) must keep working; its tests stay.

## Gates

`npx pnpm@10.19.0 typecheck`, `exec vitest run`, `build`, `exec size-limit` (`test` runs vitest and size-limit). `test:e2e` (strict CSP, three browsers) and `test:live` need the local stack (see README) and skip themselves without it. Report a gate as passing only if you ran it.
