import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export type MigrationChangeKind =
  | 'add_table' | 'add_column' | 'add_index'
  | 'drop_table' | 'drop_column' | 'drop_index'
  | 'rename' | 'delete_rows' | 'update_rows' | 'insert_rows' | 'other';

export interface MigrationChange {
  kind: MigrationChangeKind;
  table?: string;
  columns?: string[];
  hasWhere?: boolean;
  destructive: boolean;
  summaryKey: string;
  params?: Record<string, string | number>;
  rowsAffected?: number | null;
  sql: string;
}

export interface PendingMigration {
  id: string;
  sql: string;
  changes: MigrationChange[];
  destructive: boolean;
}

export interface PendingMigrationSummary {
  databaseExists: boolean;
  destructive: boolean;
  pending: PendingMigration[];
}

export interface MigrationInspectorDeps {
  bunPath?: string | null;
  readMigrations?: (dir: string) => Promise<Array<{ id: string; sql: string }>>;
  readAppliedIds?: (dbPath: string) => Promise<{ exists: boolean; ids: string[] }>;
  countRows?: (dbPath: string, sql: string) => Promise<number | null>;
}

const IDENT_SOURCE = '(?:"(?:[^"]|"")*"|`(?:[^`]|``)*`|\\[[^\\]]*\\]|[A-Za-z_][A-Za-z0-9_$]*)';
const AFTER_IDENT = '(?=\\s|\\(|$)';

const CREATE_TABLE_RE = new RegExp(
  `^CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(${IDENT_SOURCE})${AFTER_IDENT}`,
  'i',
);
const CREATE_INDEX_PREFIX_RE = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?/i;
const ON_TABLE_RE = new RegExp(`\\bON\\s+(${IDENT_SOURCE})${AFTER_IDENT}`, 'i');
const ALTER_ADD_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(${IDENT_SOURCE})\\s+ADD\\s+(?:COLUMN\\s+)?(${IDENT_SOURCE})${AFTER_IDENT}([\\s\\S]*)$`,
  'i',
);
const ALTER_DROP_COLUMN_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(${IDENT_SOURCE})\\s+DROP\\s+COLUMN\\s+(${IDENT_SOURCE})${AFTER_IDENT}`,
  'i',
);
const ALTER_RENAME_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(${IDENT_SOURCE})\\s+RENAME\\b`,
  'i',
);
const DROP_RE = new RegExp(
  `^DROP\\s+(TABLE|INDEX)\\s+(?:IF\\s+EXISTS\\s+)?(${IDENT_SOURCE})${AFTER_IDENT}`,
  'i',
);
const DELETE_RE = new RegExp(
  `^DELETE\\s+FROM\\s+(${IDENT_SOURCE})${AFTER_IDENT}([\\s\\S]*)$`,
  'i',
);
const UPDATE_RE = new RegExp(`^UPDATE\\s+(${IDENT_SOURCE})\\s+SET\\s+([\\s\\S]+)$`, 'i');
const INSERT_RE = new RegExp(`^INSERT\\s+INTO\\s+(${IDENT_SOURCE})${AFTER_IDENT}`, 'i');
const DELETE_COUNT_RE = new RegExp(
  `^DELETE\\s+FROM\\s+(${IDENT_SOURCE})\\s+WHERE\\s+([\\s\\S]+)$`,
  'i',
);
const UPDATE_COUNT_RE = new RegExp(
  `^UPDATE\\s+(${IDENT_SOURCE})\\s+SET\\s+[\\s\\S]+\\s+WHERE\\s+([\\s\\S]+)$`,
  'i',
);

function consumeQuoted(sql: string, start: number): { text: string; next: number } {
  const quote = sql[start];
  let i = start + 1;
  let text = quote;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (ch === quote) {
      text += quote;
      i++;
      if (i < n && sql[i] === quote) {
        text += quote;
        i++;
        continue;
      }
      break;
    }
    if (quote !== '`' && ch === '\\' && i + 1 < n) {
      text += ch + sql[i + 1];
      i += 2;
      continue;
    }
    text += ch;
    i++;
  }
  return { text, next: i };
}

function consumeBracket(sql: string, start: number): { text: string; next: number } {
  let i = start + 1;
  let text = '[';
  while (i < sql.length && sql[i] !== ']') {
    text += sql[i++];
  }
  if (i < sql.length) text += sql[i++];
  return { text, next: i };
}

function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql[i];
    if (ch === '-' && sql[i + 1] === '-') {
      i += 2;
      while (i < n && sql[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < n && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const consumed = consumeQuoted(sql, i);
      out += consumed.text;
      i = consumed.next;
      continue;
    }
    if (ch === '[') {
      const consumed = consumeBracket(sql, i);
      out += consumed.text;
      i = consumed.next;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function splitStatements(sql: string): string[] {
  const cleaned = stripSqlComments(sql);
  const statements: string[] = [];
  let current = '';
  let i = 0;
  const n = cleaned.length;
  while (i < n) {
    const ch = cleaned[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const consumed = consumeQuoted(cleaned, i);
      current += consumed.text;
      i = consumed.next;
      continue;
    }
    if (ch === '[') {
      const consumed = consumeBracket(cleaned, i);
      current += consumed.text;
      i = consumed.next;
      continue;
    }
    if (ch === ';') {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

function unquoteIdent(raw: string): string {
  const text = raw.trim();
  if (text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1).replace(/""/g, '"');
  if (text.startsWith('`') && text.endsWith('`')) return text.slice(1, -1).replace(/``/g, '`');
  if (text.startsWith('[') && text.endsWith(']')) return text.slice(1, -1);
  return text;
}

function findWhereKeyword(text: string): number {
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = consumeQuoted(text, i).next;
      continue;
    }
    if (ch === '[') {
      i = consumeBracket(text, i).next;
      continue;
    }
    if (/^[Ww][Hh][Ee][Rr][Ee]$/.test(text.slice(i, i + 5))) {
      const before = i === 0 ? ' ' : text[i - 1];
      const after = i + 5 < n ? text[i + 5] : ' ';
      if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) return i;
    }
    i++;
  }
  return -1;
}

function makeChange(
  kind: MigrationChangeKind,
  sql: string,
  destructive: boolean,
  params?: Record<string, string | number>,
  extra?: Partial<MigrationChange>,
): MigrationChange {
  const camelKind = kind.replace(/_([a-z])/g, (_match, letter: string) => letter.toUpperCase());
  return {
    kind,
    destructive,
    summaryKey: `db.migrationApproval.change.${camelKind}`,
    sql,
    ...(params ? { params } : {}),
    ...extra,
  };
}

export function classifyStatement(statement: string): MigrationChange {
  const raw = statement.trim();
  const parts = splitStatements(stripSqlComments(raw));
  if (parts.length !== 1) return makeChange('other', raw, true);
  const s = parts[0];
  let m: RegExpExecArray | null;

  m = CREATE_TABLE_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    return makeChange('add_table', raw, false, { table }, { table });
  }

  m = CREATE_INDEX_PREFIX_RE.exec(s);
  if (m) {
    const tail = ON_TABLE_RE.exec(s.slice(m[0].length));
    const params = tail ? { table: unquoteIdent(tail[1]) } : undefined;
    return makeChange('add_index', raw, false, params, tail ? { table: params!.table } : undefined);
  }

  m = ALTER_ADD_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    const column = unquoteIdent(m[2]);
    const definition = m[3];
    const destructive = /\bNOT\s+NULL\b/i.test(definition) && !/\bDEFAULT\b/i.test(definition);
    return makeChange('add_column', raw, destructive, { table, column }, { table, columns: [column] });
  }

  m = ALTER_DROP_COLUMN_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    const column = unquoteIdent(m[2]);
    return makeChange('drop_column', raw, true, { table, column }, { table, columns: [column] });
  }

  m = ALTER_RENAME_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    return makeChange('rename', raw, true, { table }, { table });
  }

  m = DROP_RE.exec(s);
  if (m) {
    const kind = m[1].toUpperCase() === 'TABLE' ? 'drop_table' : 'drop_index';
    const table = unquoteIdent(m[2]);
    return makeChange(kind, raw, true, { table }, { table });
  }

  m = DELETE_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    const rest = m[2].trim();
    if (!rest) {
      return makeChange('delete_rows', raw, true, { table }, { table, hasWhere: false });
    }
    const where = /^WHERE\s+\S/i.test(rest) ? rest : null;
    if (!where) return makeChange('other', raw, true);
    return makeChange('delete_rows', raw, false, { table }, { table, hasWhere: true });
  }

  m = UPDATE_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    const whereIdx = findWhereKeyword(m[2]);
    const whereTail = whereIdx === -1 ? '' : m[2].slice(whereIdx + 5).trim();
    const hasWhere = whereIdx !== -1 && whereTail.length > 0;
    return makeChange('update_rows', raw, !hasWhere, { table }, { table, hasWhere });
  }

  m = INSERT_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    return makeChange('insert_rows', raw, false, { table }, { table });
  }

  return makeChange('other', raw, true);
}

export function classifyMigration(sql: string): MigrationChange[] {
  return splitStatements(sql).map((statement) => classifyStatement(statement));
}

export function inspectFailedSummary(): PendingMigrationSummary {
  const change: MigrationChange = {
    kind: 'other',
    destructive: true,
    summaryKey: 'db.migrationApproval.change.inspectFailed',
    sql: '',
  };
  return {
    databaseExists: true,
    destructive: true,
    pending: [{ id: '__inspect_failed__', sql: '', changes: [change], destructive: true }],
  };
}

const READ_MIGRATIONS_SCRIPT =
  'const m = await import("./src/lib/db.ts"); console.log(JSON.stringify(m.MIGRATIONS ?? []));';

const READ_APPLIED_IDS_SCRIPT = `import { Database } from "bun:sqlite";
try {
  const db = new Database(process.argv[1], { readonly: true });
  const rows = db.query("SELECT id FROM _migrations").all();
  console.log(JSON.stringify(rows.map((r) => r.id)));
  db.close();
} catch {
  console.log("[]");
}`;

const COUNT_ROWS_SCRIPT = `import { Database } from "bun:sqlite";
try {
  const db = new Database(process.argv[1], { readonly: true });
  const row = db.query(process.argv[2]).get();
  const value = row ? row["COUNT(*)"] : null;
  console.log(JSON.stringify(typeof value === "number" ? value : null));
  db.close();
} catch {
  console.log("null");
}`;

function runBunScript(
  cwd: string,
  script: string,
  args: string[] = [],
  timeoutMs = 10_000,
  bunPath?: string | null,
): Promise<string | null> {
  const bun = bunPath === undefined ? process.env.BUN_PATH || 'bun' : bunPath || null;
  if (!bun) return Promise.resolve(null);
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn> | null = null;
    let stdout = '';
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => {
      try { child?.kill('SIGKILL'); } catch { /* already gone */ }
      finish(null);
    }, timeoutMs);
    try {
      child = spawn(bun, ['-e', script, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch {
      clearTimeout(timer);
      finish(null);
      return;
    }
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', () => undefined);
    child.on('error', () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish(code === 0 ? stdout.trim() : null);
    });
  });
}

async function defaultReadMigrations(
  dir: string,
  bunPath?: string | null,
): Promise<Array<{ id: string; sql: string }>> {
  const out = await runBunScript(dir, READ_MIGRATIONS_SCRIPT, [], 10_000, bunPath);
  if (out === null) throw new Error('migration inspection failed');
  const parsed = JSON.parse(out) as unknown;
  if (!Array.isArray(parsed)) throw new Error('invalid migration list');
  return parsed.map((entry) => {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof (entry as { id?: unknown }).id !== 'string' ||
      typeof (entry as { sql?: unknown }).sql !== 'string'
    ) {
      throw new Error('invalid migration entry');
    }
    const item = entry as { id: string; sql: string };
    return { id: item.id, sql: item.sql };
  });
}

async function defaultReadAppliedIds(
  dbPath: string,
  bunPath?: string | null,
): Promise<{ exists: boolean; ids: string[] }> {
  const out = await runBunScript(
    path.dirname(path.dirname(dbPath)),
    READ_APPLIED_IDS_SCRIPT,
    [dbPath],
    10_000,
    bunPath,
  );
  if (out === null) return { exists: true, ids: [] };
  try {
    const parsed = JSON.parse(out) as unknown;
    return {
      exists: true,
      ids: Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return { exists: true, ids: [] };
  }
}

async function defaultCountRows(
  dbPath: string,
  sql: string,
  bunPath?: string | null,
): Promise<number | null> {
  const out = await runBunScript(
    path.dirname(path.dirname(dbPath)),
    COUNT_ROWS_SCRIPT,
    [dbPath, sql],
    10_000,
    bunPath,
  );
  if (out === null) return null;
  try {
    const parsed = JSON.parse(out) as unknown;
    return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function countQueryForChange(change: MigrationChange): string | null {
  if (!change.hasWhere || !change.table) return null;
  if (change.kind !== 'delete_rows' && change.kind !== 'update_rows') return null;
  const statement = stripSqlComments(change.sql).trim();
  if (statement.includes(';')) return null;
  const quotedTable = change.table.replace(/"/g, '""');
  let whereTail: string | null = null;
  if (change.kind === 'delete_rows') {
    const m = DELETE_COUNT_RE.exec(statement);
    if (m) whereTail = m[2].trim();
  } else {
    const m = UPDATE_COUNT_RE.exec(statement);
    if (m) whereTail = m[2].trim();
  }
  if (!whereTail) return null;
  return `SELECT COUNT(*) FROM "${quotedTable}" WHERE ${whereTail}`;
}

export async function summarizePendingMigrations(
  dir: string,
  deps: MigrationInspectorDeps = {},
): Promise<PendingMigrationSummary> {
  const dbPath = path.join(dir, 'data', 'app.db');
  if (!fs.existsSync(dbPath)) return { databaseExists: false, destructive: false, pending: [] };

  try {
    const readMigrations = deps.readMigrations ?? ((dir) => defaultReadMigrations(dir, deps.bunPath));
    const readAppliedIds = deps.readAppliedIds ?? ((dbPath) => defaultReadAppliedIds(dbPath, deps.bunPath));
    const countRows = deps.countRows ?? ((dbPath, sql) => defaultCountRows(dbPath, sql, deps.bunPath));
    const [migrations, applied] = await Promise.all([readMigrations(dir), readAppliedIds(dbPath)]);
    const appliedIds = new Set(applied.ids);
    const pending: PendingMigration[] = [];

    for (const migration of migrations) {
      if (appliedIds.has(migration.id)) continue;
      const changes = classifyMigration(migration.sql);
      for (const item of changes) {
        const countSql = countQueryForChange(item);
        if (!countSql) continue;
        try {
          item.rowsAffected = await countRows(dbPath, countSql);
        } catch {
          item.rowsAffected = null;
        }
      }
      pending.push({
        id: migration.id,
        sql: migration.sql,
        changes,
        destructive: changes.some((item) => item.destructive),
      });
    }

    return {
      databaseExists: true,
      destructive: pending.some((item) => item.destructive),
      pending,
    };
  } catch {
    return inspectFailedSummary();
  }
}
