import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertTriangle, ChevronDown, ChevronUp } from "lucide-react";
import { useAppStore } from "../../store/useAppStore";
import {
  approvePendingMigrations,
  MigrationApprovalChangedError,
  rejectPendingMigrations,
} from "../../lib/db-safety";
import type { MigrationChange, PendingMigrationSummary } from "../../lib/db-safety";

interface Approval {
  appId: string;
  summary: PendingMigrationSummary;
}

function approvalIdentity(approval: Approval): string {
  return [
    approval.appId,
    approval.summary.pending.map((p) => p.id).join(","),
    approval.summary.pending.map((p) => p.sql.length).join(","),
  ].join("|");
}

function changeSummary(change: MigrationChange): {
  key: string;
  params: Record<string, string | number>;
} {
  const params = { ...(change.params ?? {}) };
  if (change.summaryKey === "db.migrationApproval.change.inspectFailed") {
    return { key: change.summaryKey, params };
  }
  if (change.kind === "add_column" && change.destructive) {
    return { key: "db.migrationApproval.change.addRequiredColumn", params };
  }
  if (change.kind === "delete_rows" || change.kind === "update_rows") {
    if (!change.hasWhere) {
      return {
        key:
          change.kind === "delete_rows"
            ? "db.migrationApproval.change.deleteRowsAll"
            : "db.migrationApproval.change.updateRowsAll",
        params,
      };
    }
    if (typeof change.rowsAffected !== "number") {
      return {
        key:
          change.kind === "delete_rows"
            ? "db.migrationApproval.change.deleteRowsWhereNoCount"
            : "db.migrationApproval.change.updateRowsWhereNoCount",
        params,
      };
    }
    return { key: change.summaryKey, params: { ...params, count: change.rowsAffected } };
  }
  return { key: change.summaryKey, params };
}

export function MigrationApprovalDialog() {
  const { t } = useTranslation();
  const approval = useAppStore((s) => s.pendingMigrationApproval);
  const setPendingMigrationApproval = useAppStore((s) => s.setPendingMigrationApproval);
  const triggerReload = useAppStore((s) => s.triggerReload);

  const [showSql, setShowSql] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const identity = approval ? approvalIdentity(approval) : "";
  const busyRef = useRef(false);
  const preservedIdentityRef = useRef<string | null>(null);

  useEffect(() => {
    if (busyRef.current) return;
    if (preservedIdentityRef.current !== null) {
      if (identity === preservedIdentityRef.current) {
        preservedIdentityRef.current = null;
      }
      return;
    }
    setError(null);
    setShowSql(false);
    setBusy(false);
  }, [identity]);

  if (!approval) return null;

  const { appId, summary } = approval;
  const inspectFailed = summary.pending.some((p) => p.id === "__inspect_failed__");

  const handleApply = async () => {
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await approvePendingMigrations(
        appId,
        summary.pending.map((p) => ({ id: p.id, sql: p.sql })),
      );
      setPendingMigrationApproval(null);
      triggerReload();
    } catch (e) {
      if (e instanceof MigrationApprovalChangedError) {
        if (e.code !== "MIGRATION_INSPECT_FAILED") {
          if (e.pendingMigrations) {
            preservedIdentityRef.current = approvalIdentity({
              appId,
              summary: e.pendingMigrations,
            });
            setPendingMigrationApproval({ appId, summary: e.pendingMigrations });
          }
          setShowSql(false);
          setError(t("db.migrationApproval.changed"));
        } else {
          setError(t("db.migrationApproval.change.inspectFailed"));
        }
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleReject = async () => {
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await rejectPendingMigrations(appId);
      setPendingMigrationApproval(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      busyRef.current = false;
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
                  const { key, params } = changeSummary(change);
                  const line = t(key, params);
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

        {inspectFailed && (
          <p className="mt-3 text-xs text-muted-foreground">
            {t("db.migrationApproval.change.inspectFailed")}
          </p>
        )}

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
            disabled={busy || inspectFailed}
            className="rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
          >
            {t("db.migrationApproval.apply")}
          </button>
        </div>
      </div>
    </div>
  );
}
