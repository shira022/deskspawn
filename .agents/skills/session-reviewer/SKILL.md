---
name: session-reviewer
description: Closes a work session with a short retrospective that routes each finding to a rules edit, an ADR, a learning entry or a skill change. Use at the end of any session that changed code, decisions or process.
license: MIT
metadata:
  version: "1.0.0"
  category: meta
---

# session-reviewer

Ends the loop. Without it, `learnings/` fills with raw notes and nothing is ever promoted to a rule, a
skill or a decision.

## Trigger

End of a session that produced commits, decisions, or reusable knowledge. Skip for pure
question-and-answer sessions with no artifacts.

## Procedure

1. **Collect what happened.** `git log --oneline <base>..HEAD`, `git status`, the artifacts in
   `.agents/artifacts/`, and the PRs touched. Facts only.
2. **Read the last two retrospectives** (`learnings/session-review-*.md`) so the same improvement is
   not proposed a third time.
3. **Classify each finding** into exactly one layer:

   | Finding | Destination | Owner |
   |---|---|---|
   | "we must always do X" | `AGENTS.md` edit proposal | human approves |
   | "we decided X because Y" | ADR (`decision-recorder`) | human accepts |
   | "X bit us, here is the cause" | `learnings/` entry | agent, in the PR |
   | "this procedure keeps repeating" | skill edit (`skill-crafter`) | human merges |
   | "this run state matters" | `.agents/artifacts/` | nobody, never committed |

4. **Write** `learnings/session-review-YYYY-MM-DD.md` (under 120 lines):

   - Accomplished — what shipped, what is open.
   - Learned — new facts, with evidence.
   - Friction — what slowed the session down, and the concrete fix.
   - Routed — the table above, filled in.
   - Next — at most three items, each with a file or a command.

5. **Act on the cheap ones now**: learning entries and index rows go into the current commit. Rules,
   skills and ADRs go out as proposals, not silent edits.
6. **Update the `learnings/README.md` index.**

## Constraints

- Honest, not flattering: name the wasted hour and why. A retrospective that only lists wins is
  worthless.
- No duplicate improvements — check the previous retrospectives first.
- English only, no personal data, no real paths, no keys.
