# ADR-021: Single-source agent harness (AGENTS.md, spec-strict skills, four-layer memory)

## Status

accepted (2026-12-13)

## Context

The repository shipped an agent harness that nobody else could use reliably:

- The only instructions lived in `.agents/AGENTS.md`, not at the repository root, so a freshly
  cloned workspace gave an agent nothing to read. The same file carried a duplicated Japanese
  section.
- Ten skills lived in `.agents/skills/`. Eight had no YAML frontmatter at all, so a compliant client
  could not see their `name` or `description` and never offered them. Two carried non-spec top-level
  keys (`version`, `tags`, `category`) plus a `compatibility` field listing product names — and at
  least one client's packaging path rejects unknown keys with a hard error instead of ignoring them.
- Two descriptions were Japanese, and the detail bodies mixed Japanese and English.
- The same "Context Note" paragraph was copy-pasted into eight skills; there was no index of skills
  anywhere, and no CI job validated any of it.
- `docs/adr/` had twenty decisions and no index, so "always consult the ADRs" was not executable:
  an agent had to `ls` the directory and guess which file mattered.
- The README claimed agentskills.io compatibility, which overstated reality in both directions: the
  file format was not compliant, and `.agents/skills/` is read by most clients but not all.

Two product constraints frame the fix. DeskSpawn is public OSS, so its committed content must be
readable by contributors who do not speak Japanese. And it must work with whichever coding agent a
contributor already uses — Codex, Copilot, Cursor, OpenCode, Hermes, Gemini CLI, Claude Code — with
no per-vendor fork of the harness to keep in sync.

## Decision

1. **One instruction file at the repository root** (`AGENTS.md`, English, ≤120 lines) holding the
   mandatory rules, the skill index (skill → when to use → exact path), the memory map, the ADR
   policy and the command list. Detail moves to `docs/agent-harness.md`.
2. **One skill directory** (`.agents/skills/`) with spec-strict `SKILL.md` frontmatter: only the six
   allowed keys, `name` equal to the directory name, English `description` stating what and when,
   long procedures in `references/`. Boilerplate repeated across skills is hoisted into `AGENTS.md`.
3. **No per-client files.** No `CLAUDE.md`, `.claude/`, `.cursor/`, `.codex/`, or
   `.github/copilot-instructions.md`. Clients that do not discover `.agents/skills/` are told where
   the files are by `AGENTS.md` and read them directly. CI fails if such a file is added.
   No symlinks either: Windows checkouts with `core.symlinks=false` materialise them as text files.
4. **ADRs are mandatory and indexed.** `docs/adr/README.md` is the map (number, title, status, when
   to read). Every new ADR is added to it in the same change; `decision-recorder` treats the index
   update as part of recording the decision.
5. **Four-layer memory** replaces ad-hoc notes: L1 rules (`AGENTS.md`), L2 decisions (`docs/adr/`),
   L3 learnings (`learnings/`, append-oriented, one topic per file, consolidated), L4 skills
   (`.agents/skills/`). Working state lives in `.agents/artifacts/` and is never committed.
6. **Self-improvement is a PR, not a mutation.** `knowledge-harvest` writes learnings, `skill-crafter`
   proposes skill edits with evidence (three citable occurrences), `session-reviewer` routes findings
   to the right layer. Agents may merge into `develop`; `AGENTS.md`, accepted ADRs and branch policy
   changes stay human-only.
7. **Repository content is English.** Docs, ADRs, skills, learnings, code comments touched in a PR,
   commit messages and PR text. Product translations (`packages/shared/src/locales/{en,ja}`) are
   product data and are explicitly out of scope. Git history is not rewritten.

## Consequences

- A new contributor's agent reads one file and knows the rules, the skills and where the decisions
  are; nothing is duplicated per vendor.
- Skill descriptions become the discovery surface, so a missing or vague description is now a visible
  defect caught by CI rather than silent invisibility.
- Claude Code older than 2.1.277 gets no instructions and no skills; this is documented in the README
  as a version requirement instead of being worked around with a second copy of the harness.
- Translating twenty ADRs and four documents is a one-time cost and rewrites nothing in history;
  commit messages stay Japanese for the past, and the rule applies forward only.
- Two new gates (skill validation, English-only) can block a PR that would previously merge. That is
  the point: an unvalidated harness rots faster than the code it governs.
