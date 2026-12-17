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
}));

vi.mock("../../lib/db-viewer", () => mocks);

const mockStore = { currentAppId: "app-1" as string | null };
vi.mock("../../store/useAppStore", () => ({
  useAppStore: (selector: (state: typeof mockStore) => unknown) =>
    selector(mockStore),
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
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

async function renderLoadedPanel() {
  render(<DbPanel />);
  await waitFor(() => expect(mocks.getAppDbSchema).toHaveBeenCalledWith("app-1"));
  await screen.findByTestId("db-er-diagram");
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
});
