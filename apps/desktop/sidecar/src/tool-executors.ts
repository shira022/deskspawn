import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import os from 'os';
import crypto from 'crypto';
import type { Artifact, Action, TemplateAction } from './types.js';
import {
  assertValidCheckpointId,
  computeRestoreImpact,
  confineToDir,
  pruneBackups,
  readAppliedMigrationIds,
  snapshotDatabase,
  type DbRestoreImpact,
} from './checkpoint-db.js';

// bun --compile exe では __dirname/import.meta.url が実行時cwdに解決されるため、
// データディレクトリを __dirname から導出すると存在しないパス（例: B:\workspace）になる。
// ワークスペースの既定値も server.ts の PROJECTS_DIR（~/deskspawn/apps, ADR-007〜012）に統一する。
const DEFAULT_WORKSPACE = path.join(os.homedir(), 'deskspawn', 'apps');

// Security server (Rust) endpoint for all file/shell operations
const SECURITY_SERVER_PORT = process.env.DESKSPAWN_SECURITY_PORT;
const SECURITY_SERVER_URL = SECURITY_SERVER_PORT
  ? `http://127.0.0.1:${SECURITY_SERVER_PORT}`
  : null;

// H1: security_server の認証トークン（Rust から env で共有される）
const AUTH_TOKEN = process.env.DESKSPAWN_AUTH_TOKEN || '';

if (!SECURITY_SERVER_URL) {
  console.warn('[tool-executors] DESKSPAWN_SECURITY_PORT not set — security server unavailable!');
}

// Mutable workspace directory - can be changed via setWorkspaceDir()
let _workspaceDir = DEFAULT_WORKSPACE;

export function setWorkspaceDir(dir: string) {
  _workspaceDir = path.resolve(dir);
  console.log('[tool-executors] Workspace dir set to', { workspaceDir: _workspaceDir });
  // Notify the Rust security server about the workspace change
  if (SECURITY_SERVER_URL) {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (AUTH_TOKEN) headers['X-DeskSpawn-Token'] = AUTH_TOKEN;
    fetch(`${SECURITY_SERVER_URL}/api/update-workspace`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ path: _workspaceDir }),
    }).catch((err) => console.warn('[tool-executors] Failed to update workspace in security server:', err.message));
  }
}

export function getWorkspaceDir(): string {
  return _workspaceDir;
}

// Shared constants
export const IGNORED_DIRS = ['node_modules', 'target', '.deskspawn', '.git', 'dist'];

// ── Security server HTTP helper ──────────────────────────────────────────────

function securityUrl(endpoint: string): string {
  if (!SECURITY_SERVER_URL) {
    throw new Error('Security server not available (DESKSPAWN_SECURITY_PORT not set)');
  }
  return `${SECURITY_SERVER_URL}${endpoint}`;
}

async function securityPost(endpoint: string, body: unknown): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (AUTH_TOKEN) headers['X-DeskSpawn-Token'] = AUTH_TOKEN;
  const res = await fetch(securityUrl(endpoint), {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Security server error (${res.status})`);
  }
  return data;
}

// ── read_file ────────────────────────────────────────────────────────────────

export async function readFile(relativePath: string, _workspaceDir?: string): Promise<string> {
  // Always route through Rust security server for path validation
  const { content } = await securityPost('/api/read-file', { path: relativePath });
  return content;
}

// ── list_files ──────────────────────────────────────────────────────────────

export interface FileEntry {
  path: string;
  size: number;
  lastModified: string;
  isDirectory: boolean;
}

export async function listFiles(_workspaceDir?: string): Promise<FileEntry[]> {
  const { files } = await securityPost('/api/list-files', {});
  return files.map((f: any) => ({
    path: f.path,
    size: f.size,
    lastModified: f.last_modified,
    isDirectory: false,
  }));
}

// ── apply_artifact ──────────────────────────────────────────────────────────

export interface ApplyResult {
  success: boolean;
  filesChanged: string[];
  shellCommandsRun: string[];
  errors?: string[];
}

export async function applyArtifact(artifact: Artifact, workspaceDir?: string): Promise<ApplyResult> {
  const root = workspaceDir || getWorkspaceDir();
  const result: ApplyResult = {
    success: true,
    filesChanged: [],
    shellCommandsRun: [],
    errors: [],
  };

  if (!artifact.actions || !Array.isArray(artifact.actions)) {
    return { success: false, filesChanged: [], shellCommandsRun: [], errors: ['Missing actions array'] };
  }
  if (artifact.actions.length > 30) {
    return { success: false, filesChanged: [], shellCommandsRun: [], errors: ['Too many actions (max 30)'] };
  }

  // Split actions: file/diff/shell → Rust security server, template → local
  const securityActions: any[] = [];

  for (const action of artifact.actions as Action[]) {
    if (action.type === 'template') {
      // Template actions are handled locally (generate CRUD hooks within workspace)
      try {
        await executeTemplateAction(action, result, root);
      } catch (e) {
        result.errors!.push(`template: ${e instanceof Error ? e.message : String(e)}`);
        result.success = false;
      }
    } else if (action.type === 'file' && action.mode === 'file') {
      securityActions.push({
        type: 'file',
        file_path: action.filePath,
        content: action.content,
        mode: 'file',
      });
    } else if (action.type === 'file' && action.mode === 'diff') {
      securityActions.push({
        type: 'diff',
        file_path: action.filePath,
        search: action.search,
        content: action.replace,
      });
    } else if (action.type === 'shell') {
      securityActions.push({
        type: 'shell',
        command: action.command,
      });
    } else {
      result.errors!.push(`Unknown action type: ${JSON.stringify(action).substring(0, 100)}`);
      result.success = false;
    }
  }

  // Send file/diff/shell actions to Rust security server
  if (securityActions.length > 0) {
    try {
      const rustResult = await securityPost('/api/apply-artifact', {
        name: 'artifact',
        actions: securityActions,
      });
      result.filesChanged.push(...(rustResult.filesChanged || []));
      result.shellCommandsRun.push(...(rustResult.shellCommandsRun || []));
      if (rustResult.errors && rustResult.errors.length > 0) {
        result.errors!.push(...rustResult.errors);
        result.success = false;
      }
    } catch (e: any) {
      result.errors!.push(`Security server error: ${e.message || e}`);
      result.success = false;
    }
  }

  console.log(`[apply_artifact] result: success=${result.success} changed=${result.filesChanged.length} errors=${result.errors?.length || 0}`);

  return result;
}

// ── run_shell (via Rust security server) ─────────────────────────────────────

export interface ShellExecResult {
  success: boolean;
  stdout: string;
  stderr: string;
  exitCode: number;
}

export async function runShell(command: string): Promise<ShellExecResult> {
  try {
    const result = await securityPost('/api/run-shell', { command });
    return {
      success: result.exit_code === 0,
      stdout: result.stdout || '',
      stderr: result.stderr || '',
      exitCode: result.exit_code ?? 1,
    };
  } catch (e: any) {
    return {
      success: false,
      stdout: '',
      stderr: e.message || 'Command execution failed',
      exitCode: 1,
    };
  }
}

// ── Template CRUD generation helpers ─────────────────────────────────────────

export const DESKTOP_CRUD_TEMPLATE_ERROR = 'The "crud" template is web-only and is not available in desktop apps: the desktop template does not ship src/lib/storage.ts, so generated getStorage() hooks would have broken imports. For desktop apps, model each entity as a real SQLite table with append-only migrations in src/lib/db.ts and expose one REST resource per entity under /api/<plural> in src/server.ts (ADR-025). Write that code with mode="file" actions instead of a template action.';

function toPascalCase(s: string): string {
  return s.split('_').filter(Boolean).map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('');
}

function toSnakeCase(s: string): string {
  return s.replace(/[A-Z]/g, c => '_' + c.toLowerCase()).replace(/^_/, '');
}

function sqlToTsType(sqlType: string, nullable: boolean): string {
  let base = 'string';
  switch (sqlType.toUpperCase()) {
    case 'INTEGER': case 'INT': case 'BIGINT': base = 'number'; break;
    case 'REAL': case 'FLOAT': case 'DOUBLE': base = 'number'; break;
    case 'BOOLEAN': case 'BOOL': base = 'boolean'; break;
  }
  return nullable ? `${base} | null` : base;
}


async function executeTemplateAction(action: TemplateAction, result: ApplyResult, workspaceRoot: string) {
  throw new Error(DESKTOP_CRUD_TEMPLATE_ERROR);

  const { tableName, columns: rawColumns } = action;
  const pascalName = toPascalCase(tableName);
  const snakeName = toSnakeCase(tableName);

  // ── Prevent duplicate timestamp columns ─────────────────────────────
  const AUTO_COLUMNS = ['created_at', 'updated_at'];
  const columns = rawColumns.filter((c: any) => !AUTO_COLUMNS.includes(c.name));

  let effectiveColumns = columns;
  if (columns.length === 0) {
    effectiveColumns = [
      { name: 'id', sqlType: 'INTEGER', nullable: false, primaryKey: true },
    ];
    result.errors?.push(`All columns were auto-generated timestamps; added default 'id' column.`);
  }

  const idTsType = effectiveColumns.find((c: any) => c.primaryKey)?.sqlType?.toUpperCase() === 'INTEGER' ? 'number' : 'string';

  // ── Generate TypeScript hooks using storage adapter ──────────────
  const tsColumns = effectiveColumns.filter((c: any) => c.name !== (effectiveColumns.find((col: any) => col.primaryKey)?.name || 'id'));
  const tsFields = tsColumns.map((c: any) => `  ${c.name}: ${sqlToTsType(c.sqlType, c.nullable)};`).join('\n');
  const collectionName = snakeName;

  const tsHooks = `// @deskspawn:generated table=${snakeName}
// Auto-generated React hooks for ${pascalName}
// Uses the storage adapter (@/lib/storage) — IndexedDB with auto file backup.

import { getStorage } from "@/lib/storage";

export interface ${pascalName} {
  id: ${idTsType};
${tsFields}
  created_at: string;
  updated_at: string | null;
}

const COLLECTION = "${collectionName}";

export async function get${pascalName}s(): Promise<${pascalName}[]> {
  return getStorage().getAll<${pascalName}>(COLLECTION);
}

export async function get${pascalName}ById(id: ${idTsType}): Promise<${pascalName} | null> {
  return getStorage().getById<${pascalName}>(COLLECTION, String(id));
}

export async function create${pascalName}(data: Omit<${pascalName}, "id" | "created_at" | "updated_at">): Promise<${pascalName}> {
  return getStorage().create<${pascalName}>(COLLECTION, data);
}

export async function update${pascalName}(id: ${idTsType}, data: Partial<Omit<${pascalName}, "id">>): Promise<${pascalName}> {
  return getStorage().update<${pascalName}>(COLLECTION, String(id), data);
}

export async function delete${pascalName}(id: ${idTsType}): Promise<void> {
  return getStorage().remove(COLLECTION, String(id));
}
// @deskspawn:end
`;

  const hooksPath = `src/hooks/use${pascalName}.ts`;
  await fs.mkdir(path.join(workspaceRoot, 'src', 'hooks'), { recursive: true });
  await fs.writeFile(path.join(workspaceRoot, hooksPath), tsHooks, 'utf-8');
  result.filesChanged.push(hooksPath);

  console.log(`[template] Generated CRUD for ${tableName}: TS types + storage adapter hooks`);
}


// ── get_errors ──────────────────────────────────────────────────────────────

export interface ErrorEntry {
  type: 'typescript';
  /** Machine-readable pattern label for AI-driven auto-recovery. */
  pattern:
    | 'missing_module'
    | 'missing_component'
    | 'missing_command'
    | 'type_error'
    | 'syntax_error'
    | 'not_found'
    | 'unknown';
  message: string;
  filePath?: string;
  line?: number;
  /** Actionable suggestion for the AI to self-correct. */
  suggestion?: string;
}

/**
 * Classify a TypeScript error message into a pattern label + suggestion.
 */
function classifyTsError(message: string, filePath?: string): Pick<ErrorEntry, 'pattern' | 'suggestion'> {
  const m = message.toLowerCase();

  // Missing module import (e.g. lucide-react)
  if (m.includes('cannot find module') || m.includes('cannot find name') || m.includes('module not found')) {
    const missing = message.match(/['"]([^'"]+)['"]/)?.[1];
    return {
      pattern: 'missing_module',
      suggestion: missing
        ? `Module '${missing}' not found. Run "npm install ${missing}" via run_shell to install it.`
        : 'Some modules are missing. Run "npm install" to install them.',
    };
  }

  // Missing UI component (e.g. @/components/ui/Button)
  if (m.includes('cannot find module') && filePath?.includes('@/components/ui/')) {
    return {
      pattern: 'missing_component',
      suggestion: `${filePath} not found. If no suitable shadcn/ui pattern is available, create a simpler Tailwind CSS-based component instead. Example: div + Tailwind utility classes + lucide-react icons.`,
    };
  }

  // URI resolve issue (import path not found)
  if (m.includes('failed to resolve') && (filePath?.includes('@/') || filePath?.includes('/ui/'))) {
    return {
      pattern: 'missing_component',
      suggestion: `'${filePath}' import path is incorrect or the file does not exist. Create the file or fix the path.`,
    };
  }

  // Type error (assignability, type mismatch)
  if (m.includes('is not assignable') || m.includes('type') && m.includes('is not') || m.includes('property') && m.includes('does not exist')) {
    return {
      pattern: 'type_error',
      suggestion: 'Type definitions do not match actual usage. Check type definition files (src/types/*.ts) and fix or add new types as needed.',
    };
  }

  // Syntax error
  if (m.includes('unterminated') || m.includes('unexpected token') || m.includes('expression expected')) {
    return {
      pattern: 'syntax_error',
      suggestion: 'Syntax error. Check that all parentheses, semicolons, and quotes are properly closed.',
    };
  }

  // Default
  return { pattern: 'type_error', suggestion: undefined };
}

/**
 * Run TypeScript compiler check and return structured errors.
 * Shell execution goes through the Rust security server.
 */
async function getTsErrors(): Promise<ErrorEntry[]> {
  const errors: ErrorEntry[] = [];
  try {
    // Run tsc via the Rust security server (validated command allowlist).
    // Bun 経由で実行し、Node 非依存にする（ストア版は Node を同梱しない）。
    const result = await securityPost('/api/run-shell', { command: 'bun x tsc --noEmit' });
    // If exit code is 0, no errors — success path returns stdout
    if (result.exit_code === 0) return errors;
    const output = result.stderr || result.stdout || '';
    for (const line of output.split('\n')) {
      const match = line.match(/^(.+?)\((\d+),\d+\):\s+(error\s+\w+):\s+(.+)/);
      if (match) {
        const filePath = match[1];
        const lineNum = parseInt(match[2], 10);
        const message = line.trim();
        const { pattern, suggestion } = classifyTsError(message, filePath);
        errors.push({
          type: 'typescript' as const,
          pattern,
          message,
          filePath,
          line: lineNum,
          suggestion,
        });
      }
    }
  } catch (e: any) {
    console.warn('[getTsErrors] Failed to run tsc via security server:', e.message || e);
  }
  return errors;
}

/**
 * Collect all project errors (TypeScript).
 * Each error includes a pattern classification and actionable suggestion
 * so the AI agent can autonomously decide how to fix it.
 */
export async function getErrors(_workspaceDir?: string): Promise<ErrorEntry[]> {
  const errors: ErrorEntry[] = [];

  // Gather TS errors (shell execution via Rust security server)
  const tsErrors = await getTsErrors();
  errors.push(...tsErrors);

  return errors;
}

// ── Checkpoint System ──────────────────────────────────────────────────────────

const CHECKPOINTS_DIR_NAME = 'checkpoints';

export interface CheckpointRestoreResult {
  dbState: 'in_sync' | 'diverged' | 'no_database';
  dbRestored: boolean;
  checkpointMigrations: string[];
  currentMigrations: string[];
  snapshotAvailable: boolean;
  impact: DbRestoreImpact | null;
}

function checkpointSnapshotPath(workspaceDir: string, checkpointId: string): string | null {
  assertValidCheckpointId(checkpointId);
  const cpDir = confineToDir(workspaceDir, '.deskspawn', CHECKPOINTS_DIR_NAME, checkpointId);
  const modern = confineToDir(cpDir, '.db-snapshot', 'app.db');
  if (fsSync.existsSync(modern)) return modern;
  const legacy = confineToDir(cpDir, 'data', 'app.db');
  if (fsSync.existsSync(legacy)) return legacy;
  return null;
}

function sameMigrationIds(a: string[], b: string[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  return setA.size === setB.size && Array.from(setA).every((id) => setB.has(id));
}

async function readMetaMigrations(metaPath: string): Promise<string[] | null> {
  const resolved = confineToDir(path.dirname(metaPath), path.basename(metaPath));
  try {
    const raw = fsSync.readFileSync(resolved, 'utf-8');
    const parsed = JSON.parse(raw) as { appliedMigrations?: unknown };
    if (Array.isArray(parsed?.appliedMigrations)) {
      return parsed.appliedMigrations.filter((id): id is string => typeof id === 'string');
    }
  } catch (e) {
    console.warn('[checkpoint] Failed to read DB meta', { metaPath: resolved }, e);
  }
  return null;
}

export async function createCheckpoint(workspaceDir: string, checkpointId?: string): Promise<string> {
  if (checkpointId !== undefined) assertValidCheckpointId(checkpointId);
  const id = checkpointId || crypto.randomUUID();
  assertValidCheckpointId(id);
  const deskspawnDir = confineToDir(workspaceDir, '.deskspawn');
  const checkpointsDir = confineToDir(deskspawnDir, CHECKPOINTS_DIR_NAME);
  fsSync.mkdirSync(checkpointsDir, { recursive: true });

  const destDir = confineToDir(checkpointsDir, id);
  fsSync.mkdirSync(destDir, { recursive: true });

  copyProjectFilesSync(workspaceDir, destDir, workspaceDir);

  const dbPath = confineToDir(workspaceDir, 'data', 'app.db');
  if (fsSync.existsSync(dbPath)) {
    const metaPath = confineToDir(destDir, '.db-meta.json');
    const snapshotPath = confineToDir(destDir, '.db-snapshot', 'app.db');
    try {
      const appliedMigrations = await readAppliedMigrationIds(dbPath);
      await snapshotDatabase(dbPath, snapshotPath);
      await fs.writeFile(
        metaPath,
        JSON.stringify(
          appliedMigrations === null
            ? { appliedMigrations: [], snapshotError: true }
            : { appliedMigrations },
        ),
        'utf-8',
      );
    } catch (e) {
      console.warn('[checkpoint] Failed to snapshot database', { checkpointId: id }, e);
      try {
        await fs.writeFile(
          metaPath,
          JSON.stringify({ appliedMigrations: [], snapshotError: true }),
          'utf-8',
        );
      } catch (metaError) {
        console.warn('[checkpoint] Failed to write DB meta', { checkpointId: id }, metaError);
      }
    }
  }

  console.log('[checkpoint] Created checkpoint', { checkpointId: id, destDir });
  return id;
}

export async function evaluateCheckpointDb(
  workspaceDir: string,
  checkpointId: string,
): Promise<CheckpointRestoreResult> {
  assertValidCheckpointId(checkpointId);
  const srcDir = confineToDir(workspaceDir, '.deskspawn', CHECKPOINTS_DIR_NAME, checkpointId);

  const dbPath = confineToDir(workspaceDir, 'data', 'app.db');
  const metaPath = confineToDir(srcDir, '.db-meta.json');
  const snapshotPath = checkpointSnapshotPath(workspaceDir, checkpointId);
  const snapshotAvailable = snapshotPath !== null;
  const hasCurrentDb = fsSync.existsSync(dbPath);

  let checkpointMigrations: string[] | null = null;
  if (fsSync.existsSync(metaPath)) {
    checkpointMigrations = await readMetaMigrations(metaPath);
  }
  if (checkpointMigrations === null && !fsSync.existsSync(metaPath) && snapshotPath) {
    try {
      checkpointMigrations = await readAppliedMigrationIds(snapshotPath);
    } catch (e) {
      console.warn('[checkpoint] Failed to read snapshot migration ids', { checkpointId }, e);
    }
  }

  let currentMigrations: string[] | null = null;
  if (hasCurrentDb) {
    try {
      currentMigrations = await readAppliedMigrationIds(dbPath);
    } catch (e) {
      console.warn('[checkpoint] Failed to read current migration ids', e);
    }
  }

  let impact: DbRestoreImpact | null = null;
  let dbState: CheckpointRestoreResult['dbState'];
  if (!hasCurrentDb && !snapshotPath) {
    dbState = 'no_database';
  } else if (checkpointMigrations === null || currentMigrations === null) {
    dbState = 'diverged';
  } else {
    dbState = sameMigrationIds(checkpointMigrations, currentMigrations) ? 'in_sync' : 'diverged';
  }
  if (dbState === 'diverged' && snapshotPath && hasCurrentDb) {
    try {
      impact = await computeRestoreImpact(dbPath, snapshotPath);
    } catch (e) {
      console.warn('[checkpoint] Failed to compute restore impact', { checkpointId }, e);
      impact = null;
    }
  }

  console.log('[checkpoint] Evaluated checkpoint DB', { checkpointId, dbState });
  return {
    dbState,
    dbRestored: false,
    checkpointMigrations: checkpointMigrations ?? [],
    currentMigrations: currentMigrations ?? [],
    snapshotAvailable,
    impact,
  };
}

export async function restoreCheckpoint(
  workspaceDir: string,
  checkpointId: string,
): Promise<CheckpointRestoreResult> {
  assertValidCheckpointId(checkpointId);
  const srcDir = confineToDir(workspaceDir, '.deskspawn', CHECKPOINTS_DIR_NAME, checkpointId);

  if (!fsSync.existsSync(srcDir)) {
    throw new Error(`Checkpoint not found: ${checkpointId}`);
  }

  clearProjectFilesSync(workspaceDir);
  copyProjectFilesSync(srcDir, workspaceDir, srcDir);

  return await evaluateCheckpointDb(workspaceDir, checkpointId);
}

export function pruneBackupsWithSiblings(dir: string, max = 5, keepFileName?: string): void {
  const before = fsSync.existsSync(dir)
    ? fsSync.readdirSync(dir).filter((name) => name.endsWith('.db'))
    : [];
  pruneBackups(dir, max, keepFileName);
  const after = new Set(fsSync.existsSync(dir) ? fsSync.readdirSync(dir) : []);
  for (const name of before) {
    if (after.has(name)) continue;
    for (const suffix of ['-wal', '-shm']) {
      const sibling = `${name}${suffix}`;
      if (!after.has(sibling)) continue;
      try {
        fsSync.rmSync(confineToDir(dir, sibling), { force: true });
      } catch (e) {
        console.warn('[checkpoint] Failed to prune backup sibling', { sibling }, e);
      }
    }
  }
}

function removeDbSidecars(destDbPath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const dest = `${destDbPath}${suffix}`;
    if (fsSync.existsSync(dest)) fsSync.rmSync(dest, { force: true });
  }
}

function copyDbSidecars(srcDbPath: string, destDbPath: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const src = `${srcDbPath}${suffix}`;
    if (fsSync.existsSync(src)) fsSync.copyFileSync(src, `${destDbPath}${suffix}`);
  }
}

export function copyDbWithSidecars(srcDbPath: string, destDbPath: string): void {
  fsSync.mkdirSync(path.dirname(destDbPath), { recursive: true });
  removeDbSidecars(destDbPath);
  fsSync.copyFileSync(srcDbPath, destDbPath);
  copyDbSidecars(srcDbPath, destDbPath);
}

export async function createPreRestoreBackup(
  dbPath: string,
  backupDir: string,
  backupName: string,
): Promise<void> {
  const backupPath = confineToDir(backupDir, backupName);
  try {
    await snapshotDatabase(dbPath, backupPath);
    return;
  } catch (e) {
    console.warn('[checkpoint] Database snapshot failed; using raw file backup', e);
    for (const p of [backupPath, `${backupPath}-wal`, `${backupPath}-shm`]) {
      try { fsSync.rmSync(p, { force: true }); } catch { /* already gone */ }
    }
  }
  const written: string[] = [];
  try {
    fsSync.mkdirSync(backupDir, { recursive: true });
    fsSync.copyFileSync(dbPath, backupPath);
    written.push(backupPath);
    for (const suffix of ['-wal', '-shm']) {
      const src = `${dbPath}${suffix}`;
      if (!fsSync.existsSync(src)) continue;
      const dest = `${backupPath}${suffix}`;
      fsSync.copyFileSync(src, dest);
      written.push(dest);
    }
  } catch (e) {
    for (const p of written) {
      try { fsSync.rmSync(p, { force: true }); } catch { /* already gone */ }
    }
    throw new Error(`Failed to create pre-restore backup: ${e instanceof Error ? e.message : String(e)}`, {
      cause: e,
    });
  }
}

export async function applyCheckpointDbRestore(
  workspaceDir: string,
  checkpointId: string,
): Promise<void> {
  assertValidCheckpointId(checkpointId);
  const snapshotPath = checkpointSnapshotPath(workspaceDir, checkpointId);
  if (!snapshotPath) {
    throw new Error('Checkpoint DB snapshot not found');
  }

  const dataDir = confineToDir(workspaceDir, 'data');
  const dbPath = confineToDir(dataDir, 'app.db');
  const backupDir = confineToDir(workspaceDir, '.deskspawn', 'db-backups');

  if (fsSync.existsSync(dbPath)) {
    let stampMs = Date.now();
    let backupName = `${new Date(stampMs).toISOString().replace(/[:.]/g, '-')}-pre-checkpoint-restore.db`;
    let backupPath = confineToDir(backupDir, backupName);
    while (fsSync.existsSync(backupPath)) {
      stampMs += 1;
      backupName = `${new Date(stampMs).toISOString().replace(/[:.]/g, '-')}-pre-checkpoint-restore.db`;
      backupPath = confineToDir(backupDir, backupName);
    }
    await createPreRestoreBackup(dbPath, backupDir, backupName);
    pruneBackupsWithSiblings(backupDir, 5, backupName);
  }

  fsSync.mkdirSync(dataDir, { recursive: true });
  const tmpPath = confineToDir(
    dataDir,
    `app.db.restore-${Date.now()}-${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  try {
    fsSync.copyFileSync(snapshotPath, tmpPath);
    // Order: remove stale sidecars, write base via tmp+rename, then copy source sidecars.
    removeDbSidecars(dbPath);
    try {
      fsSync.renameSync(tmpPath, dbPath);
    } catch {
      fsSync.copyFileSync(tmpPath, dbPath);
      fsSync.rmSync(tmpPath, { force: true });
    }
    copyDbSidecars(snapshotPath, dbPath);
  } finally {
    fsSync.rmSync(tmpPath, { force: true });
  }
  console.log('[checkpoint] Applied DB restore', { checkpointId });
}

/**
 * List checkpoints for a workspace, newest first.
 */
export function listCheckpoints(workspaceDir: string): { id: string; createdAt: Date }[] {
  const checkpointsDir = confineToDir(workspaceDir, '.deskspawn', CHECKPOINTS_DIR_NAME);
  if (!fsSync.existsSync(checkpointsDir)) return [];

  const entries = fsSync.readdirSync(checkpointsDir, { withFileTypes: true });
  const checkpoints: { id: string; createdAt: Date }[] = [];

  for (const entry of entries) {
    if (entry.isDirectory()) {
      const stat = fsSync.statSync(confineToDir(checkpointsDir, entry.name));
      checkpoints.push({ id: entry.name, createdAt: stat.birthtime || stat.mtime });
    }
  }

  checkpoints.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return checkpoints;
}

/**
 * Delete all checkpoints created after the given checkpoint ID.
 * The checkpoints list is newest-first, so we keep everything from `checkpointId` and older.
 */
export function deleteCheckpointsAfter(workspaceDir: string, beforeCheckpointId: string): void {
  const all = listCheckpoints(workspaceDir);
  const idx = all.findIndex((cp) => cp.id === beforeCheckpointId);
  if (idx === -1) return; // not found, nothing to do

  // `all` is newest-first, so the first `idx` entries are newer than beforeCheckpointId
  const toDelete = all.slice(0, idx);
  const checkpointsDir = confineToDir(workspaceDir, '.deskspawn', CHECKPOINTS_DIR_NAME);
  for (const cp of toDelete) {
    try {
      assertValidCheckpointId(cp.id);
      const cpDir = confineToDir(checkpointsDir, cp.id);
      fsSync.rmSync(cpDir, { recursive: true, force: true });
      console.log('[checkpoint] Deleted checkpoint', { checkpointId: cp.id });
    } catch (e) {
      console.warn('[checkpoint] Failed to delete checkpoint', { checkpointId: cp.id }, e);
    }
  }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

function shouldSkipEntry(dir: string, name: string, rootDir: string): boolean {
  if (IGNORED_DIRS.includes(name)) return true;
  if (path.resolve(dir) !== path.resolve(rootDir)) return false;
  return name === 'data' || name === '.db-snapshot' || name === '.db-meta.json';
}

function copyProjectFilesSync(srcDir: string, dstDir: string, rootDir: string) {
  const entries = fsSync.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    if (shouldSkipEntry(srcDir, entry.name, rootDir)) continue;

    const srcPath = confineToDir(srcDir, entry.name);
    const dstPath = confineToDir(dstDir, entry.name);

    if (entry.isDirectory()) {
      fsSync.mkdirSync(dstPath, { recursive: true });
      copyProjectFilesSync(srcPath, dstPath, rootDir);
    } else {
      try {
        fsSync.copyFileSync(srcPath, dstPath);
      } catch (e) {
        console.warn('[checkpoint] Failed to copy file', { srcPath, dstPath }, e);
      }
    }
  }
}

function clearProjectFilesSync(workspaceDir: string) {
  const entries = fsSync.readdirSync(workspaceDir, { withFileTypes: true });
  for (const entry of entries) {
    if (shouldSkipEntry(workspaceDir, entry.name, workspaceDir)) continue;
    const fullPath = confineToDir(workspaceDir, entry.name);
    try {
      fsSync.rmSync(fullPath, { recursive: true, force: true });
    } catch (e) {
      console.warn('[checkpoint] Failed to remove file', { fullPath }, e);
    }
  }
}
