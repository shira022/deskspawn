import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifyMigration,
  classifyStatement,
  inspectFailedSummary,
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
        destructive: true,
        table: 'idx_notes_created_at',
        params: { table: 'idx_notes_created_at' },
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
        summaryKey: 'db.migrationApproval.change.deleteRows',
      },
    },
    {
      name: 'delete without WHERE is destructive',
      sql: 'DELETE FROM notes;',
      expected: { kind: 'delete_rows', destructive: true, table: 'notes', hasWhere: false },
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
        summaryKey: 'db.migrationApproval.change.updateRows',
      },
    },
    {
      name: 'update without WHERE is destructive',
      sql: "UPDATE notes SET body = 'x';",
      expected: { kind: 'update_rows', destructive: true, table: 'notes', hasWhere: false },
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
