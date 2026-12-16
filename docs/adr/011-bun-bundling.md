# ADR-011: Bundle and unpack the bun runtime

## Status
accepted

## Context
bun is used for installing the dependencies of generated apps, starting the dev server and running tests (ADR-010). Forcing users to install a runtime such as Node.js at distribution time is a high setup barrier. On the other hand, installing a runtime system-wide carries the risk of version conflicts and pollution of the host environment.

## Decision
**Bundle bun.exe with the app and unpack it to `~/deskspawn/tools/bun/` on first launch**.

- Accept a size of about 100MB so that first-time setup completes even offline
- Do not change the user's host environment (Node/npm) at all
- During development, use `dev/tools/bun/` (switch to the bundled one at distribution time)
- The sidecar resolves bun in three environment-independent steps: 1) `process.env.BUN_PATH` (an explicit specification takes the highest priority, also used to switch to the bundled bun at distribution time) → 2) PATH search (Windows: `where bun` / Unix: `which bun`) → 3) `os.homedir()`-based default layout. Starts independent of cwd
- Eliminate hardcoding of absolute paths containing real usernames (preventing information leakage into the public repository and preview failures on other machines)

## Consequences
- Users can install, start and test without being aware of bun's existence
- The host runtime environment is always clean (consistent with the Windows host minimization policy)
- Updating the bundled binary must be managed per release
- If first-time unpacking fails, it can be recovered by re-unpacking to `~/deskspawn/tools/bun/`
