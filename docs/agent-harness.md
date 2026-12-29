# Agent Harness — Detail Specification

`AGENTS.md` at the repository root is the entry point every coding agent reads. It stays under 120
lines on purpose: it holds the rules, the skill index and the memory map. This document holds the
detail those rules point at — orchestration, artifacts, phase gates, session isolation and the
self-improvement loop.

## 1. Orchestration model

- **Planning phase (hierarchical)**: one agent session loads the `plan` skill, runs scope-adaptive
  requirements gathering with the human, and writes a plan artifact with task assignments.
- **Execution phase (autonomous, distributed)**: each team works independently on its own branch,
  loading only the skills its phase needs, coordinating through artifacts in `.agents/artifacts/`.

**The orchestrator is a role, not a process.** Any session becomes the orchestrator by loading the
`plan` or `merge` skill while that phase is active. Responsibilities: enforce phase gates, distribute
tasks, validate artifacts, escalate when automation cannot resolve an issue. The role is released
when the phase ends.

**Dynamic skill loading.** Skills are self-contained. Load the one your phase needs, not the set.
This keeps context small and prevents a stale skill from steering unrelated work.

## 2. Artifacts (layer L0 — never committed)

| Artifact | Produced by | Consumed by | Format |
|---|---|---|---|
| `plan-<slug>.json` | `plan` | `implement` | structured JSON |
| `loop-<slug>.json` | `scripts/review-loop.mjs` | `verify`, `review`, `fix`, `merge` | structured JSON |
| `verify-report-<slug>.json` | `verify` | `review`, `merge` | structured JSON |
| `review-report-<slug>.json` | `review` | `fix` | structured JSON |
| `fix-log-<slug>-<iter>.json` | `fix` | `verify` | structured JSON |
| `escalation-<slug>.json` | `fix` | orchestrator, human | structured JSON |
| `merge-log.jsonl` | `merge` | orchestrator, human | append-only JSON Lines |
| `self-improve-log.jsonl` | `skill-crafter` | orchestrator, human | append-only JSON Lines |
| `skill-proposal-<name>.json` | `skill-crafter` | human | structured JSON |

Rules:

- **One writer per slug.** If another session already wrote the artifact for your slug, do not
  overwrite it — coordinate through the orchestrator.
- **Append-only where stated.** `merge-log.jsonl` and `self-improve-log.jsonl` are never edited or
  truncated; each line is a standalone JSON object.
- **Atomic writes.** Write to a temp file inside the repository, then rename into place.
- **Read before write.** Detect concurrent modification before writing.
- `.agents/artifacts/` is git-ignored. It is working state, not knowledge.

## 3. Phase gates

```
PLAN → IMPLEMENT → VERIFY → REVIEW ──→ FIX ──┐
         feature/*   local     separate       │
                     session   session        │
                     └── FIX → VERIFY → REVIEW loop ──┘
                                ↓ review passes
                     MERGE feature → develop   (agents, after CI)
                                ↓
                     MERGE develop → main      (humans only)
```

1. **PLAN** — `plan` skill; plan artifact; human approval.
2. **IMPLEMENT** — `implement` skill; `<type>/*` branches; PRs into `develop`; CI must pass.
3. **VERIFY** — `verify` skill; `node scripts/verify.mjs --slug <slug>` runs lint, typecheck, tests,
   build, version and harness stages locally and writes the verify-report artifact.
4. **REVIEW** — `review` skill in a fresh session; review-report artifact.
5. **FIX** — `fix` skill in a session separate from the reviewer; loop back to VERIFY. Escalate to a
   human when the iteration budget (`--max-iterations`, default 5) is spent or when the same issue
   fingerprint repeats for `--stuck-threshold` (default 5) consecutive reviews.
6. **MERGE** — `merge` skill; `feature → develop` autonomously after CI, `develop → main` by humans.

### 3.1 Loop harness (executable)

The loop is a state machine, not a recollection. `scripts/review-loop.mjs` (logic in
`scripts/lib/review-loop.mjs`) owns the transitions and rejects illegal ones, so any client — a fresh
agent session, a different machine, a human — resumes from the same state.

```bash
node scripts/review-loop.mjs init --slug <slug> --branch <type>/<slug> --pr <number>
node scripts/review-loop.mjs next --slug <slug>          # current action, hint and command
node scripts/review-loop.mjs status --slug <slug> [--json]
node scripts/review-loop.mjs record verify --slug <slug> --report <verify-report.json>
node scripts/review-loop.mjs record review --slug <slug> --report <review-report.json>
node scripts/review-loop.mjs record fix    --slug <slug> --log <fix-log-N.json>
node scripts/review-loop.mjs comment-body --slug <slug>  # markdown for the PR state comment
node scripts/review-loop.mjs import-comment --slug <slug> --file <comment.md>
```

- State file: `.agents/artifacts/loop-<slug>.json` (local working copy, git-ignored).
- Canonical cross-machine copy: a PR comment that starts with `<!-- deskspawn-review-loop:state -->`
  and carries the state in a `json review-loop` fenced block. Skills post it with
  `gh pr comment` / edit it with `gh api`; another session restores it with `import-comment`.
- `record` validates the report before touching state: `approved` with a blocking issue, or
  `changes_requested` with none, is rejected (exit 2) and the state file is left unchanged.
- Entering `fix` always consumes one iteration (a failed verify does too), so a `fix` phase always
  has `iteration >= 1`. A pass verify report must contain all ten base stages and none of them
  `skipped` — a `--only` subset run cannot satisfy the gate.
- `import-comment` rejects a state that fails full shape validation or whose `slug` differs from
  `--slug`; `--slug` must match `^[a-z0-9][a-z0-9._-]*$` in both CLIs.
- Phases: `verify`, `review`, `fix`, terminal `merge` and `escalated`. An escalation writes
  `.agents/artifacts/escalation-<slug>.json` with the reason (`iteration-limit` or `stuck-issue`).
- The script never runs a phase, calls an LLM or touches git. It answers "what is allowed next".
- `merge` is terminal: a change made after approval starts a new loop (new slug), it is not a
  transition back to `verify`.

Typecheck note: `pnpm --filter <pkg> exec tsc -b --noEmit` is the correct form for both apps. Plain
`tsc --noEmit` silently does nothing in this monorepo, and the desktop package is named `desktop`
(`--filter deskspawn-desktop` matches nothing and still exits 0).

## 4. Session isolation

- `review` must run in a session that did not write the code under review.
- `fix` must run in a session separate from the reviewer.
- Review sub-dimensions (security, architecture, performance, UX) may run as parallel sessions.
- Cross-session state flows through `.agents/artifacts/` only — never through memory or chat.
- A fresh session starts with `node scripts/review-loop.mjs next --slug <slug>` (after
  `import-comment` when it is a different machine) instead of asking what happened last round.
- The orchestrator issues a session-isolation token (random UUID) per role per slug and records it in
  `.agents/artifacts/session-<slug>.json`; a token reused for a different role is rejected.

## 5. Governance

- `AGENTS.md` is human-owned. Agents may propose edits in a PR, never apply them silently.
- Skills change only through a PR (`skill-crafter`) with evidence, and at most three skill files per
  PR so the diff stays reviewable.
- ADR `accepted` status changes are human-only.
- Branch strategy and gate changes are human-only.
- When uncertain: escalate. Do not guess and do not silently widen scope.

## 6. Self-improvement loop

```
work → knowledge-harvest → route → proposal PR → CI → human review → merge → index update
        (learnings/)        (rules)  (skill-crafter)  (harness-check)
```

- `knowledge-harvest` appends one entry to `learnings/` after a non-trivial task.
- When the same pattern appears three or more times, `skill-crafter` turns it into a skill edit or a
  new skill, citing the evidence (learning entries or PR links) in the proposal.
- `session-reviewer` runs at the end of a session and decides which layer each finding belongs to.
- `decision-recorder` writes the ADR **and** updates `docs/adr/README.md` in the same change.

Evidence requirement: a skill proposal without three citable occurrences is rejected, not deferred.

## 7. Capacity limits (enforced by `scripts/check-skills.mjs` / `harness-check`)

| Surface | Limit | Why |
|---|---|---|
| `AGENTS.md` | ≤ 120 lines | it is loaded into every session |
| `SKILL.md` | ≤ 500 lines | progressive disclosure; detail belongs in `references/` |
| skill `description` | ≤ 1024 chars | spec limit; it is the only text offered at discovery |
| `learnings/*.md` | ≤ 120 lines, one topic per file | keeps the layer searchable, forces consolidation |
| ADRs | one decision per file, supersede never edit | history must stay auditable |

## 8. Client compatibility (why only one instruction file)

Verified against vendor documentation:

| Client | Instructions it reads | Project skills it discovers |
|---|---|---|
| Codex (OpenAI) | `AGENTS.md` | `.agents/skills/` (documented default) |
| Copilot (VS Code, cloud agent, code review) | `AGENTS.md` or `.github/copilot-instructions.md` | `.agents/skills/` |
| Cursor | `AGENTS.md` or `.cursor/rules` | `.agents/skills/`, `.cursor/skills/`, `.claude/skills/` |
| OpenCode | `AGENTS.md` | `.agents/skills/`, `.claude/skills/`, `.opencode/skills/` |
| Hermes | `AGENTS.md` | `.agents/skills/` |
| Gemini CLI | `AGENTS.md` (via `context.fileName`) | `.agents/skills/` (alias) |
| Claude Code | `AGENTS.md` when no `CLAUDE.md` exists (v2.1.277+) | `.claude/skills/` only |

Consequence: this repository ships **one** instruction file and **one** skill directory. Claude Code
reads `AGENTS.md` and follows the paths it lists, so `.claude/skills/` is not needed; older Claude
Code builds (< 2.1.277) see neither, which is documented in the README rather than papered over with
a per-client copy. CI fails if a per-client file appears.
