# Agent harness audit (cross-client skill discovery)

- **Date**: 2026-12-13
- **Context**: Auditing DeskSpawn's agent harness for agentskills.io compliance and provider
  independence before restructuring it.
- **Symptom**: 8 of 10 skills had no frontmatter and could not be discovered by any compliant
  client; the instructions lived in `.agents/AGENTS.md` instead of the repository root; the README
  claimed agentskills.io compatibility that did not hold.
- **Cause**: "agentskills.io compatible" was treated as one claim. It is two: the *file format*
  (SKILL.md + `name`/`description`) and the *directory* a client scans. The format is portable; the
  directory is not. Skills were written by hand without validation, so nothing caught the gap.
- **Fix / Pattern**: one root `AGENTS.md` that indexes every skill by path, spec-strict frontmatter,
  and a CI gate (`harness-check`) that validates frontmatter, index sync and language. Never claim
  cross-client support without citing that client's own documentation.
- **Evidence** (verified 2026-12-13):
  - Codex: `$CWD/.agents/skills` is the documented default location.
  - OpenCode: discovers `.opencode/skills`, and `.claude/skills` / `.agents/skills` for compatibility.
  - Cursor: lists `.agents/skills/` as a project-level skill directory; `AGENTS.md` in the repo root.
  - Copilot (VS Code, cloud agent): `AGENTS.md` or `.github/copilot-instructions.md`.
  - Claude Code: docs list only `.claude/skills`; the CHANGELOG has no `.agents/skills` entry, and
    `anthropics/claude-code#31005` ("Support for AGENTS.md and .agents/skills/") is still open, while
    its `AGENTS.md` half shipped in v2.1.277.
  - Frontmatter strictness: the spec allows exactly `name`, `description`, `license`,
    `compatibility`, `metadata`, `allowed-tools`; at least one client's packaging path raises a hard
    error on unknown keys.
- **Promoted to**: `docs/adr/021-agent-harness-agentskills.md`, `AGENTS.md`,
  `docs/agent-harness.md` §8.
