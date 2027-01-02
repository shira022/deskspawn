import { sidecarFetch } from "./sidecar";
import { isDesktopEnv } from "./platform";

export type MigrationChangeKind =
  | "add_table" | "add_column" | "add_index"
  | "drop_table" | "drop_column" | "drop_index"
  | "rename" | "delete_rows" | "update_rows" | "insert_rows" | "other";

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

export class MigrationApprovalChangedError extends Error {
  constructor(
    message: string,
    readonly pendingMigrations: PendingMigrationSummary | null,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "MigrationApprovalChangedError";
  }
}

export interface DbBackupInfo {
  fileName: string;
  sizeBytes: number;
  modifiedAt: string;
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

export interface CheckpointRestoreResponse {
  ok?: boolean;
  dbState: "in_sync" | "diverged" | "no_database";
  dbRestored: boolean;
  checkpointMigrations: string[];
  currentMigrations: string[];
  snapshotAvailable: boolean;
  impact: DbRestoreImpact | null;
}

export function dbSafetyAvailable(): boolean {
  return isDesktopEnv();
}

function responseErrorMessage(body: unknown, fallback: string): string {
  if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
    const error = (body as { error: string }).error;
    if (error) return error;
  }
  return fallback;
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  return responseErrorMessage(await res.json().catch(() => null), fallback);
}

export async function getPendingMigrations(appId: string): Promise<PendingMigrationSummary | null> {
  if (!dbSafetyAvailable()) return null;
  const res = await sidecarFetch(`/api/preview/migrations/pending?appId=${encodeURIComponent(appId)}`);
  if (!res.ok) {
    throw new Error(await errorMessage(res, `Failed to load pending migrations (${res.status})`));
  }
  const body = (await res.json().catch(() => null)) as { pendingMigrations?: PendingMigrationSummary } | null;
  return body?.pendingMigrations ?? null;
}

export async function approvePendingMigrations(
  appId: string,
  migrations: Array<{ id: string; sql: string }>,
): Promise<void> {
  if (!dbSafetyAvailable()) {
    throw new Error("Not available on web");
  }
  const res = await sidecarFetch("/api/preview/migrations/approve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, migrations }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const message = responseErrorMessage(
      body,
      `Failed to approve pending migrations (${res.status})`,
    );
    if (
      res.status === 409 &&
      body &&
      typeof body === "object" &&
      (body as { pendingMigrations?: unknown }).pendingMigrations &&
      typeof (body as { pendingMigrations: unknown }).pendingMigrations === "object"
    ) {
      const record = body as {
        errorCode?: unknown;
        pendingMigrations: PendingMigrationSummary;
      };
      throw new MigrationApprovalChangedError(
        message,
        record.pendingMigrations,
        typeof record.errorCode === "string" ? record.errorCode : null,
      );
    }
    throw new Error(message);
  }
}

export async function rejectPendingMigrations(appId: string): Promise<void> {
  if (!dbSafetyAvailable()) return;
  const res = await sidecarFetch("/api/preview/migrations/reject", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId }),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, `Failed to reject pending migrations (${res.status})`));
  }
}

export async function listDbBackups(appId: string): Promise<DbBackupInfo[]> {
  if (!dbSafetyAvailable()) return [];
  const res = await sidecarFetch(`/api/db/backups?appId=${encodeURIComponent(appId)}`);
  if (!res.ok) {
    throw new Error(await errorMessage(res, `Failed to list DB backups (${res.status})`));
  }
  const body = (await res.json().catch(() => null)) as { backups?: DbBackupInfo[] } | null;
  return body?.backups ?? [];
}

export async function restoreDbBackup(appId: string, fileName: string): Promise<void> {
  if (!dbSafetyAvailable()) {
    throw new Error("Not available on web");
  }
  const res = await sidecarFetch("/api/db/backups/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, fileName }),
  });
  if (!res.ok) {
    throw new Error(await errorMessage(res, `Failed to restore DB backup (${res.status})`));
  }
}
