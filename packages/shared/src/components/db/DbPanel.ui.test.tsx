import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DbPanel } from "./DbPanel";

const mocks = vi.hoisted(() => ({
  getAppDbSchema: vi.fn(),
  getAppDbRows: vi.fn(),
  updateAppDbCell: vi.fn(),
  deleteAppDbRow: vi.fn(),
  runAppDbSql: vi.fn(),
  dbViewerAvailable: vi.fn(() => true),
  listDbBackups: vi.fn(),
  restoreDbBackup: vi.fn(),
  dbSafetyAvailable: vi.fn(() => true),
}));

vi.mock("../../lib/db-viewer", () => mocks);
vi.mock("../../lib/db-safety", () => mocks);

const mockStore = {
  currentAppId: "app-1" as string | null,
  triggerReload: vi.fn(),
};
vi.mock("../../store/useAppStore", () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof mockStore) => unknown) => selector(mockStore),
    { getState: () => mockStore },
  ),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>): string => {
      const translations: Record<string, string> = {
        "db.tabEr": "ER Diagram",
        "db.tabTables": "Tables",
        "db.tabData": "Data",
        "db.noApp": "Select or create an app",
        "db.noDatabase": "No database",
        "db.noTables": "No tables",
        "db.loading": "Loading...",
        "db.errorLoad": "Failed to load database",
        "db.errorRows": "Failed to load rows",
        "db.selectTable": "Select a table",
        "db.rows": "{{count}} rows",
        "db.rowsAffected": "{{count}} rows affected",
        "db.pk": "PK",
        "db.nullValue": "NULL",
        "db.previous": "Previous",
        "db.next": "Next",
        "db.page": "Page {{page}} of {{pages}}",
        "db.editMode": "Edit mode",
        "db.readOnlyNotice": "Read-only notice",
        "db.confirmDelete": "Delete this row?",
        "db.noPrimaryKey": "No primary key",
        "db.actions": "Actions",
        "db.delete": "Delete",
        "db.sqlTitle": "SQL",
        "db.sqlPlaceholder": "Enter SQL",
        "db.runSql": "Run SQL",
        "db.sqlError": "SQL error",
        "db.backups.title": "Backups",
        "db.backups.empty": "No backups yet",
        "db.backups.restore": "Restore",
        "db.backups.confirm": "Replace the current data with this backup?",
        "db.backups.restored": "Backup restored.",
        "db.backups.failed": "Restore failed.",
        "db.backups.loadFailed": "Failed to load backups.",
        "common.cancel": "Cancel",
      };
      let text = translations[key] ?? key;
      if (options) {
        for (const [name, value] of Object.entries(options)) {
          text = text.split(`{{${name}}}`).join(String(value));
        }
      }
      return text;
    },
  }),
}));

const usersTable = {
  name: "users",
  columns: [
    { name: "id", column_type: "INTEGER", not_null: false, pk: true, default_value: null },
    { name: "name", column_type: "TEXT", not_null: true, pk: false, default_value: null },
  ],
  primary_key: ["id"],
  foreign_keys: [],
  row_count: 120,
};

const schema = {
  exists: true,
  tables: [
    usersTable,
    {
      name: "posts",
      columns: [
        { name: "id", column_type: "INTEGER", not_null: false, pk: true, default_value: null },
      ],
      primary_key: ["id"],
      foreign_keys: [],
      row_count: 3,
    },
  ],
};

const rows = {
  columns: ["id", "name"],
  rows: Array.from({ length: 50 }, (_, index) => [index + 1, `User ${index + 1}`]),
  total: 120,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockStore.currentAppId = "app-1";
  mocks.getAppDbSchema.mockResolvedValue(schema);
  mocks.getAppDbRows.mockResolvedValue(rows);
  mocks.updateAppDbCell.mockResolvedValue(undefined);
  mocks.deleteAppDbRow.mockResolvedValue(undefined);
  mocks.runAppDbSql.mockResolvedValue({
    columns: [],
    rows: [],
    rows_affected: 1,
  });
  mocks.dbSafetyAvailable.mockReturnValue(true);
  mocks.listDbBackups.mockResolvedValue([
    {
      fileName: "backup-2026-01-01T00-00-00Z.db",
      sizeBytes: 2048,
      modifiedAt: "2026-01-01T00:00:00Z",
    },
  ]);
  mocks.restoreDbBackup.mockResolvedValue(undefined);
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

async function renderLoadedPanel() {
  const rendered = render(<DbPanel />);
  await waitFor(() => expect(mocks.getAppDbSchema).toHaveBeenCalledWith("app-1"));
  await screen.findByTestId("db-er-diagram");
  return rendered;
}

async function openDataView() {
  fireEvent.click(screen.getByText("Tables"));
  fireEvent.click(screen.getAllByTestId("db-table-item")[0]);
  await waitFor(() =>
    expect(mocks.getAppDbRows).toHaveBeenCalledWith("app-1", "users", 50, 0),
  );
}

describe("DbPanel", () => {
  it("shows an empty state when no app is selected", () => {
    mockStore.currentAppId = null;
    render(<DbPanel />);
    expect(screen.getByText("Select or create an app")).toBeInTheDocument();
    expect(mocks.getAppDbSchema).not.toHaveBeenCalled();
  });

  it("shows a no-database state when the app has no DB file", async () => {
    mocks.getAppDbSchema.mockResolvedValue({ exists: false, tables: [] });
    render(<DbPanel />);
    expect(await screen.findByText("No database")).toBeInTheDocument();
  });

  it("lists schema tables and their row counts", async () => {
    await renderLoadedPanel();
    fireEvent.click(screen.getByText("Tables"));
    expect(screen.getAllByTestId("db-table-item")).toHaveLength(2);
    expect(screen.getByText("120 rows")).toBeInTheDocument();
    expect(screen.getByText("3 rows")).toBeInTheDocument();
  });

  it("selecting a table shows rows", async () => {
    await renderLoadedPanel();
    await openDataView();
    expect(screen.getByText("User 1")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
  });

  it("paginates with limit and offset", async () => {
    await renderLoadedPanel();
    await openDataView();
    fireEvent.click(screen.getByTestId("db-next-page"));
    await waitFor(() =>
      expect(mocks.getAppDbRows).toHaveBeenCalledWith("app-1", "users", 50, 50),
    );
    expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("db-prev-page"));
    await waitFor(() =>
      expect(mocks.getAppDbRows).toHaveBeenCalledWith("app-1", "users", 50, 0),
    );
  });

  it("saves an edited cell via updateAppDbCell", async () => {
    await renderLoadedPanel();
    await openDataView();
    fireEvent.click(screen.getByTestId("db-edit-toggle"));
    const input = screen.getByTestId("db-cell-0-1");
    fireEvent.change(input, { target: { value: "Ada" } });
    fireEvent.blur(input);
    await waitFor(() =>
      expect(mocks.updateAppDbCell).toHaveBeenCalledWith(
        "app-1",
        "users",
        "id",
        1,
        "name",
        "Ada",
      ),
    );
  });

  it("shows a read-only notice when a write is rejected", async () => {
    mocks.updateAppDbCell.mockRejectedValueOnce("read_only");
    await renderLoadedPanel();
    await openDataView();
    fireEvent.click(screen.getByTestId("db-edit-toggle"));
    const input = screen.getByTestId("db-cell-0-1");
    fireEvent.change(input, { target: { value: "Ada" } });
    fireEvent.blur(input);
    expect(
      await screen.findByTestId("db-readonly-notice"),
    ).toHaveTextContent("Read-only notice");
  });

  it("deletes a row after confirmation", async () => {
    await renderLoadedPanel();
    await openDataView();
    fireEvent.click(screen.getByTestId("db-edit-toggle"));
    fireEvent.click(screen.getByTestId("db-delete-0"));
    await waitFor(() =>
      expect(mocks.deleteAppDbRow).toHaveBeenCalledWith("app-1", "users", "id", 1),
    );
    expect(window.confirm).toHaveBeenCalledWith("Delete this row?");
  });

  it("runs SQL and shows rows_affected", async () => {
    await renderLoadedPanel();
    await openDataView();
    fireEvent.change(screen.getByTestId("db-sql-input"), {
      target: { value: "UPDATE users SET name = 'Ada'" },
    });
    fireEvent.click(screen.getByTestId("db-run-sql"));
    await waitFor(() =>
      expect(mocks.runAppDbSql).toHaveBeenCalledWith(
        "app-1",
        "UPDATE users SET name = 'Ada'",
      ),
    );
    expect(await screen.findByTestId("db-sql-result")).toHaveTextContent(
      "1 rows affected",
    );
  });

  it("expands backups and shows the backup file with size and date", async () => {
    await renderLoadedPanel();
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    await waitFor(() =>
      expect(mocks.listDbBackups).toHaveBeenCalledWith("app-1"),
    );
    const item = await screen.findByTestId("db-backup-item");
    expect(item).toHaveTextContent("backup-2026-01-01T00-00-00Z.db · 2.0 KB");
    expect(item).toHaveTextContent(new Date("2026-01-01T00:00:00Z").toLocaleString());
  });

  it("confirms inline and calls restoreDbBackup with the file name", async () => {
    await renderLoadedPanel();
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    await screen.findByTestId("db-backup-item");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(screen.getByText("Replace the current data with this backup?")).toBeInTheDocument();
    expect(window.confirm).not.toHaveBeenCalledWith("Replace the current data with this backup?");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() =>
      expect(mocks.restoreDbBackup).toHaveBeenCalledWith(
        "app-1",
        "backup-2026-01-01T00-00-00Z.db",
      ),
    );
    expect(await screen.findByTestId("db-backups-status")).toHaveTextContent(
      "Backup restored.",
    );
    expect(mocks.listDbBackups).toHaveBeenCalledTimes(2);
    expect(mocks.getAppDbSchema).toHaveBeenCalledTimes(2);
    expect(mockStore.triggerReload).toHaveBeenCalledTimes(1);
  });

  it("reloads selected table rows after a successful restore", async () => {
    await renderLoadedPanel();
    await openDataView();
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    await screen.findByTestId("db-backup-item");
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(mocks.restoreDbBackup).toHaveBeenCalled());
    await waitFor(() =>
      expect(mocks.getAppDbRows).toHaveBeenCalledTimes(2),
    );
    expect(mockStore.triggerReload).toHaveBeenCalledTimes(1);
  });

  it("shows the empty state when no backups exist", async () => {
    mocks.listDbBackups.mockResolvedValueOnce([]);
    await renderLoadedPanel();
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    expect(await screen.findByText("No backups yet")).toBeInTheDocument();
  });

  it("clears the listed backups when currentAppId changes and reloads if open", async () => {
    const { rerender } = await renderLoadedPanel();
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    expect(await screen.findByTestId("db-backup-item")).toBeInTheDocument();

    mocks.listDbBackups.mockResolvedValueOnce([
      {
        fileName: "backup-app2.db",
        sizeBytes: 1024,
        modifiedAt: "2026-02-01T00:00:00Z",
      },
    ]);
    mockStore.currentAppId = "app-2";
    rerender(<DbPanel />);

    await waitFor(() => expect(mocks.listDbBackups).toHaveBeenCalledWith("app-2"));
    expect(await screen.findByTestId("db-backup-item")).toHaveTextContent("backup-app2.db");
    expect(screen.queryByText("backup-2026-01-01T00-00-00Z.db")).not.toBeInTheDocument();
  });

  it("shows localized messages for backup load and restore failures", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.listDbBackups.mockRejectedValueOnce(new Error("raw load error"));
    await renderLoadedPanel();
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    expect(await screen.findByText("Failed to load backups.")).toBeInTheDocument();
    expect(screen.queryByText(/raw load error/)).not.toBeInTheDocument();

    mocks.listDbBackups.mockResolvedValue([
      {
        fileName: "backup-2026-01-01T00-00-00Z.db",
        sizeBytes: 2048,
        modifiedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    fireEvent.click(screen.getByTestId("db-backups-toggle"));
    await screen.findByTestId("db-backup-item");
    mocks.restoreDbBackup.mockRejectedValueOnce(new Error("raw restore error"));
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(await screen.findByTestId("db-backups-status")).toHaveTextContent(
      "Restore failed.",
    );
    expect(screen.queryByText(/raw restore error/)).not.toBeInTheDocument();
    warn.mockRestore();
  });
});
