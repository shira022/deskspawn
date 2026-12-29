# Prose-only loop skills drift; make the gate executable

- **Date**: 2026-12-29
- **Context**: Auditing the review → fix → verify loop before building an in-repo harness for it.
- **Symptom**: The loop existed only as prose (`docs/agent-harness.md` §3 plus the `verify`, `review`
  and `fix` skills). `.agents/artifacts/` held nothing but `.gitkeep`, so no run of the loop had ever
  left a trace in the repository. Two skill commands were wrong:
  - `verify/SKILL.md` said `npx eslint src/` and `npx tsc --noEmit`; `docs/agent-harness.md` already
    warned that plain `tsc --noEmit` silently does nothing in this monorepo, and `AGENTS.md` §7
    requires `pnpm` plus `tsc -b --noEmit`.
  - `AGENTS.md` §7 listed `pnpm --filter deskspawn-desktop exec tsc -b --noEmit`. The workspace
    package is named `desktop`; that command prints "No projects matched the filters" and exits 0.
- **Cause**: Nothing executed the skill text, so no test or CI job could fail when it drifted. The
  loop's own state (iteration, next phase, which issue was stuck) lived in the agent session, not in
  the repo, so "where are we" had no authoritative answer.
- **Fix / Pattern**: A gate that only lives in prose is documentation, not a gate. Give each loop
  deterministic mechanics — report schema validation, legal transitions, iteration budget, stuck
  detection by issue fingerprint — to one executable module with tests, and let the skill call it.
  `scripts/lib/review-loop.mjs` + `scripts/review-loop.mjs` do this; `scripts/lib/verify-steps.mjs` +
  `scripts/verify.mjs` hold the only copy of the verify command list. State lives in
  `.agents/artifacts/loop-<slug>.json` and is mirrored to a PR comment so another machine can resume.
- **Evidence** (measured 2026-12-29):
  - `pnpm --filter deskspawn-desktop exec tsc -b --noEmit` → "No projects matched the filters", exit 0.
  - `ls .agents/artifacts/` → `.gitkeep` only.
  - `node --test scripts/review-loop.test.mjs scripts/verify.test.mjs` → 18 tests, 0 failed.
  - `node scripts/verify.mjs --only lint` → a `skipped` stage whose report `record verify` rejects
    (exit 2): a subset run cannot satisfy the verify gate.
- **Promoted to**: `docs/adr/028-review-loop-harness.md`, `.agents/skills/{verify,review,fix}/SKILL.md`,
  `docs/agent-harness.md` §3.1.
