# AGENTS.md — DeskSpawn

DeskSpawn is an AI-powered Windows-native app builder: a Tauri v2 + React + TypeScript desktop app that
generates full-stack web apps for its users. This file is the single source of truth for every coding
agent working in this repository. Rules live here; procedures live in skills; reasons live in ADRs.

## 1. MUST — read before you touch anything

1. Read this file completely. It is short on purpose.
2. Read `docs/adr/README.md`. It indexes every architecture decision. Any non-trivial change must be
   consistent with an accepted ADR; if your change contradicts one, stop and propose a new ADR instead
   of silently diverging.
3. Load the skill for your phase from §3 before starting. Do not improvise a procedure a skill already
   defines.
4. Never invent an answer. Read the ADR, then the code, then ask.

## 2. Two contexts — identify which one you are in

| Context | What it is | Stack |
|---|---|---|
| **DeskSpawn (the tool)** | This repository. You modify its source. | Tauri v2 (Rust) + Vite + React 18 + TypeScript + Tailwind + shadcn/ui + SQLite (sqlx) |
| **Generated apps** | The web apps DeskSpawn produces for users, via the sidecar AI. | Vite + React 18 + TypeScript + Hono + bun:sqlite (no Rust, no Tauri) |

Cargo/Rust rules apply only to the tool. Generated-app code comes from the sidecar system prompt, not
from these skills.

## 3. Skills — load on demand, never all at once

| Skill | Use when | Read |
|---|---|---|
| `plan` | A new feature, epic or significant change starts | `.agents/skills/plan/SKILL.md` |
| `implement` | A plan is approved and parallel implementation begins | `.agents/skills/implement/SKILL.md` |
| `verify` | Implementation is done, or fixes were applied | `.agents/skills/verify/SKILL.md` |
| `review` | Verification passed; needs an independent review session | `.agents/skills/review/SKILL.md` |
| `fix` | A review report contains findings to resolve | `.agents/skills/fix/SKILL.md` |
| `merge` | All gates passed; branch promotion or release work | `.agents/skills/merge/SKILL.md` |
| `decision-recorder` | **Any** architecture, stack or policy decision is made | `.agents/skills/decision-recorder/SKILL.md` |
| `add-language` | A new UI language is added to the product | `.agents/skills/add-language/SKILL.md` |
| `secure-api-key-e2e` | Running E2E against a real provider API | `.agents/skills/secure-api-key-e2e/SKILL.md` |
| `knowledge-harvest` | A non-trivial task finished and taught you something | `.agents/skills/knowledge-harvest/SKILL.md` |
| `skill-crafter` | The same pattern appeared 3+ times and deserves a skill | `.agents/skills/skill-crafter/SKILL.md` |
| `session-reviewer` | End of a work session | `.agents/skills/session-reviewer/SKILL.md` |

Each `SKILL.md` is spec-strict (agentskills.io): `name` matches the directory, `description` is English
and states what + when, long procedures live in that skill's `references/`.

## 4. Memory — where knowledge lives (four layers)

| Layer | Location | Lifetime | Who writes |
|---|---|---|---|
| L1 Rules | this file | stable; human approval only | humans |
| L2 Decisions | `docs/adr/NNN-*.md` + index | permanent; supersede, never delete | agents propose, humans accept |
| L3 Learnings | `learnings/YYYY-MM-DD-<topic>.md` | permanent, consolidated over time | agents, inside a PR |
| L4 Skills | `.agents/skills/` | permanent; proposal + review | agents propose, humans merge |
| L0 State | `.agents/artifacts/` | throwaway, never committed | agents |

Routing (see `learnings/README.md`): a fact needed on **every** task goes here; a **procedure** goes to
a skill; a **reason** goes to an ADR; **one-off history** goes to `learnings/`; **runtime state** goes
to `.agents/artifacts/` and is never committed.

## 5. ADRs are mandatory

- Any decision touching architecture, stack, dependencies, storage, security, distribution or the agent
  process MUST be recorded with `decision-recorder` in `docs/adr/NNN-kebab-title.md`.
- Every new ADR MUST be added to `docs/adr/README.md` (number, title, status, read-when) in the same
  PR. An unindexed ADR is invisible, which makes it useless.
- Status: `proposed` → `accepted` (human) → `superseded`. Never edit an accepted decision to mean
  something else; write a new ADR.
- ADRs are public: no personal names, emails, absolute paths, keys or machine identifiers.

## 6. Workflow and gates

`PLAN → IMPLEMENT → VERIFY → REVIEW → FIX (loop) → MERGE`. `review` and `fix` run in sessions that did
not write the code under review. Artifacts, phase transitions and session isolation are specified in
`docs/agent-harness.md`.

Branches: `<type>/*` → `develop` (agents merge after CI) → `main` (humans only).
Commits: `<type>: <description>`, type in `feat fix docs refactor test chore`.

## 7. Commands

```bash
pnpm install                 # deps (pnpm only; never npm)
pnpm lint                    # ESLint
pnpm test                    # vitest
pnpm build                   # Vite build (all workspaces)
pnpm --filter web exec tsc -b --noEmit              # typecheck (the -b is required)
pnpm --filter desktop exec tsc -b --noEmit         # desktop typecheck (package name is "desktop")
node scripts/verify.mjs                            # full local verify pipeline (writes the report)
node scripts/review-loop.mjs next --slug <slug>    # review/fix loop state: what is allowed next
cargo test                   # in apps/desktop/src-tauri
cargo clippy -- -D warnings  # in apps/desktop/src-tauri
node scripts/check-versions.mjs                   # version consistency gate
node scripts/check-skills.mjs                     # harness gate (this file, skills, ADRs, language)
python3 scripts/set-version.py <version>          # bump every version at once
```

## 8. Repository rules

- **Language**: everything committed (docs, ADRs, skills, learnings, code comments in files you touch,
  commit messages, PR text) is English. Product translations in
  `packages/shared/src/locales/{en,ja}` are data, not repo content, and stay translated.
- **No client-specific agent files**: `CLAUDE.md`, `.claude/`, `.cursor/`, `.codex/`,
  `.github/copilot-instructions.md`, `GEMINI.md` must not exist. Every client reads this file plus
  `.agents/skills/`; a per-client copy forks the harness. CI enforces this.
- **Single version**: root, `apps/web`, `apps/desktop`, sidecar, `packages/*`, `tauri.conf.json`,
  `Cargo.toml` and the release tag always share one `major.minor.patch`.
- **i18n**: never hardcode user-facing strings. Use `useTranslation()` / `i18n.t()` with keys in
  `packages/shared/src/locales/{en,ja}/common.json`; languages are defined in
  `packages/shared/src/lib/languages.ts`.
- **Shared code**: common UI, chat, AI, storage, i18n and types go in `packages/shared/src/` and are
  imported as `@deskspawn/shared` (ADR-014). `apps/web/src` and `apps/desktop/src` hold platform entry
  points and glue only.
- **Dependencies**: `react`, `react-dom`, `@tauri-apps/api`, `@tauri-apps/plugin-*`, `tailwindcss`,
  `@tailwindcss/forms`, `@tailwindcss/typography`, `lucide-react`, `@radix-ui/*`; Rust side `tauri`,
  `tauri-build`, `serde`, `serde_json`, `sqlx` (sqlite), `tokio`. Anything else needs human approval.
- **Privacy**: this is a public repository. No usernames, emails, absolute paths, keys or tokens in any
  committed file; use `~/...` or `<USER_HOME>/...`.
