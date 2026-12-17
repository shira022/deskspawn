# ADR-025: Generated desktop apps use per-entity tables and append-only migrations

## Status

accepted

## Context

ADR-010 made desktop generated apps full-stack (Hono + bun:sqlite) and chose a generic document
store: one `entries` table holding documents as JSON, addressed through `/api/data/:collection` and
a collection-based `StorageAdapter` on the frontend. That is simple, but every generated app has the
same one-table schema, so the new DB inspector (ADR-024) can only ever draw a single box, and real
relations (a task that belongs to a list, a comment that belongs to a post) are invisible in SQL and
unenforceable.

The user-facing goal is to inspect an app's database from its ER diagram down to the actual rows;
that only becomes meaningful if generated apps have real tables.

## Decision

Desktop generated apps model entities as real SQLite tables.

| Concern | Decision |
|---|---|
| Schema | One table per entity: `id TEXT PRIMARY KEY` (or INTEGER PK when it fits), `NOT NULL` on required columns, `REFERENCES <table>(id)` for relations, `PRAGMA foreign_keys = ON` |
| Indexes | An index on every foreign key and every column used in WHERE / ORDER BY |
| Migrations | Append-only `MIGRATIONS` array in `src/lib/db.ts`, applied by a runner that records ids in `_migrations` inside a transaction; applied migrations are never edited |
| SQL location | All SQL in `src/lib/db.ts` or in Hono route handlers via its `query`/`get`/`run` helpers; values always bound; the frontend never sends raw SQL |
| API | One REST resource per entity under `/api/<plural>` (`GET`, `GET /:id`, `POST`, `PATCH /:id`, `DELETE /:id`), `400`/`404` with `{ error }` |
| Frontend data layer | `src/lib/api.ts` (fixed fetch helper) plus `src/lib/app-data.ts` (app code). The generic `StorageAdapter` / `ApiAdapter` collection adapter is removed from the desktop template |
| Web template | Unchanged stack (IndexedDB via `StorageAdapter`); its `app-data.ts` wraps `getStorage()` with the same exports so `App.tsx`, store, hooks and types stay shared |
| Example | The desktop template ships a working `notes` resource and migration, with `bun test` coverage using `DATABASE_URL=:memory:` |
| Coder prompt | Desktop section states the table, migration, SQL-ownership and REST rules; the IndexedDB instruction is scoped to the web stack |

Existing generated apps are untouched: they keep their `entries` table on disk and continue to work.
The DB inspector reads any SQLite schema, so old and new apps are both inspectable.

## Consequences

- ER diagrams show real entities and relations; foreign keys and indexes are enforced by SQLite
  rather than implied by application code.
- Schema evolution is auditable: each change is a new migration id, and `_migrations` records what ran.
- Generated apps with related data need joins or several queries, and the AI must write more SQL than
  a single JSON insert. The template's `notes` example and the prompt rules carry that pattern.
- Web generated apps keep the old storage model, so the two platforms differ in data code
  (`api.ts`/`db.ts` vs `storage.ts`); shared demo code is limited to `app-data.ts`.

## Relations

Amends ADR-010: the Hono + bun:sqlite + `app.request()` + `bun test` choices stand, while its
generic `entries` collection store is superseded for newly generated desktop apps.
