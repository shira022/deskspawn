# DeskSpawn Comprehensive Review Results — fix/security-hardening-2026-08

**Review date**: 2026-09-08
**Review method**: 5 parallel agents (sidecar SSRF/Auth/CORS / Rust security layer / Frontend/CSP / functional requirements / non-functional requirements) + manual verification (pnpm audit, test runs, CSP check, FIXME survey)

**Overall test results**: 571 tests in 33 files PASS (vitest) + 68 tests in 9 files PASS (vitest.ui.config)
**pnpm audit**: 2 moderate (qs via express 5.2.1)

---

## 🔴 HIGH — Immediate fixes required

### 1. iframe sandbox is effectively disabled
**File**: `packages/shared/src/components/preview/PreviewPanel.tsx:610`
**Issue**: `sandbox="allow-scripts allow-same-origin allow-popups allow-downloads"` includes `allow-same-origin`. The combination of `allow-scripts` + `allow-same-origin` disables the iframe sandbox itself (CWE-250). A generated app can behave as the parent origin (`tauri://localhost`) and can access `window.parent.document` and local storage.
**Fix**: Remove `allow-same-origin`. Restrict to `allow-scripts` only. Keep `allow-popups` if needed. A dev server on 127.0.0.1 is a separate origin, so it works without same-origin. Behavior verification is mandatory.

### 2. SSRF fallback bypasses normalization
**File**: `apps/desktop/sidecar/src/server.ts:1595-1602`
**Issue**: `storedCustomEndpoint = check.url ?? customEndpoint` — the raw customEndpoint is assigned even when the result of validateUpstreamUrl is falsy. In addition, the `.trim()` comparison is between raw strings, so there is a risk that an existing normalized value is overwritten by an unnormalized value.
**Fix**:
```typescript
const check = validateUpstreamUrl(customEndpoint);
if (!check.ok) {
  res.status(400).json({ error: check.error, errorCode: 'INVALID_ENDPOINT' });
  return;
}
if (storedCustomEndpoint === check.url) return; // compare normalized values against each other
storedCustomEndpoint = check.url!;
```

### 3. Path traversal in GET /projects/file
**File**: `apps/desktop/sidecar/src/server.ts:1444-1452`
**Issue**: `req.query.path` is passed to executors.readFile without appIdLike validation. Although it is delegated to the Rust side, the sidecar's final line of defense is missing.
**Fix**: Add path traversal validation before the readFile call:
```typescript
const resolved = path.resolve(filePath);
const root = path.resolve(executors.getWorkspaceDir());
if (!resolved.startsWith(root + path.sep) && resolved !== root) {
  res.status(400).json({ error: 'File path outside workspace', errorCode: 'INVALID_PATH' });
  return;
}
```

### 4. Path traversal in checkpointId
**File**: `apps/desktop/sidecar/src/server.ts:1270,1294,1338,1488`
**Issue**: There is no format validation on the checkpointId parameter. Paths such as `../../etc/passwd` are passed to path.join.
**Fix**:
```typescript
const SAFE_CHECKPOINT_RE = /^[a-zA-Z0-9_-]{1,64}$/;
if (!SAFE_CHECKPOINT_RE.test(checkpointId)) {
  res.status(400).json({ error: 'Invalid checkpointId', errorCode: 'INVALID_CHECKPOINT_ID' });
  return;
}
```

### 5. execSync shell injection (killPortOwner)
**File**: `apps/desktop/sidecar/src/server.ts:805-808,2151-2154`
**Issue**: `` execSync(`kill -9 ${pid}`) `` — pid comes from lsof output and is externally sourced. If the lsof output is tampered with, shell injection is possible.
**Fix**: Eliminate the shell path by using execFileSync:
```typescript
const pid = execFileSync('lsof', ['-ti', String(port)], { encoding: 'utf-8', timeout: 3000 }).trim();
if (pid) {
  for (const p of pid.split('\n')) {
    const num = parseInt(p, 10);
    if (!isNaN(num) && num > 1) execFileSync('kill', ['-9', String(num)], { timeout: 3000 });
  }
}
```

---

## 🟡 MEDIUM — Fixes recommended

### 6. security_server.rs / harness.rs have no tests at all
**File**: `apps/desktop/src-tauri/src/engine/security_server.rs`, `apps/desktop/src-tauri/src/commands/harness.rs`
**Issue**: The security guards for auth token validation, path traversal, file operations, and shell execution are all untested. Because they are accessed from an external process (the sidecar), being untested is a major risk.
**Fix**: Stand up a mock server with tiny_http and test every pattern: no auth / invalid token / path traversal / disallowed extensions.

### 7. CSP connect-src allows all HTTPS via `https:`
**File**: `apps/web/index.html:7`
**Issue**: connect-src includes `https:`, so data can be sent to any external host via XSS. SECURITY.md states a restriction, but that diverges from the actual behavior.
**Fix**: Narrow it to a concrete host list: `connect-src 'self' http://localhost:* http://127.0.0.1:* tauri://localhost https://api.openai.com ...` (custom endpoints go through the proxy, so they are not needed).

### 8. CSP frame-ancestors not specified
**File**: `apps/web/index.html:7`
**Issue**: The meta tag has no `frame-ancestors`, so clickjacking protection is not applied. SECURITY.md lists `frame-ancestors 'none'`, but it is not implemented.
**Fix**: Add it to the meta tag (however, since browsers sometimes ignore the meta-tag form, also consider placing it in an HTTP header).

### 9. CSP worker-src not specified
**File**: `apps/web/index.html:7`
**Issue**: Attack paths via WebWorker/ServiceWorker are not blocked. Configuration is required if WebContainer uses a ServiceWorker.
**Fix**: Add `worker-src 'self'`.

### 10. /v1 proxy forwards response headers without restriction
**File**: `apps/desktop/sidecar/src/server.ts:1777-1799`
**Issue**: All upstream response headers are forwarded. Security-relevant headers such as Set-Cookie and Cache-Control may be mixed in.
**Fix**: Whitelist them: forward only `['content-type', 'x-request-id', 'x-ratelimit-remaining']`.

### 11. No body structure validation for /data-backup
**File**: `apps/desktop/sidecar/src/server.ts:1824-1835`
**Issue**: req.body is JSON.stringify'd as-is and written to disk. There is no structure validation.
**Fix**: Add type and array checks for `collections` before writing.

### 12. name parameter not HTML-escaped
**File**: `apps/desktop/sidecar/src/server.ts:394`
**Issue**: In createProjectDir's template literal, name is embedded into HTML without escaping.
**Fix**: Add an HTML escape function and change it to `${escapeHtml(name)}`. Also add a length limit for name (100 characters).

### 13. vitest coverage thresholds are insufficient
**File**: `apps/web/vitest.config.ts:41-47`
**Issue**: statements:25, branches:20, functions:20, lines:25 is the bare minimum as a gate. Most of the code is uncovered.
**Fix**: Raise them in stages. Expanding the Security test file (47 lines, 2 tests) should come first.

### 14. vitest.ui.config.ts not run in CI
**File**: `.github/workflows/ci.yml`
**Issue**: vitest.ui.config.ts is not run in CI. UI component tests are not caught in CI.
**Fix**: Add a step to ci.yml that runs vitest.ui.config.ts.

---

## 🟢 LOW — Improvement suggestions

| # | Location | Content |
|---|---|---|
| 15 | server.ts:258 | Only warns when AUTH_TOKEN is unset (dev mode). Consider refusing to start in production when it is unset |
| 16 | server.ts:1804 | Returns error.message on proxy errors (risk of leaking internal information). Recommend changing to a generic message |
| 17 | server.ts:304 | express.json limit: '10mb' is excessive for configuration routes (defense-in-depth) |
| 18 | security.rs:327 | finallIsBlocked does not yet include validation for the unspecified address `::` (already covered by validateUpstreamUrl) |
| 19 | server.ts:394 | No CORS methods restriction (any method is allowed). Explicitly specify ['GET','POST','PUT','DELETE'] as defense-in-depth |
| 20 | pnpm audit | qs via express 5.2.1 (moderate). Add `"qs": "6.14.0"` to overrides |
| 21 | package.json | `pnpm.overrides` is deprecated. Consider migrating to pnpm-workspace.yaml |
| 22 | storage.ts:98-105 | Web version API keys are plaintext in IndexedDB. Recommend warning in the UI about the access risk from browser extensions |
| 23 | tool-executors.ts:71-81 | Consider adding new WebSocket() / new Worker() / navigator.sendBeacon() to FORBIDDEN_TS_PATTERNS |
| 24 | security-hardening.test.ts | Only 2 security tests (CORS removal check, sanitizeIdentifier). Recommend adding tests that verify CSP/sandbox/storage |

---

## ✅ No issues (verified)

| Aspect | Result |
|---|---|
| IPC wiring consistency | lib.rs 30 commands ↔ commands/*.rs ↔ frontend invoke() match completely |
| API key storage | OS keychain → credentials.json (0o600) → frontend gets only an empty string + flag. Legacy key IDB cleaned up |
| Template generation | Already branched by getTemplateFiles(lang, isDesktop). FORBIDDEN patterns work correctly |
| Chat persistence | save_chat_messages saves all records + payload JSON + frontend appendOnly |
| i18n | ja/en 346 keys match completely. No undefined keys |
| Routing | React Router /app and /chat, 2 routes. RESTORE_PROMPT guard works correctly |
| Version consistency | 0.4.2 matches in all files (verified with check-versions.mjs) |
| Test execution | 571 + 68 all PASS |
| SECURITY.md | Updated to the latest state. SSRF prohibition, legacy key removal, and CSP fixes are reflected |
| ADR | 001-015 all present |

---

## Priority action plan

1. **Immediate (included in this PR)**: #1 iframe sandbox, #2 SSRF fallback, #3 /projects/file path validation, #4 checkpointId validation, #5 execSync → execFileSync
2. **Next PR**: #6 add Rust tests, #7-9 CSP fixes, #10 header whitelist
3. **Ongoing**: #13 raise thresholds, #14 add ui.config to CI, #20 qs override
