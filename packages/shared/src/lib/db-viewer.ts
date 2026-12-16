/**
 * Typed wrappers around the desktop DB inspector commands.
 *
 * The generated app database only exists on desktop (real files on disk),
 * so every wrapper has a deterministic web fallback: no invoke, empty result.
 * Field names are snake_case because they are serialized by serde as-is.
 */

import { invoke } from "@tauri-apps/api/core";
import { isDesktopEnv } from "./platform";

export interface DbColumn {
  name: string;
  column_type: string;
  not_null: boolean;
  pk: boolean;
  default_value: string | null;
}

export interface DbForeignKey {
  from_column: string;
  to_table: string;
  to_column: string;
}

export interface DbTable {
  name: string;
  columns: DbColumn[];
  primary_key: string[];
  foreign_keys: DbForeignKey[];
  row_count: number;
}

export interface DbSchema {
  exists: boolean;
  tables: DbTable[];
}

export interface DbRows {
  columns: string[];
  rows: unknown[][];
  total: number;
}

export interface DbSqlResult {
  columns: string[];
  rows: unknown[][];
  rows_affected: number;
}

/** False in the browser — the inspector has no database to talk to there. */
export function dbViewerAvailable(): boolean {
  return isDesktopEnv();
}

const EMPTY_SCHEMA: DbSchema = { exists: false, tables: [] };
const EMPTY_ROWS: DbRows = { columns: [], rows: [], total: 0 };
const EMPTY_SQL_RESULT: DbSqlResult = { columns: [], rows: [], rows_affected: 0 };

export async function getAppDbSchema(appId: string): Promise<DbSchema> {
  if (!dbViewerAvailable()) return EMPTY_SCHEMA;
  return invoke<DbSchema>("get_app_db_schema", { appId });
}

export async function getAppDbRows(
  appId: string,
  table: string,
  limit: number,
  offset: number,
): Promise<DbRows> {
  if (!dbViewerAvailable()) return EMPTY_ROWS;
  return invoke<DbRows>("get_app_db_rows", { appId, table, limit, offset });
}

export async function updateAppDbCell(
  appId: string,
  table: string,
  pkColumn: string,
  pkValue: unknown,
  column: string,
  value: unknown,
): Promise<void> {
  if (!dbViewerAvailable()) return;
  await invoke("update_app_db_cell", {
    appId,
    table,
    pkColumn,
    pkValue,
    column,
    value,
  });
}

export async function deleteAppDbRow(
  appId: string,
  table: string,
  pkColumn: string,
  pkValue: unknown,
): Promise<void> {
  if (!dbViewerAvailable()) return;
  await invoke("delete_app_db_row", { appId, table, pkColumn, pkValue });
}

export async function runAppDbSql(
  appId: string,
  sql: string,
): Promise<DbSqlResult> {
  if (!dbViewerAvailable()) return EMPTY_SQL_RESULT;
  return invoke<DbSqlResult>("run_app_db_sql", { appId, sql });
}
