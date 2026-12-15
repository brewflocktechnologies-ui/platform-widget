# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Read `README.md` first: snippet, architecture, protocol, build and test, limits.

## What matters

- **Core mode makes the API calls from the host page, never from the panel.** platform-core checks the request `Origin` on every customer call against the widget site's allowed origins; the panel iframe is on the widget's own origin. Do not add API calls (or a wider `connect-src`) to the panel except the realtime socket.
- **Never put a token in a URL, in storage or in a log.** The session token lives in memory in `ChatBridge`; the Keycloak token from `window.dsChat.getToken` goes only to the API, never to the panel.
- Everything crossing `postMessage` is validated by the strict schemas in `src/protocol.ts` (exact origin and window, own properties only, bounded). A new message needs a schema and a test in `test/protocol.test.ts`.
- Messages are rendered as text, never as markup.
- The `@ds/engine`, `@ds/lit`, `@ds/tokens` packages are linked from `../MVPDS/packages/*`: read them, do not edit them here (changes go to the MVPDS repository).
- MVPDS mode (no `data-widget-key`) must keep working; its tests stay.

## Gates

`npx pnpm@10.19.0 typecheck`, `exec vitest run`, `build`, `exec size-limit` (`test` runs vitest and size-limit). `test:live` needs the local stack (see README) and skips itself without it. Report a gate as passing only if you ran it.
