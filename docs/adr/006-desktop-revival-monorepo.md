# ADR-006: Desktop revival — monorepo, true UI sharing, Tauri v2 with sidecar reintroduced

## Status
accepted

## Context
The web version (IndexedDB persistence) had security concerns (it could be accessed from browser extensions), and local file management in a desktop version was required for it to serve as a full-fledged development platform. Also, since the web version has value as a "trial/experience" entry point, keeping both was decided.

## Decision
Revive the desktop version with a monorepo setup (pnpm workspace):
- `apps/web`: web version (for trying it out, SPA, IndexedDB, kept as-is)
- `apps/desktop`: Tauri v2 + React (desktop version, the main product)
- `packages/ui` and `packages/ai-core`: shared code
- **True UI sharing**: the desktop version imports the web components (separate implementations prohibited; branch only where they differ)
- Environment detection is centralized in `isDesktopEnv()` (`window.__DESKSPAWN_DESKTOP__`)

## Consequences
- Code duplication is eliminated and UI/UX consistency is maintained
- The desktop version is fully local (vite + sidecar) and can run offline
- The policy became that web and desktop storage is managed separately (not synchronized)

## Supersedes
ADR-005
