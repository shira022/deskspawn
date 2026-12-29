---
name: verify
description: Runs the local verification pipeline (lint, typecheck, tests, build, version consistency) and writes a machine-readable verify report. Use when implementation is complete or after fixes, before review and merge.
license: MIT
metadata:
  version: "3.0.0"
  category: quality
---

# verify — Local Verification Pipeline

## Purpose

Run a comprehensive local verification pipeline to ensure code quality before review and merge. Catch issues early and produce an actionable, machine-readable report.

## Trigger

- Implementation is complete (all tasks in plan done)
- Fixes have been applied after a review
- Any time code changes need validation before proceeding to the next phase

## Pre-flight

1. Read the loop state: `node scripts/review-loop.mjs next --slug <slug>` — it must report `verify`.
   On a different machine restore the state first:
   `node scripts/review-loop.mjs import-comment --slug <slug> --file <comment.md>`.
2. Read the plan artifact for verification scope: `.agents/artifacts/plan-<slug>.json`
3. Ensure you are on the correct feature branch
4. Verify working directory is clean (`git status` — no unintended uncommitted changes)
5. Confirm `node` and `pnpm` are available (a missing tool shows up as a failed stage)

## Verification Pipeline

The stage list is code, not prose: `scripts/lib/verify-steps.mjs` defines the commands and
`scripts/verify.test.mjs` pins them. Do not retype commands from memory — earlier versions of this
skill listed `npx tsc --noEmit` and `npx eslint src/`, which silently do nothing in this monorepo.

```bash
node scripts/verify.mjs --slug <slug>          # run everything, write verify-report-<slug>.json
node scripts/verify.mjs --slug <slug> --json   # same, machine-readable report on stdout
node scripts/verify.mjs --only lint,test-web   # subset by stage id (debugging only; not a gate pass)
node scripts/verify.mjs --rust                 # also run cargo clippy + cargo test
node scripts/verify.mjs --list                 # print stage ids
```

Stages, in order: `lint`, `typecheck-web`, `typecheck-desktop`, `test-web`, `test-sidecar`,
`test-scripts`, `build-web`, `build-desktop`, `version`, `harness`. `--rust` appends `rust-clippy`
and `rust-test` (cwd `apps/desktop/src-tauri`).

Runner guarantees:

- Every stage runs even when an earlier one failed — the report is a complete picture, not the
  first error.
- Each stage records `status`, `exitCode`, `durationMs` and the tail of its output.
- `overall` is `fail` if any stage failed; each failed stage becomes one `BLOCKER` entry.
- A stage is never skipped because it "probably passes".

Stage pass conditions:

| Stage | Pass condition |
|---|---|
| `lint` | zero errors and zero warnings |
| `typecheck-web` / `typecheck-desktop` | `tsc -b --noEmit` succeeds for the workspace package |
| `test-*` | all tests pass, zero skipped |
| `build-*` | production build succeeds |
| `version` | every version location holds the same SemVer (`scripts/check-versions.mjs`) |
| `harness` | `scripts/check-skills.mjs` reports 0 failures |
| `rust-*` | `cargo clippy -- -D warnings` and `cargo test --locked` pass |

`pnpm --filter <pkg>` note: the desktop workspace package is named `desktop`, not
`deskspawn-desktop`. A wrong filter prints "No projects matched the filters" and exits 0 — the runner
uses the real names so that can never pass as a green stage.

## Record the result in the loop

```bash
node scripts/review-loop.mjs record verify --slug <slug> \
  --report .agents/artifacts/verify-report-<slug>.json
```

The state machine validates the report (for example `overall: pass` while a stage says `fail` is
rejected and the state is left untouched), then moves to `review` on pass or `fix` on fail. If the
phase was not `verify`, the record is refused — check `next` first.

## Error Handling

### Collection Strategy

- Capture stdout and stderr from each command separately
- Parse error messages to extract: file path, line number, error code, message
- Group errors by file for easier fixing triage

### Severity Classification

| Severity | Definition | Action |
|----------|-----------|--------|
| `BLOCKER` | Build failure, type error, migration failure | Must fix before proceeding to review |
| `ERROR` | Lint error, test failure | Must fix before proceeding to review |
| `WARNING` | Lint warning, deprecation notice, skipped test | Note in report, does not block review |
| `INFO` | Performance hint, style suggestion | Note in report |

## Output: Verification Report

`scripts/verify.mjs --slug <slug>` writes this to `.agents/artifacts/verify-report-<slug>.json`:

```jsonc
{
  "schema": "verify-report/v1",
  "slug": "<slug>",
  "timestamp": "ISO8601",
  "overall": "pass|fail",
  "stages": {
    "lint": { "status": "pass|fail", "exitCode": 0, "durationMs": 120, "summary": "last output line" }
  },
  "blockers": [
    { "severity": "BLOCKER", "stage": "typecheck-web", "message": "Exact error text" }
  ],
  "recommendations": []
}
```

If a stage has no output, keep the stage key and a short `summary`.

## Outcome

- **Pass** (`overall: pass`): recorded with `record verify`; `next` now reports `action: review`.
  Run the `review` skill in a fresh session.
- **Fail** (`overall: fail`): recorded; `next` now reports `action: fix`. See the blockers.

## Rules

- Always run ALL stages even if an early stage fails (collect complete error picture)
- Never skip a stage because it "probably passes"
- If a required tool is not installed, report it as a BLOCKER with installation instructions
- The verification report is the single source of truth for gate decisions — no verbal "it's fine" bypasses
- If the plan specifies additional verification steps beyond this pipeline, include them
- Verification runs on the feature branch by default. Integration verification on `develop` HEAD is permitted only when gating a develop→main merge (run by Orchestrator via `merge` skill).
- Do not restate the stage commands here; change `scripts/lib/verify-steps.mjs` and its test.

## Troubleshooting

| Symptom | Cause | Fix |
|---------|-------|-----|
| `pnpm install --frozen-lockfile` fails / lockfile mismatch | `pnpm-lock.yaml` out of sync with `package.json` (e.g. after workspace `overrides` changes) | Regenerate with `pnpm install --force`, then commit the updated `pnpm-lock.yaml`. Never hand-edit the lockfile. |
| `version` stage fails after a bump | one version location was missed | `python3 scripts/set-version.py <new-version>`, then `node scripts/check-versions.mjs <new-version>` |
| `record verify` exits 2 | phase is not `verify`, or the report contradicts itself | `node scripts/review-loop.mjs next --slug <slug>` and fix the report |
