## Description

Please include a summary of the change and which issue is fixed.

Fixes # (issue)

## Type of change

- [ ] Bug fix (non-breaking change which fixes an issue)
- [ ] New feature (non-breaking change which adds functionality)
- [ ] Breaking change (fix or feature that would cause existing functionality to not work as expected)
- [ ] Documentation update
- [ ] Refactoring / Chore
- [ ] Harness (AGENTS.md, skills, learnings, CI gates)

## Decisions and skills

- ADR: none | `docs/adr/NNN-kebab-title.md` (also added to `docs/adr/README.md`)
- Skills: none | updated `<name>` | added `<name>` (also listed in the `AGENTS.md` index)
- Learnings: none | `learnings/YYYY-MM-DD-<topic>.md`

## How Has This Been Tested?

- [ ] `pnpm lint` passes
- [ ] `pnpm --filter web exec tsc -b --noEmit` passes
- [ ] `pnpm --filter deskspawn-desktop exec tsc -b --noEmit` passes
- [ ] `pnpm test` passes (if applicable)
- [ ] `node scripts/check-skills.mjs` passes (harness changes)
- [ ] Manual testing in the desktop app

## Checklist:

- [ ] My code follows the code style of this project
- [ ] I have updated the documentation accordingly (if needed)
- [ ] I have added tests that prove my fix is effective or that my feature works (if applicable)
- [ ] New and existing tests pass locally
- [ ] Committed content is English (product translations in `packages/shared/src/locales/` excluded)
- [ ] No per-client agent files added (`CLAUDE.md`, `.claude/`, `.cursor/`, `.codex/`)

## Additional context

Add any other context about the PR here.
