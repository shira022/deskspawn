---
name: knowledge-harvest
description: Extracts reusable learnings from a finished non-trivial task and writes one entry to learnings/, routing facts and procedures to the right layer. Use after solving a hard bug, discovering a non-obvious constraint, or finishing work that took many steps.
license: MIT
metadata:
  version: "1.0.0"
  category: meta
---

# knowledge-harvest

Turns what a session learned into something the next session does not have to rediscover. This is the
write path for layer L3 (`learnings/`), and the router that decides when a finding actually belongs
somewhere more durable.

## Trigger

- a non-trivial task finished (roughly 5+ tool calls, or a bug that needed real investigation);
- a non-obvious constraint or provider behaviour was discovered;
- the same mistake was made twice.

Skip it for routine edits: a write that restates the diff is noise.

## Procedure

1. **Decide the layer.** Do not default to `learnings/`.
   - Rule that must always hold → propose an `AGENTS.md` edit (human approval).
   - Multi-step procedure → update or create a skill (`skill-crafter`).
   - A reason behind an architecture or policy choice → ADR (`decision-recorder`).
   - One-off history, pitfall, provider quirk → `learnings/`.
   - Runtime state → `.agents/artifacts/` (never committed).
2. **Search before writing.** `grep -ril "<keyword>" learnings/` and read any near-match. If an entry
   covers the topic, update it instead of adding a second file. Duplicates are worse than gaps.
3. **Write one file**: `learnings/YYYY-MM-DD-<kebab-topic>.md`, using the format in
   `learnings/README.md` (Date, Context, Symptom, Cause, Fix / Pattern, Evidence, Promoted to).
   - Cause must be **verified**, not inferred. Cite the command, `file:line`, or PR that proves it.
   - Keep it under 120 lines. Longer means it is a procedure — move it to a skill.
4. **Update the index** at the bottom of `learnings/README.md` (date, topic, promoted-to).
5. **Count the pattern.** If three entries now describe the same pattern, hand off to `skill-crafter`
   instead of writing a fourth.

## Evidence standard

| Acceptable | Not acceptable |
|---|---|
| `cargo test` output showing the fix | "should work now" |
| `file:line` where the guard lives | "somewhere in the sidecar" |
| PR link with CI green | "CI probably passes" |
| Provider docs / changelog line | "everyone knows X" |

If you cannot cite evidence, write nothing and say so.

## Constraints

- English only, no personal data, no real home paths, no keys.
- One topic per file.
- This skill writes files inside the repository and commits them as part of the current PR. It never
  pushes to `main` and never edits `AGENTS.md` on its own.
