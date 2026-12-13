---
name: secure-api-key-e2e
description: Runs the desktop E2E suite against a real provider API (chat response, preview generation, checkpoint saves) without leaking the key, using a test-only keychain service. Use when validating real generation flows end to end.
license: MIT
metadata:
  version: "2.0.0"
  category: testing
---

# Secure API-key E2E

Verifies the real generation flow (chat response → preview → checkpoints) with a real provider key
while keeping the key, the cost and the cleanup under the developer's control. Follows ADR-015.

## Preconditions (self-responsibility is explicit)

- Real-API E2E (`DESKSPAWN_E2E_REAL=1`) is the **developer's own responsibility**.
- The key is stored in the OS keychain, the same path production uses. Storing and deleting it is on
  the developer.
- Cost and leak risk are also the developer's. **Real APIs are never allowed in CI** — CI uses dummies.
- Prefer a rate-limited or low-quota key. Never use a production key.

## Step 1 — Prepare (leak-proof setup)

```bash
cd <deskspawn-repo>
cp .env.example .env        # git-ignored, never committed
# in .env:
#   DESKSPAWN_E2E_REAL=1
#   DESKSPAWN_API_KEY=<key>
#   DESKSPAWN_E2E_PROVIDER=custom
#   DESKSPAWN_E2E_ENDPOINT=<endpoint>
#   DESKSPAWN_E2E_MODEL=<model>
#   DESKSPAWN_TEST_RESET=1   # guard that lets the E2E delete real data
#   DESKSPAWN_KEYCHAIN_SERVICE=com.deskspawn.e2e   # required: the real key goes to a test-only keychain
set -a; source .env; set +a   # load without leaving the key in shell history
```

Notes:

- Never type the key directly into a shell — it lands in history.
- `.env` is git-ignored, but check `git status` so it never gets staged.
- **Start the app with `DESKSPAWN_KEYCHAIN_SERVICE=com.deskspawn.e2e` before running Playwright.** The
  `beforeAll` guard invokes `get_keyring_service()` and aborts the run when the service is not the
  test-only one, so even in real-API mode the key never touches the production `com.deskspawn` entry.

## Step 2 — Run

```bash
pnpm test:e2e:real
# = playwright test e2e/desktop.spec.ts && node scripts/clean-test-results.mjs
```

`test:e2e:real`:

- runs **desktop.spec.ts only** (web.spec.ts needs a CDP server and fails without one);
- deletes `test-results/` and `playwright-report/` afterwards (leak prevention).

`playwright.config.ts` turns **tracing off automatically** when `DESKSPAWN_E2E_REAL=1`, so keys and
prompts never end up in `trace.zip`.

## Step 3 — Full generate → preview → checkpoint verification

The E2E above stops at a hello response (provider connectivity). Real app generation is verified with
the script below, **only when the developer asks for it explicitly**.

```bash
# default: create a ToDo app (fixed prompt)
node scripts/verify-generate-app.mjs

# custom prompt
node scripts/verify-generate-app.mjs "Create a scheduling app"

# clean up the generated app afterwards (registry + directory)
node scripts/verify-generate-app.mjs --cleanup
```

Output (JSON):

```json
{
  "ok": true, "appId": "app-xxx", "appName": "Verify-123456",
  "prompt": "Create a ToDo app",
  "aiResponded": true, "codeGenerated": true,
  "checkpoints": 1, "previewRendered": true, "elapsedMs": 50000
}
```

- Start **exactly one** app instance first — two instances fight over the preview sidecar and produce a
  bogus `Project has no package.json` error.
- Generation takes minutes and costs real money. Re-run if a model response stalls.

## Step 4 — Cleanup (developer responsibility)

1. **Delete the key from the keychain**:
   - Windows: Control Panel → Credential Manager → Windows Credentials → remove the
     **`com.deskspawn.e2e`** entry (the E2E always writes to the test-only service, never to the
     production `com.deskspawn`).
   - Or delete the key in the app's AI settings.
2. **Delete the generated test app** (registry entry + directory) or reset with a dummy-mode E2E run.
3. Confirm `test-results/` and `playwright-report/` are gone (`clean-test-results.mjs` removes them).
4. Remove the key from `.env` (delete the file if you no longer need it).

## Step 5 — Audit

```bash
# no real-key shapes left in the repository
grep -rnE 'sk-(proj|ant|test)|AIza[0-9A-Za-z_-]{30,}|gsk_' e2e/ scripts/ docs/ .env.example
# .env not staged
git status --short | grep -i '\.env'
```

## Pitfalls

- **Never reference `window` from the Node context in `verify-generate-app.mjs --cleanup`.** Doing so
  throws `ReferenceError: window is not defined`, cleanup silently reports `cleanedUp: false`, and the
  failure is swallowed. `__TAURI_INTERNALS__` and `__DESKSPAWN_SIDECAR_PORT__` must be read inside
  `page.evaluate`.
- `pnpm test:e2e` (without `:real`) also runs web.spec.ts and fails without a CDP server — **always use
  `pnpm test:e2e:real`** for real APIs.
- Plaintext credential files are deprecated (ADR-018): existing plaintext keys migrate to the OS
  keychain on read, and remain only if migration fails. When the keychain is unavailable, saving
  fails outright. Leftover plaintext can be removed from the UI.
- With `retain-on-failure` tracing, a failed run keeps keys and prompts. The config disables tracing in
  real-API mode; if you run it by hand, pass `--trace off`.
- **No multiple instances.** Two `deskspawn-desktop` processes race on the preview sidecar
  (`Project has no package.json`, etc.). Confirm a single process with
  `Get-Process deskspawn-desktop` before running.
- **Preview boot timing**: if preview boot fails while generation is still running (no `package.json`
  yet), PreviewPanel retries automatically once generation finishes. If the error persists, restart the
  app or press retry.
- **Real-API responses are flaky**: rate limits and transient provider issues cause stalls. Re-run
  after a timeout (it costs money again).

## Cleanup is part of "done"

A real-API verification is complete only after generate → confirm → clean up. Leaving a generated app
in real data counts as unfinished work.

- `verify-generate-app.mjs --cleanup` removes the generated app (sidecar `/api/preview/stop` first, then
  the `delete_app` IPC — the preview holds file locks).
- Periodically reconcile `apps.json` against `apps/app-*`: an **orphan directory** with no registry
  entry cannot be removed from the UI, so delete it directly. Reset `currentApp` in `config.json` too
  (`delete_app` clears it automatically since 2026-08-21 for its own deletions; manual deletions need
  a manual fix).
- Preview processes (bun/node/vite) lock `node_modules` and break removal — stop them first.
- Back up `apps.json` and `config.json` before deleting anything.

## Keychain separation

- Real-API E2E runs with `DESKSPAWN_KEYCHAIN_SERVICE=com.deskspawn.e2e` and stores the key in a
  **test-only keychain**: the production entry is never overwritten, the save path is otherwise
  identical, and the run is still a valid exercise of real behaviour. Key creation and deletion stay
  with the developer (ADR-015); remove the `com.deskspawn.e2e` entry afterwards.
- `beforeAll` aborts the whole run unless the keyring service is `com.deskspawn.e2e` — production
  service is refused in both dummy and real modes.

## Provider-specific `.env` requirements

| Provider | endpoint | Notes |
|---|---|---|
| openai / anthropic / google | not needed | provider + api_key + model only |
| openai-compatible | required | api_key required too |
| azure-foundry | required | api_key required too |
| ollama / lm-studio | optional | no api_key (defaults localhost:11434 / 1234/v1) |
| aws-bedrock / gcp-vertexai | not needed | **region** required |

## References

- `docs/adr/015-real-api-e2e-self-responsibility.md`
- `docs/user-flow-spec.md` — Real-API E2E section
- `test-policy` skill — secrets and security principles
- `CONTRIBUTING.md` — E2E modes
