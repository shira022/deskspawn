# ADR-029: Generated-app data protection (migration approval, DB backups, checkpoint data separation)

## Status

proposed

## Context

Generated desktop apps persist user data in a SQLite file at `~/deskspawn/apps/<appId>/data/app.db`
(ADR-010, ADR-025). Three existing paths can change or erase that data without the user's consent:

- The AI appends migrations to `src/lib/db.ts`; `openDb()` applies pending migrations on every
  server start with no approval and no backup. The "never drop user data" rule exists only in the
  coder prompt.
- Chat checkpoints snapshot the whole project directory except a few ignored directories, and
  `data/` is not among them. Editing or regenerating a message restores the checkpoint and silently
  reverts the database to the snapshot.
- `bun run build` / `bun run preview` are allowlisted without checking `package.json`, while the AI
  may rewrite `package.json`, so an edited build script could execute arbitrary code that touches
  `app.db`.

Most users are not engineers: showing raw SQL first as the approval surface is the wrong default.

## Decision

Protect generated-app data with four mechanisms:

| Concern | Decision |
|---|---|
| Approval gate | Before the generated app API server starts with pending migrations, the sidecar holds the restart and returns a structured summary of each pending change. The UI shows plain-language statements in the user's language, built deterministically from the parsed SQL plus affected row counts (no LLM call), with a collapsed "Show SQL" disclosure holding the raw SQL. Destructive changes are highlighted. Nothing is applied until the user approves. |
| Backups | The template snapshots `data/app.db` with `VACUUM INTO` under `.deskspawn/db-backups/` before applying pending migrations, keeping the newest 5. Sidecar endpoints list and restore backups (pre-restore safety copy taken first, API server stopped before the swap); the DB panel exposes them. |
| Checkpoints | Code checkpoints exclude `data/`. Each checkpoint stores its own DB snapshot and applied migration ids under its directory. On restore, if the DB has migrations the checkpoint code does not know, a plain-language dialog shows the impact (rows added since, changed, deleted, whole tables dropped) and lets the user restore the data too (recommended, undoable via the automatic pre-restore backup) or keep current data. |
| Script validation | `scripts.build` and `scripts.preview` must equal the template values (`tsc -b && vite build`, `vite preview`), enforced wherever `scripts.dev` is validated and in the Rust command allowlist. |

Migrations stay append-only; there are no down migrations.

## Consequences

- No AI-driven schema or data change reaches an existing database without an explicit user action,
  and every applied change leaves a restorable backup.
- Non-additive migrations followed by a code rollback no longer corrupt data silently; the user is
  told exactly what restoring data would do.
- The migration summary classifier must be maintained when new statement shapes appear; unknown
  statements are treated as destructive and fall back to a generic warning.
- Arbitrary edits to `package.json` build or preview scripts are now rejected, so a template change
  to those scripts must be updated in both the template and the validators.

## Relations

Amends ADR-024 (DB inspector gains a backups section) and ADR-025 (migration application gains an
approval gate). Builds on ADR-013 checkpoint storage and ADR-004 security model.
