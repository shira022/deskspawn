import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnCapture } from './safe-child.js';

export function assertValidCheckpointId(id: string): void {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    throw new Error('Invalid checkpoint id');
  }
}

export function confineToDir(rootDir: string, ...segments: string[]): string {
  const root = path.resolve(rootDir);
  const target = path.resolve(root, ...segments);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error('Path escapes root directory');
  }
  return target;
}

export interface DbRestoreImpactTable {
  table: string;
  rowsLost: number;
  rowsRestored: number;
  rowsChanged: number;
  countOnly: boolean;
}

export interface DbRestoreImpact {
  tables: DbRestoreImpactTable[];
  droppedTables: Array<{ table: string; rows: number }>;
  totalLost: number;
  totalRestored: number;
  totalChanged: number;
}

export interface CheckpointDbDeps {
  bunPath?: string | null;
  readAppliedIds?: (dbPath: string) => Promise<string[] | null>;
  snapshotDb?: (srcDbPath: string, destDbPath: string) => Promise<void>;
  diffDb?: (currentDbPath: string, snapshotDbPath: string) => Promise<DbRestoreImpact>;
}

let overrideDeps: CheckpointDbDeps | null = null;

export function setCheckpointDbDepsForTests(deps: CheckpointDbDeps | null): void {
  overrideDeps = deps;
}

async function runScript(
  script: string,
  args: string[],
  cwd: string,
  bunPath?: string | null,
): Promise<string | null> {
  const bun = bunPath === undefined ? process.env.BUN_PATH || 'bun' : bunPath || null;
  if (!bun) return null;
  return spawnCapture(bun, ['-e', script, ...args], { cwd, env: {} });
}

const READ_APPLIED_IDS_SCRIPT = `import { Database } from "bun:sqlite";
try {
  const db = new Database(process.argv[1], { readonly: true });
  const rows = db.query("SELECT id FROM _migrations").all();
  console.log(JSON.stringify(rows.map((r) => r.id)));
  db.close();
} catch {
  console.log("[]");
}`;

const SNAPSHOT_DB_SCRIPT = `import { Database } from "bun:sqlite";
const db = new Database(process.argv[1]);
try {
  db.query("VACUUM INTO ?").run(process.argv[2]);
} finally {
  db.close();
}`;

const DIFF_DB_SCRIPT = `import { Database } from "bun:sqlite";
const q = (name) => '"' + name.replace(/"/g, '""') + '"';
const lit = (name) => "'" + name.replace(/'/g, "''") + "'";
const cur = new Database(process.argv[1], { readonly: true });
const uri = "file:" + encodeURI(process.argv[2].split(String.fromCharCode(92)).join("/")).split("#").join("%23").split("?").join("%3F") + "?mode=ro";
cur.exec("ATTACH DATABASE '" + uri.replace(/'/g, "''") + "' AS snap");
const list = (schema) => cur.query("SELECT name FROM " + schema + ".sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
const count = (schema, table) => Number(cur.query("SELECT COUNT(*) FROM " + schema + "." + q(table)).get()["COUNT(*)"]);
const MAX_TABLE_ROWS = 20000;
const MAX_TOTAL_ROWS = 50000;
let loadedRows = 0;
const curTables = list("main");
const snapTables = list("snap");
const curSet = new Set(curTables);
const snapSet = new Set(snapTables);
const tables = [];
const droppedTables = [];
for (const table of curTables) {
  if (!snapSet.has(table)) droppedTables.push({ table, rows: count("main", table) });
}
for (const table of snapTables) {
  if (!curSet.has(table)) {
    tables.push({ table, rowsLost: 0, rowsRestored: count("snap", table), rowsChanged: 0, countOnly: true });
  }
}
for (const table of curTables) {
  if (!snapSet.has(table)) continue;
  const curCount = count("main", table);
  const snapCount = count("snap", table);
  if (curCount > MAX_TABLE_ROWS || snapCount > MAX_TABLE_ROWS || loadedRows + curCount + snapCount > MAX_TOTAL_ROWS) {
    tables.push({
      table,
      rowsLost: Math.max(0, curCount - snapCount),
      rowsRestored: Math.max(0, snapCount - curCount),
      rowsChanged: 0,
      countOnly: true,
    });
    continue;
  }
  loadedRows += curCount + snapCount;
  const curInfo = cur.query("PRAGMA main.table_info(" + lit(table) + ")").all();
  const snapInfo = cur.query("PRAGMA snap.table_info(" + lit(table) + ")").all();
  const colNames = [];
  const seen = new Set();
  for (const col of curInfo.concat(snapInfo)) {
    if (!seen.has(col.name)) {
      seen.add(col.name);
      colNames.push(col.name);
    }
  }
  const pk = snapInfo.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  const pkCur = curInfo.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  const curRows = cur.query("SELECT * FROM main." + q(table)).all();
  const snapRows = cur.query("SELECT * FROM snap." + q(table)).all();
  if (pk.length === 0 || JSON.stringify(pk) !== JSON.stringify(pkCur)) {
    tables.push({
      table,
      rowsLost: Math.max(0, curRows.length - snapRows.length),
      rowsRestored: Math.max(0, snapRows.length - curRows.length),
      rowsChanged: 0,
      countOnly: true,
    });
    continue;
  }
  const key = (row) => JSON.stringify(pk.map((c) => row[c] === undefined ? null : row[c]));
  const val = (row) => JSON.stringify(colNames.map((c) => row[c] === undefined ? null : row[c]));
  const curMap = new Map();
  const snapMap = new Map();
  for (const row of curRows) curMap.set(key(row), row);
  for (const row of snapRows) snapMap.set(key(row), row);
  let rowsLost = 0;
  let rowsRestored = 0;
  let rowsChanged = 0;
  for (const [k, row] of curMap) {
    const other = snapMap.get(k);
    if (!other) {
      rowsLost++;
    } else if (val(row) !== val(other)) {
      rowsChanged++;
    }
  }
  for (const k of snapMap.keys()) {
    if (!curMap.has(k)) rowsRestored++;
  }
  tables.push({ table, rowsLost, rowsRestored, rowsChanged, countOnly: false });
}
console.log(JSON.stringify({
  tables,
  droppedTables,
  totalLost: tables.reduce((n, t) => n + t.rowsLost, 0),
  totalRestored: tables.reduce((n, t) => n + t.rowsRestored, 0),
  totalChanged: tables.reduce((n, t) => n + t.rowsChanged, 0),
}));
cur.close();`;

async function defaultReadAppliedMigrationIds(
  dbPath: string,
  deps?: CheckpointDbDeps,
): Promise<string[] | null> {
  const resolved = confineToDir(path.dirname(dbPath), path.basename(dbPath));
  if (!fs.existsSync(resolved)) return [];
  const out = await runScript(READ_APPLIED_IDS_SCRIPT, [resolved], path.dirname(resolved), deps?.bunPath);
  if (out === null) return null;
  try {
    const parsed = JSON.parse(out) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return null;
  }
}

async function defaultSnapshotDatabase(
  srcDbPath: string,
  destDbPath: string,
  deps?: CheckpointDbDeps,
): Promise<void> {
  const src = confineToDir(path.dirname(srcDbPath), path.basename(srcDbPath));
  const dest = confineToDir(path.dirname(destDbPath), path.basename(destDbPath));
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  await fsp.rm(dest, { force: true });
  const out = await runScript(SNAPSHOT_DB_SCRIPT, [src, dest], path.dirname(src), deps?.bunPath);
  if (out === null) throw new Error('checkpoint DB snapshot failed');
}

async function defaultComputeRestoreImpact(
  currentDbPath: string,
  snapshotDbPath: string,
  deps?: CheckpointDbDeps,
): Promise<DbRestoreImpact> {
  const current = confineToDir(path.dirname(currentDbPath), path.basename(currentDbPath));
  const snapshot = confineToDir(path.dirname(snapshotDbPath), path.basename(snapshotDbPath));
  const out = await runScript(DIFF_DB_SCRIPT, [current, snapshot], path.dirname(current), deps?.bunPath);
  if (out === null) throw new Error('checkpoint DB diff failed');
  const parsed = JSON.parse(out) as DbRestoreImpact;
  if (
    !parsed ||
    !Array.isArray(parsed.tables) ||
    !Array.isArray(parsed.droppedTables) ||
    typeof parsed.totalLost !== 'number' ||
    typeof parsed.totalRestored !== 'number' ||
    typeof parsed.totalChanged !== 'number'
  ) {
    throw new Error('invalid restore impact result');
  }
  return parsed;
}

export async function readAppliedMigrationIds(
  dbPath: string,
  deps?: CheckpointDbDeps,
): Promise<string[] | null> {
  const active = deps ?? overrideDeps ?? undefined;
  if (active?.readAppliedIds) return active.readAppliedIds(dbPath);
  return defaultReadAppliedMigrationIds(dbPath, active);
}

export async function snapshotDatabase(
  srcDbPath: string,
  destDbPath: string,
  deps?: CheckpointDbDeps,
): Promise<void> {
  const active = deps ?? overrideDeps ?? undefined;
  if (active?.snapshotDb) return active.snapshotDb(srcDbPath, destDbPath);
  return defaultSnapshotDatabase(srcDbPath, destDbPath, active);
}

export async function computeRestoreImpact(
  currentDbPath: string,
  snapshotDbPath: string,
  deps?: CheckpointDbDeps,
): Promise<DbRestoreImpact> {
  const active = deps ?? overrideDeps ?? undefined;
  if (active?.diffDb) return active.diffDb(currentDbPath, snapshotDbPath);
  return defaultComputeRestoreImpact(currentDbPath, snapshotDbPath, active);
}

export function pruneBackups(dir: string, max = 5, keepFileName?: string): void {
  if (!fs.existsSync(dir)) return;
  const keep = typeof keepFileName === 'string' &&
    keepFileName.length > 0 &&
    !keepFileName.includes(path.sep) &&
    keepFileName !== '..' &&
    fs.existsSync(confineToDir(dir, keepFileName)) &&
    fs.statSync(confineToDir(dir, keepFileName)).isFile()
    ? keepFileName
    : null;
  const files = fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.db') && entry.name !== keep)
    .map((entry) => entry.name)
    .sort();
  const keepCount = Math.max(0, max - (keep ? 1 : 0));
  const excess = files.length - keepCount;
  for (const name of files.slice(0, Math.max(0, excess))) {
    try {
      fs.unlinkSync(confineToDir(dir, name));
    } catch (e) {
      console.warn('[checkpoint-db] Failed to prune backup', { name }, e);
    }
  }
}
