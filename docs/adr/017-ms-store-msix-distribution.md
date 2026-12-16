# ADR-017: Microsoft Store distribution (MSIX full package)

## Status
accepted

## Context

DeskSpawn is a Windows desktop app (Tauri v2), and in addition to GitHub Releases (NSIS/MSI) we chose the Microsoft Store as a distribution channel.

The Store accepts both the MSIX/Appx and the EXE/MSI formats.

- The **EXE/MSI method** requires a versioned HTTPS Package URL (own CDN) and Authenticode code signing. This project has not purchased a signing certificate and does not have a distribution CDN, so meeting these two preconditions would have required additional cost and operations.
- With the **MSIX method**, the Store automatically re-signs the submitted package, and the Store side also provides the distribution hosting. On the other hand, all of the payload (the main exe, the sidecar, the assets) must be bundled, and the responsibility remains with us to verify the sidecar file-naming rules (both the generic name and the target-triple name are required) and the WebView2 preconditions.

MSIX has normal packages and sparse packages. A sparse package bundles only the identity and does not include the body, so it cannot be used for Store distribution.

## Decision

1. **Adopt the MSIX full-package method as the distribution format**, and generate the package with the `winapp` CLI's `winapp pack`. Use the full package created by the normal `winapp init`; do not use sparse.
2. **Make the 3 identity values (Name / Publisher / PublisherDisplayName) exactly match the values reserved in Partner Center.** Manage the manifest in the repository as the single source of truth at `apps/desktop/store/msix/Package.appxmanifest`, and do not place copies of the values in documentation.
3. **Use 4-digit MSIX versions (`X.Y.Z.0`)**, derived mechanically from the repository's single version (3-digit SemVer). `scripts/build-msix.mjs` rewrites the manifest version, collects the payload, and calls `winapp pack`, and the manifest is included among the targets of `scripts/set-version.py` and `scripts/check-versions.mjs` so that consistency is verified.
4. **Disable Tauri's updater in the Store version** (disable it when the package identity is detected, and unify updates in the Store). The GitHub Releases version keeps its own updater as before.
5. Make staging an **allowlist approach**, and do not let anything other than the manifest and the tiles in `Assets/` (backup directories and the like) get mixed into the package. Prevent contamination with a regression test.

## Alternatives Considered

- **EXE/MSI method (including submitting a standalone EXE)**: rejected because it requires securing a code signing certificate (including the free tier for OSS) and an own CDN, and the operational cost does not pay off at this stage. That said, it is a fact that the Store accepts this format, so there is room for reconsideration if we have a CDN and signing in the future.
- **MSIX sparse package**: rejected because it contains only the identity and no body files, so it cannot be used for distribution.
- **Enable the self-updater in the Store version too**: rejected because it would duplicate the updates managed by the Store and the update paths would conflict.
- **Prepare a separate identity just for the Store**: rejected because an app with the same name would sit side by side on the same machine, causing confusion for users.
- **Transcribe the manifest into documentation and manage it there**: rejected because the values would be managed in two places and diverge. The manifest is the sole definition.

## Consequences

- Purchasing a code signing certificate is no longer necessary, and the Store provides the distribution hosting. Users can obtain it from the Store, and no SmartScreen warning appears.
- Every update requires repackaging and submitting the MSIX (distribution and updates are handled by the Store).
- The manifest version is 4-digit and **must be monotonically increasing**. Include it among the targets of the bulk version update and the consistency check.
- Missing payload (body, sidecar, assets) surfaces as a launch failure, so this is guaranteed by the staging allowlist and its tests.
- The Store version and the GitHub Releases version have different update paths (presence or absence of the self-updater). This needs to be distinguished in user-facing explanations.
- As mandatory local verification before submission, install the MSIX on a real machine and check the UI, the preview, the chat, the sidecar health, and the "Store mode (updater disabled)" log line.
- Track record: 0.5.0 was submitted and published with this method and registered as an x64-only distribution.

## References

- Update procedure: `docs/store-update-runbook.md`
- Packaging definition: `apps/desktop/store/msix/`
- Generation script: `scripts/build-msix.mjs`
