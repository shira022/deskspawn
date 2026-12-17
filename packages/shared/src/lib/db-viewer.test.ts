import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  dbViewerAvailable,
  deleteAppDbRow,
  getAppDbRows,
  getAppDbSchema,
  runAppDbSql,
  updateAppDbCell,
} from "./db-viewer";

function setDesktop(desktop: boolean): void {
  vi.stubGlobal("window", {
    __DESKSPAWN_DESKTOP__: desktop,
  });
}

beforeEach(() => {
  invokeMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("dbViewerAvailable", () => {
  it("is false when there is no window (browser/Node)", () => {
    vi.stubGlobal("window", undefined);
    expect(dbViewerAvailable()).toBe(false);
  });

  it("is false in the browser build", () => {
    setDesktop(false);
    expect(dbViewerAvailable()).toBe(false);
  });

  it("is true on desktop", () => {
    setDesktop(true);
    expect(dbViewerAvailable()).toBe(true);
  });
});

describe("web fallback", () => {
  beforeEach(() => setDesktop(false));

  it("returns an empty schema without invoking", async () => {
    await expect(getAppDbSchema("app-1")).resolves.toEqual({
      exists: false,
      tables: [],
    });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("returns empty rows without invoking", async () => {
    await expect(getAppDbRows("app-1", "users", 50, 0)).resolves.toEqual({
      columns: [],
      rows: [],
      total: 0,
    });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("returns an empty SQL result without invoking", async () => {
    await expect(runAppDbSql("app-1", "SELECT 1")).resolves.toEqual({
      columns: [],
      rows: [],
      rows_affected: 0,
    });
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it("write wrappers are no-ops without invoking", async () => {
    await expect(
      updateAppDbCell("app-1", "users", "id", 1, "name", "x"),
    ).resolves.toBeUndefined();
    await expect(deleteAppDbRow("app-1", "users", "id", 1)).resolves.toBeUndefined();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});

describe("desktop invoke path", () => {
  beforeEach(() => setDesktop(true));

  it("loads the schema through the expected command", async () => {
    const schema = { exists: true, tables: [] };
    invokeMock.mockResolvedValue(schema);

    await expect(getAppDbSchema("app-1")).resolves.toBe(schema);
    expect(invokeMock).toHaveBeenCalledWith("get_app_db_schema", {
      appId: "app-1",
    });
  });

  it("loads rows with pagination parameters", async () => {
    const rows = { columns: ["id"], rows: [[1]], total: 1 };
    invokeMock.mockResolvedValue(rows);

    await expect(getAppDbRows("app-1", "users", 25, 50)).resolves.toBe(rows);
    expect(invokeMock).toHaveBeenCalledWith("get_app_db_rows", {
      appId: "app-1",
      table: "users",
      limit: 25,
      offset: 50,
    });
  });

  it("passes write values as parameters, not SQL text", async () => {
    invokeMock.mockResolvedValue(undefined);

    await updateAppDbCell("app-1", "users", "id", 1, "name", "O'Reilly");
    expect(invokeMock).toHaveBeenCalledWith("update_app_db_cell", {
      appId: "app-1",
      table: "users",
      pkColumn: "id",
      pkValue: 1,
      column: "name",
      value: "O'Reilly",
    });

    await deleteAppDbRow("app-1", "users", "id", 1);
    expect(invokeMock).toHaveBeenCalledWith("delete_app_db_row", {
      appId: "app-1",
      table: "users",
      pkColumn: "id",
      pkValue: 1,
    });
  });

  it("runs raw SQL and propagates errors", async () => {
    const result = { columns: ["n"], rows: [[1]], rows_affected: 0 };
    invokeMock.mockResolvedValueOnce(result);
    await expect(runAppDbSql("app-1", "SELECT 1 AS n")).resolves.toBe(result);
    expect(invokeMock).toHaveBeenCalledWith("run_app_db_sql", {
      appId: "app-1",
      sql: "SELECT 1 AS n",
    });

    invokeMock.mockRejectedValueOnce("read_only");
    await expect(runAppDbSql("app-1", "DELETE FROM users")).rejects.toBe(
      "read_only",
    );
  });
});
