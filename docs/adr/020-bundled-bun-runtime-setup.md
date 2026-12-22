# ADR-020: Bundled bun implementation and first-run environment check (implements ADR-011)

## Status
accepted (implements ADR-011 and changes the first-run deployment approach to "use the bundled binary directly")

> Cross-reference only — this decision is unchanged: the first-run prerequisite list is now host-OS dependent
> (Bun on every platform, WebView2 on Windows only). See ADR-026 for the platform-aware check and the
> Windows-only automatic-setup guard.

> The implementation lands in parts. Of this ADR, **items 1 and 2 (bundling and resolution order) are in a preceding PR**,
> and **items 3 and 4 (first-run environment check UI and restricted IPC) are in a follow-up PR**.

## Context

ADR-011 decided to "bundle bun.exe with the app and deploy it to `~/deskspawn/tools/bun/` on first
launch", but **the implementation did not exist** (there is no deployment code in the repository, and
the sidecar resolution order was only the three stages `BUN_PATH` → `PATH` → development layout). As a result, the
distributed build **implicitly assumed that bun was installed on the user's PC**.

In this state, the first thing a non-engineer user runs into is an experience like the following.

- Generation succeeds, but when starting the preview only an error string such as
  `Bun executable not found…` appears (with no idea what to do about it).
- The old `EnvCheckScreen` (a list of missing tools plus a one-click winget install UI) was deleted in 2026-06, and only
  the i18n `env.*` keys (28 keys for ja/en) and Rust's `check_environment` (detects Node.js only) /
  `check_winget` remain as **unused leftovers**.
- The install-side IPC `install_with_winget` was removed during a security audit as an RCE surface that
  could execute arbitrary packages (it cannot easily be restored).

In addition, winget's `Oven-sh.Bun` is a **portable (zip) installer** that creates a link in
`%LOCALAPPDATA%\Microsoft\WinGet\Links`, so **it is not reflected in the PATH of an already running
app process right after installation** (a restart is required).

## Decision

1. **Bundle bun.exe as a Tauri `externalBin`.**
   At build time `scripts/fetch-bun.mjs` fetches the official zip of the pinned version (1.3.14),
   verifies the SHA256, and places it at `src-tauri/binaries/bun-<target-triple>[.exe]`
   (`binaries/` is gitignored. Fetching is idempotent, and `--check` performs presence verification only).
2. **Unify the runtime resolution order**: `BUN_PATH` → bundled (same directory as the executable) → `PATH` →
   `~/.bun/bin` → winget Links → development layout. Resolution is **performed by Rust and passed as
   `BUN_PATH` when launching the sidecar** (so it works without waiting for the winget PATH propagation lag).
3. **Put an environment check screen on first launch (desktop only)**. The list shows
   **only bun and WebView2**, and build-only tools (Node.js / pnpm / rustup /
   VS Build Tools) are **not displayed** (they would give users unnecessary anxiety, and are not actually used).
   The order is "language selection → environment check → AI settings → main", and if everything is OK it advances automatically.
4. **Installing via winget is a fallback** (only when the bundled copy is missing or broken).
   The IPC restricts `kind` to an **enum (bun | webview2)**, the package ID is a constant inside Rust,
   and execution uses a fixed argument array with no shell. **Do not revive an IPC that accepts arbitrary packages**.
5. Screen text reuses the existing i18n `env.*` keys, with both ja and en provided. Detection results
   show the origin as "bundled / PATH / not found", and on install failure a manual link and a copyable
   command are presented.

## Alternatives Considered

- **winget only (no bundling)**: the installer size does not grow, but the first run requires a ~100MB download,
  a mandatory network, a wait of tens of seconds, and handling of the PATH propagation lag, which is weak as a
  first-run experience for non-engineers.
- **ADR-011's "deploy to `~/deskspawn/tools/bun/` on first launch"**: adds a recovery path for deployment failure and
  doubles disk consumption (bundled copy plus deployed copy). Running the bundled binary directly is sufficient, so it is not adopted.
- **Only adding to PATH (current behavior)**: does not work at all in an environment without bun.
- **Reviving the old `install_with_winget` (arbitrary packages)**: rejected because it becomes an arbitrary code execution surface (replaced by the restricted IPC in item 4).
- **Making generated app preview independent of bun**: the generated artifacts assume `bun install` / `bun run dev`,
  and replacing that would be a design change on the scale of a separate ADR.

## Consequences

- **First-run experience**: users can reach the preview without installing anything (works offline too).
- **Size**: the installer grows by about 40MB (bun.exe is about 98MB, compressed). The same applies to MSIX/MSI/NSIS.
- **Updates**: updating the bundled bun is done per release by changing the version pin and updating the hash in `fetch-bun.mjs`.
- **Security**: the new install IPC only enumerates kind, with the package ID and arguments fixed in code.
  The only executor is winget. No path is created where arbitrary strings from the UI reach an execution surface.
- **Maintenance**: because Rust passes `BUN_PATH`, the resolution logic on the sidecar side is limited to
  a "fallback for Web/dev execution" (not a duplicate implementation but an insurance policy with a different priority order).
- **Not covered**: the Web version (for evaluation) is unaffected. macOS distribution remains unavailable due to signing constraints.
