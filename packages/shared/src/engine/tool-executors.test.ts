import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock all dependencies ──────────────────────────────────────────────────────

const isDesktopEnvMock = vi.hoisted(() => vi.fn(() => false));
vi.mock("../lib/platform", () => ({ isDesktopEnv: isDesktopEnvMock }));

vi.mock("../lib/storage-opfs", () => ({
  readAppFile: vi.fn(),
  writeAppFile: vi.fn(),
  deleteAppFile: vi.fn(),
  listAppFiles: vi.fn(),
}));

vi.mock("../lib/storage", () => ({
  saveChatHistory: vi.fn(),
  getChatHistory: vi.fn(),
  getSetting: vi.fn(),
  setSetting: vi.fn(),
}));

// html2canvas and pixelmatch are only used by takeScreenshot — not tested here,
// but we provide mocks to prevent import errors if any side-effect loads them.
vi.mock("html2canvas", () => ({ default: vi.fn() }));
vi.mock("pixelmatch", () => ({ default: vi.fn() }));

// ── Imports (after vi.mock) ────────────────────────────────────────────────────

import {
  setAppId,
  getAppId,
  readFile,
  listFiles,
  applyArtifact,
  createCheckpoint,
  listCheckpoints,
  deleteCheckpointsAfter,
  persistChatHistory,
  loadChatHistory,
} from "./tool-executors";

import { readAppFile, writeAppFile, listAppFiles } from "../lib/storage-opfs";
import { saveChatHistory, getChatHistory, getSetting, setSetting } from "../lib/storage";
import { DESKTOP_CRUD_TEMPLATE_ERROR } from "./tool-executors";

// ── Tests ──────────────────────────────────────────────────────────────────────

beforeEach(() => {
  isDesktopEnvMock.mockReturnValue(false);
});

describe("setAppId / getAppId", () => {
  beforeEach(() => {
    // Reset to empty string
    setAppId("");
  });

  it("starts with empty app ID", () => {
    expect(getAppId()).toBe("");
  });

  it("setAppId sets the app ID", () => {
    setAppId("my-app");
    expect(getAppId()).toBe("my-app");
  });

  it("setAppId overwrites previous ID", () => {
    setAppId("first");
    setAppId("second");
    expect(getAppId()).toBe("second");
  });
});

describe("readFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppId("test-app");
  });

  it("reads a file by resolving @/ alias to src/", async () => {
    vi.mocked(readAppFile).mockResolvedValue("file content");

    const content = await readFile("@/App.tsx");

    expect(content).toBe("file content");
    expect(readAppFile).toHaveBeenCalledWith("test-app", "src/App.tsx");
  });

  it("reads a file with relative path unchanged when no @/ prefix", async () => {
    vi.mocked(readAppFile).mockResolvedValue("config content");

    const content = await readFile("config.json");

    expect(content).toBe("config content");
    expect(readAppFile).toHaveBeenCalledWith("test-app", "config.json");
  });

  it("throws when file is not found (returns null)", async () => {
    vi.mocked(readAppFile).mockResolvedValue(null);

    await expect(readFile("missing.ts")).rejects.toThrow("File not found");
  });

  it("throws when no app is selected", async () => {
    setAppId("");
    await expect(readFile("test.ts")).rejects.toThrow("No app selected");
  });
});

describe("listFiles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppId("test-app");
  });

  it("lists files for the current app", async () => {
    const mockFiles = [
      { path: "src/App.tsx", size: 500, lastModified: "2024-01-01", isDirectory: false },
      { path: "src/utils.ts", size: 200, lastModified: "2024-01-02", isDirectory: false },
    ];
    vi.mocked(listAppFiles).mockResolvedValue(mockFiles);

    const result = await listFiles();

    expect(result).toEqual(mockFiles);
    expect(listAppFiles).toHaveBeenCalledWith("test-app");
  });

  it("returns empty array when no app is selected", async () => {
    setAppId("");

    const result = await listFiles();

    expect(result).toEqual([]);
    expect(listAppFiles).not.toHaveBeenCalled();
  });
});

describe("createCheckpoint", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppId("test-app");
  });

  it("creates a checkpoint and returns its ID", async () => {
    vi.mocked(listAppFiles).mockResolvedValue([
      { path: "src/main.ts", size: 100, lastModified: "2024-01-01", isDirectory: false },
    ]);
    vi.mocked(readAppFile).mockResolvedValue("console.log('hello');");
    vi.mocked(getSetting).mockResolvedValue({});
    vi.mocked(setSetting).mockResolvedValue(undefined);

    const id = await createCheckpoint("test-app", "cp-1");

    expect(id).toBe("cp-1");
    expect(listAppFiles).toHaveBeenCalledWith("test-app");
    expect(readAppFile).toHaveBeenCalledWith("test-app", "src/main.ts");
    expect(getSetting).toHaveBeenCalledWith("deskspawn_checkpoints");
    expect(setSetting).toHaveBeenCalledWith("deskspawn_checkpoints", expect.any(Object));
  });

  it("skips directory entries when building snapshot", async () => {
    vi.mocked(listAppFiles).mockResolvedValue([
      { path: "node_modules", size: 0, lastModified: "2024-01-01", isDirectory: true },
      { path: "src/main.ts", size: 100, lastModified: "2024-01-01", isDirectory: false },
    ]);
    vi.mocked(readAppFile).mockResolvedValue("content");
    vi.mocked(getSetting).mockResolvedValue({});
    vi.mocked(setSetting).mockResolvedValue(undefined);

    await createCheckpoint("test-app", "cp-2");

    // Should only read the non-directory file
    expect(readAppFile).toHaveBeenCalledTimes(1);
    expect(readAppFile).toHaveBeenCalledWith("test-app", "src/main.ts");
  });

  it("merges with existing checkpoints", async () => {
    vi.mocked(listAppFiles).mockResolvedValue([
      { path: "src/main.ts", size: 100, lastModified: "2024-01-01", isDirectory: false },
    ]);
    vi.mocked(readAppFile).mockResolvedValue("content");
    vi.mocked(getSetting).mockResolvedValue({
      "existing-cp": {
        id: "existing-cp",
        appId: "other-app",
        createdAt: "2024-01-01T00:00:00.000Z",
        files: {},
      },
    });
    vi.mocked(setSetting).mockResolvedValue(undefined);

    await createCheckpoint("test-app", "cp-new");

    const saved = vi.mocked(setSetting).mock.calls[0][1] as Record<string, any>;
    expect(saved["existing-cp"]).toBeDefined();
    expect(saved["cp-new"]).toBeDefined();
  });

  it("throws when no app ID is provided and none is set", async () => {
    setAppId("");
    await expect(createCheckpoint("")).rejects.toThrow("No app selected");
  });
});

describe("listCheckpoints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns checkpoints filtered by app ID, sorted by date", async () => {
    vi.mocked(getSetting).mockResolvedValue({
      "cp-a": { id: "cp-a", appId: "app-1", createdAt: "2024-01-03T00:00:00.000Z", files: {} },
      "cp-b": { id: "cp-b", appId: "app-1", createdAt: "2024-01-01T00:00:00.000Z", files: {} },
      "cp-c": { id: "cp-c", appId: "app-2", createdAt: "2024-01-02T00:00:00.000Z", files: {} },
    });

    const result = await listCheckpoints("app-1");

    expect(result).toHaveLength(2);
    // Sorted ascending: cp-b (Jan 1), cp-a (Jan 3)
    expect(result[0].id).toBe("cp-b");
    expect(result[1].id).toBe("cp-a");
    expect(result[0].createdAt).toBeInstanceOf(Date);
  });

  it("returns empty array when no checkpoints exist", async () => {
    vi.mocked(getSetting).mockResolvedValue({});
    const result = await listCheckpoints("app-1");
    expect(result).toEqual([]);
  });
});

describe("deleteCheckpointsAfter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("deletes checkpoints created after the given (keep) checkpoint", async () => {
    const checkpoints = {
      "cp-1": { id: "cp-1", appId: "app-1", createdAt: "2024-01-01T00:00:00.000Z", files: {} },
      "cp-2": { id: "cp-2", appId: "app-1", createdAt: "2024-01-02T00:00:00.000Z", files: {} },
      "cp-3": { id: "cp-3", appId: "app-1", createdAt: "2024-01-03T00:00:00.000Z", files: {} },
    };
    vi.mocked(getSetting).mockResolvedValue(checkpoints);
    vi.mocked(setSetting).mockResolvedValue(undefined);

    await deleteCheckpointsAfter("app-1", "cp-2");

    // Should keep cp-1 and cp-2, delete cp-3 (created after cp-2)
    const saved = vi.mocked(setSetting).mock.calls[0][1] as Record<string, any>;
    expect(saved["cp-1"]).toBeDefined();
    expect(saved["cp-2"]).toBeDefined();
    expect(saved["cp-3"]).toBeUndefined();
  });

  it("does nothing if the keep checkpoint ID is not found", async () => {
    const checkpoints = {
      "cp-1": { id: "cp-1", appId: "app-1", createdAt: "2024-01-01T00:00:00.000Z", files: {} },
    };
    vi.mocked(getSetting).mockResolvedValue(checkpoints);
    vi.mocked(setSetting).mockResolvedValue(undefined);

    await deleteCheckpointsAfter("app-1", "nonexistent");

    expect(setSetting).not.toHaveBeenCalled();
  });

  it("only affects checkpoints for the specified app", async () => {
    const checkpoints = {
      "cp-a": { id: "cp-a", appId: "app-1", createdAt: "2024-01-01T00:00:00.000Z", files: {} },
      "cp-b": { id: "cp-b", appId: "app-1", createdAt: "2024-01-02T00:00:00.000Z", files: {} },
      "cp-other": { id: "cp-other", appId: "app-2", createdAt: "2024-01-03T00:00:00.000Z", files: {} },
    };
    vi.mocked(getSetting).mockResolvedValue(checkpoints);
    vi.mocked(setSetting).mockResolvedValue(undefined);

    await deleteCheckpointsAfter("app-1", "cp-a");

    const saved = vi.mocked(setSetting).mock.calls[0][1] as Record<string, any>;
    expect(saved["cp-a"]).toBeDefined();
    expect(saved["cp-b"]).toBeUndefined(); // deleted (after cp-a)
    expect(saved["cp-other"]).toBeDefined(); // different app, untouched
  });
});

describe("persistChatHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("saves chat messages to storage", async () => {
    vi.mocked(saveChatHistory).mockResolvedValue(undefined);

    const messages = [{ role: "user", content: "Hello" }];
    const ok = await persistChatHistory("app-1", messages);

    expect(ok).toBe(true);
    expect(saveChatHistory).toHaveBeenCalledWith("app-1", messages);
  });

  it("returns false (does not throw) when storage save fails", async () => {
    // 内容は直前のテストと異なるものにする（同一内容はスキップされるため）
    vi.mocked(saveChatHistory).mockRejectedValue(new Error("disk full"));

    const ok = await persistChatHistory("app-1", [{ role: "user", content: "Hello-fail" }]);

    expect(ok).toBe(false);
  });

  it("skips saving when content is identical to the last successful save", async () => {
    vi.mocked(saveChatHistory).mockResolvedValue(undefined);

    const messages = [{ role: "user", content: "dup-check" }];
    await persistChatHistory("app-dup", messages);
    await persistChatHistory("app-dup", messages);

    expect(saveChatHistory).toHaveBeenCalledTimes(1);
  });

  it("saves again when content changed", async () => {
    vi.mocked(saveChatHistory).mockResolvedValue(undefined);

    await persistChatHistory("app-dup", [{ role: "user", content: "v1" }]);
    await persistChatHistory("app-dup", [{ role: "user", content: "v2" }]);

    expect(saveChatHistory).toHaveBeenCalledTimes(2);
  });

  it("does not cache failed saves (retries on next call)", async () => {
    vi.mocked(saveChatHistory)
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValueOnce(undefined);

    const messages = [{ role: "user", content: "retry-check" }];
    const first = await persistChatHistory("app-retry", messages);
    const second = await persistChatHistory("app-retry", messages);

    expect(first).toBe(false);
    expect(second).toBe(true);
    expect(saveChatHistory).toHaveBeenCalledTimes(2);
  });
});

describe("loadChatHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads chat messages from storage", async () => {
    const storedMessages = [{ role: "user", content: "Hello" }];
    vi.mocked(getChatHistory).mockResolvedValue(storedMessages);

    const result = await loadChatHistory("app-1");

    expect(result).toEqual(storedMessages);
    expect(getChatHistory).toHaveBeenCalledWith("app-1");
  });

  it("returns empty array when no history exists", async () => {
    vi.mocked(getChatHistory).mockResolvedValue([]);

    const result = await loadChatHistory("app-empty");

    expect(result).toEqual([]);
  });
});

// ── Security guard hints ─────────────────────────────────────────────────────

describe("applyArtifact security guard messages", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppId("test-app");
  });

  function apply(filePath: string, content: string) {
    return applyArtifact({
      actions: [{ type: "file", mode: "file", filePath, content }],
    } as any);
  }

  it("includes an actionable hint for .innerHTML", async () => {
    const result = await apply("src/App.tsx", 'const html = "<b>x</b>".innerHTML;');

    expect(result.success).toBe(false);
    const errors = (result.errors || []).join(" ");
    expect(errors).toContain("Security check failed for src/App.tsx");
    expect(errors).toContain(".innerHTML");
    expect(errors.toLowerCase()).toContain("textcontent");
  });

  it("includes an actionable hint for eval(", async () => {
    const result = await apply("src/eval.ts", "const run = () => eval('1+1');");

    expect(result.success).toBe(false);
    const errors = (result.errors || []).join(" ");
    expect(errors).toContain("Security check failed for src/eval.ts");
    expect(errors).toContain("eval(");
    expect(errors.toLowerCase()).toContain("dynamic evaluation");
  });

  it("includes an actionable hint for process spawning patterns", async () => {
    const result = await apply(
      "src/spawn.ts",
      'import { spawn } from "child_process";\nspawn("ls");',
    );

    expect(result.success).toBe(false);
    const errors = (result.errors || []).join(" ");
    expect(errors).toContain("child_process");
    expect(errors).toContain("spawn(");
    expect(errors.toLowerCase()).toContain("cannot spawn processes");
  });

  it("does not flag safe code", async () => {
    vi.mocked(readAppFile).mockResolvedValue(null);
    const result = await apply("src/App.tsx", "export const App = () => <div>hello</div>;");

    expect(result.success).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

// ── CRUD template action is stack-aware (crud is web-only) ─────────────────────

describe("applyArtifact crud template by stack", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setAppId("test-app");
  });

  function applyTemplate() {
    return applyArtifact({
      actions: [{
        type: "template",
        template: "crud",
        tableName: "task",
        columns: [{ name: "title", sqlType: "TEXT", nullable: false }],
      }],
    } as any);
  }

  it("generates getStorage() hooks on the web stack", async () => {
    const result = await applyTemplate();

    expect(result.success).toBe(true);
    expect(writeAppFile).toHaveBeenCalledWith(
      "test-app",
      "src/hooks/useTask.ts",
      expect.stringContaining('import { getStorage } from "../lib/storage"'),
    );
    expect(writeAppFile).toHaveBeenCalledWith(
      "test-app",
      "src/hooks/useTask.ts",
      expect.stringContaining("getStorage().getAll<Task>(COLLECTION)"),
    );
  });

  it("rejects the crud template on desktop with actionable guidance", async () => {
    isDesktopEnvMock.mockReturnValue(true);

    const result = await applyTemplate();

    expect(result.success).toBe(false);
    expect(result.filesChanged).toEqual([]);
    const errors = (result.errors || []).join(" ");
    expect(errors).toContain(DESKTOP_CRUD_TEMPLATE_ERROR);
    expect(errors).toContain("web-only");
    expect(errors).toContain("src/lib/db.ts");
    expect(errors).toContain("REST resource per entity");
    expect(writeAppFile).not.toHaveBeenCalled();
  });
});


