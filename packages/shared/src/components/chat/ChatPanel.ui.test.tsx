import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef } from "react";
import { ChatPanel } from "./ChatPanel";
import { useAppStore } from "../../store/useAppStore";
import type { CheckpointRestoreResponse } from "../../lib/db-safety";

const mocks = vi.hoisted(() => ({
  restoreCheckpoint: vi.fn(),
  applyCheckpointDataRestore: vi.fn(),
  getMessageCountForCheckpoint: vi.fn(),
  startGeneration: vi.fn(),
  handleStop: vi.fn(),
  triggerReload: vi.fn(),
  updateMessage: vi.fn(),
  truncateMessages: vi.fn(),
  setVisibleMessageCount: vi.fn(),
  fetchCheckpoints: vi.fn(),
  setCurrentCheckpointIndex: vi.fn(),
  addMessage: vi.fn(),
  setWorkspaceReady: vi.fn(),
  setAgentStatus: vi.fn(),
  fetchChatHistory: vi.fn(),
}));

const lastChatMessageProps: Array<Record<string, unknown>> = [];

vi.mock("../../store/useAppStore", () => {
  const state = {
    messages: [
      { id: "msg-1", role: "user", content: "Original prompt", timestamp: 1 },
      { id: "msg-2", role: "assistant", content: "Response", timestamp: 2, checkpointId: "cp-1" },
      { id: "msg-3", role: "user", content: "Follow up", timestamp: 3 },
    ],
    visibleMessageCount: -1,
    checkpoints: [{ id: "cp-1", createdAt: "2026-01-01T00:00:00Z" }],
    currentCheckpointIndex: 0,
    agentStatus: "idle",
    saveFailed: false,
    aiConfig: null,
    currentAppId: "app-1",
    apps: [],
    appSwitching: false,
    initialized: true,
    logPanelOpenCount: 0,
    fetchChatHistory: mocks.fetchChatHistory,
    triggerReload: mocks.triggerReload,
    updateMessage: mocks.updateMessage,
    truncateMessages: mocks.truncateMessages,
    setVisibleMessageCount: mocks.setVisibleMessageCount,
    fetchCheckpoints: mocks.fetchCheckpoints,
    setCurrentCheckpointIndex: mocks.setCurrentCheckpointIndex,
    addMessage: mocks.addMessage,
    setWorkspaceReady: mocks.setWorkspaceReady,
    setAgentStatus: mocks.setAgentStatus,
  };
  return {
    useAppStore: Object.assign(
      (selector: (s: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

vi.mock("./ChatMessage", () => ({
  ChatMessage: (props: Record<string, unknown>) => {
    lastChatMessageProps.push(props);
    const msg = props.message as { id: string; role: string };
    return (
      <div>
        <span>{msg.id}</span>
        {props.onEdit ? (
          <button type="button" onClick={() => void (props.onEdit as (id: string, content: string) => Promise<void>)(msg.id, "edited")}>
            Edit {msg.id}
          </button>
        ) : null}
      </div>
    );
  },
}));

vi.mock("./ChatInput", () => ({
  ChatInput: () => <div data-testid="chat-input" />,
}));

vi.mock("../ui/scroll-area", () => ({
  ScrollArea: forwardRef<HTMLDivElement, { children?: React.ReactNode }>(
    ({ children }, ref) => <div ref={ref}>{children}</div>,
  ),
}));

vi.mock("./StepLogPanel", () => ({ StepLogPanel: () => null }));
vi.mock("./PhaseDetailPanel", () => ({ PhaseDetailPanel: () => null }));

vi.mock("../../hooks/useChatStream", () => ({
  useChatStream: () => ({
    liveStepLogs: [],
    phaseOutputs: {},
    rateLimitInfo: null,
    startGeneration: mocks.startGeneration,
    handleStop: mocks.handleStop,
  }),
}));

vi.mock("../../lib/preview", () => ({
  previewManager: {
    onStateChange: (listener: (state: { status: string }) => void) => {
      listener({ status: "idle" });
      return () => undefined;
    },
  },
}));

vi.mock("../../lib/checkpoint-utils", () => ({
  getMessageCountForCheckpoint: mocks.getMessageCountForCheckpoint,
  restoreCheckpoint: mocks.restoreCheckpoint,
}));

vi.mock("../../engine/tool-executors", () => ({
  applyCheckpointDataRestore: mocks.applyCheckpointDataRestore,
  restoreCheckpoint: mocks.restoreCheckpoint,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>): string => {
      const translations: Record<string, string> = {
        "chat.title": "Chat",
        "chat.checkpointDataRestoreFailed": "Failed to restore the database. {{error}}",
        "chat.checkpointRestoreFailed": "Failed to restore checkpoint. {{error}}",
        "checkpoint.dbDiverged.title": "Restore the database to this point?",
        "checkpoint.dbDiverged.body": "This point used an older database design.",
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
    totalLost: 2,
    totalChanged: 0,
    totalRestored: 0,
    droppedTables: [],
    tables: [],
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
  lastChatMessageProps.length = 0;
  mocks.restoreCheckpoint.mockResolvedValue(diverged);
  mocks.applyCheckpointDataRestore.mockResolvedValue(diverged);
  mocks.getMessageCountForCheckpoint.mockReturnValue(1);
  mocks.startGeneration.mockResolvedValue(undefined);
  mocks.fetchCheckpoints.mockResolvedValue(undefined);
});

function renderPanel() {
  const result = render(<ChatPanel />);
  return result;
}

async function startEdit() {
  renderPanel();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Edit msg-3" }));
  });
  await screen.findByRole("button", { name: "Keep current data" });
}

describe("ChatPanel checkpoint data restore flow", () => {
  it("keeps current data and continues the edit", async () => {
    await startEdit();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Keep current data" }));
    });
    await waitFor(() => expect(mocks.startGeneration).toHaveBeenCalledTimes(1));
    expect(mocks.applyCheckpointDataRestore).not.toHaveBeenCalled();
    expect(mocks.updateMessage).toHaveBeenCalledWith("msg-3", { content: "edited" });
    expect(mocks.triggerReload).toHaveBeenCalled();
    expect(mocks.truncateMessages).toHaveBeenCalledWith(3);
    expect(mocks.fetchCheckpoints).toHaveBeenCalled();
    expect(mocks.addMessage).not.toHaveBeenCalled();
  });

  it("applies checkpoint data restore and continues the edit", async () => {
    await startEdit();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Restore data too" }));
    });
    await waitFor(() =>
      expect(mocks.applyCheckpointDataRestore).toHaveBeenCalledWith("app-1", "cp-1"),
    );
    await waitFor(() => expect(mocks.startGeneration).toHaveBeenCalledTimes(1));
    expect(mocks.updateMessage).toHaveBeenCalledWith("msg-3", { content: "edited" });
    expect(mocks.triggerReload).toHaveBeenCalled();
  });

  it("shows the failure message and aborts when the data restore API fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.applyCheckpointDataRestore.mockRejectedValueOnce(new Error("disk failure"));
    await startEdit();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Restore data too" }));
    });
    await waitFor(() => expect(mocks.addMessage).toHaveBeenCalledTimes(1));
    expect(mocks.addMessage.mock.calls[0][0]).toMatchObject({ role: "assistant" });
    expect(mocks.addMessage.mock.calls[0][0].content).toContain(
      "Failed to restore the database. disk failure",
    );
    expect(mocks.startGeneration).not.toHaveBeenCalled();
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.setWorkspaceReady).toHaveBeenCalledWith(true);
    warn.mockRestore();
  });

  it("resolves the pending choice on unmount without hanging", async () => {
    const { unmount } = renderPanel();
    let editPromise: Promise<void> | undefined;
    await act(async () => {
      editPromise = (lastChatMessageProps.find(
        (props) => (props.message as { id: string }).id === "msg-3",
      )!.onEdit as (id: string, content: string) => Promise<void>)("msg-3", "edited");
    });
    expect(screen.getByRole("button", { name: "Keep current data" })).toBeInTheDocument();

    unmount();
    const timeout = new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 1000));
    expect(await Promise.race([editPromise!.then(() => "resolved"), timeout])).toBe("resolved");
    expect(mocks.startGeneration).not.toHaveBeenCalled();
    expect(mocks.updateMessage).not.toHaveBeenCalled();
    expect(mocks.triggerReload).not.toHaveBeenCalled();
  });

  it("returns error instead of claiming restored when no app id is available", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const storeState = useAppStore.getState() as unknown as { currentAppId: string | null };
    storeState.currentAppId = null;
    try {
      await startEdit();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Restore data too" }));
      });
      await waitFor(() => expect(mocks.addMessage).toHaveBeenCalledTimes(1));
      expect(mocks.addMessage.mock.calls[0][0].content).toContain(
        "Failed to restore the database. No active app id",
      );
      expect(mocks.applyCheckpointDataRestore).not.toHaveBeenCalled();
      expect(mocks.startGeneration).not.toHaveBeenCalled();
      expect(mocks.updateMessage).not.toHaveBeenCalled();
    } finally {
      storeState.currentAppId = "app-1";
      warn.mockRestore();
    }
  });
});
