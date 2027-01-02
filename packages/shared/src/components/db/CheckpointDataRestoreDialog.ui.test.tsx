import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CheckpointDataRestoreDialog } from "./CheckpointDataRestoreDialog";
import type { CheckpointRestoreResponse } from "../../lib/db-safety";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>): string => {
      const translations: Record<string, string> = {
        "checkpoint.dbDiverged.title": "Restore the database to this point?",
        "checkpoint.dbDiverged.body": "This point used an older database design.",
        "checkpoint.dbDiverged.lostRows": "{{count}} rows added since then will be lost",
        "checkpoint.dbDiverged.changedRows": "{{count}} changed rows will go back",
        "checkpoint.dbDiverged.restoredRows": "{{count}} deleted rows will come back",
        "checkpoint.dbDiverged.droppedTable": "Table {{table}} ({{count}} rows) will be removed",
        "checkpoint.dbDiverged.countOnly": "Approximate counts for {{table}}",
        "checkpoint.dbDiverged.backupNote": "A backup is saved automatically.",
        "checkpoint.dbDiverged.noSnapshotTitle": "Only the app code will be restored",
        "checkpoint.dbDiverged.noSnapshot": "No saved copy of the data exists.",
        "checkpoint.dbDiverged.continue": "Continue",
        "checkpoint.dbDiverged.restoreData": "Restore data too",
        "checkpoint.dbDiverged.keepData": "Keep current data",
        "checkpoint.dbDiverged.keepWarning": "The older app design may show errors.",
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

const diverged: CheckpointRestoreResponse = {
  dbState: "diverged",
  dbRestored: false,
  checkpointMigrations: ["0001_init"],
  currentMigrations: ["0001_init", "0002_delete"],
  snapshotAvailable: true,
  impact: {
    totalLost: 4,
    totalChanged: 2,
    totalRestored: 1,
    droppedTables: [{ table: "archived", rows: 9 }],
    tables: [
      { table: "users", rowsLost: 4, rowsRestored: 1, rowsChanged: 2, countOnly: false },
      { table: "logs", rowsLost: 0, rowsRestored: 0, rowsChanged: 0, countOnly: true },
    ],
  },
};

describe("CheckpointDataRestoreDialog", () => {
  it("renders impact counts, dropped table and countOnly lines, and calls handlers once", () => {
    const onRestore = vi.fn();
    const onKeep = vi.fn();
    render(
      <CheckpointDataRestoreDialog
        result={diverged}
        onRestore={onRestore}
        onKeep={onKeep}
      />,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("4 rows added since then will be lost")).toBeInTheDocument();
    expect(screen.getByText("2 changed rows will go back")).toBeInTheDocument();
    expect(screen.getByText("1 deleted rows will come back")).toBeInTheDocument();
    expect(screen.getByText("Table archived (9 rows) will be removed")).toBeInTheDocument();
    expect(screen.getByText("Approximate counts for logs")).toBeInTheDocument();
    expect(screen.getByText("A backup is saved automatically.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Restore data too" }));
    fireEvent.click(screen.getByRole("button", { name: "Keep current data" }));
    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onKeep).toHaveBeenCalledTimes(1);
  });

  it("shows the informational title and only the Continue button when no snapshot exists", () => {
    const onRestore = vi.fn();
    const onKeep = vi.fn();
    render(
      <CheckpointDataRestoreDialog
        result={{ ...diverged, snapshotAvailable: false }}
        onRestore={onRestore}
        onKeep={onKeep}
      />,
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("Only the app code will be restored");
    expect(screen.getByText("No saved copy of the data exists.")).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    const continueButton = screen.getByRole("button", { name: "Continue" });
    fireEvent.click(continueButton);
    expect(onKeep).toHaveBeenCalledTimes(1);
    expect(onRestore).not.toHaveBeenCalled();
    expect(screen.queryByText("A backup is saved automatically.")).not.toBeInTheDocument();
    expect(screen.queryByText("The older app design may show errors.")).not.toBeInTheDocument();
    expect(screen.queryByText(/rows added since/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restore data too" })).not.toBeInTheDocument();
  });

  it("disables the Continue button while busy when no snapshot exists", () => {
    render(
      <CheckpointDataRestoreDialog
        result={{ ...diverged, snapshotAvailable: false }}
        busy
        onRestore={vi.fn()}
        onKeep={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });

  it("shows backupNote but no counts when impact is null", () => {
    render(
      <CheckpointDataRestoreDialog
        result={{ ...diverged, impact: null }}
        onRestore={vi.fn()}
        onKeep={vi.fn()}
      />,
    );
    expect(screen.getByText("A backup is saved automatically.")).toBeInTheDocument();
    expect(screen.queryByText(/rows added since/)).not.toBeInTheDocument();
  });

  it("disables buttons while busy", () => {
    render(
      <CheckpointDataRestoreDialog
        result={diverged}
        busy
        onRestore={vi.fn()}
        onKeep={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Restore data too" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Keep current data" })).toBeDisabled();
  });
});
