import fs from 'node:fs';
import path from 'node:path';
import { spawnCapture } from './safe-child.js';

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
const UPDATE_RE = new RegExp(
  `^UPDATE\\s+(?:OR\\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\\s+)?(${IDENT_SOURCE})\\s+SET\\s+([\\s\\S]+)$`,
  'i',
);
const INSERT_RE = new RegExp(`^INSERT\\s+INTO\\s+(${IDENT_SOURCE})${AFTER_IDENT}`, 'i');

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

function findTopLevelWhere(rest: string): string | null {
  let i = 0;
  const n = rest.length;
  let depth = 0;
  while (i < n) {
    const ch = rest[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = consumeQuoted(rest, i).next;
      continue;
    }
    if (ch === '[') {
      i = consumeBracket(rest, i).next;
      continue;
    }
    if (ch === '(') {
      depth++;
      i++;
      continue;
    }
    if (ch === ')') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth === 0 && /^[Ww][Hh][Ee][Rr][Ee]$/.test(rest.slice(i, i + 5))) {
      const before = i === 0 ? ' ' : rest[i - 1];
      const after = i + 5 < n ? rest[i + 5] : ' ';
      if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) {
        return rest.slice(i + 5).trim();
      }
    }
    i++;
  }
  return null;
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
    const required = /\bNOT\s+NULL\b/i.test(definition) && !/\bDEFAULT\b/i.test(definition);
    return makeChange(
      'add_column',
      raw,
      required,
      { table, column },
      { table, columns: [column], summaryKey: required
        ? 'db.migrationApproval.change.addRequiredColumn'
        : 'db.migrationApproval.change.addColumn' },
    );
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
    const name = unquoteIdent(m[2]);
    if (m[1].toUpperCase() === 'INDEX') {
      return makeChange('drop_index', raw, false, { index: name }, {
        summaryKey: 'db.migrationApproval.change.dropIndex',
      });
    }
    return makeChange('drop_table', raw, true, { table: name }, { table: name });
  }

  m = DELETE_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    const rest = m[2].trim();
    if (!rest) {
      return makeChange('delete_rows', raw, true, { table }, {
        table, hasWhere: false, summaryKey: 'db.migrationApproval.change.deleteRowsAll',
      });
    }
    const where = findTopLevelWhere(rest);
    if (!where) return makeChange('other', raw, true);
    return makeChange('delete_rows', raw, false, { table }, {
      table, hasWhere: true, summaryKey: 'db.migrationApproval.change.deleteRowsWhere',
    });
  }

  m = UPDATE_RE.exec(s);
  if (m) {
    const table = unquoteIdent(m[1]);
    const where = findTopLevelWhere(m[2]);
    const hasWhere = Boolean(where);
    return makeChange('update_rows', raw, !hasWhere, { table }, {
      table, hasWhere,
      summaryKey: hasWhere
        ? 'db.migrationApproval.change.updateRowsWhere'
        : 'db.migrationApproval.change.updateRowsAll',
    });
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

function skipTsTrivia(source: string, start: number, limit: number): number {
  let i = start;
  while (i < limit) {
    const ch = source[i];
    if (/\s/.test(ch)) { i++; continue; }
    if ((ch === '-' && source[i + 1] === '-') || (ch === '/' && source[i + 1] === '/')) {
      i += 2;
      while (i < limit && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < limit && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i = Math.min(limit, i + 2);
      continue;
    }
    break;
  }
  return i;
}

function consumeTsQuoted(source: string, start: number): { text: string; next: number } {
  const quote = source[start];
  let i = start + 1;
  let text = quote;
  while (i < source.length) {
    const ch = source[i];
    if (ch === quote) {
      text += quote;
      i++;
      if (i < source.length && source[i] === quote) {
        text += quote;
        i++;
        continue;
      }
      return { text, next: i };
    }
    text += ch;
    i++;
  }
  throw new Error('unsupported migration literal');
}

function isWrappedInParens(text: string): boolean {
  if (!text.startsWith('(') || !text.endsWith(')')) return false;
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = consumeTsQuoted(text, i).next;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i !== text.length - 1) return false;
      if (depth < 0) return false;
    }
    i++;
  }
  return depth === 0;
}

function evalSqlTerm(part: string): string {
  let text = part.trim();
  while (isWrappedInParens(text)) text = text.slice(1, -1).trim();
  const quote = text[0];
  if (quote !== "'" && quote !== '"' && quote !== '`') {
    throw new Error('unsupported migration literal');
  }
  const consumed = consumeTsQuoted(text, 0);
  if (consumed.next !== text.length) throw new Error('unsupported migration literal');
  if (consumed.text.includes('${')) throw new Error('unsupported migration literal');
  return consumed.text.slice(1, -1).split(quote + quote).join(quote);
}

function evalSqlExpression(expr: string): string {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const consumed = consumeTsQuoted(expr, i);
      current += consumed.text;
      i = consumed.next;
      continue;
    }
    if (ch === '(') { depth++; current += ch; i++; continue; }
    if (ch === ')') {
      depth--;
      if (depth < 0) throw new Error('unsupported migration literal');
      current += ch;
      i++;
      continue;
    }
    if (ch === '+' && depth === 0) {
      parts.push(current);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (depth !== 0) throw new Error('unsupported migration literal');
  parts.push(current);
  return parts.map(evalSqlTerm).join('');
}

function findMatchingDelimiter(source: string, start: number, limit: number, open: string, close: string): number {
  let depth = 0;
  let i = start;
  while (i < limit) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = consumeTsQuoted(source, i).next;
      continue;
    }
    if ((ch === '-' && source[i + 1] === '-') || (ch === '/' && source[i + 1] === '/')) {
      i += 2;
      while (i < limit && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      i += 2;
      while (i < limit && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i = Math.min(limit, i + 2);
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  throw new Error('unsupported migration literal');
}

function splitTopLevelFields(body: string): string[] {
  const fields: string[] = [];
  let current = '';
  let i = 0;
  let braces = 0;
  let brackets = 0;
  let parens = 0;
  while (i < body.length) {
    const ch = body[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      const consumed = consumeTsQuoted(body, i);
      current += consumed.text;
      i = consumed.next;
      continue;
    }
    if ((ch === '-' && body[i + 1] === '-') || (ch === '/' && body[i + 1] === '/')) {
      i += 2;
      while (i < body.length && body[i] !== '\n') i++;
      current += ' ';
      continue;
    }
    if (ch === '/' && body[i + 1] === '*') {
      i += 2;
      while (i < body.length && !(body[i] === '*' && body[i + 1] === '/')) i++;
      i = Math.min(body.length, i + 2);
      current += ' ';
      continue;
    }
    if (ch === '{') braces++;
    else if (ch === '}') braces--;
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
    else if (ch === '(') parens++;
    else if (ch === ')') parens--;
    if (ch === ',' && braces === 0 && brackets === 0 && parens === 0) {
      fields.push(current);
      current = '';
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  if (current.trim()) fields.push(current);
  return fields;
}

function parseMigrationObject(obj: string): { id: string; sql: string } {
  const body = obj.slice(1, -1);
  let id: string | null = null;
  let sql: string | null = null;
  for (const rawField of splitTopLevelFields(body)) {
    const field = rawField.slice(skipTsTrivia(rawField, 0, rawField.length));
    const colon = field.indexOf(':');
    if (colon === -1) throw new Error('unsupported migration literal');
    const key = field.slice(0, colon).trim().replace(/^['"`]|['"`]$/g, '');
    const value = field.slice(colon + 1).trim();
    if (key === 'id') {
      const quote = value[0];
      if (quote !== "'" && quote !== '"' && quote !== '`') {
        throw new Error('unsupported migration literal');
      }
      const consumed = consumeTsQuoted(value, 0);
      if (consumed.next !== value.length || consumed.text.includes('${')) {
        throw new Error('unsupported migration literal');
      }
      id = consumed.text.slice(1, -1).split(quote + quote).join(quote);
    } else if (key === 'sql') {
      sql = evalSqlExpression(value);
    }
  }
  if (typeof id !== 'string' || typeof sql !== 'string') {
    throw new Error('unsupported migration literal');
  }
  return { id, sql };
}

export function parseMigrationsFromDbTs(source: string): Array<{ id: string; sql: string }> {
  const start = /(?:export\s+)?const\s+MIGRATIONS\b[^=]{0,200}?=\s*\[/.exec(source);
  if (!start) throw new Error('MIGRATIONS not found');
  const arrayStart = start.index + start[0].length - 1;
  const arrayEnd = findMatchingDelimiter(source, arrayStart, source.length, '[', ']');
  const migrations: Array<{ id: string; sql: string }> = [];
  let i = arrayStart + 1;
  while (i < arrayEnd) {
    i = skipTsTrivia(source, i, arrayEnd);
    if (i >= arrayEnd) break;
    if (source[i] === ',') { i++; continue; }
    if (source[i] !== '{') throw new Error('unsupported migration literal');
    const objEnd = findMatchingDelimiter(source, i, arrayEnd, '{', '}');
    migrations.push(parseMigrationObject(source.slice(i, objEnd + 1)));
    i = objEnd + 1;
    i = skipTsTrivia(source, i, arrayEnd);
    if (i < arrayEnd) {
      if (source[i] !== ',') throw new Error('unsupported migration literal');
      i++;
    }
  }
  return migrations;
}

const READ_APPLIED_IDS_SCRIPT = `import { Database } from "bun:sqlite";
try {
  const db = new Database(process.argv[1], { readonly: true });
  const rows = db.query("SELECT id FROM _migrations").all();
  console.log(JSON.stringify(rows.map((r) => r.id)));
  db.close();
} catch (e) {
  if (String(e).includes("no such table")) {
    console.log("[]");
  } else {
    console.log("__READ_ERROR__");
    process.exit(1);
  }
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

function resolveBunPath(bunPath?: string | null): string | null {
  if (bunPath === undefined) return process.env.BUN_PATH || 'bun';
  return bunPath || null;
}

async function defaultReadMigrations(dir: string): Promise<Array<{ id: string; sql: string }>> {
  const dbTsPath = path.join(dir, 'src', 'lib', 'db.ts');
  const source = await fs.promises.readFile(dbTsPath, 'utf-8');
  return parseMigrationsFromDbTs(source);
}

async function defaultReadAppliedIds(
  dbPath: string,
  bunPath?: string | null,
): Promise<{ exists: boolean; ids: string[] }> {
  const bun = resolveBunPath(bunPath);
  if (!bun) throw new Error('Failed to read applied migration ids');
  const out = await spawnCapture(bun, ['-e', READ_APPLIED_IDS_SCRIPT, dbPath], {
    cwd: path.dirname(path.dirname(dbPath)),
    env: {},
  });
  if (out === null || out === '__READ_ERROR__') {
    throw new Error('Failed to read applied migration ids');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(out);
  } catch {
    throw new Error('Invalid applied migration ids output');
  }
  if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === 'string')) {
    throw new Error('Invalid applied migration ids output');
  }
  return { exists: true, ids: parsed };
}

async function defaultCountRows(
  dbPath: string,
  sql: string,
  bunPath?: string | null,
): Promise<number | null> {
  const bun = resolveBunPath(bunPath);
  if (!bun) return null;
  const out = await spawnCapture(bun, ['-e', COUNT_ROWS_SCRIPT, dbPath, sql], {
    cwd: path.dirname(path.dirname(dbPath)),
    env: {},
  });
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
  let tail: string | null = null;
  const deleteMatch = DELETE_RE.exec(statement);
  const updateMatch = UPDATE_RE.exec(statement);
  if (change.kind === 'delete_rows' && deleteMatch) tail = deleteMatch[2];
  else if (change.kind === 'update_rows' && updateMatch) tail = updateMatch[2];
  if (tail === null) return null;
  const whereTail = findTopLevelWhere(tail);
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
    const readMigrations = deps.readMigrations ?? defaultReadMigrations;
    const readAppliedIds = deps.readAppliedIds ?? ((p) => defaultReadAppliedIds(p, deps.bunPath));
    const countRows = deps.countRows ?? ((p, sql) => defaultCountRows(p, sql, deps.bunPath));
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
