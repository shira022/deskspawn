# ADR-028: In-repo review loop harness (state machine, single verify pipeline)

## Status

proposed

## Context

The review → fix → verify loop existed only as prose. `docs/agent-harness.md` §3 drew the loop and
`.agents/skills/{verify,review,fix}/SKILL.md` described it, but nothing in the repository could
execute, record or reject a step. Measured on 2026-12-29:

- `.agents/artifacts/` contained only `.gitkeep`. The loop had never left a trace inside the repo;
  iteration number, "next phase" and "which issue is stuck" lived in whichever agent session ran the
  loop, so another machine or another client could not resume it.
- `verify/SKILL.md` still told agents to run `npx eslint src/` and `npx tsc --noEmit`.
  `docs/agent-harness.md` explicitly warns that plain `tsc --noEmit` silently does nothing in this
  monorepo, and `AGENTS.md` §7 requires `pnpm` plus `tsc -b --noEmit`. The commands drifted because
  nothing executed them.
- `AGENTS.md` §7 also documents `pnpm --filter deskspawn-desktop exec tsc -b --noEmit`. The workspace
  package is named `desktop`, so that command prints "No projects matched the filters" and exits 0 —
  a silent no-op gate.
- The verification pipeline was written three times (`.github/workflows/ci.yml`, `verify/SKILL.md`,
  `AGENTS.md` §7) with different commands.
- `fix/SKILL.md` said the loop "continues without iteration limit" and in the same file to escalate
  after 5 iterations on the same issue — two rules, no enforcement.

## Decision

1. **The loop has an executable state machine** in `scripts/lib/review-loop.mjs` with a CLI in
   `scripts/review-loop.mjs`. Phases are `verify → review → fix → verify` and terminal `merge` /
   `escalated`. The script owns: report schema validation, transition legality, iteration budget
   (`--max-iterations`, default 5), stuck detection (`--stuck-threshold`, default 5 consecutive
   reviews carrying the same issue fingerprint) and escalation artifact creation. Entering `fix`
   always consumes one iteration — whether it came from a failed verify or from a
   `changes_requested` review — so a `fix` phase always has `iteration >= 1` and a fix log always
   has a valid iteration to match.
   It never calls an LLM and never touches git or the network: the phase work is still done by
   whichever agent (or human) loads the skill. That keeps the harness client-agnostic.
2. **Issue identity is a fingerprint** — sha1 of `dimension:file:description` (normalised,
   truncated to 80 chars, first 12 hex digits). Same fingerprint across consecutive reviews is what
   "stuck" means; the loop no longer relies on an agent remembering what it saw last round.
3. **State is written twice, with different roles.** The canonical, cross-machine copy is a PR
   comment carrying `<!-- deskspawn-review-loop:state -->` and a `json review-loop` fenced state
   block (`comment-body` renders it, `import-comment` restores it). `.agents/artifacts/loop-<slug>.json`
   is the local working copy (git-ignored, L0). A session on another machine resumes from the comment.
4. **One verify pipeline definition.** `scripts/lib/verify-steps.mjs` holds the ordered stage list
   (lint, typecheck-web, typecheck-desktop, tests, builds, version consistency, harness check, optional
   `--rust`), `scripts/verify.mjs` runs all stages (never stops at the first failure) and writes the
   verify report the state machine accepts. `verify/SKILL.md` and CI refer to the same commands; the
   skill no longer restates them.
5. **Skills stay prose, but delegate the mechanics to the scripts.** `review` still judges,
   `fix` still implements; both record their artifact through `review-loop.mjs record` and read the
   next action from `next`.
6. **The scripts are covered by `node --test`** (`scripts/*.test.mjs`, already run by
   `pnpm test:scripts` in CI), so a transition regression fails a PR.

## Consequences

- The loop is resumable and auditable from inside the repository: one file plus one PR comment says
  which phase it is in and why.
- Stale commands cannot silently survive: the verify stage list is executable and tested, so drift
  shows up as a failing test or a failing stage instead of a dead instruction.
- The conflicts in `fix/SKILL.md` are resolved by a single source of truth: the iteration budget and
  stuck threshold in the state file.
- Trade-off: the harness does not drive itself. Someone still has to run each phase, and the script
  rejects illegal transitions rather than performing the work. Full automation (LLM in CI) was
  rejected because it needs provider secrets, costs per run and moves review judgement out of the
  agent session that can read the repository.
- The PR comment is written by the skill through `gh`, so a session without `gh` falls back to the
  local state file only; the comment is not treated as a hard gate.
- `.agents/artifacts/` remains git-ignored, so the state file is still per-machine — the PR comment is
  what makes it portable.
