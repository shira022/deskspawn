import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import { approvePendingMigrations, rejectPendingMigrations } from "../../lib/db-safety";
import type { MigrationChange } from "../../lib/db-safety";

function changeSummaryKey(change: MigrationChange): string {
  if (change.summaryKey === "db.migrationApproval.change.inspectFailed") {
    return change.summaryKey;
  }
  if (change.kind === "delete_rows") {
    return change.hasWhere
      ? "db.migrationApproval.change.deleteRowsWhere"
      : "db.migrationApproval.change.deleteRowsAll";
  }
  if (change.kind === "update_rows") {
    return change.hasWhere
      ? "db.migrationApproval.change.updateRowsWhere"
      : "db.migrationApproval.change.updateRowsAll";
  }
  return change.summaryKey;
}

export function MigrationApprovalDialog() {
  const { t } = useTranslation();
  const approval = useAppStore((s) => s.pendingMigrationApproval);
  const setPendingMigrationApproval = useAppStore((s) => s.setPendingMigrationApproval);
  const triggerReload = useAppStore((s) => s.triggerReload);

  const [showSql, setShowSql] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!approval) return null;

  const { appId, summary } = approval;

  const handleApply = async () => {
    setBusy(true);
    setError(null);
    try {
      await approvePendingMigrations(
        appId,
        summary.pending.map((p) => p.id),
      );
      setPendingMigrationApproval(null);
      triggerReload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleReject = async () => {
    setBusy(true);
    setError(null);
    try {
      await rejectPendingMigrations(appId);
      setPendingMigrationApproval(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="migration-approval-title"
        className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-lg border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 id="migration-approval-title" className="text-base font-semibold">
          {t("db.migrationApproval.title")}
        </h2>
        {summary.destructive && (
          <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-destructive">
            <AlertTriangle className="h-4 w-4" />
            {t("db.migrationApproval.destructiveBadge")}
          </p>
        )}
        <p className="mt-2 text-sm text-muted-foreground">
          {t("db.migrationApproval.description")}
        </p>

        <div className="mt-4 space-y-3">
          {summary.pending.map((migration) => (
            <div key={migration.id} className="rounded border bg-background p-3">
              <ul className="space-y-1.5 text-xs">
                {migration.changes.map((change, index) => {
                  const key = changeSummaryKey(change);
                  const line = t(key, {
                    ...(change.params ?? {}),
                    count: change.rowsAffected ?? "?",
                  });
                  return (
                    <li
                      key={`${migration.id}-${index}`}
                      className={`flex items-start gap-1.5 ${
                        change.destructive ? "text-destructive" : "text-foreground"
                      }`}
                    >
                      {change.destructive ? (
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-muted-foreground" />
                      )}
                      <span>{line}</span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-4">
          <button
            type="button"
            onClick={() => setShowSql((current) => !current)}
            className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          >
            {showSql ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
            {showSql
              ? t("db.migrationApproval.hideSql")
              : t("db.migrationApproval.showSql")}
          </button>
          {showSql && (
            <pre className="mt-2 max-h-48 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px] whitespace-pre-wrap">
              {summary.pending
                .map((migration) => `-- ${migration.id}\n${migration.sql}`)
                .join("\n\n")}
            </pre>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => void handleReject()}
            disabled={busy}
            className="rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40"
          >
            {t("db.migrationApproval.reject")}
          </button>
          <button
            type="button"
            onClick={() => void handleApply()}
            disabled={busy}
            className="rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
          >
            {t("db.migrationApproval.apply")}
          </button>
        </div>
      </div>
    </div>
  );
}
