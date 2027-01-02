import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MigrationApprovalDialog } from "./MigrationApprovalDialog";
import type { PendingMigrationSummary } from "../../lib/db-safety";

const mocks = vi.hoisted(() => {
  class MigrationApprovalChangedError extends Error {
    constructor(
      message: string,
      readonly pendingMigrations: PendingMigrationSummary | null,
      readonly code: string | null = null,
    ) {
      super(message);
      this.name = "MigrationApprovalChangedError";
    }
  }
  return {
    approvePendingMigrations: vi.fn(),
    rejectPendingMigrations: vi.fn(),
    setPendingMigrationApproval: vi.fn(),
    triggerReload: vi.fn(),
    MigrationApprovalChangedError,
  };
});

vi.mock("../../lib/db-safety", () => mocks);

const mockStore = {
  pendingMigrationApproval: null as { appId: string; summary: PendingMigrationSummary } | null,
  setPendingMigrationApproval: mocks.setPendingMigrationApproval,
  triggerReload: mocks.triggerReload,
};

vi.mock("../../store/useAppStore", () => ({
  useAppStore: (selector: (state: typeof mockStore) => unknown) => selector(mockStore),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>): string => {
      const translations: Record<string, string> = {
        "db.migrationApproval.title": "Database changes need your approval",
        "db.migrationApproval.description": "Nothing has been changed yet.",
        "db.migrationApproval.destructiveBadge": "This deletes or overwrites data",
        "db.migrationApproval.showSql": "Show SQL",
        "db.migrationApproval.hideSql": "Hide SQL",
        "db.migrationApproval.apply": "Apply changes",
        "db.migrationApproval.reject": "Don't apply",
        "db.migrationApproval.changed": "The proposed changes were updated.",
        "db.migrationApproval.change.addColumn": "Add column {{column}} to {{table}}",
        "db.migrationApproval.change.addRequiredColumn": "Add required column {{column}} to {{table}}",
        "db.migrationApproval.change.deleteRowsWhere": "Delete {{count}} rows from {{table}}",
        "db.migrationApproval.change.deleteRowsWhereNoCount": "Delete some rows from {{table}}",
        "db.migrationApproval.change.deleteRowsAll": "Delete every row in {{table}}",
        "db.migrationApproval.change.updateRowsWhere": "Change {{count}} rows in {{table}}",
        "db.migrationApproval.change.updateRowsWhereNoCount": "Change some rows in {{table}}",
        "db.migrationApproval.change.updateRowsAll": "Overwrite every row in {{table}}",
        "db.migrationApproval.change.inspectFailed": "Could not check changes",
      };
      if (key.endsWith("NoCount") && options && "count" in options) {
        return "UNEXPECTED_COUNT";
      }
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

const approval: NonNullable<typeof mockStore.pendingMigrationApproval> = {
  appId: "app-1",
  summary: {
    databaseExists: true,
    destructive: true,
    pending: [
      {
        id: "0001_add_email",
        sql: "ALTER TABLE users ADD COLUMN email TEXT; DELETE FROM users WHERE inactive = 1;",
        destructive: true,
        changes: [
          {
            kind: "add_column",
            destructive: false,
            summaryKey: "db.migrationApproval.change.addColumn",
            params: { table: "users", column: "email" },
            sql: "ALTER TABLE users ADD COLUMN email TEXT;",
          },
          {
            kind: "delete_rows",
            hasWhere: true,
            destructive: true,
            summaryKey: "db.migrationApproval.change.deleteRowsWhere",
            params: { table: "users" },
            rowsAffected: 7,
            sql: "DELETE FROM users WHERE inactive = 1;",
          },
        ],
      },
      {
        id: "0002_cleanup",
        sql: "DELETE FROM posts;",
        destructive: true,
        changes: [
          {
            kind: "delete_rows",
            hasWhere: false,
            destructive: true,
            summaryKey: "db.migrationApproval.change.deleteRowsWhere",
            params: { table: "posts" },
            rowsAffected: 3,
            sql: "DELETE FROM posts;",
          },
        ],
      },
    ],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockStore.pendingMigrationApproval = approval;
  mocks.setPendingMigrationApproval.mockImplementation((next) => {
    mockStore.pendingMigrationApproval = next;
  });
  mocks.approvePendingMigrations.mockResolvedValue(undefined);
  mocks.rejectPendingMigrations.mockResolvedValue(undefined);
});

describe("MigrationApprovalDialog", () => {
  it("returns null when no approval is pending", () => {
    mockStore.pendingMigrationApproval = null;
    render(<MigrationApprovalDialog />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders plain-language lines with interpolated params and destructive badge without SQL", () => {
    render(<MigrationApprovalDialog />);
    const dialog = screen.getByRole("dialog", { name: "Database changes need your approval" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("This deletes or overwrites data")).toBeInTheDocument();
    expect(screen.getByText("Add column email to users")).toBeInTheDocument();
    expect(screen.getByText("Delete 7 rows from users")).toBeInTheDocument();
    expect(screen.getByText("Delete every row in posts")).toBeInTheDocument();
    expect(dialog.textContent).not.toContain("ALTER TABLE");
    expect(dialog.textContent).not.toContain("0001_add_email");
  });

  it("hides SQL until the disclosure is opened", () => {
    render(<MigrationApprovalDialog />);
    expect(screen.queryByText(/ALTER TABLE users/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show SQL" }));
    expect(screen.getByText(/-- 0001_add_email/)).toHaveTextContent(
      "ALTER TABLE users ADD COLUMN email TEXT;",
    );
    expect(screen.getByText(/-- 0001_add_email/)).toHaveTextContent("-- 0002_cleanup");
    fireEvent.click(screen.getByRole("button", { name: "Hide SQL" }));
    expect(screen.queryByText(/ALTER TABLE users/)).not.toBeInTheDocument();
  });

  it("approves reviewed id+sql pairs, clears state and triggers reload", async () => {
    render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    await waitFor(() =>
      expect(mocks.approvePendingMigrations).toHaveBeenCalledWith("app-1", [
        { id: "0001_add_email", sql: approval.summary.pending[0].sql },
        { id: "0002_cleanup", sql: approval.summary.pending[1].sql },
      ]),
    );
    expect(mocks.setPendingMigrationApproval).toHaveBeenCalledWith(null);
    expect(mocks.triggerReload).toHaveBeenCalledTimes(1);
  });

  it("rejects pending migrations and clears state", async () => {
    render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Don't apply" }));
    await waitFor(() =>
      expect(mocks.rejectPendingMigrations).toHaveBeenCalledWith("app-1"),
    );
    expect(mocks.setPendingMigrationApproval).toHaveBeenCalledWith(null);
    expect(mocks.triggerReload).not.toHaveBeenCalled();
  });

  it("shows an inline error when approval fails", async () => {
    mocks.approvePendingMigrations.mockRejectedValueOnce(new Error("Server refused"));
    render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Server refused");
    expect(mocks.setPendingMigrationApproval).not.toHaveBeenCalled();
  });

  it("uses addRequiredColumn for destructive add_column", () => {
    mockStore.pendingMigrationApproval = {
      appId: "app-1",
      summary: {
        databaseExists: true,
        destructive: true,
        pending: [
          {
            id: "0001_required",
            sql: "ALTER TABLE users ADD COLUMN email TEXT NOT NULL;",
            destructive: true,
            changes: [
              {
                kind: "add_column",
                destructive: true,
                summaryKey: "db.migrationApproval.change.addRequiredColumn",
                params: { table: "users", column: "email" },
                sql: "ALTER TABLE users ADD COLUMN email TEXT NOT NULL;",
              },
            ],
          },
        ],
      },
    };
    render(<MigrationApprovalDialog />);
    expect(screen.getByText("Add required column email to users")).toBeInTheDocument();
  });

  it("uses NoCount wording without count when rowsAffected is null", () => {
    mockStore.pendingMigrationApproval = {
      appId: "app-1",
      summary: {
        databaseExists: true,
        destructive: true,
        pending: [
          {
            id: "0001_nocount",
            sql: "DELETE FROM users WHERE inactive = 1; UPDATE posts SET archived = 1 WHERE old = 1;",
            destructive: true,
            changes: [
              {
                kind: "delete_rows",
                hasWhere: true,
                destructive: true,
                summaryKey: "db.migrationApproval.change.deleteRowsWhere",
                params: { table: "users" },
                rowsAffected: null,
                sql: "DELETE FROM users WHERE inactive = 1;",
              },
              {
                kind: "update_rows",
                hasWhere: true,
                destructive: true,
                summaryKey: "db.migrationApproval.change.updateRowsWhere",
                params: { table: "posts" },
                rowsAffected: null,
                sql: "UPDATE posts SET archived = 1 WHERE old = 1;",
              },
            ],
          },
        ],
      },
    };
    render(<MigrationApprovalDialog />);
    expect(screen.getByText("Delete some rows from users")).toBeInTheDocument();
    expect(screen.getByText("Change some rows in posts")).toBeInTheDocument();
    expect(screen.queryByText("UNEXPECTED_COUNT")).not.toBeInTheDocument();
  });

  it("refreshes the summary and shows changed notice on 409 MigrationApprovalChangedError", async () => {
    const updated: PendingMigrationSummary = {
      databaseExists: true,
      destructive: true,
      pending: [
        {
          id: "0002_new",
          sql: "DROP TABLE old_items;",
          destructive: true,
          changes: [
            {
              kind: "drop_table",
              destructive: true,
              summaryKey: "db.migrationApproval.change.dropTable",
              params: { table: "old_items" },
              sql: "DROP TABLE old_items;",
            },
          ],
        },
      ],
    };
    mocks.approvePendingMigrations.mockRejectedValueOnce(
      new mocks.MigrationApprovalChangedError("pending migrations changed", updated),
    );
    const { rerender } = render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Show SQL" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The proposed changes were updated.",
    );
    expect(mocks.setPendingMigrationApproval).toHaveBeenCalledWith({
      appId: "app-1",
      summary: updated,
    });
    expect(screen.queryByText(/ALTER TABLE users/)).not.toBeInTheDocument();
    mockStore.pendingMigrationApproval = { appId: "app-1", summary: updated };
    rerender(<MigrationApprovalDialog />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The proposed changes were updated.",
    );
  });

  it("resets local error and SQL disclosure when a new approval arrives", async () => {
    mocks.approvePendingMigrations.mockRejectedValueOnce(new Error("Server refused"));
    const { rerender } = render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Show SQL" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Server refused");

    mockStore.pendingMigrationApproval = {
      ...approval,
      summary: {
        ...approval.summary,
        pending: [
          {
            ...approval.summary.pending[0],
            id: "0003_another",
            sql: "ALTER TABLE users ADD COLUMN phone TEXT;",
          },
        ],
      },
    };
    rerender(<MigrationApprovalDialog />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/ALTER TABLE users/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show SQL" })).toBeInTheDocument();
  });

  it("refreshes the dialog on 409 when the same migration id has different SQL", async () => {
    const updated: PendingMigrationSummary = {
      ...approval.summary,
      pending: [
        {
          ...approval.summary.pending[0],
          sql: "ALTER TABLE users DROP COLUMN email;",
          destructive: true,
          changes: [
            {
              kind: "drop_column",
              destructive: true,
              summaryKey: "db.migrationApproval.change.dropColumn",
              params: { table: "users", column: "email" },
              sql: "ALTER TABLE users DROP COLUMN email;",
            },
          ],
        },
      ],
    };
    mocks.approvePendingMigrations.mockRejectedValueOnce(
      new mocks.MigrationApprovalChangedError(
        "pending migrations changed",
        updated,
        "PENDING_MIGRATIONS_CHANGED",
      ),
    );
    const { rerender } = render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Show SQL" }));
    expect(screen.getByText(/-- 0001_add_email/)).toHaveTextContent("ADD COLUMN email TEXT");

    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The proposed changes were updated.",
    );
    expect(mocks.setPendingMigrationApproval).toHaveBeenCalledWith({
      appId: "app-1",
      summary: updated,
    });

    mockStore.pendingMigrationApproval = { appId: "app-1", summary: updated };
    rerender(<MigrationApprovalDialog />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The proposed changes were updated.",
    );
    expect(screen.queryByText(/ADD COLUMN email TEXT/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show SQL" }));
    expect(screen.getByText(/-- 0001_add_email/)).toHaveTextContent("DROP COLUMN email");
  });

  it("resets error and SQL disclosure when a subsequent 409 keeps the same id and SQL length", async () => {
    const baseSql = approval.summary.pending[0].sql;
    const firstUpdatedSql = baseSql.replace("email", "phone");
    const secondUpdatedSql = baseSql.replace("email", "owner");
    expect(firstUpdatedSql).toHaveLength(baseSql.length);
    expect(secondUpdatedSql).toHaveLength(baseSql.length);

    const makeSummary = (sql: string): PendingMigrationSummary => ({
      databaseExists: true,
      destructive: false,
      pending: [
        {
          id: "0001_add_email",
          sql,
          destructive: false,
          changes: [
            {
              kind: "add_column",
              destructive: false,
              summaryKey: "db.migrationApproval.change.addColumn",
              params: { table: "users", column: "updated" },
              sql,
            },
          ],
        },
      ],
    });
    const updated = makeSummary(firstUpdatedSql);
    mocks.approvePendingMigrations.mockRejectedValueOnce(
      new mocks.MigrationApprovalChangedError(
        "pending migrations changed",
        updated,
        "PENDING_MIGRATIONS_CHANGED",
      ),
    );

    const { rerender } = render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The proposed changes were updated.",
    );
    mockStore.pendingMigrationApproval = { appId: "app-1", summary: updated };
    rerender(<MigrationApprovalDialog />);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The proposed changes were updated.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Show SQL" }));
    expect(screen.getByText(/-- 0001_add_email/)).toHaveTextContent("phone");

    mockStore.pendingMigrationApproval = {
      appId: "app-1",
      summary: makeSummary(secondUpdatedSql),
    };
    rerender(<MigrationApprovalDialog />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(/ALTER TABLE users/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show SQL" })).toBeInTheDocument();
  });

  it("disables Apply when inspection failed while keeping Reject enabled", () => {
    mockStore.pendingMigrationApproval = {
      appId: "app-1",
      summary: {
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
      },
    };
    render(<MigrationApprovalDialog />);
    expect(screen.getAllByText("Could not check changes").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Apply changes" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Don't apply" })).toBeEnabled();
  });

  it("shows the inspect-failed explanation without updating the summary on MIGRATION_INSPECT_FAILED", async () => {
    mocks.approvePendingMigrations.mockRejectedValueOnce(
      new mocks.MigrationApprovalChangedError(
        "Migration inspection failed",
        null,
        "MIGRATION_INSPECT_FAILED",
      ),
    );
    render(<MigrationApprovalDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Apply changes" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not check changes");
    expect(screen.queryByText("The proposed changes were updated.")).not.toBeInTheDocument();
    expect(mocks.setPendingMigrationApproval).not.toHaveBeenCalled();
  });
});
