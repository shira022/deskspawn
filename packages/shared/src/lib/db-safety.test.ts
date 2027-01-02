import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./sidecar", () => ({
  sidecarFetch: vi.fn(),
}));

import { sidecarFetch } from "./sidecar";
import {
  dbSafetyAvailable,
  getPendingMigrations,
  approvePendingMigrations,
  MigrationApprovalChangedError,
  rejectPendingMigrations,
  listDbBackups,
  restoreDbBackup,
  type PendingMigrationSummary,
  type DbBackupInfo,
} from "./db-safety";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const summary: PendingMigrationSummary = {
  databaseExists: true,
  destructive: true,
  pending: [
    {
      id: "001_init",
      sql: "DROP TABLE old_items;",
      destructive: true,
      changes: [
        {
          kind: "drop_table",
          table: "old_items",
          destructive: true,
          summaryKey: "db.migrationApproval.change.dropTable",
          params: { table: "old_items" },
          sql: "DROP TABLE old_items;",
        },
      ],
    },
  ],
};

const backups: DbBackupInfo[] = [
  { fileName: "2026-01-01T00-00-00-000Z-pre-restore.db", sizeBytes: 4096, modifiedAt: "2026-01-01T00:00:00.000Z" },
];

describe("db-safety", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { __DESKSPAWN_DESKTOP__: true });
    vi.mocked(sidecarFetch).mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reports desktop availability from the platform flag", () => {
    expect(dbSafetyAvailable()).toBe(true);
    vi.stubGlobal("window", { __DESKSPAWN_DESKTOP__: false });
    expect(dbSafetyAvailable()).toBe(false);
  });

  it("is gated to desktop on web", async () => {
    vi.stubGlobal("window", undefined);

    expect(await getPendingMigrations("app-1")).toBeNull();
    expect(await listDbBackups("app-1")).toEqual([]);
    await expect(rejectPendingMigrations("app-1")).resolves.toBeUndefined();
    await expect(
      approvePendingMigrations("app-1", [{ id: "001_init", sql: "DROP TABLE old_items;" }]),
    ).rejects.toThrow();
    await expect(restoreDbBackup("app-1", "backup.db")).rejects.toThrow();
    expect(sidecarFetch).not.toHaveBeenCalled();
  });

  it("getPendingMigrations fetches the encoded URL and returns pendingMigrations", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(jsonResponse(200, { pendingMigrations: summary }));

    expect(await getPendingMigrations("app 1/2")).toEqual(summary);
    expect(sidecarFetch).toHaveBeenCalledWith(
      "/api/preview/migrations/pending?appId=app%201%2F2",
    );
  });

  it("getPendingMigrations propagates the server error message", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(400, { error: "Invalid appId", errorCode: "INVALID_APP_ID" }),
    );

    await expect(getPendingMigrations("bad")).rejects.toThrow("Invalid appId");
  });

  it("approvePendingMigrations posts { appId, migrations }", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(jsonResponse(200, { approved: true }));
    const migrations = [
      { id: "001_init", sql: "DROP TABLE old_items;" },
      { id: "002_more", sql: "CREATE TABLE more (id INT);" },
    ];

    await approvePendingMigrations("app-1", migrations);
    expect(sidecarFetch).toHaveBeenCalledWith("/api/preview/migrations/approve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: "app-1", migrations }),
    });
  });

  it("approvePendingMigrations propagates the server error message", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(409, { error: "pending migrations changed" }),
    );

    await expect(
      approvePendingMigrations("app-1", [{ id: "001_init", sql: "DROP TABLE old_items;" }]),
    ).rejects.toThrow("pending migrations changed");
  });

  it("approvePendingMigrations throws MigrationApprovalChangedError on 409 with code and summary", async () => {
    const updated: PendingMigrationSummary = {
      ...summary,
      pending: [
        {
          ...summary.pending[0],
          id: "002_new",
          sql: "DROP TABLE second_items;",
        },
      ],
    };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(409, {
        error: "pending migrations changed",
        errorCode: "PENDING_MIGRATIONS_CHANGED",
        pendingMigrations: updated,
      }),
    );

    const err = await approvePendingMigrations("app-1", [
      { id: "001_init", sql: "DROP TABLE old_items;" },
    ]).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationApprovalChangedError);
    expect(err.name).toBe("MigrationApprovalChangedError");
    expect(err.message).toBe("pending migrations changed");
    expect(err.code).toBe("PENDING_MIGRATIONS_CHANGED");
    expect(err.pendingMigrations).toEqual(updated);
  });

  it("approvePendingMigrations reads MIGRATION_INSPECT_FAILED code with pendingMigrations", async () => {
    const inspectFailed: PendingMigrationSummary = {
      databaseExists: true,
      destructive: true,
      pending: [
        {
          id: "__inspect_failed__",
          sql: "",
          destructive: true,
          changes: [
            {
              kind: "other",
              destructive: true,
              summaryKey: "db.migrationApproval.change.inspectFailed",
              sql: "",
            },
          ],
        },
      ],
    };
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(409, {
        error: "Migration inspection failed",
        errorCode: "MIGRATION_INSPECT_FAILED",
        pendingMigrations: inspectFailed,
      }),
    );

    const err = await approvePendingMigrations("app-1", [
      { id: "001_init", sql: "DROP TABLE old_items;" },
    ]).catch((e) => e);
    expect(err).toBeInstanceOf(MigrationApprovalChangedError);
    expect(err.code).toBe("MIGRATION_INSPECT_FAILED");
    expect(err.pendingMigrations).toEqual(inspectFailed);
  });

  it("rejectPendingMigrations posts { appId }", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(jsonResponse(200, { rejected: true }));

    await rejectPendingMigrations("app-1");
    expect(sidecarFetch).toHaveBeenCalledWith("/api/preview/migrations/reject", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: "app-1" }),
    });
  });

  it("rejectPendingMigrations propagates the server error message", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(jsonResponse(400, { error: "Invalid appId" }));

    await expect(rejectPendingMigrations("bad")).rejects.toThrow("Invalid appId");
  });

  it("listDbBackups fetches the encoded URL and returns backups", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(jsonResponse(200, { backups }));

    expect(await listDbBackups("app 1")).toEqual(backups);
    expect(sidecarFetch).toHaveBeenCalledWith("/api/db/backups?appId=app%201");
  });

  it("listDbBackups propagates the server error message", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(500, { error: "Failed to list DB backups" }),
    );

    await expect(listDbBackups("app-1")).rejects.toThrow("Failed to list DB backups");
  });

  it("restoreDbBackup posts { appId, fileName }", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(200, { restored: true, fileName: backups[0].fileName }),
    );

    await restoreDbBackup("app-1", backups[0].fileName);
    expect(sidecarFetch).toHaveBeenCalledWith("/api/db/backups/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: "app-1", fileName: backups[0].fileName }),
    });
  });

  it("restoreDbBackup propagates the server error message", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(
      jsonResponse(500, { error: "Failed to restore DB backup" }),
    );

    await expect(restoreDbBackup("app-1", "backup.db")).rejects.toThrow(
      "Failed to restore DB backup",
    );
  });

  it("falls back to a status message when the error body has no error field", async () => {
    vi.mocked(sidecarFetch).mockResolvedValueOnce(jsonResponse(503, {}));

    await expect(getPendingMigrations("app-1")).rejects.toThrow(
      "Failed to load pending migrations (503)",
    );
  });
});
