---
name: skill-crafter
description: Creates or edits an agentskills.io skill from a pattern that appeared three or more times, with evidence, as a reviewable pull request. Use when learnings show a repeated procedure or when a skill is missing a step that keeps biting.
license: MIT
metadata:
  version: "1.0.0"
  category: meta
---

# skill-crafter

The repository's self-improvement path for procedural knowledge (layer L4). A skill is a promise that
the next agent will do a thing the same way; this skill only makes that promise when the evidence
justifies it.

## Trigger

- three or more `learnings/` entries describe the same procedure;
- an existing skill is missing a step that has caused at least one verified failure;
- a new recurring workflow appears (release, migration, provider onboarding).

## Gate — evidence first

A proposal is rejected, not deferred, when it cannot cite:

1. at least **three citable occurrences** (learning files, PRs, or commits) of the same pattern; and
2. the **failure that happens without the skill** (or the cost of doing it ad hoc).

Write the evidence into the PR body. An unevidenced skill is a habit, not knowledge.

## Procedure

1. **Read before writing.** Load every existing `.agents/skills/*/SKILL.md` description and check for
   overlap. Extending an existing skill beats adding a near-duplicate.
2. **Draft** `.agents/skills/<name>/SKILL.md` with spec-strict frontmatter:

```yaml
---
name: <kebab-case, identical to the directory name>
description: <English, what it does + when to use it, <= 1024 chars>
license: MIT
metadata:
  version: "1.0.0"
  category: <delivery|quality|product|meta|documentation>
---
```

   Only those six keys are allowed at the top level. `version`, `tags`, `category` and product-name
   lists belong in `metadata` or nowhere — at least one client hard-fails on unknown keys.
3. **Body**: what the skill is for, trigger, numbered procedure, pass condition, pitfalls. Under 500
   lines. Move long tables and transcripts into `references/`.
4. **Every path must exist.** If the body references `references/x.md` or `scripts/y.mjs`, create it.
5. **Register it**: add the row to the skill index in `AGENTS.md` (skill → use when → path). A skill
   that is not indexed is unreachable; `harness-check` fails on the mismatch either way.
6. **Validate**: `node scripts/check-skills.mjs` must pass.
7. **Open a PR** on `chore/skill-<name>` with: what changed, the evidence links, and the failure mode
   this prevents. At most three skill files per PR so the diff stays reviewable.

## Editing an existing skill

- Patch the smallest section that fixes the failure; do not restructure while fixing.
- If the edit contradicts an accepted ADR, stop and raise the ADR first.
- If the body grows past 500 lines, split it into `references/` in the same PR.

## Never

- Never edit `AGENTS.md`, an accepted ADR, or the branch policy on your own — those are human-owned.
- Never add a client-specific file (`CLAUDE.md`, `.claude/`, `.cursor/`, `.codex/`) to "make a skill
  work" in one tool. That forks the harness.
- Never write a skill whose only evidence is "it felt slow".
