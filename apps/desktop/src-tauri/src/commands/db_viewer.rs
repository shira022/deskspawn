//! DB inspector commands — read the SQLite database of a generated app.
//!
//! Generated apps store their data at `~/deskspawn/apps/<appId>/data/app.db`
//! (see ADR-007 / ADR-010). This module is desktop-only; the browser version
//! has no on-disk database to inspect.
//!
//! Security rules:
//! - `app_id` is validated (format + registry membership) via
//!   `commands::apps::validate_app_id` before any path is resolved, so a
//!   traversal or absolute id cannot redirect reads/writes to another app.
//! - Paths are resolved ONLY through `engine::workspace::app_dir`.
//! - Read connections are opened `read_only(true)` + `create_if_missing(false)`.
//! - All user-supplied values are bound as query parameters, never interpolated.
//! - Table/column identifiers are validated against `sqlite_master` (or the
//!   table's `PRAGMA table_info`) before being quoted as identifiers.
//! - Write commands are gated by `is_owner`.

use crate::commands::apps::validate_app_id;
use crate::engine::workspace;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqliteRow, SqliteValueRef};
use sqlx::{
    decode::Decode, query, query_scalar, Column, Connection, Row, Sqlite, SqliteConnection, TypeInfo,
    ValueRef,
};
use std::path::{Path, PathBuf};
use std::time::Duration;

const MAX_LIMIT: u32 = 200;
const DEFAULT_LIMIT: u32 = 50;
const SQL_TIMEOUT: Duration = Duration::from_secs(5);

// ── Wire types (snake_case — serialized to the frontend as-is) ────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSchema {
    pub exists: bool,
    pub tables: Vec<DbTable>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbTable {
    pub name: String,
    pub columns: Vec<DbColumn>,
    pub primary_key: Vec<String>,
    pub foreign_keys: Vec<DbForeignKey>,
    pub row_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbColumn {
    pub name: String,
    pub column_type: String,
    pub not_null: bool,
    pub pk: bool,
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbForeignKey {
    pub from_column: String,
    pub to_table: String,
    pub to_column: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbRows {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DbSqlResult {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub rows_affected: i64,
}

// ── Internals ─────────────────────────────────────────────────────────────────

/// Single owner gate. Sharing does not exist yet, so every local app is owned.
/// When sharing lands this helper is the one place that must consult the
/// sharing state; write commands already funnel through it.
fn is_owner(_app_id: &str) -> bool {
    true
}

/// The ONLY place where the generated app DB path is resolved.
///
/// Every db_viewer command funnels through here, so validating the app id
/// before resolution rejects traversal / absolute / unregistered ids for all
/// of them without duplicating the rule from `apps::validate_app_id`.
fn db_path(app_id: &str) -> Result<PathBuf, String> {
    validate_app_id(app_id)?;
    Ok(workspace::app_dir(app_id)?.join("data").join("app.db"))
}

fn read_options(path: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .read_only(true)
        .create_if_missing(false)
}

fn write_options(path: &Path) -> SqliteConnectOptions {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(false)
        .busy_timeout(SQL_TIMEOUT)
}

async fn open_read_path(path: &Path) -> Result<SqliteConnection, String> {
    SqliteConnection::connect_with(&read_options(path))
        .await
        .map_err(|e| e.to_string())
}

async fn open_write_path(path: &Path) -> Result<SqliteConnection, String> {
    SqliteConnection::connect_with(&write_options(path))
        .await
        .map_err(|e| e.to_string())
}

/// Quote a validated identifier. Doubled quotes escape embedded quotes.
fn quote_ident(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// Tables that actually exist in this database, excluding SQLite internals.
async fn list_table_names(conn: &mut SqliteConnection) -> Result<Vec<String>, String> {
    let rows = query(
        "SELECT name FROM sqlite_master \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;
    rows.iter()
        .map(|row| row.try_get::<String, _>(0).map_err(|e| e.to_string()))
        .collect()
}

/// Exact-match validation of a user-supplied table name. Rejects injection
/// strings and internal `sqlite_%` tables before any identifier is quoted.
fn validate_table(table: &str, known: &[String]) -> Result<(), String> {
    if table.starts_with("sqlite_") || !known.iter().any(|name| name == table) {
        return Err(format!("Invalid table: {}", table));
    }
    Ok(())
}

#[derive(Debug, Clone)]
struct ColumnInfo {
    name: String,
    column_type: String,
    not_null: bool,
    pk_rank: i64,
    default_value: Option<String>,
}

async fn column_info(conn: &mut SqliteConnection, table: &str) -> Result<Vec<ColumnInfo>, String> {
    let sql = format!("PRAGMA table_info({})", quote_ident(table));
    let rows = query(&sql)
        .fetch_all(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;
    rows.iter()
        .map(|row| {
            Ok(ColumnInfo {
                name: row.try_get(1).map_err(|e| e.to_string())?,
                column_type: row.try_get(2).map_err(|e| e.to_string())?,
                not_null: row.try_get::<i64, _>(3).map_err(|e| e.to_string())? != 0,
                pk_rank: row.try_get(5).map_err(|e| e.to_string())?,
                default_value: row.try_get(4).map_err(|e| e.to_string())?,
            })
        })
        .collect()
}

async fn foreign_keys(
    conn: &mut SqliteConnection,
    table: &str,
) -> Result<Vec<DbForeignKey>, String> {
    let sql = format!("PRAGMA foreign_key_list({})", quote_ident(table));
    let rows = query(&sql)
        .fetch_all(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;
    rows.iter()
        .map(|row| {
            Ok(DbForeignKey {
                from_column: row.try_get(3).map_err(|e| e.to_string())?,
                to_table: row.try_get(2).map_err(|e| e.to_string())?,
                to_column: row
                    .try_get::<Option<String>, _>(4)
                    .map_err(|e| e.to_string())?
                    .unwrap_or_default(),
            })
        })
        .collect()
}

/// WITHOUT ROWID tables have no implicit `rowid`; order by their first column.
async fn is_without_rowid(conn: &mut SqliteConnection, table: &str) -> Result<bool, String> {
    let create_sql: Option<String> = query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .bind(table)
    .fetch_optional(&mut *conn)
    .await
    .map_err(|e| e.to_string())?;
    Ok(create_sql
        .map(|sql| sql.to_uppercase().contains("WITHOUT ROWID"))
        .unwrap_or(false))
}

/// Decode a SQLite cell into a JSON value based on its runtime type.
fn cell_to_json(row: &SqliteRow, index: usize) -> Result<Value, String> {
    let raw: SqliteValueRef<'_> = row.try_get_raw(index).map_err(|e| e.to_string())?;
    if raw.is_null() {
        return Ok(Value::Null);
    }
    match raw.type_info().name() {
        "INTEGER" => {
            let n = <i64 as Decode<Sqlite>>::decode(raw).map_err(|e| e.to_string())?;
            Ok(Value::Number(n.into()))
        }
        "REAL" => {
            let n = <f64 as Decode<Sqlite>>::decode(raw).map_err(|e| e.to_string())?;
            Ok(serde_json::json!(n))
        }
        "BLOB" => {
            let bytes = <Vec<u8> as Decode<Sqlite>>::decode(raw).map_err(|e| e.to_string())?;
            Ok(serde_json::json!(bytes))
        }
        _ => {
            let s = <String as Decode<Sqlite>>::decode(raw).map_err(|e| e.to_string())?;
            Ok(Value::String(s))
        }
    }
}

fn rows_to_json(rows: &[SqliteRow], cap: usize) -> Result<Vec<Vec<Value>>, String> {
    rows.iter()
        .take(cap)
        .map(|row| {
            (0..row.columns().len())
                .map(|i| cell_to_json(row, i))
                .collect::<Result<Vec<_>, _>>()
        })
        .collect()
}

/// Bind a JSON value as a SQL parameter. Never used to build SQL text.
fn bind_json<'q>(
    mut statement: query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
    value: &'q Value,
) -> query::Query<'q, Sqlite, sqlx::sqlite::SqliteArguments<'q>> {
    match value {
        Value::Null => statement = statement.bind(Option::<i64>::None),
        Value::Bool(b) => statement = statement.bind(*b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                statement = statement.bind(i);
            } else if let Some(u) = n.as_u64() {
                statement = statement.bind(u as i64);
            } else if let Some(f) = n.as_f64() {
                statement = statement.bind(f);
            } else {
                statement = statement.bind(Option::<i64>::None);
            }
        }
        Value::String(s) => statement = statement.bind(s.as_str()),
        Value::Array(_) | Value::Object(_) => statement = statement.bind(value.to_string()),
    }
    statement
}

fn clamp_limit(limit: u32) -> u32 {
    if limit == 0 {
        DEFAULT_LIMIT
    } else {
        limit.clamp(1, MAX_LIMIT)
    }
}

/// Exactly one statement: a single trailing `;` is allowed, anything else is not.
fn ensure_single_statement(sql: &str) -> Result<(), String> {
    let trimmed = sql.trim();
    if let Some(pos) = trimmed.find(';') {
        if pos != trimmed.len() - 1 {
            return Err("Only one SQL statement is allowed".to_string());
        }
    }
    Ok(())
}

fn reject_dangerous_keywords(sql: &str) -> Result<(), String> {
    const BLOCKED: [&str; 4] = ["ATTACH", "DETACH", "PRAGMA", "VACUUM"];
    for word in sql.split(|c: char| !c.is_ascii_alphanumeric() && c != '_') {
        let upper = word.to_ascii_uppercase();
        if BLOCKED.contains(&upper.as_str()) {
            return Err(format!("SQL keyword not allowed: {}", upper));
        }
    }
    Ok(())
}

fn is_read_statement(sql: &str) -> bool {
    let first = sql
        .trim_start()
        .split(|c: char| !c.is_ascii_alphabetic())
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(first.as_str(), "SELECT" | "WITH" | "VALUES" | "EXPLAIN")
}

// ── Schema / rows helpers (tested directly) ───────────────────────────────────

async fn build_schema(conn: &mut SqliteConnection) -> Result<DbSchema, String> {
    let names = list_table_names(conn).await?;
    let mut tables = Vec::with_capacity(names.len());
    for name in names {
        let columns = column_info(conn, &name).await?;
        let mut pk: Vec<(i64, String)> = columns
            .iter()
            .filter(|c| c.pk_rank > 0)
            .map(|c| (c.pk_rank, c.name.clone()))
            .collect();
        pk.sort_by_key(|(rank, _)| *rank);
        let primary_key = pk.into_iter().map(|(_, name)| name).collect();
        let foreign_keys = foreign_keys(conn, &name).await?;
        let count_sql = format!("SELECT COUNT(*) FROM {}", quote_ident(&name));
        let row_count: i64 = query_scalar(&count_sql)
            .fetch_one(&mut *conn)
            .await
            .map_err(|e| e.to_string())?;
        tables.push(DbTable {
            name,
            columns: columns
                .into_iter()
                .map(|c| DbColumn {
                    name: c.name,
                    column_type: c.column_type,
                    not_null: c.not_null,
                    pk: c.pk_rank > 0,
                    default_value: c.default_value,
                })
                .collect(),
            primary_key,
            foreign_keys,
            row_count,
        });
    }
    Ok(DbSchema {
        exists: true,
        tables,
    })
}

async fn build_rows(
    conn: &mut SqliteConnection,
    table: &str,
    limit: u32,
    offset: u32,
) -> Result<DbRows, String> {
    let known = list_table_names(conn).await?;
    validate_table(table, &known)?;
    let columns = column_info(conn, table).await?;
    let column_names: Vec<String> = columns.iter().map(|c| c.name.clone()).collect();
    let count_sql = format!("SELECT COUNT(*) FROM {}", quote_ident(table));
    let total: i64 = query_scalar(&count_sql)
        .fetch_one(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;

    if column_names.is_empty() {
        return Ok(DbRows {
            columns: column_names,
            rows: Vec::new(),
            total,
        });
    }

    let order_by = if is_without_rowid(conn, table).await? {
        quote_ident(&column_names[0])
    } else {
        "rowid".to_string()
    };
    let sql = format!(
        "SELECT * FROM {} ORDER BY {} LIMIT ? OFFSET ?",
        quote_ident(table),
        order_by
    );
    let limit = clamp_limit(limit) as i64;
    let offset = offset as i64;
    let fetched = query(&sql)
        .bind(limit)
        .bind(offset)
        .fetch_all(&mut *conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(DbRows {
        columns: column_names,
        rows: rows_to_json(&fetched, MAX_LIMIT as usize)?,
        total,
    })
}

// ── Tauri commands ────────────────────────────────────────────────────────────

async fn schema_at_path(path: &Path) -> Result<DbSchema, String> {
    if !path.is_file() {
        return Ok(DbSchema {
            exists: false,
            tables: Vec::new(),
        });
    }
    let mut conn = open_read_path(path).await?;
    build_schema(&mut conn).await
}

async fn rows_at_path(
    path: &Path,
    table: &str,
    limit: u32,
    offset: u32,
) -> Result<DbRows, String> {
    if !path.is_file() {
        return Ok(DbRows {
            columns: Vec::new(),
            rows: Vec::new(),
            total: 0,
        });
    }
    let mut conn = open_read_path(path).await?;
    build_rows(&mut conn, table, limit, offset).await
}

#[tauri::command]
pub async fn get_app_db_schema(app_id: String) -> Result<DbSchema, String> {
    schema_at_path(&db_path(&app_id)?).await
}

#[tauri::command]
pub async fn get_app_db_rows(
    app_id: String,
    table: String,
    limit: u32,
    offset: u32,
) -> Result<DbRows, String> {
    rows_at_path(&db_path(&app_id)?, &table, limit, offset).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn update_app_db_cell(
    app_id: String,
    table: String,
    pk_column: String,
    pk_value: Value,
    column: String,
    value: Value,
) -> Result<(), String> {
    if !is_owner(&app_id) {
        return Err("read_only".to_string());
    }
    let path = db_path(&app_id)?;
    if !path.is_file() {
        return Err("Database not found".to_string());
    }
    {
        let mut conn = open_read_path(&path).await?;
        let known = list_table_names(&mut conn).await?;
        validate_table(&table, &known)?;
        let columns = column_info(&mut conn, &table).await?;
        if !columns.iter().any(|c| c.name == pk_column) {
            return Err(format!("Unknown column: {}", pk_column));
        }
        if !columns.iter().any(|c| c.name == column) {
            return Err(format!("Unknown column: {}", column));
        }
    }
    let sql = format!(
        "UPDATE {} SET {} = ? WHERE {} = ?",
        quote_ident(&table),
        quote_ident(&column),
        quote_ident(&pk_column)
    );
    let mut conn = open_write_path(&path).await?;
    let statement = bind_json(query(&sql), &value);
    bind_json(statement, &pk_value)
        .execute(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_app_db_row(
    app_id: String,
    table: String,
    pk_column: String,
    pk_value: Value,
) -> Result<(), String> {
    if !is_owner(&app_id) {
        return Err("read_only".to_string());
    }
    let path = db_path(&app_id)?;
    if !path.is_file() {
        return Err("Database not found".to_string());
    }
    {
        let mut conn = open_read_path(&path).await?;
        let known = list_table_names(&mut conn).await?;
        validate_table(&table, &known)?;
        let columns = column_info(&mut conn, &table).await?;
        if !columns.iter().any(|c| c.name == pk_column) {
            return Err(format!("Unknown column: {}", pk_column));
        }
    }
    let sql = format!(
        "DELETE FROM {} WHERE {} = ?",
        quote_ident(&table),
        quote_ident(&pk_column)
    );
    let mut conn = open_write_path(&path).await?;
    bind_json(query(&sql), &pk_value)
        .execute(&mut conn)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn run_app_db_sql(app_id: String, sql: String) -> Result<DbSqlResult, String> {
    if !is_owner(&app_id) {
        return Err("read_only".to_string());
    }
    ensure_single_statement(&sql)?;
    reject_dangerous_keywords(&sql)?;

    let path = db_path(&app_id)?;
    if !path.is_file() {
        return Err("Database not found".to_string());
    }
    let statement_sql = sql.trim().trim_end_matches(';').trim().to_string();
    if statement_sql.is_empty() {
        return Err("Empty SQL statement".to_string());
    }
    let read = is_read_statement(&statement_sql);

    tokio::time::timeout(SQL_TIMEOUT, async {
        let mut conn = open_write_path(&path).await?;
        if read {
            let fetched = query(&statement_sql)
                .fetch_all(&mut conn)
                .await
                .map_err(|e| e.to_string())?;
            let columns = fetched
                .first()
                .map(|row| {
                    row.columns()
                        .iter()
                        .map(|c| c.name().to_string())
                        .collect()
                })
                .unwrap_or_default();
            Ok(DbSqlResult {
                columns,
                rows: rows_to_json(&fetched, MAX_LIMIT as usize)?,
                rows_affected: 0,
            })
        } else {
            let result = query(&statement_sql)
                .execute(&mut conn)
                .await
                .map_err(|e| e.to_string())?;
            Ok(DbSqlResult {
                columns: Vec::new(),
                rows: Vec::new(),
                rows_affected: result.rows_affected() as i64,
            })
        }
    })
    .await
    .map_err(|_| "SQL statement timed out".to_string())?
}

// ── Tests ─────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::str::FromStr;

    /// In-memory databases are private to one connection, so tests keep a
    /// single connection alive for setup + assertions.
    async fn seeded_memory_db() -> SqliteConnection {
        let mut conn = SqliteConnection::connect_with(&SqliteConnectOptions::from_str(
            "sqlite::memory:",
        )
        .unwrap())
        .await
        .unwrap();
        query("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT)")
            .execute(&mut conn)
            .await
            .unwrap();
        query(
            "CREATE TABLE posts (\
             id INTEGER PRIMARY KEY,\
             user_id INTEGER,\
             title TEXT NOT NULL,\
             FOREIGN KEY (user_id) REFERENCES users(id))",
        )
        .execute(&mut conn)
        .await
        .unwrap();
        query("INSERT INTO users (id, name, email) VALUES (1, 'Ada', 'a@example.com')")
            .execute(&mut conn)
            .await
            .unwrap();
        query("INSERT INTO users (id, name, email) VALUES (2, 'Grace', NULL)")
            .execute(&mut conn)
            .await
            .unwrap();
        query("INSERT INTO posts (id, user_id, title) VALUES (10, 1, 'First')")
            .execute(&mut conn)
            .await
            .unwrap();
        conn
    }

    /// Test databases live under the crate's target dir — never /tmp.
    fn test_root() -> PathBuf {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("target")
            .join(format!("db-viewer-test-{}", std::process::id()))
    }

    #[tokio::test]
    async fn schema_extraction_reads_columns_pk_fk_and_row_count() {
        let mut conn = seeded_memory_db().await;
        let schema = build_schema(&mut conn).await.unwrap();
        assert!(schema.exists);
        assert_eq!(schema.tables.len(), 2);

        let users = schema.tables.iter().find(|t| t.name == "users").unwrap();
        assert_eq!(users.row_count, 2);
        assert_eq!(users.primary_key, vec!["id".to_string()]);
        assert_eq!(users.columns.len(), 3);
        assert_eq!(users.columns[0].name, "id");
        assert_eq!(users.columns[0].column_type, "INTEGER");
        assert!(users.columns[0].pk);
        assert!(users.columns[1].not_null);
        assert!(!users.columns[2].not_null);
        assert!(users.columns[2].default_value.is_none());

        let posts = schema.tables.iter().find(|t| t.name == "posts").unwrap();
        assert_eq!(posts.row_count, 1);
        assert_eq!(posts.foreign_keys.len(), 1);
        let fk = &posts.foreign_keys[0];
        assert_eq!(fk.from_column, "user_id");
        assert_eq!(fk.to_table, "users");
        assert_eq!(fk.to_column, "id");
    }

    #[tokio::test]
    async fn rows_pagination_is_deterministic_and_returns_total() {
        let mut conn = seeded_memory_db().await;
        for id in 3..=6 {
            let sql = format!("INSERT INTO users (id, name) VALUES ({}, 'U{}')", id, id);
            query(&sql).execute(&mut conn).await.unwrap();
        }

        let first = build_rows(&mut conn, "users", 2, 0).await.unwrap();
        assert_eq!(first.total, 6);
        assert_eq!(first.columns, vec!["id", "name", "email"]);
        assert_eq!(first.rows.len(), 2);
        assert_eq!(first.rows[0][0], serde_json::json!(1));
        assert_eq!(first.rows[0][1], serde_json::json!("Ada"));

        let second = build_rows(&mut conn, "users", 2, 2).await.unwrap();
        assert_eq!(second.rows.len(), 2);
        assert_ne!(first.rows, second.rows);

        // 0 means "default 50"; anything above 200 is clamped.
        assert_eq!(clamp_limit(0), DEFAULT_LIMIT);
        assert_eq!(clamp_limit(500), MAX_LIMIT);
        assert_eq!(clamp_limit(7), 7);
    }

    #[tokio::test]
    async fn table_name_validation_rejects_injection() {
        let mut conn = seeded_memory_db().await;
        let known = list_table_names(&mut conn).await.unwrap();
        assert!(validate_table("users", &known).is_ok());
        assert!(validate_table("posts", &known).is_ok());
        assert!(validate_table("sqlite_sequence", &known).is_err());
        assert!(validate_table("users; DROP TABLE users; --", &known).is_err());
        assert!(validate_table("users\" OR 1=1 --", &known).is_err());
        assert!(validate_table("nonexistent", &known).is_err());
    }

    #[tokio::test]
    async fn unknown_table_is_rejected_before_query() {
        let mut conn = seeded_memory_db().await;
        assert!(build_rows(&mut conn, "users; DROP TABLE users", 50, 0)
            .await
            .is_err());
    }

    #[test]
    fn db_path_rejects_traversal_and_invalid_app_ids() {
        // Format check rejects these before any registry read or path join.
        assert!(db_path("../../evil").is_err());
        assert!(db_path("../evil").is_err());
        assert!(db_path("/etc/passwd").is_err());
        assert!(db_path("app-not-hex").is_err());
    }

    #[tokio::test]
    async fn every_db_viewer_command_rejects_traversal_app_id() {
        let bad = "../../evil".to_string();
        assert!(get_app_db_schema(bad.clone()).await.is_err());
        assert!(get_app_db_rows(bad.clone(), "users".to_string(), 50, 0)
            .await
            .is_err());
        assert!(update_app_db_cell(
            bad.clone(),
            "users".to_string(),
            "id".to_string(),
            Value::Null,
            "name".to_string(),
            Value::Null,
        )
        .await
        .is_err());
        assert!(delete_app_db_row(
            bad.clone(),
            "users".to_string(),
            "id".to_string(),
            Value::Null,
        )
        .await
        .is_err());
        assert!(run_app_db_sql(bad, "SELECT 1".to_string()).await.is_err());
    }

    #[test]
    fn sql_guard_rejects_multi_statement_and_blocked_keywords() {
        assert!(ensure_single_statement("SELECT 1").is_ok());
        assert!(ensure_single_statement("SELECT 1;").is_ok());
        assert!(ensure_single_statement("SELECT 1; SELECT 2").is_err());
        assert!(ensure_single_statement("SELECT 1;;").is_err());

        assert!(reject_dangerous_keywords("SELECT * FROM users").is_ok());
        assert!(reject_dangerous_keywords("UPDATE users SET name = 'Ada'").is_ok());
        assert!(reject_dangerous_keywords("PRAGMA table_info(users)").is_err());
        assert!(reject_dangerous_keywords("ATTACH DATABASE 'x.db' AS x").is_err());
        assert!(reject_dangerous_keywords("DETACH DATABASE x").is_err());
        assert!(reject_dangerous_keywords("VACUUM").is_err());
        assert!(is_read_statement("SELECT 1"));
        assert!(!is_read_statement("UPDATE users SET name = 'x'"));
    }

    #[tokio::test]
    async fn read_only_connection_cannot_write() {
        let root = test_root();
        let file = root.join("app-00000000000000000000000000000000/data/app.db");
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        {
            let mut conn = SqliteConnection::connect_with(
                &SqliteConnectOptions::new()
                    .filename(&file)
                    .create_if_missing(true),
            )
            .await
            .unwrap();
            query("CREATE TABLE t (id INTEGER PRIMARY KEY)")
                .execute(&mut conn)
                .await
                .unwrap();
        }

        let mut readonly = open_read_path(&file).await.unwrap();
        assert!(query("INSERT INTO t (id) VALUES (1)")
            .execute(&mut readonly)
            .await
            .is_err());
        // Reads still work on the same connection.
        let count: i64 = query_scalar("SELECT COUNT(*) FROM t")
            .fetch_one(&mut readonly)
            .await
            .unwrap();
        assert_eq!(count, 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn missing_database_reports_exists_false() {
        let root = test_root();
        let _ = fs::remove_dir_all(&root);
        let missing = root.join("app-11111111111111111111111111111111/data/app.db");

        let schema = schema_at_path(&missing).await.unwrap();
        assert!(!schema.exists);
        assert!(schema.tables.is_empty());

        let rows = rows_at_path(&missing, "users", 50, 0).await.unwrap();
        assert!(rows.rows.is_empty());
        assert_eq!(rows.total, 0);
    }

    #[tokio::test]
    async fn write_commands_validate_columns_and_bind_values() {
        let mut conn = seeded_memory_db().await;
        let known = list_table_names(&mut conn).await.unwrap();
        validate_table("users", &known).unwrap();
        let columns = column_info(&mut conn, "users").await.unwrap();
        assert!(columns.iter().any(|c| c.name == "name"));
        assert!(columns.iter().any(|c| c.name == "id"));
        assert!(!columns.iter().any(|c| c.name == "nope"));
        assert!(is_owner("app-local"));

        // Values are bound, so quotes in user data cannot alter the statement.
        let sql = format!(
            "UPDATE {} SET {} = ? WHERE {} = ?",
            quote_ident("users"),
            quote_ident("name"),
            quote_ident("id")
        );
        bind_json(query(&sql), &Value::String("O'Reilly".to_string()))
            .bind(1_i64)
            .execute(&mut conn)
            .await
            .unwrap();
        let name: String = query_scalar("SELECT name FROM users WHERE id = 1")
            .fetch_one(&mut conn)
            .await
            .unwrap();
        assert_eq!(name, "O'Reilly");
    }
}
