# Learnings (layer L3)

Durable, distilled knowledge from real work. This is the repository's memory, not a diary: an entry
exists so that a future session does not rediscover the same pitfall.

## What belongs here — and what does not

| The thing you learned | Where it goes instead |
|---|---|
| A rule that must hold on **every** task | `AGENTS.md` (human approval) |
| A **procedure** you repeat (multi-step workflow) | `.agents/skills/<name>/SKILL.md` |
| A **reason** behind an architecture or policy choice | `docs/adr/NNN-*.md` |
| **One-off history** — "today this failed, here is why" | here |
| **Runtime state** — current branch, plan artifact, scratch output | `.agents/artifacts/` (never committed) |

If two of these overlap, write it once in the most durable layer and link to it from here.

## Format

One topic per file: `YYYY-MM-DD-<kebab-topic>.md`, at most 120 lines.

```markdown
# <Topic>

- **Date**: YYYY-MM-DD
- **Context**: what you were doing
- **Symptom**: what went wrong or surprised you
- **Cause**: verified root cause (not a guess)
- **Fix / Pattern**: the reusable rule
- **Evidence**: command output, file:line, PR link
- **Promoted to**: skill / ADR / AGENTS.md (or "no — one-off")
```

Rules:

- **Evidence or nothing.** "It seems" is not a learning. Cite a command, a line, a PR.
- **No duplicates.** Search `learnings/` for the topic first; update the existing file instead of
  adding a near-identical one.
- **Cap it.** Over 120 lines means the entry is trying to be a skill — move the procedure to
  `.agents/skills/` and leave a pointer.
- **Consolidate.** When three entries describe the same pattern, run `skill-crafter`.
- **English only.** This is public content.
- **No personal data.** No usernames, real home paths, keys or tokens.

## Lifecycle

`knowledge-harvest` writes entries → `session-reviewer` routes findings at session end →
`skill-crafter` promotes a thrice-repeated pattern into a skill or ADR → the weekly `harness-audit`
workflow flags entries older than 90 days that never got promoted (they are either stale or overdue
for promotion).

## Index

| Date | Topic | Promoted to |
|---|---|---|
| 2026-12-13 | agent-harness-audit | `docs/adr/021-agent-harness-agentskills.md`, `AGENTS.md` |
| 2026-12-29 | review-loop-harness | `docs/adr/028-review-loop-harness.md`, `verify`/`review`/`fix` skills |
| 2026-12-29 | review-loop-dogfood | `scripts/lib/review-loop.mjs` invariants, `docs/agent-harness.md` §3.1 |
