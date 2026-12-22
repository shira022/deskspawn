# ADR-019: Keep the Tauri updater disabled until signing keys are available

## Status

accepted (2026-10-23)

## Context

`apps/desktop/src-tauri/tauri.conf.json` configures `plugins.updater` (`pubkey` and
`endpoints`), and `src/lib.rs` ran `updater.check()` at startup.
On the other hand, `bundle.createUpdaterArtifacts` was never set, so the release workflow produced
neither `.sig` files nor updater archives.

Measured (release assets for v0.5.0 / v0.5.1):

- The artifacts are only `*.msi` / `*-setup.exe` / `*.deb` / `*.rpm` / `*.AppImage`
- `.sig`, `*.AppImage.tar.gz`, and `*.app.tar.gz` do not exist
- The `updates.json` referenced by `endpoints` is not served (HTTP 404)

With this combination, an update check cannot structurally ever succeed. From the user's
perspective it looks like "there is auto-update" while it never works, and a warning is logged on
every start. The Microsoft Store (MSIX) version skips the updater itself based on the `packaged`
check, and this path is maintained as the intended design (ADR-017).

## Decision

**Remove the updater configuration (`plugins.updater`) from `tauri.conf.json`, making the startup
check a "nothing to do because there is no configuration" state.** The plugin registration and the
`tauri-plugin-updater` dependency stay in the code (removing them is separate work; it requires
compile verification on real Windows hardware, so it is kept apart from the configuration change).

Conditions for re-enabling (all must be met):

1. Generate a signing key with `tauri signer generate` and register the private key in the
   repository secrets (`TAURI_SIGNING_PRIVATE_KEY` / `..._PASSWORD`)
2. Enable `bundle.createUpdaterArtifacts: true`
3. Set the public key in `plugins.updater.pubkey` and, in `endpoints`, the URL of an
   `updates.json` that is **actually served**
4. Provide a pipeline (static hosting) that updates `updates.json` after a release

As a regression guard, `scripts/desktop-updater-config.test.mjs` was added.
When `plugins.updater` is present it requires `createUpdaterArtifacts: true`, non-empty
`endpoints`, and a non-empty `pubkey`, so a "configured but not working" state fails the
test.

## Consequences

Upside:

- No more access to a nonexistent update endpoint on every start (cleaner in terms of privacy and logs)
- The explanation cost of "a feature that should work doesn't work" disappears
- The preconditions for re-enabling are documented in the ADR and tests, preventing a half-configured state

Downside / trade-offs:

- Automatic updates for the NSIS build cannot be offered for the time being (updates happen via manual download)
- The design where the Store build and the NSIS build use different update paths (ADR-017) is maintained

## Implementation notes (added 2026-10-23: regression and fix)

The initial implementation (#202) only went as far as "just drop the configuration", so with the
plugin registration still in place, real Windows hardware **panicked immediately after startup**.

```
Failed to setup app: error encountered during setup hook: failed to initialize plugin `updater`:
Error deserializing 'plugins.updater' within your Tauri configuration: invalid type: null, expected struct Config
```

`cargo check` / `cargo test` / vitest all passed green, so CI could not detect it
(plugin initialization only runs at runtime). Ultimately #206 removed the following:

- Registration of `tauri_plugin_updater::Builder` and the startup `handle.updater()` check
- The `tauri-plugin-updater` crate (286 lines of transitive dependencies also disappeared from `Cargo.lock`)
- Binary size 23,332,864 B → 21,076,480 B (-2.26MB)
- `is_packaged()` is kept for re-enabling with `#[allow(dead_code)]` plus its tests

**Lesson**: when removing a Tauri plugin configuration, remove the registration side (Rust) at the
same time. The CI Rust job does not run plugin initialization, so this kind of regression can only
be caught by launching on real hardware (or by confirming startup after `tauri build`).

---
