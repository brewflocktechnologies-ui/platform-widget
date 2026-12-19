# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Read `README.md` first: snippet, architecture, protocol, build and test, limits.

## What matters

- **Core mode makes the API calls from the host page, never from the panel.** platform-core checks the request `Origin` on every customer call against the widget site's allowed origins; the panel iframe is on the widget's own origin. Do not add API calls (or a wider `connect-src`) to the panel except the realtime socket.
- **Never put a token in a URL, in storage or in a log.** The session token lives in memory in `ChatBridge`; the Keycloak token from `window.dsChat.getToken` goes only to the API, never to the panel.
- Everything crossing `postMessage` is validated by the strict schemas in `src/protocol.ts` (exact origin and window, own properties only, bounded). A new message needs a schema and a test in `test/protocol.test.ts`.
- Messages are rendered as text, never as markup.
- The look comes from the published `@brewflocktechnologies-ui/design-tokens` and `lit-components` packages (GitHub Packages): do not edit them here (changes go to their repositories and a new version). The token for installing them lives in the user-level `~/.npmrc`, never in this repository.
- Legacy mode (no `data-widget-key`) must keep working; its tests stay.
- **Production is a Cloudflare Worker** (`src/worker/index.ts`, `wrangler.toml`), no bucket: the build as static assets plus `/ds`, `/fonts`, `/api/embed/config` read from the dashboard. It serves a fixed list of canonical paths only and sets the panel's `frame-ancestors` from the dashboard, **failing closed to `'none'`**. Never serve a path by a wider pattern, expose the Vite manifest or `/api/embed/session`, or widen the CSP. `src/csp.ts` must stay free of Node APIs (the Worker imports it). A change to a served path needs a test in `test/worker.test.ts`.
- The panel iframe is loaded hidden **before** the first open (hover, focus, greeting, idle: `#prewarm` in `src/widget.ts`). Keep it load-only: no session, call or realtime before the first open.
- Deploy is manual (Actions, Deploy; stage from any branch, production from `main`). Do not run it, or change `wrangler.toml` routes, without the user asking. Secrets (`CF_API_TOKEN`) are entered by the user in GitHub, never by you or in a file.

## Gates

`npx pnpm@10.19.0 typecheck`, `exec vitest run`, `build`, `exec size-limit` (`test` runs vitest and size-limit; size-limit needs `dist/` built first, so build before `test`). `test:live` needs the local stack (see README) and skips itself without it. Report a gate as passing only if you ran it, and check the exit status: `pnpm test` can fail on an unhandled error with every test green.

When you test on a deployed origin, the loader is cached up to 5 minutes (`max-age=300`): reload it with `cache: 'reload'` before judging a new release.
