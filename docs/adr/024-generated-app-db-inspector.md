# ADR-024: Database inspector for generated apps (schema, ER diagram, data)

## Status

accepted

## Context

Desktop generated apps persist to a local SQLite file via bun:sqlite (ADR-010), at
`~/deskspawn/apps/<appId>/data/app.db`. Users had no in-app way to see which tables exist, how they
relate, or what rows they hold, so inspecting the data meant opening the file with an external tool.

The current generated-app template stores documents in one generic `entries` table (ADR-010), so a
schema view shows a single table. The inspector is therefore built as a general SQLite schema reader
that works for any schema, so it keeps working when generated apps move to per-entity tables.

## Decision

Add a desktop-only DB inspector panel.

| Concern | Decision |
|---|---|
| Placement | Right pane in `MainLayout`, toggled from the header (DB icon), sharing the pane with Preview |
| Rust side | New `commands/db_viewer.rs`; the only path resolver is `workspace::app_dir(appId)/data/app.db` |
| Read connections | `read_only(true)` + `create_if_missing(false)` |
| Identifiers | Table and column names are validated against `sqlite_master` / `PRAGMA table_info` before being quoted; values are always bound parameters |
| Commands | `get_app_db_schema` (tables, columns, PK, FK, row_count), `get_app_db_rows` (limit clamped 1..=200, offset, total), `update_app_db_cell`, `delete_app_db_row`, `run_app_db_sql` |
| SQL execution | One statement only; ATTACH, DETACH, PRAGMA and VACUUM are rejected; 5 s timeout; results capped at 200 rows |
| Write gate | Every write command goes through one `is_owner` helper. Sharing does not exist yet, so it returns true for local apps; it is the single place to consult sharing state later |
| Frontend | `packages/shared/src/components/db/DbPanel.tsx` and `DbErDiagram.tsx` (hand-drawn SVG, no new dependency), typed wrappers in `lib/db-viewer.ts` with a no-op fallback outside desktop, `db.*` i18n keys in en and ja |

## Consequences

- Schema (ER diagram and column list) and row data are visible without leaving the app; owners can
  edit cells, delete rows and run SQL; a future shared view can be made read-only by changing
  `is_owner` alone.
- The inspector depends only on SQLite catalog queries, not on the template schema, so per-entity
  tables need no inspector change to render meaningfully.
- Until generated apps adopt per-entity tables (a separate decision), ER diagrams show the single
  `entries` table; the diagram adds value only once real relationships exist.
- The read gate still exposes the whole database to the local owner, which matches the local-first
  model (ADR-007); SQL input is owner-only and bounded, but it is not an SQL sandbox.
