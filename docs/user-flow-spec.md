# DeskSpawn User-Flow Specification

> **User-perspective functional specification + test-code generation reference.**
> Verified on the real Windows desktop build (Tauri production mode) with
> Playwright-over-CDP automation against the live WebView2.
>
> - Version under test: **v0.4.2** (desktop-first monorepo; single-version policy)
> - Applies to: **desktop app (main product)** — the browser app was retired (ADR-022)
> - Companion doc: [spec.md](./spec.md) (architecture). This document is the
>   user-visible behavior spec; it does not modify or replace `spec.md`.
>
> Legend: ✅ = verified on the real desktop app · 📝 = specified from
> implementation, not yet exercised on the real app.
> The detailed verification log (date, commit, environment, per-scenario
> results) is kept **outside this repository** (see §5 note).

---

## 1. Product Overview (user's perspective)

DeskSpawn is a desktop app that builds apps from natural language. The user:

1. Selects or creates an **app** (project).
2. Describes what they want in the **chat**.
3. A multi-agent AI pipeline plans, writes, verifies and iterates on code.
4. The result is shown in a **live local preview** (Vite dev server on the real
   app directory) — fully offline, no cloud sandbox.
5. Generated apps are **real files** under `~/deskspawn/apps/<app-id>/`;
   chat history is SQLite; API keys live in the **OS keychain**.

Main screen layout (verified):

```
┌ Toolbar: [DeskSpawn] [app selector ▾] [New App] [model ▾] .............
│ Chat panel (left)                    │ Preview panel (right, iframe)
│   messages                          │   device presets / zoom / refresh
│   input: "Describe the app you want to build..." (Ctrl+Enter to send) │
├ Status bar: Local :<port> · Desktop · Sidecar ✓ · tokens/cost ──────
```

---

## 2. Verification Environment

| Item | Value (this session) |
|---|---|
| Host | Windows 11 (WSL2 dev, host-direct verification); macOS source-build dev is covered separately by ADR-026 |
| Build | `cargo-tauri build --no-bundle` (production mode, serves `tauri.localhost`; `beforeBuildCommand` builds the frontend) |
| Frontend | `pnpm --filter desktop build` → bundled into the exe |
| Sidecar | bun-compiled `deskspawn-sidecar-x86_64-pc-windows-msvc.exe` (macOS dev builds produce the `aarch64-apple-darwin` sidecar instead) |
| AI provider | configured provider/model (key stored in the OS keychain) |
| Sidecar port | `<port>` (dynamic; default ≈3009, falls back 3009→3010→… when taken) |
| Preview | local Vite on `localhost:<port>` (dynamic; app switch moves it) |
| CDP | `--remote-debugging-port=<port>` (dev/E2E only; WebView2 binds `::1`, portproxy v4tov6 for WSL access — Windows host only) |
| App data root | `~/deskspawn/` (apps/ · config/ · templates/ · tools/) |

### Build & launch recipe (for reproducible tests)

```bash
# WSL
pnpm --filter desktop build                      # frontend → apps/desktop/dist
cd apps/desktop && bun scripts/build-sidecar.mjs # sidecar exe → src-tauri/binaries (externalBin)
rsync -a --delete --exclude node_modules --exclude .git --exclude target \
      --exclude 'src-tauri/binaries' ./ /mnt/c/Users/<u>/dev/deskspawn-staging/
# Windows (staging): Rust build (tauri.conf.json beforeBuildCommand rebuilds the frontend)
$env:PATH='C:\Users\<u>\dev\tools\bun\bun-windows-x64;C:\Users\<u>\.cargo\bin;'+$env:PATH
Set-Location apps/desktop/src-tauri
cargo-tauri build --no-bundle
# Launch with CDP (dev/E2E only)
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=<port>'
Start-Process ...\target\release\deskspawn-desktop.exe
```

---

## 3. User Flows (Gherkin-style scenarios)

> **Flow ownership:** humans create and manage the app *container* (name,
> registry, switching, deletion); the **AI pipeline creates the app's
> content** (source code, features) through the chat — the generation loop
> (§3.2) is the main flow. The desktop launch does **not** include the
> web-only onboarding (language select / landing page).

### 3.0 Startup & initial state

#### F0. Launch — main screen direct (first run: language select) ✅

```
Feature: Launch (desktop)
  Scenario: App starts into the main screen
    Given the desktop app is launched
    Then the window title contains "DeskSpawn"
    And the toolbar shows: brand, app selector, "New App", model button
    And the chat input (placeholder "Describe the app you want to build...") is visible
    And the status bar shows "Desktop" and "Sidecar ✓"
    And the UI language is the saved setting (config.json `settings.language`),
      defaulting to Japanese (ja)

  Scenario: First run shows the language select (desktop-only)
    Given no `settings` exists in config.json (never saved)
    And no legacy `deskspawn_settings` in WebView2 localStorage
    When the app finishes initializing
    Then the LanguageSelectScreen is shown (Japanese / English)
    When the user picks a language
    Then the language is persisted to config.json (`save_settings` IPC)
    And the main screen appears (the language select never shows again)
```

Verified on the real app: a normal launch renders the main screen directly —
**no landing page** (web-only, `apps/web/src/main.tsx` boot sequence). The
language-select screen appears **only when no settings exist** (first run);
it was reproduced by clearing localStorage + `reset_app_data` (dev-only
command, see below), then choosing Japanese. Clearing localStorage **alone no
longer resets the language** — settings now live in config.json.

#### F0.1 Initial state — no app selected ✅

```
Feature: Empty selection
  Scenario: User opens the app with no app selected
    Given no app is selected (fresh UI state)
    Then the toolbar app selector shows "No app selected"
    And the chat panel shows the guide
      "Creating an app from 'New App' in the toolbar lets you start building it in the chat."
    And the preview panel shows the placeholder
      "The preview appears once you select or create an app"
    And the status bar shows the active AI config (e.g. "Using <provider> <model>")
```

Verified on the real app (after clearing the UI state; the app registry was
**not** touched and the history remained intact — see F9 for storage map).

#### F0.2 First run — zero apps 📝

```
Feature: First run with an empty registry
  Scenario: The app has never created an app
    Given ~/deskspawn/apps/apps.json has no entries
    When the user opens the app selector
    Then the popover shows "No app history yet"
    And a button "Create your first app" starts the create-app flow
```

Specified from implementation (`AppSwitcher` no-history branch). Can be
reproduced in a dev environment with the `reset_app_data` command (debug
build + `DESKSPAWN_TEST_RESET=1`, see "Development-only reset" below) — the
E2E suite uses it in `beforeAll`. Never run it on a machine with real data.

#### F0.3 Last-app auto-restore ✅

```
Feature: Restore last app
  Scenario: The previously selected app is restored on launch
    Given the user selected app X before closing
    When the app is relaunched
    Then app X is selected again (currentApp persisted in config.json)
    And its chat history and preview are loaded
```

Verified via the restart-persistence round trip (see F9).

#### F1. Launch & initial screen ✅

```
Feature: Launch
  Scenario: App starts and shows the main UI
    Given the desktop app is launched
    Then the window title contains "DeskSpawn"
    And the toolbar shows: brand, app selector, "New App", model button
    And the chat input (placeholder "Describe the app you want to build...") is visible
    And the status bar shows "Desktop" and "Sidecar ✓"
    And the page runs with the desktop flag (window.__DESKSPAWN_DESKTOP__ === true)
```

Test notes: toolbar buttons are `div.flex.h-10 button` — `nth(1)` = app
selector, `nth(2)` = New App, `nth(3)` = AI/model. The language select and
landing page are **web-demo-only** and never appear on desktop (F0). The
legacy E2E guard that clicks Japanese / "Start now" when visible is harmless on
desktop (the elements never render).

### 3.1 Human operations — the app "container"

#### F2. App list & switching ✅

```
Feature: App switching
  Scenario: User switches between apps and back
    Given at least two apps exist
    When the user opens the app selector (toolbar nth(1))
    Then a popover lists all apps (name + last-updated date, newest first)
    When the user clicks another app
    Then the toolbar shows the new app name
    And the chat panel loads that app's message history
    When the user switches back
    Then the original app and its history are restored
```

Verified: round trip between existing apps; history follows the selection.

Test notes:
- Popover rows are `div.absolute.left-0.top-full [role="button"]`; the app name
  is the row's `.font-medium` span. **Do not use `hasText` on the row for
  matching** — a date line such as `<M/D HH:MM>` can collide with other app
  names via digit substrings. Match the `.font-medium` text
  exactly, then click `rows.nth(index)`.
- Switching resets session state (messages cleared, then reloaded).

#### F3. Create a new app ✅

```
Feature: Create app
  Scenario: User creates a new app from the toolbar
    Given the main screen is shown
    When the user clicks New App
    Then a dialog appears: heading "Create a new app", field "App name"
    When the user enters a name and clicks Create
    Then the toolbar app selector shows the new name
    And real files are created under ~/deskspawn/apps/<app-id>/ (src/, package.json, …)
    And (desktop) the full-stack template is used (Hono + bun:sqlite, ADR-010)
    When the user clicks Cancel instead
    Then the dialog closes without creating anything
```

Verified: create → toolbar reflects name; real directory with `src/`,
`package.json`, `index.html`, `tsconfig.json`, `vite.config.ts`, `bun.lock`
appeared on disk. Cancel path closes the dialog (covered by the existing E2E).

Test notes: use a unique app name per run (e.g. `SPEC-<timestamp>`) so
repeated runs never collide; clean up by deleting the app afterwards.

#### F8. Delete an app ✅

```
Feature: Delete app
  Scenario: User deletes a non-active app
    Given the app selector is open
    When the user clicks the trash button (title="Delete") on an app row
    Then a confirm dialog appears: "Delete app" / "Permanently delete '<name>'?…"
    When the user confirms (Delete)
    Then the app is removed from the list and its files are deleted
  Scenario: Guard — the active app cannot be deleted
    Given the app is currently selected
    When the user clicks its trash button
    Then the button is disabled (title "The app currently open cannot be deleted…")
```

Verified: switch to another app → delete the test app via the confirm dialog
→ gone from the list and from the registry (`~/deskspawn/apps/apps.json`).

Test notes: delete button = row's `button[title="Delete"]`; the active row's
button is `disabled`. Confirm dialog: text "Delete app" + button "Delete".

#### F10. Export / Import 📝 (spec from implementation)

```
Feature: Backup
  Scenario: User exports an app as a zip
    Given an app exists
    When the user clicks the download button (title="Export") on a row
    Then (desktop) Rust builds a zip in memory and shows a save dialog
    And the zip contains the source files plus deskspawn.json metadata
    And excluded paths (node_modules, .deskspawn, …) are not included
  Scenario: User imports an app from a zip
    When the user clicks Import and selects a .zip
    Then (desktop) Rust extracts it with zip-slip protection
      and registers the app in the registry
```

Not exercised on the real app this session (native file dialogs are not
automation-friendly). Implementation verified by code review: `export_app_zip`
/ `import_app_zip` in `src-tauri/src/commands/apps.rs`, `is_excluded_zip_path`,
`is_zip_entry_safe` (zip-slip guard).

---

### 3.2 AI generation loop — the AI creates the app's content (main flow)

#### F4. AI configuration ✅

```
Feature: AI settings
  Scenario: User opens settings and sees their saved configuration
    Given the toolbar model button (nth(3)) is clicked
    Then a model popover opens (provider/model quick-switch + API-key entry)
    When the user clicks "API key settings" (or "Configure" when unconfigured)
    Then a full dialog opens with heading "API key settings"
    And the provider select shows the saved provider (e.g. openai)
    And the model field shows the saved model
    And (desktop) the description mentions the sidecar proxy
    And the API key is shown as stored in the OS keychain (not as plaintext, no "file" label)
    And if a legacy plaintext key could not be migrated, a warning banner with a retry action is shown
    When the user clicks Cancel
    Then the dialog closes without changing anything
```

Verified: saved provider/model shown as configured, desktop proxy wording
present, Cancel closes the dialog without changes.

Test notes:
- **The AI-config dialog has NO "Close" button** — only Cancel and Save.
  E2E must close it via Cancel (or Escape if Radix handles it); searching
  for a "Close" button silently does nothing.
- The model popover (not the dialog) is closed with a "Close" button — don't
  confuse the two.
- `providerKeyConfigured` shows a "saved in keychain" badge and a "Change" button
  instead of a password input; click Change to reveal the input when testing the
  key field.
- On the web build, saving a new key requires ticking the plaintext-consent
  checkbox (the save button is disabled until then); the "This tab only (do not save)"
  mode skips persistence and keeps the key in memory for the tab.
- The desktop app never writes a plaintext fallback: if the OS keychain is
  unavailable, saving fails and the error is surfaced in the dialog.
- Saving is **not** required for verification — never overwrite the user's
  real keychain config during tests.

#### F5. Chat & AI pipeline ✅

```
Feature: Chat
  Scenario: User sends a message and receives an AI response (real API)
    Given an app is selected
    When the user types a prompt into the chat input
    And presses Ctrl+Enter
    Then the user message appears in the chat
    And an assistant response is streamed in (real provider round-trip)
    And the response contains the expected content (e.g. a token)
    And the status bar updates (tokens / cost / phase info)
  Scenario: Guard — chat requires a selected app
    Given no app is selected
    When the user tries to send a message
    Then an error is shown:
      "⚠️ No app is selected. Create an app from 'New App' in the toolbar, or pick one from the app history."
    And nothing is sent to the AI
  Scenario: Multi-agent pipeline runs tools
    When the prompt requires a tool (e.g. read_file on package.json)
    Then the agent executes the tool (step log visible)
    And a checkpoint snapshot is saved as real files (see F7)
```

Verified: real responses from the configured provider within seconds; tool
execution (`read_file`) with a visible step log; stream completes (status
"done").

Test notes:
- Messages are `[id^="chat-msg-"]`; wait for `before + 2` (user + assistant).
- Real-API timeout: 120–240 s (provider latency); dummy mode (existing
  `e2e/desktop.spec.ts`, `DESKSPAWN_E2E_REAL=0`) skips the response assertion.
- The chat input is a textarea; set it with the native value setter pattern
  and press Ctrl+Enter (send button has `title="Send (Ctrl+Enter)"`).
- Chat requires an app to be selected — guard message
  "⚠️ No app is selected. Create an app from 'New App' in the toolbar, or pick one from the app history."

#### F6. Preview ✅

```
Feature: Preview
  Scenario: The app is shown in a live local preview
    Given an app with generated files is selected
    Then a preview iframe is rendered (URL: http://localhost:<port>)
    And the iframe serves the generated app's UI (title, #root rendered)
    And the status bar shows "Local :<port>"
  Scenario: Preview toolbar
    When the user uses the preview toolbar
    Then device presets (Tablet 768×1024 / Mobile 375×812), zoom (100% reset),
      refresh, maximize and "open in browser" controls are available
```

Verified: iframe serves the generated app at `http://localhost:<port>/`
(app's own `<title>`, `#root` rendered); preview toolbar controls present.

Test notes:
- Preview is **local-only** (sidecar starts Vite on the real app dir) —
  no WebContainer/cloud dependency on desktop.
- A freshly created app may take a while to boot its preview (bun install +
  Vite). For a stable test, switch to an existing app before asserting the
  iframe, or poll for the iframe up to 60 s.
- The iframe is a separate CDP target (`/json` shows `type: iframe`); in
  Playwright it appears via `page.frames()` with a `localhost:5xxx` URL.

#### F7. Checkpoints ✅

```
Feature: Checkpoints
  Scenario: The pipeline auto-saves a checkpoint after tool execution
    Given an AI response that executes a tool
    Then a snapshot of the app source is saved as real files
      at ~/deskspawn/apps/<app-id>/.deskspawn/checkpoints/<uuid>/
    And (UI) an assistant message bound to a checkpoint shows a restore
      affordance ("Restore this checkpoint" tooltip) to roll back
```

Verified (real app): a tool-execution run created
`.deskspawn/checkpoints/<uuid>/` containing the app source (`src/`,
`package.json`, `index.html`, …) — a full snapshot.

Test notes: the restore label is rendered only when an assistant message is
bound to a checkpoint id (UI logic in `ChatPanel`/`ChatMessage`); the on-screen
label is `checkpointLabel` (e.g. CP index) with the tooltip
"Restore this checkpoint". Snapshot excludes ignored dirs (node_modules etc.).

### 3.3 Persistence

#### F9. Persistence across restarts ✅

```
Feature: Persistence
  Scenario: Everything survives an app restart
    Given the app is closed gracefully and relaunched
    Then the app list is restored (registry on disk)
    And the previously selected app is restored
    And its chat history is restored (SQLite chat.db)
    And the AI provider/model selection is restored
    And the preview is running again
```

Verified (restart round trip): the selected app, its chat history, the
AI provider/model, and the local preview are all restored after a graceful
close (`CloseMainWindow`) and relaunch.

Storage map (desktop):

| What | Where | Tech |
|---|---|---|
| App registry | `~/deskspawn/apps/apps.json` | JSON |
| Generated app files | `~/deskspawn/apps/<app-id>/` | real files |
| Chat history | `~/deskspawn/apps/<app-id>/.deskspawn/chat.db` | SQLite (v2 schema: `client_id`, `payload`) |
| Checkpoints | `~/deskspawn/apps/<app-id>/.deskspawn/checkpoints/<uuid>/` | real files |
| AI config | `~/deskspawn/config/config.json` | JSON (`providers`, `lastProvider`, `currentApp`) |
| Language / UI settings | `~/deskspawn/config/config.json` `settings` (desktop, Rust IPC `save_settings`/`load_settings`) / Web: localStorage (`SETTINGS_KEY`) | config.json on desktop; localStorage on web |
| API keys | OS keychain (Windows Credential Manager / macOS Keychain) | OS keychain (Rust IPC) |

### Development-only reset (E2E / spec verification)

The E2E suite (`e2e/desktop.spec.ts`) wipes user data in `beforeAll` and
`afterAll` via the Rust command **`reset_app_data`** so every run starts from a
clean state and leaves nothing behind. ⚠️ **This deletes real data** (app
registry, generated app dirs, chat DBs, UI settings, current app). API keys in
the OS keychain and AI provider config are kept.

Guards (required — accidental data loss is prevented structurally):
- environment variable **`DESKSPAWN_TEST_RESET=1`** (unset → command refuses)

How it is invoked from E2E (WebView2 context): `window.__TAURI_INTERNALS__.invoke('reset_app_data')`.
Never run it on a machine with real data — the E2E suite is **dev-environment only**.

> **App history is NOT in localStorage** — it lives in the registry file
> (`apps/apps.json`), so clearing localStorage does not delete apps
> (verified on the real app, F0.1). WebView2 localStorage holds only light
> UI state (language, route, current-app cache).

### Real-API E2E (optional — developer's own responsibility)

The E2E suite can verify the actual AI generation loop (F5/F6/F7: chat → real
response → preview → checkpoints) against a real provider. This is **optional
and entirely the developer's responsibility**: it uses a real API key and
incurs real cost, and the developer is responsible for storing **and deleting**
the key.

**Prerequisites & policy**
- OS keychain storage is assumed (same path as production). Key save/delete is
  left to the developer.
- Real key + cost + any leakage are the **developer's responsibility**.
  Prefer a **rate-limited / low-quota** key, never a production key.
- **CI must never run real-API E2E** (dummy mode only).
- Recommended cost guard: small model, max-token cap, one generation only.

**Setup (leak-avoidance)**
1. Copy the template: `cp .env.example .env` — `.env` is gitignored, never
   committed, and keeps the key out of shell history.
2. Set in `.env`: `DESKSPAWN_API_KEY=...`, `DESKSPAWN_E2E_REAL=1`,
   `DESKSPAWN_E2E_PROVIDER`, `DESKSPAWN_E2E_ENDPOINT`, `DESKSPAWN_E2E_MODEL`.
3. Load without shell history: `set -a; source .env; set +a`.

**Leak-mitigation (automatic)**
- `playwright.config.ts` disables **trace** when `DESKSPAWN_E2E_REAL=1`
  (key/prompt never written to `trace.zip`).
- `pnpm test:e2e:real` runs the suite then cleans `test-results/` and
  `playwright-report/` via `scripts/clean-test-results.mjs`.
- Desktop never writes a plaintext fallback; legacy `credentials.json` (if any)
  is auto-migrated to the keychain and only ever lived under the user profile.

**Run**
```bash
set -a; source .env; set +a
pnpm test:e2e:real
```

**Post-run (developer's responsibility)**
- Confirm the API key is removed from the OS keychain when done
  (`deskspawn` credential / keyring entry for the provider).
- Delete generated test apps (registry + dirs) or re-run the dummy-mode suite
  which resets to a clean state.

**Full-app generation verification (developer's own agent)**

The E2E suite only checks provider reachability (hello echo). To verify the
actual *app generation loop* (code generation → checkpoints → preview render),
use the helper script (same responsibility & leak rules as above):

```bash
# Default: the script's built-in prompt (fixed in scripts/verify-generate-app.mjs)
node scripts/verify-generate-app.mjs

# Custom prompt (developer's choice)
node scripts/verify-generate-app.mjs "Create a schedule management app"
```

Output is JSON: `{ ok, appId, appName, prompt, aiResponded, codeGenerated,
checkpoints, previewRendered, elapsedMs }`. `ok` requires AI response + code
files; `previewRendered` indicates the Vite dev server actually rendered
(verified on the real app: a generated app was rendered in the preview and its
UI was interactive).

Prerequisites:
- **Run the app as a single instance** — duplicate desktop instances race the
  sidecar and cause spurious `Project has no package.json` errors.
- Preview auto-retry after generation is implemented: if boot
  fails mid-generation (package.json not yet written), PreviewPanel retries
  once generation finishes.
- Generation takes minutes and real cost; retry if the model does not respond
  (provider latency is variable).

## 4. Test-Code Generation Guide

### Selectors that worked on the real app

| Purpose | Selector |
|---|---|
| Toolbar buttons | `div.flex.h-10 button` (`nth(1)` app · `nth(2)` New App · `nth(3)` model) |
| App popover | `div.absolute.left-0.top-full [role="button"]`; name = row `.font-medium` |
| New-app dialog | heading `Create a new app`; input placeholder `e.g. Task management app`; buttons `Create` / `Cancel` |
| Chat input | placeholder `Describe the app you want to build...`; send `Ctrl+Enter` |
| Messages | `[id^="chat-msg-"]` |
| AI config dialog | heading `API key settings` (h2); provider = first `select`; close via `Cancel` |
| Delete | row `button[title="Delete"]` → dialog `Delete app` → button `Delete` |
| Preview iframe | `page.frames()` where url matches `localhost:5\d+` |
| Status bar | body text contains `Sidecar ✓` / `Desktop` / `Local :<port>` |

### Hard-won pitfalls (encode these in generated tests)

1. **No "Close" in the AI-config dialog** — use Cancel. A leftover open
   dialog blocks every later click (z-50 backdrop intercepts pointer events).
2. **`hasText` substring collisions on app rows** — a date like `<M/D HH:MM>`
   can match digits in a name. Match `.font-medium` exactly, click by index.
3. **Active app cannot be deleted** — switch first, then delete.
4. **Fresh app preview is slow to boot** — poll up to 60 s, or test preview on
   an existing app.
5. **Persistent app state across runs** — use unique names/tokens; clean up
   created apps.
6. **`option` elements are hidden when the select is closed** — assert by
   `toHaveValue`/count, not visibility.
7. **Model popover vs config dialog** are different layers — open the popover
   with toolbar `nth(3)`, then "API key settings"/"Configure" for the dialog.
8. **Never overwrite the user's real keychain settings** — verify, then
   cancel; do not press Save with a test key.

> **Cost note (CI policy):** F4/F5/F7 involve a real provider API (personal
> key, token cost). Run those against the real API **only on a local machine**.
> CI must use the dummy mode (existing `e2e/desktop.spec.ts`,
> `DESKSPAWN_E2E_REAL=0`) for UI-flow regression — no network/provider cost.
>
> ### API-level verification points (sidecar)

| Check | Expect |
|---|---|
| `GET /health` (no token) | 401 `Unauthorized` (auth enforced) |
| `GET /v1/models` (no token) | 401 |
| `GET /v1/models` (token + `/api/config` configured) | 200, list of upstream models (OpenAI-compatible proxy) |
| Preview `http://localhost:<port>/` | 200 HTML |

> ⚠️ The 2026-08 audit removed `GET /api/models` and `POST /chat` (SSE) (the frontend's
> shared engine is the live code path; the sidecar was reduced to the `/v1` proxy plus preview/storage only).

CORS/SSRF posture (security review baseline): custom endpoints are proxied via
the sidecar (`/v1` proxy, `x-upstream`), token required, no `Access-Control-
Allow-Origin` for foreign origins. See `docs/adr/004-three-layer-security.md`.

---

## 5. Verification Log

The detailed verification log (date, commit, environment, per-scenario
results) is kept **outside this repository** (local file
`~/hermes-project/deskspawn-verification/…`) so this spec stays free of
one-time test data. All flows marked ✅ were exercised on a production-mode
desktop build via CDP/Playwright automation of the live WebView2.

Out of scope / not exercised: F10 export/import (native dialogs), installer
(NSIS/MSI) runs, first-launch onboarding on a clean profile.

---

## 🇯🇵 Japanese

### Purpose of this document

- It is a **user-perspective functional spec** and a **reference spec for generating test code (E2E/UI tests)**.
- The existing `docs/spec.md` (architecture spec) is unchanged; this document was created as a separate file.
- Verification targets a **production build** on real Windows hardware (Tauri production mode, served from `tauri.localhost`); the actual UI was driven with Playwright (over CDP) and the results recorded.

### Verified user flows

| Flow | Content | Result |
|---|---|---|
| F0 Launch | Straight to the main screen. **The language-select screen is shown only on first launch (language unset)** (saved/configured in config.json means it does not appear); the landing page is web-version only | ✅ |
| F0.1 Initial state | Guide text for the no-app-selected case, preview placeholder, and app history persisting from real files | ✅ |
| F0.2 Zero apps | "No app history yet" + "Create your first app" (specified from the codebase, not reproducible on the real app) | 📝 |
| F0.3 Restore | Auto-restore of the previous app (config.json `currentApp`) | ✅ |
| F1 Launch screen | Title, toolbar, input field, status bar (Sidecar ✓ / Desktop), desktop flag | ✅ |
| F2 App switching | Round trip between existing apps; history follows too | ✅ |
| F3 App creation | Dialog → name → create → reflected in toolbar → real files generated (full-stack template) | ✅ |
| F4 AI settings | Saved provider/model shown, proxy wording, closes with no changes via Cancel | ✅ |
| F5 Chat | Real API response (saved provider, a few seconds), tool execution (read_file, step log) | ✅ |
| F6 Preview | Local Vite iframe, generated app UI rendered | ✅ |
| F7 Checkpoints | Real-file snapshot auto-saved on tool execution (checkpoints/<uuid>/) | ✅ |
| F8 App deletion | Deletion via the confirm dialog, guard against deleting the selected app | ✅ |
| F9 Persistence | App list, chat, AI settings and preview restored after restart | ✅ |
| Auth | /health and /v1/* return 401 without a token (sidecar auth working) | ✅ |

Note: the concrete verification record (date, commit, environment, per-scenario
results) is not included in this spec; it is split out into a local verification log
outside the repository. Verification that uses the real API (F4/F5/F7) is limited
to the local real machine, and CI runs only the dummy mode (`DESKSPAWN_E2E_REAL=0`).

### Key points when generating test code

1. There is no "Close" button in the AI settings dialog → close with "Cancel" (an E2E that looks for "Close" gets no response, the dialog stays, and every later click is blocked by the backdrop)
2. Matching app-list rows with `hasText` lets the digits of the date (e.g. `<M/D HH:MM>`) collide with the app name → exact match on `.font-medium` + click by index
3. The selected app cannot be deleted (guard) → a delete test must switch to another app first
4. The preview right after creation takes time to boot (bun install) → verify the preview on an existing app, or poll for 60 seconds
5. Real-machine state persists between runs → make the app name and the verification token unique every time, and delete the created app to clean up
6. The API key is already saved in the keychain → verification is "confirm and cancel" only (do not overwrite the real key with the save button)
7. The desktop launch shows the language-select screen **only on first run (language unset)** (when config.json has no `settings`). Once configured it goes straight to the main screen (language from `settings.language`, ja default). The landing page is web-version only
8. App history is not in localStorage (the real file `apps/apps.json`); UI settings (language/theme etc.) are in config.json → clearing localStorage does not erase them (verified on the real machine). The initial screens for "zero apps" and "language unset" can be reproduced with the development-environment-only command `reset_app_data` (debug build + `DESKSPAWN_TEST_RESET=1`, run in the E2E beforeAll). ⚠️ It deletes real data, so development environment only
9. **Real-API E2E (`DESKSPAWN_E2E_REAL=1`) is the developer's own responsibility** (including cost and leakage). OS keychain storage is assumed; saving/deleting the key is left to the developer. Manage the key in `.env` (gitignored) and never type it straight into shell history. In real-API mode Playwright's trace is automatically off (`playwright.config.ts`), and after the run `pnpm test:e2e:real` cleans test-results. Real API is not allowed in CI (dummy only). For details see "Real-API E2E" in the English main body
10. **Full verification of real app generation** (code generation → checkpoints → preview render) uses `node scripts/verify-generate-app.mjs` (the prompt is variable via an argument; the default is the fixed prompt inside the script). ⚠️ Launch the app as **1 instance** (multiple instances race the sidecar and cause a spurious `Project has no package.json` error). If the preview boot fails during generation it **retries automatically after generation finishes** (PreviewPanel already fixed). Verified on the real machine ✅: the generated app was rendered in the preview and even UI operations (adding a task etc.) worked
