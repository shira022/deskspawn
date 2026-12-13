# ADR-014: Consolidate shared code in packages/shared

## Status
accepted

## Context
Under ADR-006's "true UI sharing" policy, the desktop version imported web version components
via the `@` alias (`apps/desktop/vite.config.ts` → `apps/web/src`).
While this arrangement eliminated code duplication, it had the following problems:

- The structure where "code also used by the desktop version lives in the `apps/web/` directory" is
  confusing to people reading the repository (pointed out by the user in the past)
- `apps/web/src` became a mixed area of "web-only" and "shared by both platforms",
  with unclear ownership
- Partial migration to `packages/ui` and `packages/ai-core` had already started but stopped midway
  (duplicates remained in `apps/web/src/components/ui/` and `packages/ui`)

## Decision
Consolidate shared app code (UI, chat, AI engine, storage, i18n, state management, types) into
`packages/shared/src/`, and migrate to a single-package structure where both the web and desktop
versions import through the `@deskspawn/shared` alias (pointing to `packages/shared/src` in
vite/tsconfig).

- Leave only web-specific entries in `apps/web/src`:
  `main.tsx`, `App.tsx`, `index.css`, `vite-env.d.ts`, `routes/`, `test/` (9 files)
- `apps/desktop/src` stays a thin wrapper as before (5 files)
- Web-specific implementations (`storage-opfs`, `preview/webcontainer`) also live inside `packages/shared`
  (switched by the `isDesktopEnv()` runtime branch). Because shared components import the web
  implementation directly, keeping it outside the package would create a reverse dependency
  (shared → apps/web)
- Mutual imports within `packages/shared/src` are unified to relative paths (self-contained, alias-independent)

### Migration details
- Moved `apps/web/src/{components,engine,hooks,lib,locales,store,types}` to
  `packages/shared/src/` with `git mv` (115 files)
- Mechanically converted `@/` imports inside shared to relative paths (226 places)
- Added the `@deskspawn/shared` alias to `vite.config.ts` and `tsconfig*.json` for web/desktop
- Moved `eslint.config.js` to the repository root (so shared is also linted.
  Two-section structure: React app / sidecar)
- Extended vitest's include to `packages/shared/src/**` (tests moved next to the code)
- Pointed Tailwind's `@source` at `packages/shared/src` (both apps' index.css)
- Added `packages/shared/package.json` (dependencies moved from web)

## Consequences
- ✅ Ownership is clear: `apps/web/src` = web-specific entries, `packages/shared` = shared code
- ✅ Documentation (README Who-uses-what) no longer says things that are untrue
- ✅ The groundwork for resolving the duplication with `packages/ui` is in place (since it lives inside shared)
- ⚠️ Two systems remain: the `@` alias (`apps/web/src`) and `@deskspawn/shared`
  (cross-references within web entries use `@`, shared code uses `@deskspawn/shared`)
- ⚠️ Web-specific implementations (storage-opfs / webcontainer) live alongside as "web-only code
  inside shared", so the package name and reality do not match exactly
  (a deliberate compromise to avoid reverse dependencies)
- ⚠️ Because of the large-scale import rewrite, review must confirm with all gates:
  tsc/vitest/build/eslint + E2E

## Supersedes
- (None. This changes where shared code lives while keeping ADR-006's true UI sharing policy)
