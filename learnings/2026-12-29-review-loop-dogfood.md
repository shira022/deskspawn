# Dogfooding the review loop found four real defects in the loop itself

- **Date**: 2026-12-29
- **Context**: Running the new in-repo review loop (ADR-028) on its own PR (#299, branch
  `feat/review-loop-harness`): verify → independent review → fix.
- **Symptom**: The first real verify passed, the independent review returned `changes_requested` with
  four blocking findings, and three of them were in code written minutes earlier:
  - `verify` failing at iteration 0 deadlocked the loop: `applyVerify` moved to `fix` without
    incrementing `iteration`, while `validateFixLog` requires `iteration >= 1` and `applyFix` requires
    equality — no fix log could ever be accepted.
  - `import-comment` accepted a state missing `maxIterations` / `stuckThreshold`, silently disabling
    the iteration budget and stuck detection (`iteration > undefined` is false).
  - `validateVerifyReport` accepted `skipped` stages, so a `--only` subset run produced
    `overall: pass` and satisfied the gate.
- **Cause**: The tests covered the happy path (verify pass, review changes_requested) and not the
  default failure path (first verify fails) or hostile inputs to the validators. The invariant
  "a `fix` phase always has `iteration >= 1`" existed only in the author's head, not as a test.
- **Fix / Pattern**: Run a new gate through its own loop before trusting it, and write state
  invariants as assertions on the transition, not as comments. Entering `fix` now always consumes one
  iteration; `validateState` checks the full shape before an imported state is accepted; a pass
  verify report must contain all ten base stages with none `skipped`. 28 tests now cover the
  failure paths.
- **Evidence** (2026-12-29):
  - Review report: `.agents/artifacts/review-report-review-loop-harness.json` (4 blocking, 3 low).
  - CLI probe after the fix: `init → record verify(fail)` gives `phase: fix, iteration: 1/5`;
    `record fix` with iteration 1 → `phase: verify`.
  - `record verify` on a report with `lint: skipped` → `ERROR: stage "lint" was skipped; a subset run
    cannot satisfy the verify gate`, exit 2.
  - `node --test scripts/review-loop.test.mjs scripts/verify.test.mjs` → 28 pass, 0 fail.
- **Promoted to**: `scripts/lib/review-loop.mjs` rules, `docs/agent-harness.md` §3.1,
  `.agents/skills/verify/SKILL.md`.
