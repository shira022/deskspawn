# ADR-015: Self-responsibility policy for real-API E2E tests and leak prevention

## Status
accepted

## Context
- User flow verification (E2E) for the desktop version verified only UI flows in dummy mode
  (`DESKSPAWN_E2E_REAL` unset). Verifying the real API (connecting to the actual provider → chat response →
  preview generation → checkpoint save) is physically impossible without a real API key.
- Because environments differ per developer, the mechanism needs to allow "each developer to verify
  generically on their local machine".
- API keys are assumed to be stored in the **OS keychain** (the same path as production).
  Saving and deleting keys is **left to the developer** (self-responsibility). Cost and leak risk are also the developer's responsibility.
- Cover leak risks (traces, shell history, plaintext files, CI contamination) and define automated/manual countermeasures.

## Decision
1. Make **real-API E2E the developer's own responsibility** (enabled with `DESKSPAWN_E2E_REAL=1`).
   - OS keychain storage is a prerequisite. Saving and deleting keys is left to the developer.
   - Rate-limited or low-quota keys are recommended. Production keys are forbidden. Real API is never allowed in CI (dummy only).
2. **Key handling** only via the environment variable `.env` (already gitignored).
   - Do not type it directly into shell history (`set -a; source .env; set +a`).
3. **Leak countermeasures (automated)**:
   - `playwright.config.ts`: when `DESKSPAWN_E2E_REAL=1`, set trace to `off` (keys/prompts do not remain in trace.zip).
   - `pnpm test:e2e:real`: desktop-only execution + post-run deletion of test-results/playwright-report via `scripts/clean-test-results.mjs`.
   - credentials.json (file fallback) lives only inside the user profile. Saving outside the profile is rejected. On Windows, a hidden attribute is applied.
4. **Documentation**: state procedures, self-responsibility, cost caution, and leak countermeasures in `docs/user-flow-spec.md` (Real-API E2E section), `CONTRIBUTING.md`, `README.md`, and the E2E header.
5. **Timing of real-API verification**: the developer configures the real API key. It is executed upon instruction after the key is configured (not executed as of the adoption of this ADR).

## Consequences
- ✅ Developers can perform real-API verification in their own environment (self-responsibility, generic).
- ✅ Structurally eliminate the risk of real keys leaking into CI (CI uses dummy only, trace off, .env is gitignored).
- ✅ Reduce leaks via traces / shell history / plaintext files.
- ⚠️ Real-API execution may incur costs (managed at the developer's responsibility).
- ⚠️ If key deletion is missed, the key remains in the OS keychain (developer responsibility, stated in the Post-run procedure).

---

## 🔒 Prohibition of personal/confidential information (mandatory)

- ❌ Do not write actual values of API keys, tokens, or secrets.
- ❌ Do not write absolute paths or usernames (use `~/` relative notation or environment variable names only).
