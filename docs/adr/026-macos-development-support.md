# ADR-026: Support macOS development without macOS distribution

## Status

proposed

## Context

DeskSpawn is distributed as a native desktop app for Windows (an MSIX full package through the Microsoft Store, ADR-017, plus unsigned installers on GitHub Releases) and Linux (`.deb` / `.AppImage` on GitHub Releases); the release workflow publishes both today. macOS distribution is unavailable: ADR-020 records that it is blocked by signing constraints, and the release workflow keeps its macOS entries commented out until a code-signing certificate exists because an unsigned build would trip Gatekeeper (signing is also discussed in ADR-017 and ADR-019). Building from source on macOS nevertheless already works: the Tauri configuration declares a macOS bundle target, the keychain crate is built with `apple-native`, and both the sidecar and the bundled Bun runtime can be produced for `aarch64-apple-darwin`.

Two gaps make the repository *look* Windows-only to Mac contributors. The first-run environment check always evaluates the Windows-only WebView2 runtime, which can never be detected on macOS, so the Start button stays disabled and a fresh checkout cannot reach the main UI. CI has no macOS job, and documentation and metadata still describe the product as a Windows native app. None of this is a licensing constraint; it is a combination of a platform-specific first-run flow, missing CI coverage and stale wording.

## Decision

Support macOS as a first-class development and source-build platform without adding macOS distribution; the existing Windows and Linux distribution stays unchanged.

- The first-run environment check evaluates only prerequisites relevant to the host OS. Windows keeps WebView2 detection and winget-based auto setup; macOS and Linux report only Bun.
- Automatic setup is exposed to the UI only where it is applicable; on other platforms the user gets a manual-install path instead of a disabled winget button.
- CI verifies the desktop build chain on a pinned macOS arm64 runner in addition to the existing Windows Rust job, which is retained because it catches Windows-only dependency regressions.
- Documentation and crate metadata state the macOS development path explicitly without promising a macOS installer.

This amends the first-run prerequisite list recorded in ADR-020: that list is now host-OS dependent rather than always Bun and WebView2. ADR-020 stays accepted with its decision unchanged; a non-semantic cross-reference there directs readers to this ADR.

Signing, notarization, updater signing keys and macOS installers remain out of scope and continue to be governed by ADR-017, ADR-019 and ADR-020. No existing accepted ADR is rewritten.

## Consequences

- Mac contributors can build the desktop app from source with `scripts/bootstrap.sh` (full source build), or with `scripts/bootstrap.sh --dev`, which prepares dependencies, frontend and sidecar and then prints the `pnpm --filter desktop tauri dev` command to launch. The same dev command can be run directly. Neither needs a signing certificate.
- No unsigned macOS artifact is published, so Gatekeeper is never involved; a packaged macOS app remains a future decision with its own ADR.
- The shared first-run UI must treat its prerequisite list as OS-dependent and must not assume WebView2 exists on every desktop host.
- CI gains one macOS job. Standard hosted runners are free for public repositories, though macOS runners queue and compile more slowly, so pull-request feedback may take longer.
- Intel macOS is not supported yet: CI and `scripts/fetch-bun.mjs` cover only the pinned `darwin-arm64` Bun asset, so a source build on an Intel Mac fails at the bundled-Bun step.

## Related decisions

- ADR-006: desktop revival and monorepo
- ADR-017: Microsoft Store distribution (MSIX full package)
- ADR-019: updater disabled until signing
- ADR-020: bundled bun runtime and first-run environment check
