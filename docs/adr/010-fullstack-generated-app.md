# ADR-010: Generated apps become full-stack (Hono plus bun:sqlite)

## Status
accepted

## Context
Generated apps before v0.2.0 were pure SPAs (Vite + React + Tailwind, persistence in IndexedDB). Because the desktop version is a real-file environment (ADR-008), room emerged to generate **full-stack apps that have a server side**. For the backend technology choice, we considered the trade-off between the volume of AI-generated training data (Express is the most common) and lightness, type safety and testability.

## Decision
Make the desktop version's generated apps **full-stack** (the web version keeps the SPA).

| Layer | Technology | Rationale |
|---|---|---|
| Front end | Vite + React 18 + Tailwind v4 | Carried over from the existing setup |
| API | **Hono** | Ultra-lightweight, TypeScript-native, web standards, testable via `app.request()` without starting a server |
| DB | **bun:sqlite** (plain SQL plus a thin helper layer) | Bundled with bun, so zero additional dependencies. When migrating to Drizzle in the future, only the helper layer changes |
| Runtime | bun | Minimizes the Windows host (no Node.js installation required) |

- The DB path is abstracted by `DATABASE_URL` (default `./data/app.db`, leaving room to connect to a future cloud DB/auth environment. Not implemented)
- The API server is managed as a child process by the sidecar (default 4174, automatic fallback up to +10, the vite proxy is automatically patched to the actual port)
- bun starts automatically with `export default { port, fetch }` (an explicit Bun.serve call is prohibited because it double-binds and causes EADDRINUSE)
- The test runner is `bun test` (vitest was not adopted because it had problems resolving vite-node URLs on bun; bun test has a vitest-compatible API)

## Consequences
- Generated apps become genuine full-stack apps with an API + DB (desktop version only)
- Hono's `app.request()` makes the test-driven quality loop (ADR-012) easy
- bun alone covers install, dev server, SQLite and tests, keeping the user environment minimal
- Templates branch between web and desktop (`getTemplateFiles(language, isDesktop)`)
