# ADR-027: Runtime flow verification across the cross-origin preview iframe (desktop)

## Status

proposed

## Context

ADR-023 added the `run_flow_test` gate: the engine clicks and types inside the preview, then asserts
counts, text, sums and non-blank content. Its implementation in `packages/shared/src/engine/tool-executors.ts`
assumed a same-origin preview iframe and read `iframe.contentDocument` directly.

That assumption holds on the web build, where the preview is served from the same origin. It does not hold
on the desktop build: the shell is served from `http://tauri.localhost` while the preview is the generated
app's Vite dev server on `http://localhost:<5174..5179>`, started by the sidecar. `iframe.contentDocument`
is therefore `null` and `runFlowTest()` returned `{ ran: false, notes: ['preview iframe not available'] }`
before its first step. On the desktop product the gate reported `not-run` for every generated app
(reported as #279), so the end-of-pipeline behaviour check silently covered nothing.

Candidates that were rejected:

- **Drive the preview through WebView2 CDP from Rust.** Requires a new direct Rust dependency
  (`webview2-com`) that the repository dependency policy reserves for human approval, cannot be compiled
  or tested in the Linux/WSL development environment, and would need the flow semantics (target
  resolution, native value setter, assertion rounding) re-implemented outside the shared engine.
- **Expose a CDP port on the embedded WebView2 and drive it from the sidecar.** It would ship a debugging
  endpoint open to every local process in the product, weakening isolation for a test-only feature.
- **Serve the preview under the shell origin.** Vite's generated app config resolves `@` through
  `__dirname`; wrapping the config from another directory silently breaks that alias, and proxying Vite
  plus its HMR websocket duplicates the dev server.

## Decision

1. **The flow test runs inside the preview page through a fixed harness script.** The sidecar already
   patches the generated app's `vite.config.ts` before starting its dev server. It now also writes
   `deskspawn-flow-harness.plugin.mjs` into the generated app root and adds it to the `plugins` array
   (idempotent, marker `deskspawn-flow-harness`). That plugin is `apply: 'serve'`, so a production build
   never sees it, and it is plain app-root content so exported apps keep a resolvable import (both export
   paths exclude `.deskspawn/`). It serves the harness script at `/__deskspawn/flow-harness.js` and
   injects a classic `<script src="/__deskspawn/flow-harness.js"></script>` at head-prepend (not a module
   script at the end of the body), so the harness installs its message listener and console capture before
   the generated app's entry module runs. When the config cannot be patched safely (a symlinked
   `vite.config.ts`, a foreign or differently-named import of the plugin module, a local
   `flowHarnessPlugin` binding, or no `plugins` array outside comments/strings), the patcher leaves the
   file untouched and logs a warning; flows for that app then report `not-run` after the timeout.
2. **The harness is fixed code, never model output.** It mirrors ADR-023's executor semantics: selector or
   `text=` target resolution over buttons and links, `.click()` or a synthetic `MouseEvent`, typing through
   the native value setter followed by `input`/`change`, two animation frames plus a 60ms settle, `count` /
   `text-contains` / `sum` / `not-blank` assertions retried up to three times 150ms apart, and the preview's
   captured console errors appended to the notes. Payloads over 10 steps or 10 assertions are rejected.
3. **Transport is `postMessage` with origin and source pinning.** The shell sends
   `{ source: 'deskspawn-shell', type: 'flow-request', id, steps, assertions }` to the iframe window with
   `targetOrigin` set to the origin of the iframe's `src` (never `'*'`), with every string field clamped to
   500 characters. It accepts a reply only when `event.source` is the iframe window, `event.origin` matches
   that origin, the payload is `{ source: 'deskspawn-flow-harness', type: 'flow-result' }` with the same id,
   and the booleans and arrays have the expected shapes (strings clamped to 500 characters). While the
   preview is still loading the shell re-sends the request every 400ms until the 15s timeout.
   The harness accepts a request only from its parent AND only when `event.origin` is one of the desktop
   shell origins (`tauri://localhost`, `http(s)://tauri.localhost`, and the desktop dev origin on port
   5173 — the same constant drives CORS in `server.ts`, which additionally keeps the web E2E origin on
   5178; the harness list deliberately excludes ports 5174..5179 because that band is where generated-app
   previews bind). It replies with `targetOrigin` set to that `event.origin` — there is no `'*'` fallback,
   an unlisted origin gets no reply. It validates every step and assertion's types and lengths before
   accepting (and rejects ids over 100 characters), ignores request ids it has already accepted or is
   currently running (kept in memory and in `sessionStorage`, so a preview reload cannot re-run them), and
   answers a request with a different id while another is running with `notes: ['flow harness busy']`
   (the shell ignores a busy note and keeps waiting). The harness also installs its own console/error
   capture into `window.__deskspawn_errors` when the shared `detectIframeErrors()` could not (it bails out
   on a cross-origin iframe), keeping warnings in a separate `__deskspawn_warnings` list so notes carry
   console errors only. The shell serializes its own bridge calls, rejects an out-of-range payload
   immediately with `notes: ['flow payload rejected']` instead of waiting for the timeout, and clamps every
   string field to 500 characters.
4. **Same-origin stays on the direct path.** `runFlowTest()` keeps reading the iframe directly when
   `iframe.src` shares the shell origin; it switches to the bridge only on the desktop build AND when the
   origin differs or the `contentDocument` access fails, so the web build is unchanged.
5. **Failure is honest.** No harness reply within 15 seconds yields
   `{ ran: false, notes: ['preview flow harness did not respond'] }`; a missing or non-HTTP iframe src
   yields the existing `preview iframe not available` shape. Either way the gate stays `not-run` and the
   pipeline summary keeps reporting that runtime behaviour was not verified. The config patch is
   re-applied at dev-server start, on `/api/preview/sync` (posted by the desktop preview manager before
   each reload/error check) and after `/api/checkpoints/restore`, so a coder rewrite of `vite.config.ts`
   or a checkpoint restore is re-patched, and the plugin file is refreshed even when the config is already
   patched.
6. **The gate trusts the page under test.** Model-authored code runs in the same document as the harness,
   so it can observe a request and post a forged `flow-result` itself. This cannot be prevented in-page;
   the flow gate is an honest signal for cooperative generated apps, not a defence against adversarial
   generated code. ADR-023's rule that model output never becomes executed test code still holds.
7. **`not-blank` honours its selector and boolean expectation in both execution paths.** With a selector it
   reads the trimmed `value` of an `input`/`textarea`/`select` or the element's `textContent`, fails with
   `actual: undefined` when the element is missing, and treats `expected: false` as requiring an empty value
   (omitted/true requires non-empty); without a selector it keeps reading the document body. The pipeline
   summary gives the runtime flow verdict (`current` / `failed`) precedence over the tool-error notice,
   appending the tool-error line as a secondary line when tool steps errored. An empty or `about:blank`
   iframe `src` yields `preview iframe not available`, never a same-origin pass/fail.

## Consequences

Improves: the ADR-023 gate actually executes on the desktop product, with no new dependency, no new
process, no debug endpoint and no Rust change; the shell-side bridge is a pure TypeScript function covered
by unit tests, so the cross-origin path is testable without a Windows build.

Worsens: the harness duplicates roughly 150 lines of DOM-walking semantics that also exist in the shared
engine, because the sidecar's TypeScript project cannot import the shared package (separate `rootDir`, no
DOM lib). The two copies are pinned by mirrored tests and a protocol-constant contract test; any change to
target resolution or assertion semantics must be applied to both `packages/shared/src/engine/tool-executors.ts`
and `apps/desktop/sidecar/src/flow-harness.ts`. The generated app gains one infrastructure file at its root.
A frame parent with an allowlisted shell origin can still drive the harness, and the page under test can
forge a result (see decision 6); both are accepted as dev-time surfaces for cooperative apps.

Out of scope: screenshots across the cross-origin iframe (`html2canvas` cannot read it) and the unmounted
iframe cascade tracked in #280.
