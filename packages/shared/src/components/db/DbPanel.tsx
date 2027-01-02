/**
 * DbPanel — inspect a generated app's SQLite database.
 *
 * Desktop only (the wrappers no-op in the browser). Three local tabs:
 * ER diagram, table list, and row data with pagination. Writes are gated by
 * the backend owner check; a `read_only` error surfaces a notice.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Pencil,
  Play,
  Trash2,
} from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import {
  deleteAppDbRow,
  getAppDbRows,
  getAppDbSchema,
  runAppDbSql,
  updateAppDbCell,
} from "../../lib/db-viewer";
import type { DbRows, DbSchema, DbSqlResult, DbTable } from "../../lib/db-viewer";
import {
  dbSafetyAvailable,
  listDbBackups,
  restoreDbBackup,
} from "../../lib/db-safety";
import type { DbBackupInfo } from "../../lib/db-safety";
import { DbErDiagram } from "./DbErDiagram";

type Tab = "er" | "tables" | "data";

const PAGE_SIZE = 50;

function isReadOnly(error: unknown): boolean {
  return String(error).includes("read_only");
}

function parseCellInput(raw: string): unknown {
  if (raw.trim() === "") return "";
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function formatCell(value: unknown, nullLabel: string): string {
  if (value === null || value === undefined) return nullLabel;
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function cellKey(row: number, column: number): string {
  return `${row}:${column}`;
}

export function DbPanel() {
  const { t } = useTranslation();
  const currentAppId = useAppStore((s) => s.currentAppId);

  const [tab, setTab] = useState<Tab>("er");
  const [schema, setSchema] = useState<DbSchema | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [schemaError, setSchemaError] = useState<string | null>(null);
  const [selectedTable, setSelectedTable] = useState<string | null>(null);
  const [data, setData] = useState<DbRows | null>(null);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [offset, setOffset] = useState(0);
  const [editMode, setEditMode] = useState(false);
  const [editValues, setEditValues] = useState<Record<string, string>>({});
  const [readOnlyNotice, setReadOnlyNotice] = useState(false);
  const [sqlText, setSqlText] = useState("");
  const [sqlResult, setSqlResult] = useState<DbSqlResult | null>(null);
  const [sqlError, setSqlError] = useState<string | null>(null);
  const [sqlRunning, setSqlRunning] = useState(false);
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [backups, setBackups] = useState<DbBackupInfo[]>([]);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [backupsError, setBackupsError] = useState<string | null>(null);
  const [backupStatus, setBackupStatus] = useState<string | null>(null);
  const [confirmBackup, setConfirmBackup] = useState<string | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);

  const loadBackups = useCallback(async (appId: string) => {
    setBackupsLoading(true);
    setBackupsError(null);
    try {
      setBackups(await listDbBackups(appId));
    } catch (error) {
      console.warn("[db] Failed to load backups:", error);
      setBackupsError(t("db.backups.loadFailed"));
    } finally {
      setBackupsLoading(false);
    }
  }, [t]);

  const loadSchema = useCallback(async (appId: string) => {
    setSchemaLoading(true);
    setSchemaError(null);
    try {
      setSchema(await getAppDbSchema(appId));
    } catch (error) {
      setSchemaError(String(error));
    } finally {
      setSchemaLoading(false);
    }
  }, []);

  const loadRows = useCallback(
    async (appId: string, table: string, limit: number, nextOffset: number) => {
      setDataLoading(true);
      setDataError(null);
      try {
        setData(await getAppDbRows(appId, table, limit, nextOffset));
      } catch (error) {
        setDataError(String(error));
      } finally {
        setDataLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!currentAppId) return;
    void loadSchema(currentAppId);
  }, [currentAppId, loadSchema]);

  const backupsAppIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (backupsAppIdRef.current === currentAppId) return;
    backupsAppIdRef.current = currentAppId;
    setBackups([]);
    setBackupsError(null);
    setBackupStatus(null);
    setConfirmBackup(null);
    if (backupsOpen && currentAppId) void loadBackups(currentAppId);
  }, [currentAppId, backupsOpen, loadBackups]);

  const selected: DbTable | undefined = schema?.tables.find(
    (table) => table.name === selectedTable,
  );
  const pkColumn = selected?.primary_key[0] ?? null;
  const pkIndex = data && pkColumn ? data.columns.indexOf(pkColumn) : -1;

  const selectTable = useCallback(
    (name: string) => {
      setSelectedTable(name);
      setOffset(0);
      setEditMode(false);
      setEditValues({});
      setSqlResult(null);
      setSqlError(null);
      setTab("data");
      if (currentAppId) void loadRows(currentAppId, name, PAGE_SIZE, 0);
    },
    [currentAppId, loadRows],
  );

  const goToPage = useCallback(
    (nextOffset: number) => {
      if (!currentAppId || !selectedTable) return;
      setOffset(nextOffset);
      setEditValues({});
      void loadRows(currentAppId, selectedTable, PAGE_SIZE, nextOffset);
    },
    [currentAppId, selectedTable, loadRows],
  );

  const saveCell = useCallback(
    async (row: number, column: number, raw: string) => {
      if (!currentAppId || !selectedTable || !data || pkIndex < 0) return;
      const original = formatCell(data.rows[row]?.[column], t("db.nullValue"));
      if (original === raw) return;
      try {
        await updateAppDbCell(
          currentAppId,
          selectedTable,
          pkColumn!,
          data.rows[row][pkIndex],
          data.columns[column],
          parseCellInput(raw),
        );
        await loadRows(currentAppId, selectedTable, PAGE_SIZE, offset);
      } catch (error) {
        if (isReadOnly(error)) setReadOnlyNotice(true);
        else setDataError(String(error));
      }
    },
    [currentAppId, selectedTable, data, pkIndex, pkColumn, loadRows, offset, t],
  );

  const handleDelete = useCallback(
    async (row: number) => {
      if (!currentAppId || !selectedTable || !data || pkIndex < 0) return;
      if (!window.confirm(t("db.confirmDelete"))) return;
      try {
        await deleteAppDbRow(
          currentAppId,
          selectedTable,
          pkColumn!,
          data.rows[row][pkIndex],
        );
        await loadRows(currentAppId, selectedTable, PAGE_SIZE, offset);
      } catch (error) {
        if (isReadOnly(error)) setReadOnlyNotice(true);
        else setDataError(String(error));
      }
    },
    [currentAppId, selectedTable, data, pkIndex, pkColumn, loadRows, offset, t],
  );

  const handleRunSql = useCallback(async () => {
    if (!currentAppId || !sqlText.trim()) return;
    setSqlRunning(true);
    setSqlError(null);
    setSqlResult(null);
    try {
      const result = await runAppDbSql(currentAppId, sqlText);
      setSqlResult(result);
      if (selectedTable) {
        await loadRows(currentAppId, selectedTable, PAGE_SIZE, offset);
        if (schema) await loadSchema(currentAppId);
      } else if (schema) {
        await loadSchema(currentAppId);
      }
    } catch (error) {
      if (isReadOnly(error)) setReadOnlyNotice(true);
      else setSqlError(String(error));
    } finally {
      setSqlRunning(false);
    }
  }, [currentAppId, sqlText, selectedTable, offset, schema, loadRows, loadSchema]);

  const toggleBackups = useCallback(() => {
    const next = !backupsOpen;
    setBackupsOpen(next);
    if (next && currentAppId) void loadBackups(currentAppId);
  }, [backupsOpen, currentAppId, loadBackups]);

  const handleRestoreBackup = useCallback(
    async (fileName: string) => {
      if (!currentAppId) return;
      setRestoringBackup(true);
      setBackupStatus(null);
      try {
        await restoreDbBackup(currentAppId, fileName);
        setBackupStatus(t("db.backups.restored"));
        useAppStore.getState().triggerReload();
        await loadBackups(currentAppId);
        if (selectedTable) {
          await loadRows(currentAppId, selectedTable, PAGE_SIZE, offset);
        }
        await loadSchema(currentAppId);
      } catch (error) {
        console.warn("[db] Failed to restore DB backup:", error);
        setBackupStatus(t("db.backups.failed"));
      } finally {
        setConfirmBackup(null);
        setRestoringBackup(false);
      }
    },
    [currentAppId, loadBackups, loadRows, loadSchema, offset, selectedTable, t],
  );

  if (!currentAppId) {
    return (
      <div className="flex h-full items-center justify-center bg-muted/10 p-4">
        <p className="text-sm text-muted-foreground">{t("db.noApp")}</p>
      </div>
    );
  }

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "er", label: t("db.tabEr") },
    { id: "tables", label: t("db.tabTables") },
    { id: "data", label: t("db.tabData") },
  ];

  const totalPages = data && data.total > 0 ? Math.ceil(data.total / PAGE_SIZE) : 1;
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;

  return (
    <div className="flex h-full flex-col bg-muted/10">
      <div className="flex items-center justify-between border-b bg-muted/20 px-3 py-1.5">
        <div className="flex items-center gap-1">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`rounded px-2 py-1 text-xs transition-colors ${
                tab === item.id
                  ? "bg-background font-medium text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        {schemaLoading && (
          <span className="flex items-center gap-1 text-[10px] text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" />
            {t("db.loading")}
          </span>
        )}
      </div>

      {readOnlyNotice && (
        <div
          role="status"
          data-testid="db-readonly-notice"
          className="flex items-center gap-2 border-b border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          {t("db.readOnlyNotice")}
        </div>
      )}

      {schemaError && !schema?.exists && (
        <div className="flex items-center gap-2 p-3 text-xs text-destructive">
          <AlertTriangle className="h-3.5 w-3.5" />
          {t("db.errorLoad")}: {schemaError}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto p-3">
        {!schema?.exists ? (
          <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
            {schemaLoading ? t("db.loading") : t("db.noDatabase")}
          </div>
        ) : tab === "er" ? (
          <DbErDiagram tables={schema.tables} onSelectTable={selectTable} />
        ) : tab === "tables" ? (
          <div className="space-y-1">
            {schema.tables.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("db.noTables")}</p>
            ) : (
              schema.tables.map((table) => (
                <button
                  key={table.name}
                  type="button"
                  onClick={() => selectTable(table.name)}
                  data-testid="db-table-item"
                  className="flex w-full items-center justify-between rounded border px-3 py-2 text-left text-xs hover:bg-muted"
                >
                  <span className="font-medium">{table.name}</span>
                  <span className="text-muted-foreground">
                    {t("db.rows", { count: table.row_count })}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : !selectedTable ? (
          <p className="text-sm text-muted-foreground">{t("db.selectTable")}</p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium">{selectedTable}</span>
              <button
                type="button"
                onClick={() => {
                  setEditMode(!editMode);
                  setEditValues({});
                }}
                data-testid="db-edit-toggle"
                aria-pressed={editMode}
                className={`flex items-center gap-1 rounded border px-2 py-1 text-[11px] ${
                  editMode
                    ? "border-primary bg-primary/10 text-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <Pencil className="h-3 w-3" />
                {t("db.editMode")}
              </button>
              {pkColumn === null && (
                <span className="text-[11px] text-amber-600">{t("db.noPrimaryKey")}</span>
              )}
            </div>

            {dataError && (
              <div className="flex items-center gap-2 text-xs text-destructive">
                <AlertTriangle className="h-3.5 w-3.5" />
                {t("db.errorRows")}: {dataError}
              </div>
            )}

            {dataLoading ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("db.loading")}
              </div>
            ) : data ? (
              <div className="overflow-auto rounded border">
                <table className="w-full border-collapse text-left text-[11px]">
                  <thead className="bg-muted/40">
                    <tr>
                      {data.columns.map((column) => (
                        <th key={column} className="border-b px-2 py-1 font-medium">
                          {column}
                          {pkColumn === column && (
                            <span className="ml-1 text-blue-600">{t("db.pk")}</span>
                          )}
                        </th>
                      ))}
                      {editMode && pkColumn !== null && (
                        <th className="border-b px-2 py-1" aria-label={t("db.actions")} />
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((row, rowIndex) => (
                      <tr key={rowIndex} className="even:bg-muted/20">
                        {data.columns.map((column, columnIndex) => (
                          <td key={column} className="border-b px-2 py-1 align-top">
                            {editMode && pkColumn !== null && pkIndex !== columnIndex ? (
                              <input
                                data-testid={`db-cell-${rowIndex}-${columnIndex}`}
                                aria-label={`${column} ${rowIndex + 1}`}
                                className="w-full min-w-[80px] rounded border bg-background px-1 py-0.5"
                                value={
                                  editValues[cellKey(rowIndex, columnIndex)] ??
                                  formatCell(row[columnIndex], t("db.nullValue"))
                                }
                                onChange={(event) =>
                                  setEditValues((current) => ({
                                    ...current,
                                    [cellKey(rowIndex, columnIndex)]: event.target.value,
                                  }))
                                }
                                onBlur={(event) =>
                                  void saveCell(rowIndex, columnIndex, event.currentTarget.value)
                                }
                              />
                            ) : (
                              formatCell(row[columnIndex], t("db.nullValue"))
                            )}
                          </td>
                        ))}
                        {editMode && pkColumn !== null && (
                          <td className="border-b px-2 py-1">
                            <button
                              type="button"
                              data-testid={`db-delete-${rowIndex}`}
                              aria-label={`${t("db.delete")} ${rowIndex + 1}`}
                              onClick={() => void handleDelete(rowIndex)}
                              className="text-destructive hover:underline"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}

            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="db-prev-page"
                onClick={() => goToPage(Math.max(0, offset - PAGE_SIZE))}
                disabled={offset === 0}
                className="flex items-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
              >
                <ChevronLeft className="h-3 w-3" />
                {t("db.previous")}
              </button>
              <span className="text-[11px] text-muted-foreground">
                {t("db.page", { page: currentPage, pages: totalPages })}
              </span>
              <button
                type="button"
                data-testid="db-next-page"
                onClick={() => goToPage(offset + PAGE_SIZE)}
                disabled={data ? offset + PAGE_SIZE >= data.total : true}
                className="flex items-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
              >
                {t("db.next")}
                <ChevronRight className="h-3 w-3" />
              </button>
            </div>

            <div className="space-y-2 rounded border bg-background p-2">
              <label className="block text-[11px] font-medium" htmlFor="db-sql-input">
                {t("db.sqlTitle")}
              </label>
              <textarea
                id="db-sql-input"
                data-testid="db-sql-input"
                value={sqlText}
                onChange={(event) => setSqlText(event.target.value)}
                placeholder={t("db.sqlPlaceholder")}
                rows={2}
                className="w-full rounded border bg-background px-2 py-1 font-mono text-[11px]"
              />
              <button
                type="button"
                data-testid="db-run-sql"
                onClick={() => void handleRunSql()}
                disabled={sqlRunning || !sqlText.trim()}
                className="flex items-center gap-1 rounded border px-2 py-1 text-[11px] disabled:opacity-40"
              >
                {sqlRunning ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                {t("db.runSql")}
              </button>
              {sqlError && (
                <p className="text-[11px] text-destructive">
                  {t("db.sqlError")}: {sqlError}
                </p>
              )}
              {sqlResult && (
                <div data-testid="db-sql-result" className="space-y-1">
                  {sqlResult.columns.length > 0 ? (
                    <div className="overflow-auto rounded border">
                      <table className="w-full border-collapse text-left text-[11px]">
                        <thead className="bg-muted/40">
                          <tr>
                            {sqlResult.columns.map((column) => (
                              <th key={column} className="border-b px-2 py-1 font-medium">
                                {column}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {sqlResult.rows.map((row, index) => (
                            <tr key={index}>
                              {row.map((cell, cellIndex) => (
                                <td key={cellIndex} className="border-b px-2 py-1">
                                  {formatCell(cell, t("db.nullValue"))}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      {t("db.rowsAffected", { count: sqlResult.rows_affected })}
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {dbSafetyAvailable() && (
        <div className="border-t bg-muted/10">
          <button
            type="button"
            data-testid="db-backups-toggle"
            aria-expanded={backupsOpen}
            onClick={toggleBackups}
            className="flex w-full items-center gap-1 px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {backupsOpen ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            {t("db.backups.title")}
          </button>
          {backupsOpen && (
            <div className="max-h-48 overflow-auto border-t px-3 py-2">
              {backupsLoading ? (
                <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  {t("db.loading")}
                </p>
              ) : (
                <>
                  {backupStatus && (
                    <p role="status" data-testid="db-backups-status" className="mb-2 text-[11px] text-primary">
                      {backupStatus}
                    </p>
                  )}
                  {backupsError && (
                    <p className="mb-2 flex items-center gap-1 text-[11px] text-destructive">
                      <AlertTriangle className="h-3 w-3" />
                      {backupsError}
                    </p>
                  )}
                  {backups.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">{t("db.backups.empty")}</p>
                  ) : (
                    <ul className="space-y-1.5">
                      {backups.map((backup) => (
                        <li
                          key={backup.fileName}
                          data-testid="db-backup-item"
                          className="rounded border bg-background px-2 py-1.5 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate font-medium">
                                {new Date(backup.modifiedAt).toLocaleString()}
                              </p>
                              <p className="truncate text-muted-foreground">
                                {backup.fileName} · {(backup.sizeBytes / 1024).toFixed(1)} KB
                              </p>
                            </div>
                            {confirmBackup !== backup.fileName && (
                              <button
                                type="button"
                                onClick={() => setConfirmBackup(backup.fileName)}
                                disabled={restoringBackup}
                                className="shrink-0 rounded border px-2 py-0.5 hover:bg-muted disabled:opacity-40"
                              >
                                {t("db.backups.restore")}
                              </button>
                            )}
                          </div>
                          {confirmBackup === backup.fileName && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-2 border-t pt-1.5">
                              <span className="text-destructive">{t("db.backups.confirm")}</span>
                              <button
                                type="button"
                                onClick={() => void handleRestoreBackup(backup.fileName)}
                                disabled={restoringBackup}
                                className="rounded bg-primary px-2 py-0.5 text-primary-foreground disabled:opacity-40"
                              >
                                {t("db.backups.restore")}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmBackup(null)}
                                disabled={restoringBackup}
                                className="rounded border px-2 py-0.5 disabled:opacity-40"
                              >
                                {t("common.cancel")}
                              </button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
