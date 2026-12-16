---
name: decision-recorder
description: Records architecture decisions as ADRs in docs/adr and keeps docs/adr/README.md in sync. Use whenever a decision touches architecture, tech stack, dependencies, storage, security, distribution or the agent process.
license: MIT
metadata:
  version: "2.0.0"
  category: documentation
---

# decision-recorder

Every non-trivial decision in this repository ends up as an ADR. An unrecorded decision is invisible
to the next session; an unindexed ADR is invisible to everyone. This skill covers both.

## Before you start

1. Read `docs/adr/README.md` (the index) and the ADRs it points to that touch your topic.
2. Find the highest number in `docs/adr/` — your new ADR is one past it, zero-padded to three digits.
3. Check `docs/adr/_template.md`.

## Create an ADR when

- the decision affects the architecture as a whole;
- you pick or replace a stack, framework, library, storage engine or distribution channel;
- you accept a significant trade-off;
- you change a policy an existing ADR established (then supersede it, do not edit it);
- you change the agent process itself (harness, gates, skills policy).

Do **not** record trivial choices. Decision debt drowns the important records.

## File and structure

```
docs/adr/NNN-kebab-title.md
```

Required sections, in this order:

| Section | Content |
|---|---|
| Title | `# ADR-NNN: <short decision>` |
| Status | `proposed` / `accepted` / `superseded` / `deprecated` |
| Context | the problem, constraints and forces that led here |
| Decision | what was chosen and why |
| Consequences | what gets better, what gets worse, what is now constrained |

Write Context and Consequences as prose that a newcomer can act on. Prefer one clear paragraph over
restating the whole discussion.

## Status and relations

- New ADRs start `proposed`. Only a human moves one to `accepted`.
- Superseding: set the old ADR to `superseded`, add `Superseded by ADR-NNN`, and reference
  `Supersedes ADR-NNN` in the new one. Never rewrite an accepted decision to mean something else.
- Related decisions: cross-reference explicitly (`Related to ADR-XXX`).

## Update the index — mandatory, same commit

`docs/adr/README.md` carries one row per ADR: number, title, status, and "read when". Adding a file
without the row is an incomplete job: the index is how an agent decides which decision to read.

## Privacy — public repository

Never include, in any ADR:

- usernames, real personal names, email addresses;
- absolute paths (`C:\Users\<user>\...`, `/home/<user>/...`);
- API keys, tokens, secrets, passwords;
- machine identifiers (hostname, MAC, licence key, disk serial);
- private organisation or client names.

Write paths generically: `~/deskspawn/projects/` or `<USER_HOME>/deskspawn/config/`.

Checklist before committing:

1. No absolute paths (`C:\Users\`, `/home/`).
2. No `api_key` / `token` / `secret` values.
3. No personal names or email addresses.
4. Real data found → replace with `<PLACEHOLDER>`.

## Finish

Report which ADRs you created or updated, and confirm the index row exists. If the change came from
a PR, link the ADR in the PR body (the template has an `ADR:` line).

## Gotchas

- ADRs are version-controlled: accuracy matters more than sounding decisive.
- Status must be one of `proposed`, `accepted`, `superseded`, `deprecated`.
- Revisit accepted ADRs when experience contradicts them — that is a new ADR, not an edit.
