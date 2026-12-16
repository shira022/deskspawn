# ADR Template

## Title
`# ADR-NNN: <short, descriptive decision title>`

## Status
proposed / accepted / superseded / deprecated

## Context
The problem, constraints and forces that led here. No personal information and no absolute paths.

## Decision
What was chosen, and why.

## Consequences
What improves, what gets worse, and what is now constrained. State the trade-off explicitly.

---

## Privacy — mandatory

- No usernames, personal names, email addresses, API keys, tokens or secrets.
- No absolute paths (e.g. `C:\Users\<user>\...`) — always use `~/` or the `<USER_HOME>` placeholder.
- Run the self-check in `.agents/skills/decision-recorder/SKILL.md` before committing.
