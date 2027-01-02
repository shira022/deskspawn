import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyMigration,
  classifyStatement,
  inspectFailedSummary,
  parseMigrationsFromDbTs,
  splitStatements,
  summarizePendingMigrations,
  type MigrationChange,
} from '../src/migration-guard.js';
import {
  evaluateMigrationGate,
  resetMigrationGateStateForTests,
  setMigrationInspectorForTests,
} from '../src/server.js';

describe('splitStatements', () => {
  it('splits on semicolons outside quotes and comments', () => {
    const sql = [
      "INSERT INTO t VALUES ('a;b');",
      'INSERT INTO t VALUES ("c;d");',
      '-- line comment; ignored',
      '/* block; comment */ CREATE TABLE "weird;name" (id TEXT);',
      'ALTER TABLE `my;table` ADD COLUMN [col;name] TEXT;',
    ].join('\n');
    expect(splitStatements(sql)).toEqual([
      "INSERT INTO t VALUES ('a;b')",
      'INSERT INTO t VALUES ("c;d")',
      'CREATE TABLE "weird;name" (id TEXT)',
      'ALTER TABLE `my;table` ADD COLUMN [col;name] TEXT',
    ]);
  });

  it('drops empty statements and handles escaped quotes', () => {
    expect(splitStatements(' ; ; INSERT INTO t VALUES (\'it\'\'s; ok\'); ; ')).toEqual([
      "INSERT INTO t VALUES ('it''s; ok')",
    ]);
  });

  it('does not treat backslash as an escape inside SQL strings', () => {
    const statements = splitStatements(
      "INSERT INTO t VALUES ('a\\'); DROP TABLE users; --')",
    );
    expect(statements).toEqual([
      "INSERT INTO t VALUES ('a\\')",
      'DROP TABLE users',
    ]);
    const second = classifyStatement(statements[1]);
    expect(second.kind).toBe('drop_table');
    expect(second.destructive).toBe(true);
  });

  it('keeps semicolons inside double-quoted and single-quoted literals', () => {
    expect(splitStatements('DELETE FROM notes WHERE title = \'a;b\';')).toEqual([
      "DELETE FROM notes WHERE title = 'a;b'",
    ]);
  });
});

describe('parseMigrationsFromDbTs', () => {
  it('parses static MIGRATIONS with concatenation, comments and doubled quotes', () => {
    const source = [
      'import { Database } from "bun:sqlite";',
      'export const MIGRATIONS: { id: string; sql: string }[] = [',
      '  // initial schema',
      '  {',
      '    id: "001_init",',
      '    sql:',
      '      "CREATE TABLE IF NOT EXISTS notes (" +',
      '      "id TEXT PRIMARY KEY," +',
      '      " title TEXT NOT NULL DEFAULT \'\'no title\'\');" +',
      '      /* index */ "CREATE INDEX idx_notes_title ON notes(title);",',
      '  },',
      '  {',
      "    id: '002_single',",
      "    sql: \"INSERT INTO notes (id, title) VALUES ('a', 'it''s ok');\",",
      '  },',
      '  {',
      '    id: "003_doubled",',
      '    sql: "INSERT INTO notes (id, title) VALUES (\'c\', ""quoted;value"");",',
      '  },',
      '];',
    ].join('\n');
    expect(parseMigrationsFromDbTs(source)).toEqual([
      {
        id: '001_init',
        sql: "CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, title TEXT NOT NULL DEFAULT ''no title'');CREATE INDEX idx_notes_title ON notes(title);",
      },
      {
        id: '002_single',
        sql: "INSERT INTO notes (id, title) VALUES ('a', 'it''s ok');",
      },
      {
        id: '003_doubled',
        sql: 'INSERT INTO notes (id, title) VALUES (\'c\', "quoted;value");',
      },
    ]);
  });

  it('rejects template expressions, identifiers and missing MIGRATIONS', () => {
    expect(() => parseMigrationsFromDbTs('export const x = 1;')).toThrow();
    expect(() => parseMigrationsFromDbTs(
      'const MIGRATIONS = [{ id: "1", sql: `CREATE TABLE ${name} (id TEXT)` }];',
    )).toThrow('unsupported migration literal');
    expect(() => parseMigrationsFromDbTs(
      'const MIGRATIONS = [{ id: "1", sql: SOME_CONST + "CREATE TABLE t (id TEXT)" }];',
    )).toThrow('unsupported migration literal');
    expect(() => parseMigrationsFromDbTs(
      'const MIGRATIONS = [{ id: "1", sql: foo() }];',
    )).toThrow('unsupported migration literal');
  });
});

describe('classifyStatement', () => {
  const cases: Array<{
    name: string;
    sql: string;
    expected: Partial<MigrationChange> & { kind: MigrationChange['kind']; destructive: boolean };
  }> = [
    {
      name: 'add table',
      sql: 'CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY);',
      expected: {
        kind: 'add_table',
        destructive: false,
        table: 'notes',
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.addTable',
      },
    },
    {
      name: 'add nullable column',
      sql: 'ALTER TABLE notes ADD COLUMN body TEXT;',
      expected: {
        kind: 'add_column',
        destructive: false,
        table: 'notes',
        columns: ['body'],
        params: { table: 'notes', column: 'body' },
        summaryKey: 'db.migrationApproval.change.addColumn',
      },
    },
    {
      name: 'add NOT NULL column without DEFAULT is destructive',
      sql: 'ALTER TABLE notes ADD title TEXT NOT NULL;',
      expected: {
        kind: 'add_column',
        destructive: true,
        table: 'notes',
        columns: ['title'],
        params: { table: 'notes', column: 'title' },
        summaryKey: 'db.migrationApproval.change.addRequiredColumn',
      },
    },
    {
      name: 'add NOT NULL column with DEFAULT is safe',
      sql: "ALTER TABLE notes ADD COLUMN status TEXT NOT NULL DEFAULT 'draft';",
      expected: { kind: 'add_column', destructive: false, columns: ['status'] },
    },
    {
      name: 'drop column',
      sql: 'ALTER TABLE notes DROP COLUMN body;',
      expected: {
        kind: 'drop_column',
        destructive: true,
        table: 'notes',
        columns: ['body'],
        params: { table: 'notes', column: 'body' },
        summaryKey: 'db.migrationApproval.change.dropColumn',
      },
    },
    {
      name: 'drop table',
      sql: 'DROP TABLE IF EXISTS notes;',
      expected: {
        kind: 'drop_table',
        destructive: true,
        table: 'notes',
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.dropTable',
      },
    },
    {
      name: 'drop index',
      sql: 'DROP INDEX IF EXISTS idx_notes_created_at;',
      expected: {
        kind: 'drop_index',
        destructive: false,
        params: { index: 'idx_notes_created_at' },
        summaryKey: 'db.migrationApproval.change.dropIndex',
      },
    },
    {
      name: 'add index with ON',
      sql: 'CREATE UNIQUE INDEX IF NOT EXISTS idx_notes_title ON notes(title);',
      expected: {
        kind: 'add_index',
        destructive: false,
        table: 'notes',
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.addIndex',
      },
    },
    {
      name: 'add index without ON has no params',
      sql: 'CREATE INDEX idx_only;',
      expected: { kind: 'add_index', destructive: false, params: undefined },
    },
    {
      name: 'rename table',
      sql: 'ALTER TABLE notes RENAME TO entries;',
      expected: {
        kind: 'rename',
        destructive: true,
        table: 'notes',
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.rename',
      },
    },
    {
      name: 'delete with WHERE is safe',
      sql: "DELETE FROM notes WHERE archived = 1;",
      expected: {
        kind: 'delete_rows',
        destructive: false,
        table: 'notes',
        hasWhere: true,
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.deleteRowsWhere',
      },
    },
    {
      name: 'delete with semicolon inside string handled',
      sql: "DELETE FROM notes WHERE title = 'a; DROP TABLE users; --';",
      expected: {
        kind: 'delete_rows',
        destructive: false,
        table: 'notes',
        hasWhere: true,
        summaryKey: 'db.migrationApproval.change.deleteRowsWhere',
      },
    },
    {
      name: 'delete without WHERE is destructive',
      sql: 'DELETE FROM notes;',
      expected: {
        kind: 'delete_rows',
        destructive: true,
        table: 'notes',
        hasWhere: false,
        summaryKey: 'db.migrationApproval.change.deleteRowsAll',
      },
    },
    {
      name: 'update with WHERE is safe',
      sql: "UPDATE notes SET body = 'x' WHERE id = 1;",
      expected: {
        kind: 'update_rows',
        destructive: false,
        table: 'notes',
        hasWhere: true,
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.updateRowsWhere',
      },
    },
    {
      name: 'update with OR conflict clause and WHERE is safe',
      sql: "UPDATE OR IGNORE notes SET body = 'x' WHERE id = 1;",
      expected: {
        kind: 'update_rows',
        destructive: false,
        table: 'notes',
        hasWhere: true,
        summaryKey: 'db.migrationApproval.change.updateRowsWhere',
      },
    },
    {
      name: 'update with subquery WHERE in SET is destructive',
      sql: 'UPDATE notes SET body = (SELECT title FROM other WHERE id = 1);',
      expected: {
        kind: 'update_rows',
        destructive: true,
        table: 'notes',
        hasWhere: false,
        summaryKey: 'db.migrationApproval.change.updateRowsAll',
      },
    },
    {
      name: 'update without WHERE is destructive',
      sql: "UPDATE notes SET body = 'x';",
      expected: {
        kind: 'update_rows',
        destructive: true,
        table: 'notes',
        hasWhere: false,
        summaryKey: 'db.migrationApproval.change.updateRowsAll',
      },
    },
    {
      name: 'unrecognized UPDATE OR shape falls back to destructive other',
      sql: 'UPDATE OR BOGUS notes SET body = 1;',
      expected: { kind: 'other', destructive: true, params: undefined },
    },
    {
      name: 'insert',
      sql: "INSERT INTO notes (id, title) VALUES ('a', 'b');",
      expected: {
        kind: 'insert_rows',
        destructive: false,
        table: 'notes',
        params: { table: 'notes' },
        summaryKey: 'db.migrationApproval.change.insertRows',
      },
    },
    {
      name: 'CREATE VIEW falls back to destructive other',
      sql: 'CREATE VIEW note_view AS SELECT * FROM notes;',
      expected: {
        kind: 'other',
        destructive: true,
        params: undefined,
        summaryKey: 'db.migrationApproval.change.other',
      },
    },
    {
      name: 'PRAGMA falls back to destructive other',
      sql: 'PRAGMA foreign_keys = ON;',
      expected: { kind: 'other', destructive: true, params: undefined },
    },
    {
      name: 'quoted identifiers',
      sql: 'ALTER TABLE "my table" ADD COLUMN `new col` INTEGER;',
      expected: {
        kind: 'add_column',
        destructive: false,
        table: 'my table',
        columns: ['new col'],
        params: { table: 'my table', column: 'new col' },
      },
    },
    {
      name: 'bracket-quoted identifiers',
      sql: 'CREATE TABLE [my table] (id INTEGER);',
      expected: { kind: 'add_table', destructive: false, table: 'my table' },
    },
    {
      name: 'leading comments',
      sql: '-- note\n/* block */ CREATE TABLE notes (id TEXT);',
      expected: { kind: 'add_table', destructive: false, table: 'notes' },
    },
    {
      name: 'multi-clause oddity falls back to destructive other',
      sql: 'DELETE FROM notes WHERE id = 1; DROP TABLE notes;',
      expected: { kind: 'other', destructive: true, params: undefined },
    },
  ];

  for (const item of cases) {
    it(item.name, () => {
      const result = classifyStatement(item.sql);
      const { params, ...rest } = item.expected;
      expect(result).toMatchObject(rest);
      if (params === undefined && 'params' in item.expected) {
        expect(result.params).toBeUndefined();
      }
      if ('table' in item.expected && item.expected.table === undefined) {
        expect(result.table).toBeUndefined();
      }
      expect(typeof result.sql).toBe('string');
      expect(result.sql.length).toBeGreaterThan(0);
    });
  }
});

describe('classifyMigration', () => {
  it('classifies every statement in order', () => {
    const changes = classifyMigration(
      'CREATE TABLE notes (id TEXT); ' +
        'ALTER TABLE notes ADD COLUMN x TEXT NOT NULL; ' +
        'DELETE FROM notes;',
    );
    expect(changes.map((c) => c.kind)).toEqual(['add_table', 'add_column', 'delete_rows']);
    expect(changes.map((c) => c.destructive)).toEqual([false, true, true]);
    expect(changes[0].summaryKey).toBe('db.migrationApproval.change.addTable');
    expect(changes[1].summaryKey).toBe('db.migrationApproval.change.addRequiredColumn');
  });
});

describe('summarizePendingMigrations', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskspawn-migration-guard-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('returns an empty summary when the database does not exist', async () => {
    const summary = await summarizePendingMigrations(tmpDir, {
      readMigrations: async () => {
        throw new Error('should not be called');
      },
    });
    expect(summary).toEqual({ databaseExists: false, destructive: false, pending: [] });
  });

  it('computes pending by id diff and fills rowsAffected via countRows', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    const dbPath = path.join(tmpDir, 'data', 'app.db');
    fs.writeFileSync(dbPath, '');
    const calls: Array<{ dbPath: string; sql: string }> = [];
    const summary = await summarizePendingMigrations(tmpDir, {
      readMigrations: async () => [
        { id: '001_init', sql: 'CREATE TABLE notes (id TEXT);' },
        {
          id: '002_cleanup',
          sql: 'DELETE FROM notes WHERE archived = 1; ALTER TABLE notes ADD COLUMN x TEXT NOT NULL;',
        },
      ],
      readAppliedIds: async () => ({ exists: true, ids: ['001_init'] }),
      countRows: async (p, sql) => {
        calls.push({ dbPath: p, sql });
        return 7;
      },
    });
    expect(summary.databaseExists).toBe(true);
    expect(summary.destructive).toBe(true);
    expect(summary.pending.map((p) => p.id)).toEqual(['002_cleanup']);
    expect(summary.pending[0].changes[0]).toMatchObject({
      kind: 'delete_rows',
      hasWhere: true,
      rowsAffected: 7,
      destructive: false,
    });
    expect(summary.pending[0].changes[1]).toMatchObject({
      kind: 'add_column',
      destructive: true,
    });
    expect(calls).toEqual([
      { dbPath, sql: 'SELECT COUNT(*) FROM "notes" WHERE archived = 1' },
    ]);
  });

  it('works with injected inspectors when bunPath is null without spawning bun', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    const previousBunPath = process.env.BUN_PATH;
    process.env.BUN_PATH = path.join(tmpDir, 'missing-bun');
    try {
      const summary = await summarizePendingMigrations(tmpDir, {
        bunPath: null,
        readMigrations: async () => [{ id: '001_init', sql: 'CREATE TABLE notes (id TEXT);' }],
        readAppliedIds: async () => ({ exists: true, ids: [] }),
      });
      expect(summary.databaseExists).toBe(true);
      expect(summary.destructive).toBe(false);
      expect(summary.pending).toHaveLength(1);
      expect(summary.pending[0].id).toBe('001_init');
      expect(summary.pending[0].changes[0]).toMatchObject({
        kind: 'add_table',
        destructive: false,
      });
    } finally {
      if (previousBunPath === undefined) delete process.env.BUN_PATH;
      else process.env.BUN_PATH = previousBunPath;
    }
  });

  it('reads MIGRATIONS statically from src/lib/db.ts without executing bun', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'lib', 'db.ts'),
      [
        'export const MIGRATIONS: { id: string; sql: string }[] = [',
        '  { id: "001_init", sql: "CREATE TABLE notes (id TEXT);" },',
        '];',
      ].join('\n'),
    );
    const summary = await summarizePendingMigrations(tmpDir, {
      bunPath: null,
      readAppliedIds: async () => ({ exists: true, ids: [] }),
    });
    expect(summary.pending).toHaveLength(1);
    expect(summary.pending[0].changes[0]).toMatchObject({
      kind: 'add_table',
      table: 'notes',
      destructive: false,
    });
  });

  it('does not build a count query for subquery WHERE or semicolons inside strings', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    const calls: string[] = [];
    const summary = await summarizePendingMigrations(tmpDir, {
      readMigrations: async () => [
        {
          id: '001_subquery',
          sql: 'UPDATE notes SET body = (SELECT title FROM other WHERE id = 1);',
        },
        {
          id: '002_semi',
          sql: "DELETE FROM notes WHERE title = 'a;b';",
        },
      ],
      readAppliedIds: async () => ({ exists: true, ids: [] }),
      countRows: async (_p, sql) => {
        calls.push(sql);
        return 1;
      },
    });
    expect(calls).toEqual([]);
    expect(summary.pending[0].changes[0].rowsAffected).toBeUndefined();
    expect(summary.pending[1].changes[0].rowsAffected).toBeUndefined();
  });

  it('fails closed on inspector failure', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    const summary = await summarizePendingMigrations(tmpDir, {
      readMigrations: async () => {
        throw new Error('cannot import db.ts');
      },
    });
    expect(summary).toEqual(inspectFailedSummary());
    expect(summary.pending[0].changes[0].summaryKey).toBe(
      'db.migrationApproval.change.inspectFailed',
    );
  });

  it('fails closed on readAppliedIds failure', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    const summary = await summarizePendingMigrations(tmpDir, {
      readMigrations: async () => [],
      readAppliedIds: async () => {
        throw new Error('corrupt database');
      },
    });
    expect(summary).toEqual(inspectFailedSummary());
  });

  it('fails closed when the applied-ids bun script outputs the read error marker', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), 'not a real db');
    const fakeBun = path.join(tmpDir, 'fake-bun.sh');
    fs.writeFileSync(fakeBun, '#!/bin/sh\necho "__READ_ERROR__"\nexit 1\n', 'utf-8');
    fs.chmodSync(fakeBun, 0o755);
    const summary = await summarizePendingMigrations(tmpDir, {
      bunPath: fakeBun,
      readMigrations: async () => [],
    });
    expect(summary).toEqual(inspectFailedSummary());
  });

  it('fails closed when bunPath is null without injected deps', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'src', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    fs.writeFileSync(
      path.join(tmpDir, 'src', 'lib', 'db.ts'),
      'export const MIGRATIONS: { id: string; sql: string }[] = [{ id: "001_init", sql: "CREATE TABLE notes (id TEXT);" }];',
    );
    const summary = await summarizePendingMigrations(tmpDir, { bunPath: null });
    expect(summary).toEqual(inspectFailedSummary());
    expect(summary.pending[0].changes[0].summaryKey).toBe(
      'db.migrationApproval.change.inspectFailed',
    );
  });

  it('fails closed when the applied-ids bun script outputs a non-array', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    const fakeBun = path.join(tmpDir, 'fake-bun.sh');
    fs.writeFileSync(fakeBun, '#!/bin/sh\necho \'{"ids":[]}\'\n', 'utf-8');
    fs.chmodSync(fakeBun, 0o755);
    const summary = await summarizePendingMigrations(tmpDir, {
      bunPath: fakeBun,
      readMigrations: async () => [],
    });
    expect(summary).toEqual(inspectFailedSummary());
  });
});

describe('evaluateMigrationGate', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskspawn-migration-gate-'));
    setMigrationInspectorForTests(null);
    resetMigrationGateStateForTests();
  });

  afterEach(() => {
    setMigrationInspectorForTests(null);
    resetMigrationGateStateForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const fakeSummary = {
    databaseExists: true,
    destructive: true,
    pending: [
      {
        id: '002_drop',
        sql: 'ALTER TABLE notes DROP COLUMN body;',
        changes: [
          {
            kind: 'drop_column' as const,
            table: 'notes',
            columns: ['body'],
            destructive: true,
            summaryKey: 'db.migrationApproval.change.dropColumn',
            params: { table: 'notes', column: 'body' },
            sql: 'ALTER TABLE notes DROP COLUMN body',
          },
        ],
        destructive: true,
      },
    ],
  };

  it('returns null when data/app.db does not exist', async () => {
    setMigrationInspectorForTests(async () => fakeSummary);
    expect(await evaluateMigrationGate(tmpDir)).toBeNull();
  });

  it('returns the pending summary when the database exists', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    setMigrationInspectorForTests(async () => fakeSummary);
    expect(await evaluateMigrationGate(tmpDir)).toEqual(fakeSummary);
  });

  it('returns a synthetic destructive gate when the inspector throws', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    setMigrationInspectorForTests(async () => {
      throw new Error('boom');
    });
    const gate = await evaluateMigrationGate(tmpDir);
    expect(gate).toEqual(inspectFailedSummary());
    expect(gate?.destructive).toBe(true);
  });

  it('returns null when no pending migrations remain', async () => {
    fs.mkdirSync(path.join(tmpDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'data', 'app.db'), '');
    setMigrationInspectorForTests(async () => ({
      databaseExists: true,
      destructive: false,
      pending: [],
    }));
    expect(await evaluateMigrationGate(tmpDir)).toBeNull();
  });
});
