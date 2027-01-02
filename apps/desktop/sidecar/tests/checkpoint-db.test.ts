import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  assertValidCheckpointId,
  confineToDir,
  pruneBackups,
  readAppliedMigrationIds,
  setCheckpointDbDepsForTests,
  type DbRestoreImpact,
} from '../src/checkpoint-db.js';
import {
  applyCheckpointDbRestore,
  createCheckpoint,
  createPreRestoreBackup,
  pruneBackupsWithSiblings,
  restoreCheckpoint,
} from '../src/tool-executors.js';

const dirs: string[] = [];
const FIXED_IMPACT: DbRestoreImpact = {
  tables: [{ table: 'notes', rowsLost: 2, rowsRestored: 1, rowsChanged: 3, countOnly: false }],
  droppedTables: [{ table: 'old_logs', rows: 4 }],
  totalLost: 2,
  totalRestored: 1,
  totalChanged: 3,
};

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deskspawn-checkpoint-db-'));
  dirs.push(dir);
  return dir;
}

function dbContent(ids: string[]): string {
  return JSON.stringify({ appliedMigrations: ids });
}

function readDb(pathToFile: string): string {
  return fs.readFileSync(pathToFile, 'utf-8');
}

function writeDb(pathToFile: string, ids: string[]): void {
  fs.mkdirSync(path.dirname(pathToFile), { recursive: true });
  fs.writeFileSync(pathToFile, dbContent(ids), 'utf-8');
}

function cpDir(workspaceDir: string, id: string): string {
  return path.join(workspaceDir, '.deskspawn', 'checkpoints', id);
}

let diffCalls: Array<[string, string]> = [];
let snapshotCalls: Array<[string, string]> = [];
let failSnapshot = false;
let failDiff = false;
let failReadAppliedIds = false;

beforeEach(() => {
  diffCalls = [];
  snapshotCalls = [];
  failSnapshot = false;
  failDiff = false;
  failReadAppliedIds = false;
  setCheckpointDbDepsForTests({
    readAppliedIds: async (dbPath: string) => {
      if (failReadAppliedIds) return null;
      if (!fs.existsSync(dbPath)) return [];
      try {
        const parsed = JSON.parse(readDb(dbPath)) as { appliedMigrations?: unknown };
        return Array.isArray(parsed.appliedMigrations)
          ? parsed.appliedMigrations.filter((id): id is string => typeof id === 'string')
          : [];
      } catch {
        return [];
      }
    },
    snapshotDb: async (src: string, dest: string) => {
      snapshotCalls.push([src, dest]);
      if (failSnapshot) throw new Error('snapshot failed');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    },
    diffDb: async (current: string, snapshot: string) => {
      diffCalls.push([current, snapshot]);
      if (failDiff) throw new Error('diff failed');
      return FIXED_IMPACT;
    },
  });
});

afterEach(() => {
  setCheckpointDbDepsForTests(null);
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('createCheckpoint (code/data separation)', () => {
  it('excludes data/ and writes no DB snapshot when app.db is absent', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'App.tsx'), 'export default 1;');

    const id = await createCheckpoint(dir, 'cp-no-db');
    const dest = cpDir(dir, id);
    expect(fs.existsSync(path.join(dest, 'src', 'App.tsx'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'data'))).toBe(false);
    expect(fs.existsSync(path.join(dest, '.db-snapshot'))).toBe(false);
    expect(fs.existsSync(path.join(dest, '.db-meta.json'))).toBe(false);
  });

  it('writes .db-snapshot/app.db and .db-meta.json when app.db exists', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'App.tsx'), 'export default 1;');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1', 'm2']);

    const id = await createCheckpoint(dir, 'cp-with-db');
    const dest = cpDir(dir, id);
    expect(fs.existsSync(path.join(dest, 'data'))).toBe(false);
    expect(readDb(path.join(dest, '.db-snapshot', 'app.db'))).toBe(dbContent(['m1', 'm2']));
    expect(JSON.parse(readDb(path.join(dest, '.db-meta.json')))).toEqual({
      appliedMigrations: ['m1', 'm2'],
    });
  });

  it('does not fail checkpoint creation on snapshot failure', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'src.ts'), 'ok');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    failSnapshot = true;

    const id = await createCheckpoint(dir, 'cp-failed-snap');
    expect(fs.existsSync(path.join(cpDir(dir, id), 'src.ts'))).toBe(true);
    expect(JSON.parse(readDb(path.join(cpDir(dir, id), '.db-meta.json')))).toEqual({
      appliedMigrations: [],
      snapshotError: true,
    });
  });

  it('snapshots the DB and marks snapshotError when migration ids are unknown', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'src.ts'), 'ok');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    failReadAppliedIds = true;

    const id = await createCheckpoint(dir, 'cp-unknown-ids');
    const dest = cpDir(dir, id);
    expect(readDb(path.join(dest, '.db-snapshot', 'app.db'))).toBe(dbContent(['m1']));
    expect(JSON.parse(readDb(path.join(dest, '.db-meta.json')))).toEqual({
      appliedMigrations: [],
      snapshotError: true,
    });
  });

  it('includes nested src/data folders but excludes top-level data', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'data', 'seed.ts'), 'export const seed = 1;');
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'data', 'ignored.txt'), 'do not copy');

    const id = await createCheckpoint(dir, 'cp-nested-data');
    const dest = cpDir(dir, id);
    expect(readDb(path.join(dest, 'src', 'data', 'seed.ts'))).toBe('export const seed = 1;');
    expect(fs.existsSync(path.join(dest, 'data'))).toBe(false);
  });
});

describe('restoreCheckpoint', () => {
  it('restores code, preserves data/app.db and reports in_sync', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'App.tsx'), 'original');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1', 'm2']);
    await createCheckpoint(dir, 'cp-sync');

    fs.writeFileSync(path.join(dir, 'src', 'App.tsx'), 'edited');
    fs.writeFileSync(path.join(dir, 'src', 'extra.ts'), 'extra');

    const result = await restoreCheckpoint(dir, 'cp-sync');
    expect(readDb(path.join(dir, 'src', 'App.tsx'))).toBe('original');
    expect(fs.existsSync(path.join(dir, 'src', 'extra.ts'))).toBe(false);
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['m1', 'm2']));
    expect(result).toEqual({
      dbState: 'in_sync',
      dbRestored: false,
      checkpointMigrations: ['m1', 'm2'],
      currentMigrations: ['m1', 'm2'],
      snapshotAvailable: true,
      impact: null,
    });
    expect(diffCalls).toEqual([]);
  });

  it('reports diverged with impact and leaves data/app.db untouched', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'src.ts'), 'original');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    await createCheckpoint(dir, 'cp-diverged');

    fs.writeFileSync(path.join(dir, 'src.ts'), 'edited');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1', 'm2']);

    const result = await restoreCheckpoint(dir, 'cp-diverged');
    expect(readDb(path.join(dir, 'src.ts'))).toBe('original');
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['m1', 'm2']));
    expect(result.dbState).toBe('diverged');
    expect(result.dbRestored).toBe(false);
    expect(result.snapshotAvailable).toBe(true);
    expect(result.checkpointMigrations).toEqual(['m1']);
    expect(result.currentMigrations).toEqual(['m1', 'm2']);
    expect(result.impact).toEqual(FIXED_IMPACT);
    expect(diffCalls).toHaveLength(1);
  });

  it('returns null impact when the diff fails', async () => {
    const dir = tempDir();
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    await createCheckpoint(dir, 'cp-diff-error');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1', 'm2']);
    failDiff = true;

    const result = await restoreCheckpoint(dir, 'cp-diff-error');
    expect(result.dbState).toBe('diverged');
    expect(result.impact).toBeNull();
  });

  it('reports no_database when neither current DB nor snapshot exists', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'src.ts'), 'original');
    await createCheckpoint(dir, 'cp-empty');

    const result = await restoreCheckpoint(dir, 'cp-empty');
    expect(result.dbState).toBe('no_database');
    expect(result.dbRestored).toBe(false);
    expect(result.snapshotAvailable).toBe(false);
    expect(result.checkpointMigrations).toEqual([]);
    expect(result.currentMigrations).toEqual([]);
    expect(result.impact).toBeNull();
  });

  it('restores nested src/data and does not copy .db-snapshot or .db-meta.json into workspace', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'src', 'data'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'data', 'seed.ts'), 'seed-v1');
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    await createCheckpoint(dir, 'cp-nested-restore');

    fs.writeFileSync(path.join(dir, 'src', 'data', 'seed.ts'), 'seed-edited');
    const result = await restoreCheckpoint(dir, 'cp-nested-restore');
    expect(readDb(path.join(dir, 'src', 'data', 'seed.ts'))).toBe('seed-v1');
    expect(fs.existsSync(path.join(dir, '.db-snapshot'))).toBe(false);
    expect(fs.existsSync(path.join(dir, '.db-meta.json'))).toBe(false);
    expect(result.dbState).toBe('in_sync');
  });

  it('reports diverged when current migration ids are unknown', async () => {
    const dir = tempDir();
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    await createCheckpoint(dir, 'cp-unknown-current');
    failReadAppliedIds = true;

    const result = await restoreCheckpoint(dir, 'cp-unknown-current');
    expect(result.dbState).toBe('diverged');
    expect(result.checkpointMigrations).toEqual(['m1']);
    expect(result.currentMigrations).toEqual([]);
  });

  it('reports diverged when checkpoint migration ids are unknown', async () => {
    const dir = tempDir();
    writeDb(path.join(dir, 'data', 'app.db'), ['m1']);
    await createCheckpoint(dir, 'cp-unknown-meta');
    fs.writeFileSync(path.join(cpDir(dir, 'cp-unknown-meta'), '.db-meta.json'), '{not json');
    failReadAppliedIds = true;

    const result = await restoreCheckpoint(dir, 'cp-unknown-meta');
    expect(result.dbState).toBe('diverged');
    expect(result.checkpointMigrations).toEqual([]);
    expect(result.currentMigrations).toEqual([]);
  });

  it('detects a legacy data/app.db snapshot without overwriting current data', async () => {
    const dir = tempDir();
    const legacy = cpDir(dir, 'cp-legacy');
    fs.mkdirSync(path.join(legacy, 'data'), { recursive: true });
    fs.writeFileSync(path.join(legacy, 'src.ts'), 'legacy');
    writeDb(path.join(legacy, 'data', 'app.db'), ['m1']);
    writeDb(path.join(dir, 'data', 'app.db'), ['m1', 'm2', 'm3']);

    const result = await restoreCheckpoint(dir, 'cp-legacy');
    expect(readDb(path.join(dir, 'src.ts'))).toBe('legacy');
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['m1', 'm2', 'm3']));
    expect(result.snapshotAvailable).toBe(true);
    expect(result.dbState).toBe('diverged');
    expect(result.checkpointMigrations).toEqual(['m1']);
    expect(result.currentMigrations).toEqual(['m1', 'm2', 'm3']);
    expect(result.impact).toEqual(FIXED_IMPACT);
  });
});

describe('applyCheckpointDbRestore', () => {
  it('replaces app.db, removes -wal/-shm and writes a pre-restore backup', async () => {
    const dir = tempDir();
    writeDb(path.join(dir, 'data', 'app.db'), ['current-only']);
    fs.writeFileSync(path.join(dir, 'data', 'app.db-wal'), 'wal');
    fs.writeFileSync(path.join(dir, 'data', 'app.db-shm'), 'shm');
    writeDb(path.join(cpDir(dir, 'cp-restore'), '.db-snapshot', 'app.db'), ['snapshot-only']);

    snapshotCalls = [];
    await applyCheckpointDbRestore(dir, 'cp-restore');
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['snapshot-only']));
    expect(snapshotCalls).toHaveLength(1);
    expect(snapshotCalls[0][0]).toBe(path.join(dir, 'data', 'app.db'));
    expect(fs.existsSync(path.join(dir, 'data', 'app.db-wal'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'data', 'app.db-shm'))).toBe(false);

    const backupDir = path.join(dir, '.deskspawn', 'db-backups');
    const backups = fs.readdirSync(backupDir);
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^\d{4}-\d{2}-\d{2}T.*-pre-checkpoint-restore\.db$/);
    expect(readDb(path.join(backupDir, backups[0]))).toBe(dbContent(['current-only']));
  });

  it('keeps at most 5 backups after 6 restores', async () => {
    const dir = tempDir();
    writeDb(path.join(cpDir(dir, 'cp-many'), '.db-snapshot', 'app.db'), ['snapshot']);
    for (let i = 0; i < 6; i++) {
      writeDb(path.join(dir, 'data', 'app.db'), [`current-${i}`]);
      await applyCheckpointDbRestore(dir, 'cp-many');
    }
    const backups = fs
      .readdirSync(path.join(dir, '.deskspawn', 'db-backups'))
      .filter((name) => name.endsWith('.db'))
      .sort();
    expect(backups).toHaveLength(5);
    expect(backups.every((name) => name.includes('-pre-checkpoint-restore.db'))).toBe(true);
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['snapshot']));
  });

  it('falls back to a raw file safety backup when snapshotDb fails', async () => {
    const dir = tempDir();
    writeDb(path.join(dir, 'data', 'app.db'), ['current-only']);
    fs.writeFileSync(path.join(dir, 'data', 'app.db-wal'), 'wal');
    fs.writeFileSync(path.join(dir, 'data', 'app.db-shm'), 'shm');
    writeDb(path.join(cpDir(dir, 'cp-fail-backup'), '.db-snapshot', 'app.db'), ['snapshot']);
    failSnapshot = true;

    await applyCheckpointDbRestore(dir, 'cp-fail-backup');
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['snapshot']));
    expect(fs.existsSync(path.join(dir, 'data', 'app.db-wal'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'data', 'app.db-shm'))).toBe(false);

    const backupDir = path.join(dir, '.deskspawn', 'db-backups');
    const backups = fs.readdirSync(backupDir);
    const base = backups.find((name) => name.endsWith('.db'));
    expect(base).toBeDefined();
    expect(backups.sort()).toEqual([base!, `${base!}-shm`, `${base!}-wal`].sort());
    expect(readDb(path.join(backupDir, base!))).toBe(dbContent(['current-only']));
    expect(fs.readFileSync(path.join(backupDir, `${base!}-wal`), 'utf-8')).toBe('wal');
    expect(fs.readFileSync(path.join(backupDir, `${base!}-shm`), 'utf-8')).toBe('shm');
  });

  it('throws and leaves app.db intact when both snapshot and raw copy fail', async () => {
    const dir = tempDir();
    writeDb(path.join(dir, 'data', 'app.db'), ['current-only']);
    writeDb(path.join(cpDir(dir, 'cp-fail-all'), '.db-snapshot', 'app.db'), ['snapshot']);
    fs.mkdirSync(path.join(dir, '.deskspawn'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.deskspawn', 'db-backups'), 'blocker');
    failSnapshot = true;

    await expect(applyCheckpointDbRestore(dir, 'cp-fail-all')).rejects.toThrow(
      'Failed to create pre-restore backup',
    );
    expect(readDb(path.join(dir, 'data', 'app.db'))).toBe(dbContent(['current-only']));
  });

  it('throws when no snapshot is available', async () => {
    const dir = tempDir();
    await expect(applyCheckpointDbRestore(dir, 'cp-missing')).rejects.toThrow(
      'Checkpoint DB snapshot not found',
    );
  });
});

describe('createPreRestoreBackup raw fallback', () => {
  it('deletes partial base and sibling destinations when a copy fails', async () => {
    const dir = tempDir();
    const dbPath = path.join(dir, 'data', 'app.db');
    writeDb(dbPath, ['current-only']);
    fs.writeFileSync(`${dbPath}-wal`, 'wal');
    fs.writeFileSync(`${dbPath}-shm`, 'shm');
    const backupDir = path.join(dir, '.deskspawn', 'db-backups');
    failSnapshot = true;

    const originalCopy = fs.copyFileSync;
    const copySpy = vi.spyOn(fs, 'copyFileSync');
    copySpy.mockImplementation(((src: fs.PathLike, dest: fs.PathLike, ...args: unknown[]) => {
      if (String(dest).endsWith('-shm')) throw new Error('injected copy failure');
      return (originalCopy as (...a: unknown[]) => void)(src, dest, ...args);
    }) as typeof fs.copyFileSync);
    try {
      await expect(createPreRestoreBackup(dbPath, backupDir, 'partial-pre-restore.db')).rejects.toThrow(
        'Failed to create pre-restore backup',
      );
      expect(fs.readdirSync(backupDir)).toEqual([]);
    } finally {
      copySpy.mockRestore();
    }
  });
});

describe('checkpoint id and path validation', () => {
  const invalidIds = ['', '../outside', 'a/b', '..', 'cp/../escape'];

  it('confineToDir returns a child path and throws for traversal', () => {
    const dir = tempDir();
    expect(confineToDir(dir, 'nested', 'app.db')).toBe(path.resolve(dir, 'nested', 'app.db'));
    expect(() => confineToDir(dir, '../outside')).toThrow('Path escapes root directory');
  });

  it('assertValidCheckpointId accepts safe ids and rejects unsafe ones', () => {
    expect(() => assertValidCheckpointId('cp-1_valid')).not.toThrow();
    for (const id of invalidIds) {
      expect(() => assertValidCheckpointId(id)).toThrow('Invalid checkpoint id');
    }
  });

  for (const id of invalidIds) {
    it(`rejects invalid checkpoint id ${JSON.stringify(id)} in all checkpoint operations`, async () => {
      const dir = tempDir();
      await expect(createCheckpoint(dir, id)).rejects.toThrow('Invalid checkpoint id');
      await expect(restoreCheckpoint(dir, id)).rejects.toThrow('Invalid checkpoint id');
      await expect(applyCheckpointDbRestore(dir, id)).rejects.toThrow('Invalid checkpoint id');
    });
  }
});

describe('pruneBackups', () => {
  it('keeps the newest 5 *.db files by name', () => {
    const dir = tempDir();
    for (let i = 0; i < 8; i++) {
      fs.writeFileSync(path.join(dir, `2027-01-0${i + 1}-backup.db`), `db-${i}`);
    }
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');

    pruneBackups(dir, 5);
    expect(fs.readdirSync(dir).sort()).toEqual([
      '2027-01-04-backup.db',
      '2027-01-05-backup.db',
      '2027-01-06-backup.db',
      '2027-01-07-backup.db',
      '2027-01-08-backup.db',
      'notes.txt',
    ]);
  });

  it('never deletes keepFileName even when pruning to the limit', () => {
    const dir = tempDir();
    for (let i = 1; i <= 7; i++) {
      fs.writeFileSync(path.join(dir, `2027-01-0${i}-backup.db`), `db-${i}`);
    }
    pruneBackups(dir, 5, '2027-01-01-backup.db');
    expect(fs.readdirSync(dir).sort()).toEqual([
      '2027-01-01-backup.db',
      '2027-01-04-backup.db',
      '2027-01-05-backup.db',
      '2027-01-06-backup.db',
      '2027-01-07-backup.db',
    ]);
  });

  it('pruneBackupsWithSiblings removes -wal/-shm of pruned backups but keeps kept siblings', () => {
    const dir = tempDir();
    for (let i = 1; i <= 6; i++) {
      fs.writeFileSync(path.join(dir, `2027-01-0${i}-backup.db`), `db-${i}`);
    }
    fs.writeFileSync(path.join(dir, '2027-01-01-backup.db-wal'), 'wal-1');
    fs.writeFileSync(path.join(dir, '2027-01-01-backup.db-shm'), 'shm-1');
    fs.writeFileSync(path.join(dir, '2027-01-02-backup.db-wal'), 'wal-2');

    pruneBackupsWithSiblings(dir, 5, '2027-01-02-backup.db');
    expect(fs.readdirSync(dir).sort()).toEqual([
      '2027-01-02-backup.db',
      '2027-01-02-backup.db-wal',
      '2027-01-03-backup.db',
      '2027-01-04-backup.db',
      '2027-01-05-backup.db',
      '2027-01-06-backup.db',
    ]);
  });
});

describe('readAppliedMigrationIds', () => {
  it('returns null when the injected reader fails', async () => {
    setCheckpointDbDepsForTests({
      readAppliedIds: async () => null,
    });
    expect(await readAppliedMigrationIds('/unused/app.db')).toBeNull();
  });

  it('returns null when the bun script outputs unparseable text', async () => {
    const dir = tempDir();
    const dbPath = path.join(dir, 'app.db');
    fs.writeFileSync(dbPath, 'not a real db');
    const fakeBun = path.join(dir, 'fake-bun.sh');
    fs.writeFileSync(fakeBun, '#!/bin/sh\necho "not json"\n', 'utf-8');
    fs.chmodSync(fakeBun, 0o755);
    setCheckpointDbDepsForTests({ bunPath: fakeBun });
    expect(await readAppliedMigrationIds(dbPath)).toBeNull();
  });
});
