# Changelog

Each release is documented on **GitHub Releases**. See the full history at
[github.com/shira022/deskspawn/releases](https://github.com/shira022/deskspawn/releases).

---

## v0.7.2 — 2026-12-30

**Runtime flow gate reporting:**

- When the runtime flow gate did not run, the chat summary now shows the reason
  instead of a bare "runtime behaviour not verified". The note is the flow tool's
  own message: `preview not ready`, `preview iframe not available`,
  `preview flow harness did not respond`, `flow harness busy`,
  `flow payload rejected`, or the thrown error text.
- Internal only: in-repo review-loop harness (`scripts/review-loop.mjs`, ADR-028).
  Not part of the desktop app or the Store package.
- 🔒 `ws` override raised to `^8.23.2` (resolves 8.23.4) for GHSA-rx28-c24h-x234 and
  GHSA-w7p6-25gg-jppr (DoS via WebSocket frames, high). Reaches the app through
  `puppeteer-core` in the sidecar and `happy-dom` in dev tooling.

## v0.7.1 — 2026-12-27

**Runtime flow gate fixes:**

- 🎯 Flow-gate steps now drive `<select>` elements correctly: the harness sets the value and dispatches
  the change event instead of clicking an `<option>` that is never rendered, and an explicit empty
  value is honoured (#292, #293).
- 🪟 The gate reaches the desktop preview again: the preview iframe keeps its harness while the DB
  inspector panel is open, the shell waits for the preview to render before acting, and a missing
  iframe is reported instead of stalling until the timeout (#276, #279, #280).
- 🔁 The generated app's API server restarts when a generation rewrites `src/server.ts`, scoped to the
  active preview and serialized so rapid edits do not race (#289).

## v0.7.0 — 2026-12-23

**Runtime verification for generated apps + a desktop database inspector:**

- 🧪 **Runtime flow gate** (#271, ADR-023): generated apps' plans carry structured `acceptance`
  criteria (steps + `count` / `text-contains` / `sum` / `not-blank` assertions) and the pipeline runs
  them against the live preview through the new `run_flow_test` tool. A fixed harness executes the
  actions; model output is never evaluated.
- 🪟 **The gate now works in the desktop app** (#284, ADR-027): the shell
  (`http://tauri.localhost`) and the preview (`http://localhost:<port>`) are different origins, so
  the gate could not reach the iframe and always reported `not-run`. A fixed harness is injected into
  the preview's Vite dev server and driven over `postMessage` with origin/source/id checks; the web
  build keeps the same-origin path. Verified on Windows / WebView2.
- ✅ **Honest verification reporting** (#269, #284): the chat summary shows the success status
  only when the flow gate passed, lists the failed assertions on failure, and otherwise says the
  runtime behaviour was not verified. The verdict is shown before a tool-step-error notice, and
  `not-blank` reads the selected field's value.
- 🗄️ **DB inspector** (#272, ADR-024): a desktop-only panel reads the generated app's SQLite
  database (schema + ER diagram, paged rows, cell edit / row delete, single-statement SQL with
  ATTACH/PRAGMA rejected and a 5 s timeout).
- 🧱 **Per-entity tables and migrations** (#273, ADR-025): newly generated desktop apps get real
  SQLite tables, append-only migrations and per-resource REST endpoints instead of one generic
  `entries` store.
- 🔗 Desktop status bar and Settings link to the official site and GitHub (#270).
- 🍎 macOS is supported as a development / source-build platform (CI `macos-15` job, host-applicable
  first-run checks); distribution stays Windows-only (#281, ADR-026).
- 🌐 The web build is now the static marketing site; the browser demo was retired (#266).

**Fixes:**

- 🧩 A model-parameter compatibility layer fixes `max_tokens` 400s on models that require
  `max_completion_tokens` (`gpt-6` generation), and an OpenAI-wire guard repairs that 400 once
  automatically for unknown future models (#260, #263).

**Build / CI / security:**

- 🔒 `parse5` overridden to `^8.1.1` (GHSA-wp8c-jm64-5g84, dev-only via jsdom), `zip` crate bumped
  to 9.9.0, vite 7.3.8; `npm-audit` is green (#247, #278, #285).
- 🧪 Single-source agent harness (`AGENTS.md` + spec-strict skills, English-only check) (#262);
  AppImage verify and harness-check workflows stay green.

---

## v0.6.4 — 2026-12-10

**Icons: rounded plate everywhere in the package, square only for the Store upload.**

- MSIX tiles (`StoreLogo` / `AppList` / `MedTile` / `WideTile`) are back to
  **rounded 10% + transparent** (v0.6.3 shipped them full-bleed). Windows draws
  packaged icons through its own ~12% rounded mask — verified on the real Start
  menu — so a 10% plate sits fully inside the mask: no page slivers, and the
  corners stay transparent as intended.
- The **Store listing image** is a separate upload, not part of the package.
  Use `deskspawn-logo-512-fullbleed.png` / `deskspawn-logo-300-fullbleed.png`
  (opaque square): the Store applies the only rounded mask there.
- Verified at native asset sizes: pixels with zero alpha inside a 12% mask = 0
  for every tile.

---

## v0.6.3 — 2026-12-10

**Icon — keep the black plate, drop the floating corners:**

- ↩️ v0.6.2's transparent-glyph experiment is reverted: the **black rounded plate
  with the white DS monogram is back** as the single design (no theme variants).
- 📐 The double chamfer came from a radius mismatch. Our artwork rounded its
  corners at **16.6%** while the Store's icon container masks at roughly **12%**,
  so at the corners our black pulled inward and the white card showed through.
  - App/EXE icons (`icon.ico`, `icon.png`, `Square*Logo`): plate radius **10%**
  - MSIX tiles (`StoreLogo`, `AppList`, `MedTile`, `WideTile`): **full-bleed
    black square** — the Store's own mask is then the only chamfer
  - Measured against a 12% mask: gap pixels inside the mask = **0** (was 1.1% of
    the icon area at 16.6%)
- 🧹 The `*_altform-lightunplated` variants added in 0.6.2 are removed.

---

## v0.6.2 — 2026-12-10

**Brand icons:**

- 🎨 **The black rounded plate is gone.** Every icon asset (app/EXE, MSIX tiles,
  Store logo) was exported with an opaque near-black background, so Windows and
  the Store displayed a black square. All assets are now transparent with the
  "DS" glyph only.
- 🌗 Glyph colour is chosen per surface because a white glyph vanishes on a white
  Store card and a dark glyph vanishes on a dark taskbar:
  - `StoreLogo.png` (Store listing, white card) → **dark glyph**
  - `AppList*.png` / `MedTile*.png` / `WideTile*.png` baseline → **white glyph** (dark theme)
  - `*_altform-lightunplated.png` variants → **dark glyph** (light theme); Windows
    picks them per theme, including `AppList.targetsize-24_altform-lightunplated.png`
  - `icons/icon.ico`, `icon.png`, `32x32`…`128x128@2x`, `Square*Logo` → white glyph
- 📐 Assets stay transparent to the edge (77–97% of pixels), so no plate, frame or
  chamfer is contributed by our files; the remaining rounded outline in the Store
  is the Store's own icon container chrome.

---

## v0.6.1 — 2026-12-06

**Packaging fix:**

- 📛 The Start menu / app list entry showed `shira022.DeskSpawn` (the package
  identity) instead of the product name. `uap:VisualElements@DisplayName` is now
  `DeskSpawn`, matching `Properties.DisplayName`. MSIX version 0.6.1.0.

**Security:**

- 🔒 `cross-spawn` was pinned to `^7.1.1` via pnpm overrides. The audit gate
  started failing on the 0.6.1 branch with `GHSA-ghv9-86vm-4v8m` (critical) and
  two high-severity Windows argument/command-injection advisories; the only
  path was `@ai-sdk/mcp` → `cross-spawn@7.0.6`. The lockfile now resolves
  `7.1.2` and `pnpm audit --prod --audit-level=high` reports no known
  vulnerabilities.
- 🔒 `ws` is pinned to `^8.23.0` for the same reason: `GHSA-37g9-w4hg-h9qr`
  (WebSocket pong memory exhaustion) reached the dev tree via
  `happy-dom@21.0.4` → `ws@8.22.0`. The dev audit now has no high/critical
  findings (1 low + 1 moderate remain, below the gate).

**CI:**

- 🩹 The `verify-assets` job in `release.yml` failed on v0.6.0 with
  `failed to run git: fatal: not a git repository` because the job has no
  checkout. Its `gh release view` / `gh release edit` calls now pass
  `-R "$GITHUB_REPOSITORY"`, so the completeness gate (and the demote-on-missing
  path) actually runs.

---

## v0.6.0 — 2026-12-01

**Bundled runtime — preview works without a Node install:**

- 🎁 **The Bun preview runtime ships with the app** (`externalBin`). Generated
  apps are previewed with the bundled `bun.exe`, so users no longer need Bun or
  Node on the machine. The MSIX payload includes it too (#227, #229).
- 🖥️ **First-run environment check screen** with one-click setup for the two
  runtime dependencies that still matter (Bun if missing, WebView2). Install
  goes through a fixed `kind` enum (`bun|webview2`) — no arbitrary package IDs,
  no shell (#228).
- 🧰 The runtime resolver prefers the bundled binary, then `BUN_PATH`, `PATH`,
  `~/.bun/bin` and the WinGet links directory, and passes the absolute path to
  the sidecar so a freshly installed Bun works without restarting the app.

**Fixes:**

- 🌐 **Ollama / LM Studio now work in the desktop app.** Model listing and chat
  both go through the sidecar (`/api/local-models`, `/local/v1`) instead of
  fetching from the WebView, where the upstream servers rejected the
  `tauri.localhost` origin with CORS errors (#232).
- 🩹 **Config recovery is visible instead of looking like data loss**: a corrupt
  `config.json` is quarantined with a backup, a BOM-prefixed config is read as
  UTF-8 (was silently discarded), and a `currentApp` pointing at a missing app is
  self-healed back to "no app selected". The recovery banner is rendered above
  full-screen overlays — including the language and environment-check screens.
- 🔌 Tauri's `updater` plugin is no longer registered. It panicked at startup
  when its config block was removed, and no signing key exists yet (ADR-019);
  a regression test now asserts config and registration stay in sync.
- 🔁 The `/v1` sidecar proxy applies its 30 s timeout to headers only and
  monitors SSE with an idle timeout, so long generations are not cut off.

**Build / CI:**

- 📦 **MSIX no longer bundles the sidecar twice** (~96 MB saved) and ships the
  bundled runtime (#230, #231).
- ⬆️ Dependabot non-major group (18 packages). `@tauri-apps/api` stays pinned to
  `~2.11.x` because the Rust `tauri` crate is still 2.11.5 — the Tauri CLI
  refuses to build on a minor mismatch (#218, #240).
- 🔒 Dev-dependency audit gate (`pnpm audit --dev --audit-level=high`), plus
  overrides for `undici` and `body-parser` and patched advisories
  (happy-dom / vite / vitest / source-map-js).
- 🧪 `fetch-bun` download now retries 504/5xx/429/408 and prefers the Node
  extractor, which fixes the intermittent Windows failures in CI.
- 🛡️ Dependabot updates that break builds are gated in `dependabot.yml`
  instead of being merged and reverted (#216).

**Performance / cleanup:**

- ⚡ The AI engine loads lazily and vendor code is split with `manualChunks`,
  shrinking the initial bundle.
- 🧹 Removed an unused capability, dead imports and dead `tsconfig` excludes;
  tightened the desktop CSP.
- 📊 A read-only MS Store diagnostics workflow was added.

---

## v0.5.1 — 2026-10-20

**Release / build fixes:**

- 🐧 **Linux AppImage builds again (#175).** Tauri's AppImage bundler runs
  `linuxdeploy`, which ships as a FUSE2 AppImage; the CI image had no FUSE2, so
  every release failed with `failed to run linuxdeploy` while deb/rpm/MSI/NSIS
  succeeded. The Linux deps are now installed as `libfuse2t64` (with a
  `libfuse2` fallback for older images) and the Tauri build runs with
  `APPIMAGE_EXTRACT_AND_RUN=1`. A tag-less `AppImage verify` workflow was added
  so the bundling path is proven on PRs instead of only at release time
  (verified: a 120 MB `.AppImage` artifact is produced).
- 🔒 **AI chat works again (#194).** `@ai-sdk/openai` 4.x emits model
  specification **v4**, but the bundled `ai@6` only accepts **v3**, so every
  generation died with `AI_UnsupportedModelVersionError` (0 input / 0 output
  tokens). Pinned back to `^3.0.87`; verified on a real machine (65-step
  generation, `getErrors: No errors found`). Unit tests could not catch this —
  they mock the provider.
- 🖥️ **`tauri build` no longer aborts on a version mismatch.** Dependabot's
  non-major group bumped `@tauri-apps/api` to 2.12.x while the Rust crate stayed
  at 2.11.5, which makes the Tauri CLI refuse to build. Pinned to `~2.11.1`.
- 🎨 `lucide-react` 1.59: lucide 1.x dropped brand icons, so the GitHub mark on
  the landing page is now a local inline SVG.
- 🔗 The landing page download CTA now points at the Microsoft Store listing
  (#97).
- ⬆️ `@ai-sdk/mcp` 2.x and the remaining non-major dependency updates.
- 📦 MSIX manifest version bumped to `0.5.1.0` in lockstep.

**API key storage — keychain only on desktop (ADR-018):**

- 🔐 The desktop app **no longer writes API keys to a plain-text file**
  (`credentials.json`). If the OS keychain is unavailable, saving fails and the
  dialog shows a clear error instead of silently falling back to plaintext.
- 🔁 Legacy plaintext keys are **auto-migrated to the OS keychain** on read:
  the app saves to the keychain, verifies by reading back, and deletes the
  plaintext only after a successful round-trip. If migration fails the plaintext
  is left untouched (no data loss) and the AI settings dialog shows a warning
  banner with a retry action. If the key is already in the keychain but an old
  plaintext file remains, the dialog warns and offers an explicit
  **"delete plain-text file"** action (`delete_legacy_plaintext_file`); plaintext
  is never auto-deleted (it may belong to another provider).
- 🔎 `load_api_key_info` (`{ key, method, legacyPlaintext }`) lets the UI show the
  real storage location and detect leftover plaintext without ever logging key
  material. The saved-key badge distinguishes keychain / browser /
  leftover-plaintext / this-tab-only.
- 🖥️ **Fixed bug #172**: the saved-key badge now correctly shows the storage
  location ("OS keychain" / "browser") after startup and reload; the stale
  "file" label was removed.
- 🌐 **Web (demo)**: storing a key in IndexedDB is plaintext, so it now requires
  an explicit consent checkbox before saving; a "this tab only (do not save)"
  mode keeps the key in memory and discards it on reload. The desktop
  `save_api_key` error is no longer swallowed into a plaintext IndexedDB
  fallback.
- 📝 Privacy / security docs updated: desktop plaintext fallback is removed; the
  web demo documents consent-based IndexedDB storage.


## v0.5.0 — 2026-10-15

**Agent composition tiers (ADR-016):**

- 🧩 Agent composition is now a true 5-level scale, centralized in the
  `PIPELINE_TIERS` table (L1 coder / L2 coder+verifier / L3 +planner /
  L4 +visual QA / L5 full + 2 fix rounds). Fix rounds are level-dependent
  instead of a hardcoded `MAX_FIX_ROUNDS = 2`.
- 🗑️ Removed the user-selected app difficulty (`simple` / `medium` /
  `complex`). Its default `medium` overrode the triage decision, which
  effectively disabled automatic routing.
- 🎛️ Added a compact tier selector near the chat input (default `Auto`).
  The UI shows only friendly display names (`Auto` / `Minimal` / `Basic` /
  `Standard` / `Thorough` / `Maximum`); the underlying agent composition is
  revealed in a hover/focus tooltip. Manual selection skips the triage LLM
  call.
- 📊 Inline status display (`Auto: <name>` / `Manual: <name>`) backed by the
  new `lastTriage` store state.

**Error reporting:**

- 🛠️ WebKit's `TypeError: Load failed` is now classified as a network
  error. This message appears when a provider returns an error response
  without CORS headers (e.g. OpenAI's `401`), and the WebView cannot read
  the body. Phase-failure details replace the bare `Load failed` with the
  localized network-error text; stream errors keep the raw message in the
  generic error line but now append the localized network hint (the
  Ollama connection hint when the Ollama provider is selected).

**Dependency updates:**

- ⬆️ `undici` override 7.29.0 → 7.29.1 (GHSA-rfgv-xxqx-mfg5 — DoS via
  unrequested WebSocket subprotocol, CVE-2026-19534; GHSA-w293-vg96-wgc3 —
  TLS certificate validation bypass, CVE-2026-84961; both high severity).
  Keeps the CI `npm-audit` gate green.

**Microsoft Store distribution (ADR-017):**

- 🏪 MSIX packaging is now reproducible from the repository.
  `scripts/build-msix.mjs` stages the payload with an allow-list, derives the
  MSIX 4-part version (`X.Y.Z.0`) from `package.json`, rewrites the manifest
  identity version, and can run `winapp pack`.
- 📦 The submitted manifest and tile assets now live in
  `apps/desktop/store/msix/` (byte-identical to the shipped v0.5.0 package),
  so a future submission no longer depends on a build machine.
- 🔢 `scripts/set-version.py` and `scripts/check-versions.mjs` now cover the
  appxmanifest version, so a version bump can no longer desynchronize the
  Store package from the app.
- 📖 Added `docs/store-update-runbook.md` (bump → build → stage/pack → verify
  → Partner Center → publish), a Microsoft Store link in the README /
  installation docs, and ignore rules for packaging and signing artifacts
  (`*.msix`, `*.pfx`, `*.cer`, `*.p12`).
- 🧭 `winapp pack` is now runnable from WSL: non-Windows hosts spawn
  `winapp.exe` directly (resolved via the WSL interop PATH) and convert the stage
  path (`/mnt/c/...` → `C:\...`) into Windows-form argv, and the
  output `.msix` is pinned with `--output` inside the stage directory instead of
  landing in the current directory (verified end-to-end: 85.9 MiB / 18 entries /
  payload md5 matches the build artifacts).

---

## v0.4.2 (Security Hardening & Desktop-First Renewal) — 2026-08-06

**Highlights:**

- 🖥️ **Desktop-first renewal** (PR #98) — Desktop (Tauri) is now the
  first-class platform: landing page, platform UI, status bar, and
  project → app terminology. Desktop import/export operates on real
  files via Rust IPC.
- 🔐 **Security hardening** (from the PR #98 security audit):
  - **C1** Path traversal via app IDs closed — strict `app-<uuid>` format
    + registry validation on all IPC commands
  - **C2** Command injection in "open in browser" closed — localhost-only
    URLs + shell metacharacter rejection
  - **H1** Sidecar (AI proxy) authentication — random token
    (`X-DeskSpawn-Token`), CORS allowlist, and removal of the arbitrary
    `x-upstream` forward (SSRF closed)
  - **H2** Filesystem permissions narrowed to `~/deskspawn/**` only
    (Desktop/Documents access removed)
  - **M1** Zip import/export hardened — zip-slip rejection, size limits,
    `.env` secret exclusion
  - **M2** API keys now actually stored in the OS keychain (were silently
    falling back to plaintext IndexedDB); UI honestly reflects the real
    storage method
  - **M3** True UUID v4 app IDs (were predictable `app-<nanos>-<pid>`)
  - **M4** AI-generated code validated against dangerous patterns on
    write; `npx` restricted to an allowlist
- ⬆️ **Dependency updates** — `@ai-sdk/anthropic` 3.x → 4.0.27,
  `@ai-sdk/google-vertex` 4.x → 5.0.38, plus the non-major group
  (react-dom 19 upgrade deferred — requires a coordinated react 19 bump)

---

## v0.4.1 (Windows Build & Preview Fixes) — 2026-08-06

**Highlights:**

- 🔧 **Windows build fixed** — `@types/node` was missing from the desktop
  package (CI only built web, so the desktop build failure went undetected).
- 🛠️ **Sidecar preview fixed** — the default workspace path resolved from
  `__dirname` (which a `bun --compile` binary resolves to the runtime CWD,
  e.g. a non-existent `B:\workspace`), breaking the preview dev server.
  Now resolves from `os.homedir()` like the projects directory (ADR-007).
- 🔢 **Single-version policy** — all packages (root, web, desktop, sidecar,
  packages/*, tauri.conf.json, Cargo.toml) now share one version (`0.4.1`).
  `scripts/check-versions.mjs` verifies consistency; `scripts/set-version.py`
  bumps every location. Enforced in the verify/merge agent skills and
  AGENTS.md to prevent tag/version drift (v0.4.0 was tagged while the app
  still reported 0.2.0).

---

## v0.4.0 (Desktop Redesign — Full-Stack Generated Apps) — 2026-08-05

**Highlights:**

- 📁 **Unified local storage** — all desktop data lives under `~/deskspawn/`
  (projects, templates, config, workspace, tools, logs). No more
  cwd-dependent save locations (ADR-007).
- 💾 **Real files on disk** — project source is stored as actual files
  (OPFS copy removed), editable directly and visible in Explorer (ADR-008).
- 🗄️ **Hybrid management data** — project list/settings in JSON, per-project
  chat history in SQLite (Rust-managed) (ADR-009).
- ⚡ **Full-stack generated apps (desktop)** — React + **Hono** + **bun:sqlite**
  templates with `DATABASE_URL` abstraction and auto port fallback
  (4174 → +10) (ADR-010).
- 🧪 **Quality loop** — generated apps ship with `bun test`; the coder agent
  must run tests and fix until green (ADR-012).
- 🧵 **Direct preview on real files** — vite runs on the project directory
  itself; no copy/sync step (ADR-008).
- 📋 **ADR archive** — `docs/adr/` now records all major decisions
  (ADR-001..012) including historical ones; a decision-recorder skill is
  bundled with privacy rules (no personal info in ADRs).
- 🧪 **Expanded test suite** — 542 frontend tests + 17 Rust tests covering
  storage adapters, full-stack template, chat DB, workspace, and preview.

**Breaking Changes:**

- Desktop projects created before v0.4.0 are not migrated (previous preview
  data was cleaned up). Start new projects under `~/deskspawn/projects/`.
- Generated apps on desktop are now full-stack (Hono API + SQLite) instead of
  SPA-only; the web version keeps the SPA template.

---

## v0.1.0 (Initial Release) — 2026-06-05

**Highlights:**

- 🚀 **Project generation** — describe an app in natural language and generate
  a complete Vite + React + TypeScript project.
- 💬 **AI chat interface** — iterate on your project through conversation.
- 👁️ **Live preview** — see your app running inside the DeskSpawn window.
- 🧩 **Sidecar architecture** — isolated AI runtime for reliability and
  performance.
- 🗄️ **Local SQLite database** — all projects and settings stored locally.
- 🌐 **Multi-provider AI support** — OpenAI, Anthropic, and Ollama (local).
- 🖥️ **Cross-platform** — Windows, macOS, and Linux installers.
- 🎨 **Multiple project templates** — blank, to-do app, dashboard, and more.

**Known Issues:**

- macOS distribution is paused due to Apple code signing certificate costs
  (see [Installation](./installation.md#macos) for building from source).
- Windows SmartScreen may flag the unsigned `.msi` installer.
- Linux AppImage requires FUSE to be installed.

---

## v1.0.3 — Landing & API Key UX Update — 2026-06-19

**Changes:**

- 💬 **Landing page value proposition updated** — clarified free-to-use model:
  you only pay for your own AI API calls. Highlighted Ollama support for
  completely free local LLMs.
- ℹ️ **Added LLM requirement note** — recommends GPT-5.4-nano level or above.
  Lower-capability models may struggle with complex code generation.
- 🔒 **API key modal security reassurance** — removed outdated "OS keychain /
  file" references (Tauri-era text). Added notice that API keys stay in your
  browser and are sent directly to the AI provider.
- 🌐 **i18n updated** — English and Japanese locale strings revised.

---

## v1.0.2 — Hotfix Release — 2026-06-19

**Changes:**

- 🐛 **Fixed CSP headers for Cloudflare Pages** — multi-line Content-Security-Policy
  in `_headers` was being truncated to only `default-src 'self';`, which blocked
  `data:` URIs (flag icons) and `connect-src` (model list fetching).
  Flattened CSP to a single line to work around Cloudflare Pages limitation.
- 🔧 **Fixed `Referrer-Policy`** — same multi-line issue prevented it from
  being applied correctly.

---

## v1.0.1 — Patch Release — 2026-06-19

**Changes:**

- 🎨 **Refined language selection UI** — replaced homage-style intro rotation
  with paired title/subtitle that cycle together (e.g., "Choose your language"
  / "You can change it later. It's easier than life choices.").
- 🗑️ **Removed unused `intros` field** from language entries — simplifies the
  data model and reduces bundle size.
- 🔧 **Added `models.dev` to CSP allowlist** — enables connectivity to new AI
  provider endpoints.
- ✅ **Tests updated** — 520 tests passing (all existing + new coverage for
  `languageSelectSubtitles`).

---


## v1.0.0 — Web-Only Release — 2026-06-19

**Highlights:**

- 🏗️ **Complete migration from Tauri desktop to pure web application** —
  DeskSpawn now runs entirely in the browser. No more native installers.
- 🧠 **Web-native engine** — browser-based orchestrator, providers (8 supported),
  tool execution, MCP client, retry logic, and step limits.
- 💾 **Dual-path storage** — IndexedDB + OPFS for offline-first data persistence.
- 🔬 **WebContainer preview** — run and preview generated apps directly in the
  browser via WebContainers.
- 🖥️ **New landing page** with routing system and LanguageSelect/AiConfig screens.
- 🧪 **Comprehensive test suite** — 31 test files, 519 tests covering engine,
  components, hooks, stores, and utilities.
- 🌐 **All AI providers fully supported** — OpenAI, Anthropic, Ollama, and more
  directly from the browser.
- 🗑️ **Removed dependencies** — Tauri (Rust), sidecar (Node.js), old marketing
  website.

**Breaking Changes:**

- DeskSpawn is now a web-only application. Desktop installers are no longer
  provided.
- Local SQLite database replaced with IndexedDB. Migrate projects manually if
  needed.
- Sidecar-based AI runtime replaced with a browser-native engine — no
  additional process required.

---

## Future Releases

Check the [GitHub Releases page](https://github.com/shira022/deskspawn/releases)
for the latest updates, including patch notes, new features, and bug fixes.
