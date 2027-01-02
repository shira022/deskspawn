import { useTranslation } from "react-i18next";
import type { CheckpointRestoreResponse } from "../../lib/db-safety";

interface Props {
  result: CheckpointRestoreResponse;
  busy?: boolean;
  onRestore: () => void;
  onKeep: () => void;
}

export function CheckpointDataRestoreDialog({ result, busy, onRestore, onKeep }: Props) {
  const { t } = useTranslation();
  const impact = result.impact;

  if (!result.snapshotAvailable) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="checkpoint-db-diverged-title"
          className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-lg border bg-card p-5 text-card-foreground shadow-xl"
        >
          <h2 id="checkpoint-db-diverged-title" className="text-base font-semibold">
            {t("checkpoint.dbDiverged.noSnapshotTitle")}
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t("checkpoint.dbDiverged.noSnapshot")}
          </p>
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={onKeep}
              disabled={busy}
              className="rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40"
            >
              {t("checkpoint.dbDiverged.continue")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="checkpoint-db-diverged-title"
        className="max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-lg border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 id="checkpoint-db-diverged-title" className="text-base font-semibold">
          {t("checkpoint.dbDiverged.title")}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("checkpoint.dbDiverged.body")}
        </p>

        {impact && (
          <ul className="mt-3 space-y-1.5 text-xs">
            {impact.totalLost > 0 && (
              <li>{t("checkpoint.dbDiverged.lostRows", { count: impact.totalLost })}</li>
            )}
            {impact.totalChanged > 0 && (
              <li>{t("checkpoint.dbDiverged.changedRows", { count: impact.totalChanged })}</li>
            )}
            {impact.totalRestored > 0 && (
              <li>{t("checkpoint.dbDiverged.restoredRows", { count: impact.totalRestored })}</li>
            )}
            {impact.droppedTables.map(({ table, rows }) => (
              <li key={`dropped-${table}`} className="text-destructive">
                {t("checkpoint.dbDiverged.droppedTable", { table, count: rows })}
              </li>
            ))}
            {impact.tables
              .filter((entry) => entry.countOnly === true)
              .map((entry) => (
                <li key={`count-${entry.table}`} className="text-muted-foreground">
                  {t("checkpoint.dbDiverged.countOnly", { table: entry.table })}
                </li>
              ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          {t("checkpoint.dbDiverged.backupNote")}
        </p>

        <div className="mt-5 flex flex-col gap-2">
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={onKeep}
              disabled={busy}
              className="rounded border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-40"
            >
              {t("checkpoint.dbDiverged.keepData")}
            </button>
            <button
              type="button"
              onClick={onRestore}
              disabled={busy}
              className="rounded bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-40"
            >
              {t("checkpoint.dbDiverged.restoreData")}
            </button>
          </div>
          <p className="text-right text-[11px] text-amber-600 dark:text-amber-400">
            {t("checkpoint.dbDiverged.keepWarning")}
          </p>
        </div>
      </div>
    </div>
  );
}
