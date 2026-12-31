# Microsoft Store Update Runbook (MSIX full package)

DeskSpawn is published to the Microsoft Store as an **MSIX full package** (rationale for the decision: ADR-017).
This document is the procedure for "submitting the next version to the Store", laying out the repository-side commands and the Windows-side work in order.

- Package definition (Identity, tiles): `apps/desktop/store/msix/`
- Staging + pack: `scripts/build-msix.mjs`
- Target platform: **x64 only** (arm64 is not submitted)

> ⚠️ **Submit (send) operations are outward-facing actions**. Generating the package and local verification may be automated,
> but "Submit for review" in Partner Center must always be performed by a human.

---

## 0. Prerequisites (Windows host side)

| Tool | Purpose |
|---|---|
| Rust (MSVC target) + VS Build Tools | Building the Tauri application itself |
| `cargo install tauri-cli --locked` | `cargo-tauri build` |
| Bun | Sidecar build and preview |
| `winapp` CLI (`winget install microsoft.winappcli --source winget`) | MSIX staging initialization and pack |

The package definition itself is in the repository, so there is no need to redo `winapp init`.

---

## 1. Fix the version (WSL)

```bash
python3 scripts/set-version.py X.Y.Z          # The manifest Version is automatically converted to X.Y.Z.0

# ⚠️ deskspawn-desktop in Cargo.lock is out of scope (intentional). Make cargo re-verify dependency resolution:
#    If you forget this, check-versions.mjs will always FAIL on the Cargo.lock mismatch.
(cd apps/desktop/src-tauri && cargo update -p deskspawn-desktop)

node scripts/check-versions.mjs               # whether every definition site agrees
```

- The MSIX version **must be 4 digits and monotonically increasing** (the Store rejects otherwise). Always bump Z in `X.Y.Z`.
- The targets include root / web / desktop / sidecar / `packages/*` / `tauri.conf.json` /
  `Cargo.toml` / `Cargo.lock` / `apps/desktop/store/msix/Package.appxmanifest`.

## 2. Run the frontend and the gates (WSL)

```bash
pnpm --filter desktop build                   # Tauri's frontendDist (apps/desktop/dist)
pnpm test:scripts                             # unit tests for the scripts (including build-msix / check-versions)
pnpm exec eslint .                            # passing condition is 0 errors (warnings are tolerated)
pnpm --filter web test                        # unit tests for shared code
```

On Windows we use an override that empties `beforeBuildCommand` (`{"build":{"beforeBuildCommand":""}}`), so
**always build the frontend on the WSL side and carry the dist over**.

## 3. Sync to Windows staging (WSL → host)

The source of truth is on the WSL side; the host side is an rsync mirror. If you forget the exclusions, staging-only
artifacts get deleted, or conversely the sidecar disappears and later steps fail.

```bash
rsync -a --delete --exclude node_modules --exclude .git --exclude target \
      --exclude "apps/desktop/src-tauri/binaries" \
      <repo>/ <staging>/
rsync -a apps/desktop/dist/ <staging>/apps/desktop/dist/     # dist is synced separately by overwrite
```

## 4. Build on the Windows side (host)

```powershell
# Always kill running instances (if the exe is locked, only the final copy fails)
Get-Process | Where-Object { $_.ProcessName -match 'deskspawn' } | Stop-Process -Force

# Sidecar (put bun and .cargo\bin on PATH. cwd is apps/desktop)
$env:PATH = 'C:\Users\<user>\dev\tools\bun\bun-windows-x64;C:\Users\<user>\.cargo\bin;' + $env:PATH
Set-Location 'C:\Users\<user>\dev\deskspawn-staging\apps\desktop'
bun scripts/build-sidecar.mjs

# Tauri application itself (cwd is src-tauri. For verification purposes use --no-bundle to skip bundle generation)
Set-Location 'C:\Users\<user>\dev\deskspawn-staging\apps\desktop\src-tauri'

# The override that empties beforeBuildCommand **does not exist in the repository** (a file created manually in staging).
# It disappears on every rsync --delete, so recreate it each time right before the build.
#   ⚠️ Inside PowerShell single quotes you can write `"` as-is (writing `\"` leaves the backslash and produces invalid JSON).
Set-Content -Path 'tauri.build-override.json' -Value '{"build":{"beforeBuildCommand":""}}' -Encoding UTF8

C:\Users\<user>\.cargo\bin\cargo-tauri.exe build --no-bundle --config tauri.build-override.json
```

## 5. Stage and pack the MSIX

```bash
# Repository root (either WSL or Windows is fine). Staging only:
node scripts/build-msix.mjs

# Check the emitted winapp pack command, then run through pack:
node scripts/build-msix.mjs --pack              # generate a self-signed certificate and sign
node scripts/build-msix.mjs --pack --no-sign    # for Store submission (the Store re-signs)
```

What gets generated:

```
apps/desktop/src-tauri/target/msix-stage/            # manifest (version already rewritten) + Assets + payload
apps/desktop/src-tauri/target/msix-stage/<Name>_<X.Y.Z.0>_x64.msix
```

- The payload is the main exe plus the sidecar (**both names**: `deskspawn-sidecar.exe` and `deskspawn-sidecar-x86_64-pc-windows-msvc.exe`).
- Staging uses an **allowlist approach** (only the manifest and `Assets/*.png`). Do not let backup directories etc. get mixed in.
- The output .msix is **always pinned inside the stage destination via `--output`** (it does not depend on winapp's default "output to the current directory").
  After running `--pack` the script verifies the output's **existence** (exit 1 if missing); size is display-only
  (no pass/fail judgement).

### Measurements (2026-10-16 / winapp 0.7.1 / WSL's node v26)

- **In this environment node exists only in WSL and winapp only in Windows**. Even so, the three lines above
  can be run as-is from the repository in WSL: in a non-Windows environment the script **directly spawns** `winapp.exe`
  (verified in practice that it resolves via the WSL interop PATH; PowerShell is not used),
  passing a Windows-style path converted from `/mnt/c/...` to `C:\...` in argv.
- pack produced an MSIX of **about 9 seconds / 85.9 MiB** from a 214.4 MiB stage (`--no-sign`).
- **Byte-identity of the whole `.msix` is not guaranteed** (measured: re-running from the same stage gave `90,071,452` →
  `90,071,456` bytes). The differences are only zip timestamps and the `<File>` enumeration order in `AppxBlockMap.xml`;
  **the hashes of the payload, manifest, and assets all match**. Verify reproducibility by
  "stage contents (allowlist + manifest version) and payload md5 match", not by comparing whole-file hashes.
- If the stage destination is somewhere Windows cannot see (`/home/...` etc.), `--pack` exits 1 with
  "cannot pack because the stage directory is not in a location visible from Windows (/mnt/<drive>/...)".
- Running it in a repository with no payload (e.g. a source tree that exists only on the WSL side) prints two lines
  per missing item (target path and generation command) plus one closing line, then exits 1
  (measured: 2 missing items → **5 lines**, failing **without deleting the old stage**).
  → **Run pack on the Windows copy that has the build artifacts (e.g. `C:\Users\<user>\dev\deskspawn-staging`)**.
- No elevation needed (a `--no-sign` pack does not trigger UAC).
- **`winapp.exe` may not be resolved from the WSL interop PATH** (measured 2026-12-31: the script exits 2
  saying it cannot resolve `winapp.exe` from the WSL PATH). `winapp.exe` from winget lives in
  `C:\Users\<user>\AppData\Local\Microsoft\WindowsApps`, so add that directory to PATH for the invocation:
  `PATH="$PATH:/mnt/c/Users/<user>/AppData/Local/Microsoft/WindowsApps" node scripts/build-msix.mjs --pack --no-sign`.

## 6. Local on-device verification before submission (Windows)

1. Trust the certificate in an elevated PowerShell (**install it in the Machine store**; CurrentUser is ignored):
   `Import-Certificate` into both `Cert:\LocalMachine\TrustedPeople` and (because it is self-signed) `Cert:\LocalMachine\Root`.
   Also enable developer mode (`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock`).
2. `Add-AppxPackage -Path <msix>` → check `InstallLocation` with `Get-AppxPackage -Name <Identity Name>`.
   ⚠️ The **`--no-sign` Store artifact cannot be installed this way**. For on-device verification of the
   submission build, register the stage in dev mode instead: copy `msix-stage\*` to a folder outside the repo,
   remove the `.msix` from it, rename `Package.appxmanifest` to `AppxManifest.xml`, then
   `Add-AppxPackage -Register <folder>\AppxManifest.xml` and confirm
   `Get-AppxPackage -Name shira022.DeskSpawn` reports the new version and `Status : Ok`.
   Env vars set with `[Environment]::SetEnvironmentVariable(..., 'User')` do **not** reach a process launched
   from the same PowerShell session; set `$env:...` in-process or launch from a fresh shell.
3. Launch with CDP enabled and confirm there is **only one instance**:
   ```powershell
   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--remote-debugging-port=9222'
   Start-Process "<InstallLocation>\deskspawn-desktop.exe"
   ```
4. **There is no updater log line to check any more.** ADR-019 removed `plugins.updater` from
   `tauri.conf.json`, so the packaged app no longer runs an update check and the
   `Packaged (Store/MSIX) build detected: updater disabled` line (`is_packaged()` in `lib.rs`, now
   dead code) is never emitted; `No updates available.` never appears either. Treat the package
   registration (`Get-AppxPackage` → new version, `Status : Ok`) as the Store-mode proof.
   Logs still go to **stderr** via `env_logger`, so launch the packaged exe with stderr redirected:

   ```powershell
   $pkg = Get-AppxPackage -Name shira022.DeskSpawn
   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
   Start-Process -FilePath (Join-Path $pkg.InstallLocation 'deskspawn-desktop.exe') `
     -RedirectStandardError 'C:\Users\<user>\dev\ds-run-err.log' -RedirectStandardOutput 'C:\Users\<user>\dev\ds-run-out.log'
   ```

   The exe under `C:\Program Files\WindowsApps\...` **can be launched directly this way** (measured).
   Note that with `Start-Process` the parent process's pipe does not close while the GUI child process holds the handle
   (either run it in the background or capture the output to files).
5. Check the UI, preview, and chat over CDP, and hit the sidecar's `/health`
   (from WSL `127.0.0.1` is unreachable, so use `curl.exe` or `Invoke-RestMethod` on the Windows side).
   To see `9222` from WSL you can reach it via the default gateway (`$(ip route | awk '/^default/{print $3}')`),
   and read the DOM with Playwright's `chromium.connectOverCDP()` (measured: title `DeskSpawn`, body text, button count, etc.).
   **A 401 is normal for the sidecar's `/health`** (by design it requires an auth token. Reaching it proves the process is alive).
6. Only run `Remove-AppxPackage` on the old package **after** launch verification of the new package is complete.

## 7. Submission (Partner Center)

1. Create a **new submission** from the existing product page.
2. Package: upload the MSIX from step 5 (x64 only).
3. Listing: update **What's New** (Japanese and English). Existing screenshots and trailers may be reused.
4. The privacy policy URL and support URL stay as they are (do not touch them if nothing changed).
5. **"Submit for review" is performed by a human** → certification → publication.

## 8. Confirming publication

You can check publication status and update time via the Store API (no authentication required):

```
https://storeedgefd.dsx.mp.microsoft.com/v9.0/products/<ProductId>?market=JP&locale=ja-jp&deviceFamily=Windows.Desktop
```

Look at `ReleaseDateUtc` / `LastUpdateDateUtc` / `Title` / `Trailers` / `Images` (number of screenshots).

---

## 9. Submitting with the CLI (`msstore`) — preparation and current status

Instead of operating the Partner Center UI, you can create submissions with Microsoft's official
**Microsoft Store Developer CLI (`msstore`)**. It is `microsoft/msstore-cli` (MIT, Windows/Linux/macOS), and can also
run from CI via the official GitHub Action `microsoft/microsoft-store-apppublisher@v1.4`.

> ⚠️ The old `microsoft/store-submission@v1` is **deprecated and archived**. Do not use recipes from old articles.

### What it can do / constraints

| Item | Content |
|---|---|
| Submission | `msstore publish <path> -i <msix> -id <productId> [-nc]` (`-nc` = stay a draft, do not commit) |
| Metadata | `submission get` → edit JSON → `submission updateMetadata` (equivalent to `update` for MSIX) |
| Status check | `submission status` / `submission poll` / `submission get` |
| Limited distribution | `flights` (package flights) |
| Initial publication | **not possible via API** (already completed in Partner Center. Satisfied with 0.5.0) |
| Target products | **free products only** (paid is planned for the future). DeskSpawn is free and qualifies |
| No mixing | If you edit an API-created submission in Partner Center it can no longer be committed (stick to the CLI from then on) |
| Signing | The submitted MSIX **may be unsigned** (the Store re-signs it). Consistent with `build-msix.mjs --pack --no-sign` |

### One-time preparation (manual)

1. **Associate an Entra ID tenant** with Partner Center (create one if not associated. Free)
2. In the Entra admin center, **register an app** → issue a client secret under "Certificates & secrets"
3. In Partner Center's User management > Microsoft Entra applications, add the app from step 1 and grant the **Manager role**
4. Register the following 4 values as GitHub repository secrets (via the UI or `gh secret set`):
   `MSSTORE_TENANT_ID` / `MSSTORE_SELLER_ID` / `MSSTORE_CLIENT_ID` / `MSSTORE_CLIENT_SECRET`
   - Client secrets **have an expiration date**. Note the expiry date and rotate them (90 days, the default, is recommended)
5. Verify the credentials by manually running `.github/workflows/store-diagnostics.yml` (**read-only**):
   if the JSON from `msstore apps list` and `submission get` shows up in the artifact, connectivity is confirmed

### Current status (including unverified items)

- ✅ The app is already published (Store product ID `9NTL90C2LXM1`, Publisher `shira022`), so the prerequisites for API submission are met
- ⚠️ **Unverified**: whether `msstore publish` accepts as-is the unsigned `.msix` that `winapp pack` produces
- ⚠️ **Unverified**: `publish` from WSL / Linux (design on the assumption that it runs in CI or on the Windows host)
- ⚠️ The CLI is documented as "(preview)". Assuming possible breaking changes, run submissions as draft-only with a human doing the commit

## Caveats (easiest places to have an accident)

- **Never commit `*.pfx` (the signing certificate)**. `*.msix` is also a generated artifact, so do not commit it (already in `.gitignore`).
- The 3 Identity values (`Name` / `Publisher` / `PublisherDisplayName`) are **public identifiers** (anyone can read them from the plaintext manifest or via `Get-AppxPackage`), and are not secret. Partner Center account information and credentials are, of course, still not to be shared.
- Do not manually add files to the staging directory (it breaks the allowlist operation). If additions are needed, put them in `apps/desktop/store/msix/`.
- An MSIX built with `--no-sign` **cannot be installed locally** (because it has no signature). Do local verification with a signed build; the submission build may be either.
- Re-submitting the same MSIX with the version left unchanged will be rejected by the Store. Always bump it.
