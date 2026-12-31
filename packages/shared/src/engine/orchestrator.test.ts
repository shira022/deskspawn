import { describe, it, expect, vi, beforeEach } from "vitest";

// ── Mock all dependencies ──────────────────────────────────────────────────────

vi.mock("ai", () => ({
  generateText: vi.fn(),
  tool: vi.fn((definition: unknown) => definition),
}));

vi.mock("./step-limits", () => ({
  StepManager: vi.fn().mockImplementation(function () {
    return {
      recordStep: vi.fn(),
      getProgress: vi.fn(() => ({ step: 1, maxSteps: 5 })),
      shouldStop: vi.fn(() => false),
      canAutoContinue: vi.fn(() => false),
      prepareForContinuation: vi.fn(),
      getFinalState: vi.fn(() => ({
        step: 1,
        maxSteps: 5,
        hitLimit: false,
        stoppedReason: "normal_completion" as const,
        continuationRound: 0,
        maxContinuations: 0,
      })),
      getSuggestion: vi.fn(() => ""),
      stepCount: 0,
      continuationCount: 0,
      maxContinuations: 0,
    };
  }),
}));

vi.mock("./retry", () => ({
  withRateLimitRetry: vi.fn(async (fn: () => unknown) => fn()),
}));

vi.mock("./system-prompts/planner", () => ({
  plannerPrompt: vi.fn(() => "planner system prompt"),
}));

vi.mock("./system-prompts/coder", () => ({
  coderPrompt: vi.fn(() => "coder system prompt"),
}));

vi.mock("./system-prompts/verifier", () => ({
  verifierPrompt: vi.fn(() => "verifier system prompt"),
}));

vi.mock("./system-prompts/visual-qa", () => ({
  visualQAPrompt: vi.fn(() => "visual-qa system prompt"),
}));

// ── Imports (after vi.mock) ────────────────────────────────────────────────────

import {
  getPhaseLabel,
  runWithTriage,
  runPipeline,
  runPhase,
  PIPELINE_TIERS,
  extractAcceptance,
  type PipelineHooks,
} from "./orchestrator";

import { generateText } from "ai";
import i18n from "../lib/i18n";
import type { ModelCompat } from "./model-capabilities";

// ── Helpers ────────────────────────────────────────────────────────────────────

const mockModel = {} as any;
const buildTools = vi.fn(() => ({}));
const controller = new AbortController();

function makeMessages(text: string): Array<Record<string, unknown>> {
  return [{ role: "user", content: text }];
}

function defaultToolOutput(toolName: string): unknown {
  // apply_artifact の成功結果（成功したファイル変更は filesChanged が非空）。
  if (toolName === "apply_artifact") return { success: true, filesChanged: ["src/App.tsx"] };
  return {};
}

function mockTextWithTools(
  text: string,
  toolCalls: Array<{
    toolName: string;
    args?: Record<string, unknown>;
    output?: unknown;
  }> = [],
) {
  (vi.mocked(generateText) as any).mockImplementationOnce(async (opts: any) => {
    if (toolCalls.length > 0) {
      opts?.onStepFinish?.({
        toolCalls: toolCalls.map((tc) => ({ toolName: tc.toolName, args: tc.args ?? {} })),
        toolResults: toolCalls.map((tc) => ({
          toolName: tc.toolName,
          output: tc.output ?? defaultToolOutput(tc.toolName),
        })),
      });
    }
    return { text, usage: { inputTokens: 1, outputTokens: 1 } };
  });
}

function makeAbortError(): Error {
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

function makeCompat(overrides: Partial<ModelCompat> = {}): ModelCompat {
  return {
    protocol: "chat",
    rewriteMaxTokensTo: "max_completion_tokens",
    supportsTemperature: true,
    source: "provider-default",
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe("getPhaseLabel", () => {
  it('returns "Planning & Design" for planner', () => {
    expect(getPhaseLabel("planner")).toBe("Planning & Design");
  });

  it('returns "Code Generation" for coder', () => {
    expect(getPhaseLabel("coder")).toBe("Code Generation");
  });

  it('returns "Error Check & Fix" for verifier', () => {
    expect(getPhaseLabel("verifier")).toBe("Error Check & Fix");
  });

  it('returns "Visual Review" for visual_qa', () => {
    expect(getPhaseLabel("visual_qa")).toBe("Visual Review");
  });
});

describe("PIPELINE_TIERS", () => {
  it("defines a distinct composition for each of the 5 levels", () => {
    expect(PIPELINE_TIERS[1].phases).toEqual(["coder"]);
    expect(PIPELINE_TIERS[2].phases).toEqual(["coder", "verifier"]);
    expect(PIPELINE_TIERS[3].phases).toEqual(["planner", "coder", "verifier"]);
    expect(PIPELINE_TIERS[4].phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
    expect(PIPELINE_TIERS[5].phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
  });

  it("states L4 and L5 differ by fixRounds", () => {
    // L4 / L5 は同一フェーズだが fixRounds の差で区別する
    expect(PIPELINE_TIERS[4].phases).toEqual(PIPELINE_TIERS[5].phases);
    expect(PIPELINE_TIERS[4].fixRounds).toBe(1);
    expect(PIPELINE_TIERS[5].fixRounds).toBe(2);
  });

  it("makes fixRounds level-dependent (0 for L1-L3, 1 for L4, 2 for L5)", () => {
    // visual_qa を含まない L1〜L3 は修正ループに入らないため fixRounds=0。
    expect(PIPELINE_TIERS[1].fixRounds).toBe(0);
    expect(PIPELINE_TIERS[2].fixRounds).toBe(0);
    expect(PIPELINE_TIERS[3].fixRounds).toBe(0);
    expect(PIPELINE_TIERS[4].fixRounds).toBe(1);
    expect(PIPELINE_TIERS[5].fixRounds).toBe(2);
  });

  it("enables dummyDataRegen only for the visual_qa tiers (L4/L5)", () => {
    expect(PIPELINE_TIERS[1].dummyDataRegen).toBe(false);
    expect(PIPELINE_TIERS[2].dummyDataRegen).toBe(false);
    expect(PIPELINE_TIERS[3].dummyDataRegen).toBe(false);
    expect(PIPELINE_TIERS[4].dummyDataRegen).toBe(true);
    expect(PIPELINE_TIERS[5].dummyDataRegen).toBe(true);
  });

  it("produces 5 unique phase+fixRounds+dummyDataRegen compositions", () => {
    const signatures = ([1, 2, 3, 4, 5] as const).map(
      (level) =>
        `${PIPELINE_TIERS[level].phases.join(">")}|${PIPELINE_TIERS[level].fixRounds}|${PIPELINE_TIERS[level].dummyDataRegen}`,
    );
    expect(new Set(signatures).size).toBe(5);
  });
});

describe("runWithTriage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(generateText).mockReset();
  });

  it("L1 dispatches to coder only", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: JSON.stringify({ level: 1, reason: "Typo fix" }),
    } as any);
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Changed button color",
      usage: { inputTokens: 20, outputTokens: 10 },
    } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Change button to red"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["coder"]);
    expect(result.text).toBe("Changed button color");
    expect(generateText).toHaveBeenCalledTimes(2); // triage + coder
  });

  it("L2 dispatches to coder + verifier (no planner)", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: JSON.stringify({ level: 2, reason: "Minor tweak" }),
    } as any);
    // coder
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Changed button color",
      usage: { inputTokens: 20, outputTokens: 10 },
    } as any);
    // verifier
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "No errors found",
      usage: { inputTokens: 5, outputTokens: 3 },
    } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Change button to red"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["coder", "verifier"]);
    expect(result.text).toBe("Changed button color");
    expect(generateText).toHaveBeenCalledTimes(3); // triage + 2 phases
  });

  it("L3 dispatches to planner + coder + verifier", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 3, reason: "Standard feature" }) } as any)
      .mockResolvedValueOnce({ text: "Planned", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Coded", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verified", usage: { inputTokens: 1, outputTokens: 1 } } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Add a feature"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier"]);
    expect(generateText).toHaveBeenCalledTimes(4); // triage + 3 phases
  });

  it("L3 never runs visual_qa and therefore never enters a fix loop", async () => {
    // coder 出力に dummy-data パターンを含め、verifier 出力を失敗に見せかけても、
    // L3 は visual_qa を含まないため修正ループは起動しない。
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 3, reason: "Standard feature" }) } as any)
      .mockResolvedValueOnce({ text: "Planned", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({
        text: "const users = [\n  { name: 'John Doe' },\n];\nTODO: implement fetch",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any)
      .mockResolvedValueOnce({ text: "❌ FAIL: blank page", usage: { inputTokens: 1, outputTokens: 1 } } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Add a feature"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier"]);
    expect(result.phases).not.toContain("visual_qa");
    expect(generateText).toHaveBeenCalledTimes(4); // triage + 3 phases only
  });

  it("L4 dispatches to the full 4-phase pipeline", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 4, reason: "Cross-cutting change" }) } as any)
      .mockResolvedValueOnce({ text: "Planned the feature", usage: { inputTokens: 10, outputTokens: 5 } } as any)
      .mockResolvedValueOnce({ text: "Implemented the feature", usage: { inputTokens: 30, outputTokens: 15 } } as any)
      .mockResolvedValueOnce({ text: "No errors found", usage: { inputTokens: 5, outputTokens: 3 } } as any)
      .mockResolvedValueOnce({ text: "✅ PASS", usage: { inputTokens: 8, outputTokens: 4 } } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Refactor the data layer"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
    expect(generateText).toHaveBeenCalledTimes(5); // triage + 4 phases
  });

  it("L4 re-runs the coder when dummy data is detected", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 4, reason: "New feature" }) } as any)
      .mockResolvedValueOnce({ text: "Plan", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({
        text: "const users = [\n  { name: 'John Doe' },\n];\nTODO: implement fetch",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any)
      // dummy-data 再生成で coder がもう一度走る
      .mockResolvedValueOnce({ text: "Real fetch implementation", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verified", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "✅ PASS", usage: { inputTokens: 1, outputTokens: 1 } } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a feature"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["planner", "coder", "coder", "verifier", "visual_qa"]);
    expect(generateText).toHaveBeenCalledTimes(6); // triage + planner + coder x2 + verifier + visual_qa
  });

  it("L4 caps visual_qa fix loop at 1 round", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 4, reason: "Needs QA" }) } as any)
      .mockResolvedValueOnce({ text: "Plan", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Code", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verify", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "❌ FAIL: blank page", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      // fix round 1
      .mockResolvedValueOnce({ text: "Code fixed", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verify fixed", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "❌ FAIL: still broken", usage: { inputTokens: 1, outputTokens: 1 } } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Needs QA"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa",
      "coder", "verifier", "visual_qa",
    ]);
    // 2回目の FAIL では追加ラウンドが発生しない（上限1）
    expect(generateText).toHaveBeenCalledTimes(8);
  });

  it("L5 allows up to 2 visual_qa fix rounds", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 5, reason: "New app" }) } as any)
      .mockResolvedValueOnce({ text: "Plan", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Code", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verify", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "❌ FAIL: blank page", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      // fix round 1
      .mockResolvedValueOnce({ text: "Code fixed 1", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verify fixed 1", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "❌ FAIL: still broken", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      // fix round 2
      .mockResolvedValueOnce({ text: "Code fixed 2", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verify fixed 2", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "✅ PASS", usage: { inputTokens: 1, outputTokens: 1 } } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa",
      "coder", "verifier", "visual_qa",
      "coder", "verifier", "visual_qa",
    ]);
    expect(generateText).toHaveBeenCalledTimes(11);
  });

  it("manual tier skips the triage LLM call and uses the selected level", async () => {
    // triage 用のモックは用意しない（呼ばれたら undefined になる）
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: "Planned", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Coded", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockResolvedValueOnce({ text: "Verified", usage: { inputTokens: 1, outputTokens: 1 } } as any);

    const onTriageResult = vi.fn();

    const result = await runWithTriage(
      mockModel,
      makeMessages("Add a feature"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      { onTriageResult },
      undefined,
      undefined,
      3, // manual L3
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier"]);
    expect(generateText).toHaveBeenCalledTimes(3); // 手動なので triage なし
    expect(onTriageResult).toHaveBeenCalledWith({ level: 3, reason: "" });
  });

  it("manual L1 runs coder only without triage", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Coded",
      usage: { inputTokens: 1, outputTokens: 1 },
    } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Tiny tweak"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
    );

    expect(result.phases).toEqual(["coder"]);
    expect(generateText).toHaveBeenCalledTimes(1);
  });

  it("collects the errored phase into failedPhases (structural failure signal)", async () => {
    // テキストにエラー語が現れない経路（例外）でも失敗を判別できること。
    vi.mocked(generateText).mockRejectedValueOnce(new Error("API failure"));

    const result = await runWithTriage(
      mockModel,
      makeMessages("Tiny tweak"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1, // manual L1 → coder only
    );

    expect(result.phases).toEqual(["coder"]);
    expect(result.failedPhases).toEqual(["coder"]);
  });

  it("returns an empty failedPhases when no phase errored", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Coded",
      usage: { inputTokens: 1, outputTokens: 1 },
    } as any);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Tiny tweak"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
    );

    expect(result.failedPhases).toEqual([]);
  });

  it("stops at a phase that ended with stoppedReason 'error' (no later phases run)", async () => {
    // manual L3: planner → coder → verifier。2番目の coder が例外で停止したら、
    // 3番目の verifier を実行せずパイプラインを中断すること。
    // （catch の errorText は ⚠️ で始まるため、テキストの ⚠️ では判定できない）
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: "Planned", usage: { inputTokens: 1, outputTokens: 1 } } as any)
      .mockRejectedValueOnce(new Error("API failure"));

    const result = await runWithTriage(
      mockModel,
      makeMessages("Add a feature"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      3, // manual L3
    );

    expect(result.phases).toEqual(["planner", "coder"]);
    expect(result.phases).not.toContain("verifier");
    expect(result.failedPhases).toEqual(["coder"]);
    expect(generateText).toHaveBeenCalledTimes(2); // planner + coder(next throws)
  });

  it("calls onTriageResult hook with the triage result", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: JSON.stringify({ level: 2, reason: "Tiny tweak" }) } as any)
      .mockResolvedValueOnce({
        text: "done",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any)
      .mockResolvedValueOnce({
        text: "verified",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any);

    const onTriageResult = vi.fn();

    await runWithTriage(
      mockModel,
      makeMessages("Tweak padding"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      { onTriageResult },
    );

    expect(onTriageResult).toHaveBeenCalledWith({
      level: 2,
      reason: expect.stringContaining("Tiny"),
    });
  });
});

describe("runPipeline", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("runs phases in order: planner, coder, verifier, visual_qa", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({
        text: "Plan result",
        usage: { inputTokens: 10, outputTokens: 5 },
      } as any)
      .mockResolvedValueOnce({
        text: "Coder result",
        usage: { inputTokens: 20, outputTokens: 15 },
      } as any)
      .mockResolvedValueOnce({
        text: "Verifier result",
        usage: { inputTokens: 5, outputTokens: 3 },
      } as any)
      .mockResolvedValueOnce({
        text: "✅ PASS - looks good",
        usage: { inputTokens: 8, outputTokens: 4 },
      } as any);

    const result = await runPipeline(
      mockModel,
      makeMessages("Build feature"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
    expect(result.text).toContain("Coder result");
    expect(result.text).toContain("✅ PASS");
    expect(result.text).not.toContain("Plan result");
    expect(result.usage).toEqual({ inputTokens: 43, outputTokens: 27 });
  });

  it("extracts plan from planner phase and passes context to coder/verifier", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({
        text: 'Some plan\n```plan\n{"tasks": [{"type": "file", "filePath": "src/test.ts"}], "summary": "Add feature"}\n```',
        usage: { inputTokens: 5, outputTokens: 2 },
      } as any)
      .mockResolvedValueOnce({
        text: "Coder output",
        usage: { inputTokens: 10, outputTokens: 5 },
      } as any)
      .mockResolvedValueOnce({
        text: "Verifier output",
        usage: { inputTokens: 3, outputTokens: 2 },
      } as any)
      .mockResolvedValueOnce({
        text: "✅ PASS",
        usage: { inputTokens: 2, outputTokens: 1 },
      } as any);

    const result = await runPipeline(
      mockModel,
      makeMessages("Add feature"),
      buildTools,
      controller.signal,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
  });

  it("calls hook callbacks during pipeline execution", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({
        text: "Plan",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any)
      .mockResolvedValueOnce({
        text: "Code",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any)
      .mockResolvedValueOnce({
        text: "Verify",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any)
      .mockResolvedValueOnce({
        text: "✅ PASS",
        usage: { inputTokens: 1, outputTokens: 1 },
      } as any);

    const onPhaseStart = vi.fn();
    const onPhaseEnd = vi.fn();
    const onPhaseDetail = vi.fn();

    const hooks: PipelineHooks = { onPhaseStart, onPhaseEnd, onPhaseDetail };

    await runPipeline(
      mockModel,
      makeMessages("Test"),
      buildTools,
      controller.signal,
      hooks,
    );

    expect(onPhaseStart).toHaveBeenCalledTimes(4);
    expect(onPhaseStart).toHaveBeenNthCalledWith(1, "planner");
    expect(onPhaseStart).toHaveBeenNthCalledWith(2, "coder");
    expect(onPhaseStart).toHaveBeenNthCalledWith(3, "verifier");
    expect(onPhaseStart).toHaveBeenNthCalledWith(4, "visual_qa");

    expect(onPhaseEnd).toHaveBeenCalledTimes(4);
    expect(onPhaseDetail).toHaveBeenCalledTimes(4);
  });
});

describe("runPhase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a PhaseRunResult with correct structure", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Phase output",
      usage: { inputTokens: 15, outputTokens: 10 },
    } as any);

    const result = await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(result).toHaveProperty("text", "Phase output");
    expect(result).toHaveProperty("usage");
    expect(result.usage).toEqual({ inputTokens: 15, outputTokens: 10 });
    expect(result).toHaveProperty("stepCount");
    expect(result).toHaveProperty("hitLimit", false);
    expect(result).toHaveProperty("stoppedReason", "normal_completion");
    expect(result).toHaveProperty("continuationCount", 0);
    expect(result).toHaveProperty("toolCalls");
    expect(result).toHaveProperty("plan");
  });

  it("handles errors gracefully when generateText throws", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(new Error("API failure"));

    const result = await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(result.stoppedReason).toBe("error");
    // 翻訳済みメッセージが入ること（生の i18n キーが露出しない）。
    expect(result.text).not.toContain("phaseFailedDetail");
    expect(result.text).toContain("coder");
    expect(result.text).toContain("API failure");
    expect(result.hitLimit).toBe(false);
    expect(result.stepCount).toBe(0);
    expect(result.continuationCount).toBe(0);
  });

  it("extracts plan from planner phase text", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: '```plan\n{"tasks": [], "summary": "test plan"}\n```\nDone planning',
      usage: { inputTokens: 5, outputTokens: 3 },
    } as any);

    const result = await runPhase(
      mockModel,
      "planner",
      makeMessages("Plan"),
      buildTools,
      controller.signal,
    );

    expect(result.plan).toBeDefined();
    expect(result.plan).toMatchObject({ summary: "test plan" });
  });

  it("collects tool calls from onStepFinish into the result", async () => {
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "x" } }]);

    const result = await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(result.toolCalls).toEqual([{ toolName: "apply_artifact", args: { id: "x" } }]);
    expect(result.errorKind).toBeUndefined();
  });

  it("classifies 'signal timed out' as timeout and never leaks the raw SDK text", async () => {
    // per-call タイムアウトは1回だけ即時リトライされるため、2回とも落ちる。
    vi.mocked(generateText)
      .mockRejectedValueOnce(new Error("signal timed out"))
      .mockRejectedValueOnce(new Error("signal timed out"));

    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(result.stoppedReason).toBe("error");
    expect(result.errorKind).toBe("timeout");
    expect(result.text).not.toContain("signal timed out");
    expect(result.text).toContain(i18n.t("chat.error.timeout"));
  });

  it("classifies network / auth / model / ratelimit errors structurally", async () => {
    const cases: Array<[string, string]> = [
      ["failed to fetch", "network"],
      ["fetch failed", "network"],
      ["Load failed", "network"],
      ["read ECONNRESET", "network"],
      ["getaddrinfo ENOTFOUND api.example.com", "network"],
      ["401 Unauthorized", "auth"],
      ["model not found", "model"],
      ["429 rate limit exceeded", "ratelimit"],
    ];

    for (const [message, expected] of cases) {
      vi.mocked(generateText).mockRejectedValueOnce(new Error(message));
      const result = await runPhase(
        mockModel,
        "verifier",
        makeMessages("Do work"),
        buildTools,
        controller.signal,
      );
      expect(result.errorKind, message).toBe(expected);
    }
  });

  it("classifies unclassified errors as 'unknown'", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(new Error("something totally unexpected"));
    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );
    expect(result.errorKind).toBe("unknown");
  });

  it("classifies AbortError (user stop) as 'aborted', not 'timeout'", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(makeAbortError());
    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );
    expect(result.stoppedReason).toBe("error");
    expect(result.errorKind).toBe("aborted");
  });

  it("treats 'connection timed out' as a timeout (not network)", async () => {
    // "timed out" 系は per-call タイムアウト扱いのため1回リトライされ、
    // 2回目も同じエラーで落ちること。
    vi.mocked(generateText)
      .mockRejectedValueOnce(new Error("connection timed out"))
      .mockRejectedValueOnce(new Error("connection timed out"));
    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );
    expect(result.errorKind).toBe("timeout");
  });

  it("retries a per-call timeout once and succeeds on the second attempt", async () => {
    vi.mocked(generateText)
      .mockRejectedValueOnce(
        Object.assign(new Error("signal timed out"), { name: "TimeoutError" }),
      )
      .mockResolvedValueOnce({
        text: "Recovered after retry",
        usage: { inputTokens: 2, outputTokens: 1 },
      } as any);

    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(generateText).toHaveBeenCalledTimes(2);
    // per-call タイムアウトは 120s → 240s（全体10分の40%）に引き上げ済み。
    expect(vi.mocked(generateText).mock.calls[0][0]?.timeout).toBe(240_000);
    expect(vi.mocked(generateText).mock.calls[1][0]?.timeout).toBe(240_000);
    expect(result.stoppedReason).toBe("normal_completion");
    expect(result.errorKind).toBeUndefined();
    expect(result.text).toBe("Recovered after retry");
  });

  it("gives up after the second per-call timeout and classifies the phase as timeout", async () => {
    vi.mocked(generateText)
      .mockRejectedValueOnce(
        Object.assign(new Error("signal timed out"), { name: "TimeoutError" }),
      )
      .mockRejectedValueOnce(
        Object.assign(new Error("signal timed out"), { name: "TimeoutError" }),
      );

    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(generateText).toHaveBeenCalledTimes(2);
    expect(result.stoppedReason).toBe("error");
    expect(result.errorKind).toBe("timeout");
  });

  it("does not retry non-timeout errors (generateText is called once)", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(new Error("fetch failed"));

    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );

    expect(generateText).toHaveBeenCalledTimes(1);
    expect(result.stoppedReason).toBe("error");
    expect(result.errorKind).toBe("network");
  });

  it("does not retry a per-call timeout when the signal is already aborted", async () => {
    const abortedController = new AbortController();
    abortedController.abort();
    vi.mocked(generateText).mockRejectedValueOnce(new Error("signal timed out"));

    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      abortedController.signal,
    );

    expect(generateText).toHaveBeenCalledTimes(1);
    expect(result.stoppedReason).toBe("error");
    expect(result.errorKind).toBe("timeout");
  });

  it("does not retry a per-call timeout when the signal aborts between attempts", async () => {
    const raceController = new AbortController();
    // 1回目の per-call タイムアウト失敗と同時に Stop/全体タイムアウトで signal が
    // abort され、2回目の試行直前に aborted が見える競合を再現する。
    vi.mocked(generateText).mockImplementationOnce(async () => {
      raceController.abort();
      throw Object.assign(new Error("signal timed out"), { name: "TimeoutError" });
    });

    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      raceController.signal,
    );

    expect(generateText).toHaveBeenCalledTimes(1);
    expect(result.stoppedReason).toBe("error");
    expect(result.errorKind).toBe("timeout");
    expect(result.text).toContain(i18n.t("chat.error.timeout"));
  });

  it("marks appliedChanges only when apply_artifact succeeded", async () => {
    mockTextWithTools("Code", [
      {
        toolName: "apply_artifact",
        args: { id: "a" },
        output: { success: true, filesChanged: ["src/App.tsx"] },
      },
    ]);
    const ok = await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );
    expect(ok.appliedChanges).toBe(true);

    mockTextWithTools("Code", [
      {
        toolName: "apply_artifact",
        args: { id: "b" },
        output: { success: false, filesChanged: [], errors: ["boom"] },
      },
    ]);
    const failed = await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );
    expect(failed.appliedChanges).toBe(false);
  });

  it("counts a verifier-derived successful apply_artifact as a file change", async () => {
    // PHASE_TOOLS 上 verifier も apply_artifact を保持するため、coder 以外の
    // 由来でも成功した変更として数えられること。
    mockTextWithTools("Fixed", [
      {
        toolName: "apply_artifact",
        args: { id: "v" },
        output: { success: true, filesChanged: ["src/App.tsx"] },
      },
    ]);
    const result = await runPhase(
      mockModel,
      "verifier",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
    );
    expect(result.appliedChanges).toBe(true);
  });

  it("omits temperature from generateText when compat.supportsTemperature is false", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Coded",
      usage: { inputTokens: 1, outputTokens: 1 },
    } as any);

    await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeCompat({ supportsTemperature: false }),
    );

    const opts = vi.mocked(generateText).mock.calls[0][0] as Record<string, unknown>;
    expect(opts).not.toHaveProperty("temperature");
  });

  it("passes temperature: 0.2 when compat.supportsTemperature is true", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Coded",
      usage: { inputTokens: 1, outputTokens: 1 },
    } as any);

    await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      makeCompat({ supportsTemperature: true }),
    );

    const opts = vi.mocked(generateText).mock.calls[0][0] as Record<string, unknown>;
    expect(opts.temperature).toBe(0.2);
  });

  it("keeps temperature: 0.2 when no compat is passed (backward compatibility)", async () => {
    vi.mocked(generateText).mockResolvedValueOnce({
      text: "Coded",
      usage: { inputTokens: 1, outputTokens: 1 },
    } as any);

    await runPhase(
      mockModel,
      "coder",
      makeMessages("Do work"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );

    const opts = vi.mocked(generateText).mock.calls[0][0] as Record<string, unknown>;
    expect(opts.temperature).toBe(0.2);
  });
});

describe("runPipelineForLevel: qaVerdict / interruptedBy / fileChangesApplied", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(generateText).mockReset();
  });

  it("qaVerdict is 'current' when visual_qa runs after the last file change", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");
    mockTextWithTools("✅ PASS");

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
    expect(result.qaVerdict).toBe("current");
    expect(result.interruptedBy).toBeUndefined();
    expect(result.fileChangesApplied).toBe(true);
  });

  it("qaVerdict is 'not-run' when the tier never includes visual_qa (L1)", async () => {
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Tiny tweak"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
    );

    expect(result.phases).toEqual(["coder"]);
    expect(result.qaVerdict).toBe("not-run");
  });

  it("qaVerdict is 'not-run' for L2 (coder + verifier, no visual_qa)", async () => {
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");

    const result = await runWithTriage(
      mockModel,
      makeMessages("Small feature"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      2,
    );

    expect(result.phases).toEqual(["coder", "verifier"]);
    expect(result.phases).not.toContain("visual_qa");
    expect(result.qaVerdict).toBe("not-run");
    expect(result.failedPhases).toEqual([]);
  });

  it("qaVerdict is 'failed' when visual_qa itself fails (timeout) — the M1 bug", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");
    // visual_qa がタイムアウトで失敗し、判定を返さない
    // （per-call タイムアウトは1回リトライされるが、2回目も同じエラー）
    vi.mocked(generateText)
      .mockRejectedValueOnce(new Error("signal timed out"))
      .mockRejectedValueOnce(new Error("signal timed out"));

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier", "visual_qa"]);
    expect(result.failedPhases).toEqual(["visual_qa"]);
    expect(result.qaVerdict).toBe("failed");
    expect(result.interruptedBy).toBe("timeout");
  });

  it("re-runs visual_qa after a fix round cut short by a verifier timeout, so the verdict is current", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    // fix round: coder changes files after the visual_qa verdict...
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    // ...then the verifier is cut off by a per-call timeout
    // （1回リトライ後も2回目で同じタイムアウトに落ちる）.
    vi.mocked(generateText)
      .mockRejectedValueOnce(new Error("signal timed out"))
      .mockRejectedValueOnce(new Error("signal timed out"));
    // The pipeline still re-runs visual_qa once after the fix round to refresh
    // the verdict against the latest files (the preview now renders).
    mockTextWithTools("✅ PASS: app renders");

    const visualQaDetails: string[] = [];
    const hooks: PipelineHooks = {
      onPhaseDetail: (phase, text) => {
        if (phase === "visual_qa") visualQaDetails.push(text);
      },
    };

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      hooks,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa", "coder", "verifier", "visual_qa",
    ]);
    expect(result.qaVerdict).toBe("current");
    expect(result.interruptedBy).toBe("timeout");
    expect(result.failedPhases).toEqual(["verifier"]);
    // phaseOutputs はフェーズ単位で後勝ち: 最後の visual_qa 詳細は最新の PASS
    expect(visualQaDetails).toEqual(["❌ FAIL: blank page", "✅ PASS: app renders"]);
  });

  it("does not re-run visual_qa when a fix round is cut short by a non-timeout error", async () => {
    // 接続障害（network/auth/ratelimit/model）は interruptedBy === "error" になり、
    // 再実行しても回復しないため追加の LLM 呼び出しを行わない（timeout のみ対象）。
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    // fix round の verifier がタイムアウト以外の例外で停止する
    vi.mocked(generateText).mockRejectedValueOnce(new Error("API failure"));
    // 仮に再実行されればこれを消費してしまう（呼ばれないことを検証する）
    mockTextWithTools("✅ PASS: app renders");

    const visualQaDetails: string[] = [];
    const hooks: PipelineHooks = {
      onPhaseDetail: (phase, text) => {
        if (phase === "visual_qa") visualQaDetails.push(text);
      },
    };

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      hooks,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa", "coder", "verifier",
    ]);
    expect(result.interruptedBy).toBe("error");
    // 再実行しないため、最後の visual_qa 判定は変更前のまま（stale）
    expect(result.qaVerdict).toBe("stale");
    expect(result.failedPhases).toEqual(["verifier"]);
    expect(visualQaDetails).toEqual(["❌ FAIL: blank page"]);
    expect(vi.mocked(generateText)).toHaveBeenCalledTimes(6);
  });

  it("keeps qaVerdict 'stale' when a user stop cuts off a fix round after files changed", async () => {
    // 修正ループの coder がファイルを変えた後、ユーザー停止で末尾の visual_qa が
    // 実行されなかった場合は、古い判定（stale）を保持する。aborted では再実行しない。
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    // fix round の verifier でユーザーが停止する
    vi.mocked(generateText).mockRejectedValueOnce(makeAbortError());

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa", "coder", "verifier",
    ]);
    expect(result.qaVerdict).toBe("stale");
    expect(result.interruptedBy).toBe("aborted");
    expect(result.failedPhases).toEqual(["verifier"]);
  });

  it("does not re-run visual_qa when the pipeline signal is already aborted", async () => {
    // パイプライン全体タイムアウト等で phaseSignal が aborted の場合、再実行しても
    // 即エラーになり executedPhases / failedPhases に visual_qa が追加され、旧判定
    // テキストをエラー文言で上書きしてしまう。aborted 済みなら再実行しない。
    const abortedController = new AbortController();
    abortedController.abort();

    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    // per-call タイムアウトとして報告される（signal 自体は既に aborted）
    vi.mocked(generateText).mockRejectedValueOnce(
      Object.assign(new Error("signal timed out"), { name: "TimeoutError" }),
    );
    // 仮に再実行されればこれを消費してしまう（呼ばれないことを検証する）
    mockTextWithTools("✅ PASS: app renders");

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      abortedController.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa", "coder", "verifier",
    ]);
    expect(result.qaVerdict).toBe("stale");
    expect(result.interruptedBy).toBe("timeout");
    expect(result.failedPhases).toEqual(["verifier"]);
    expect(vi.mocked(generateText)).toHaveBeenCalledTimes(6);
  });

  it("does not re-run visual_qa after a fix round when the verdict is already current", async () => {
    // 修正ループの末尾 visual_qa が判定を返していれば、余分な再検証は行わない。
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verify");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    mockTextWithTools("Verify 1");
    mockTextWithTools("✅ PASS", [{ toolName: "take_screenshot", args: {} }]);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa",
      "coder", "verifier", "visual_qa",
    ]);
    expect(result.qaVerdict).toBe("current");
    // 7 回で打ち止め（末尾 visual_qa が current のため再検証なし）
    expect(vi.mocked(generateText)).toHaveBeenCalledTimes(7);
  });

  it("does not re-run visual_qa for tiers without visual_qa (qaVerdict stays 'not-run')", async () => {
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("No errors found");

    const result = await runWithTriage(
      mockModel,
      makeMessages("Small feature"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      2,
    );

    expect(result.phases).toEqual(["coder", "verifier"]);
    expect(result.qaVerdict).toBe("not-run");
    expect(result.failedPhases).toEqual([]);
  });

  it("keeps qaVerdict 'current' when the final visual_qa runs after fix rounds (fix cap reached)", async () => {
    // 修正ラウンド上限に達しても最後の visual_qa は判定を返すため current のまま。
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verify");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    // fix round 1
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    mockTextWithTools("Verify 1");
    mockTextWithTools("❌ FAIL: still broken", [{ toolName: "take_screenshot", args: {} }]);

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      4, // L4: fixRounds = 1
    );

    expect(result.phases).toEqual([
      "planner", "coder", "verifier", "visual_qa",
      "coder", "verifier", "visual_qa",
    ]);
    expect(result.qaVerdict).toBe("current");
    expect(result.failedPhases).toEqual([]);
  });

  it("does not mark the verdict stale when a post-visual_qa apply_artifact failed", async () => {
    // 失敗した apply_artifact はファイル変更ではないため、判定を stale にしない。
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [
      { toolName: "apply_artifact", args: { id: "a" }, output: { success: true, filesChanged: ["src/App.tsx"] } },
    ]);
    mockTextWithTools("Verify");
    mockTextWithTools("❌ FAIL: blank page", [{ toolName: "take_screenshot", args: {} }]);
    // fix round: coder の適用は失敗し、その後の verifier が例外で停止する
    mockTextWithTools("Code attempted", [
      { toolName: "apply_artifact", args: { id: "b" }, output: { success: false, filesChanged: [], errors: ["boom"] } },
    ]);
    vi.mocked(generateText).mockRejectedValueOnce(new Error("API failure"));

    const result = await runWithTriage(
      mockModel,
      makeMessages("Build a new app"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      5,
    );

    expect(result.phases).toEqual(["planner", "coder", "verifier", "visual_qa", "coder", "verifier"]);
    expect(result.qaVerdict).toBe("current");
    expect(result.failedPhases).toEqual(["verifier"]);
  });

  it("interruptedBy is 'error' for non-timeout failures", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(new Error("API failure"));

    const result = await runWithTriage(
      mockModel,
      makeMessages("Tiny tweak"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
    );

    expect(result.interruptedBy).toBe("error");
    expect(result.failedPhases).toEqual(["coder"]);
    expect(result.qaVerdict).toBe("not-run");
  });

  it("interruptedBy is 'aborted' for a user stop (AbortError)", async () => {
    vi.mocked(generateText).mockRejectedValueOnce(makeAbortError());

    const result = await runWithTriage(
      mockModel,
      makeMessages("Tiny tweak"),
      buildTools,
      controller.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
    );

    expect(result.interruptedBy).toBe("aborted");
    expect(result.failedPhases).toEqual(["coder"]);
  });
});

describe("extractAcceptance", () => {
  const valid = {
    steps: [{ action: "type", target: "input[name='amount']", value: "1200" }],
    assertions: [{ label: "one row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
  };

  it("returns a valid FlowTestInput from plan.acceptance", () => {
    expect(extractAcceptance({ acceptance: valid })).toEqual(valid);
  });

  it("accepts a select step and preserves its option value", () => {
    const steps = [
      { action: "type", target: 'input[name="amount"]', value: "1200" },
      { action: "select", target: 'select[name="category"]', value: "food" },
    ];
    const accepted = extractAcceptance({ acceptance: { ...valid, steps } });
    expect(accepted).not.toBeNull();
    expect(accepted!.steps).toEqual(steps);
    expect(accepted!.steps[1].value).toBe("food");

    expect(extractAcceptance({
      acceptance: { ...valid, steps: [{ action: "drag", target: "#item", value: "food" }] },
    })).toBeNull();
  });

  it("returns null for missing or malformed acceptance", () => {
    expect(extractAcceptance(null)).toBeNull();
    expect(extractAcceptance({})).toBeNull();
    expect(extractAcceptance({ acceptance: null })).toBeNull();
    expect(extractAcceptance({ acceptance: { steps: [], assertions: valid.assertions } })).toBeNull();
    expect(extractAcceptance({ acceptance: { steps: valid.steps, assertions: [] } })).toBeNull();
  });

  it("rejects unknown actions, kinds and non-string labels/targets", () => {
    expect(extractAcceptance({
      acceptance: { ...valid, steps: [{ action: "delete", target: "button" }] },
    })).toBeNull();
    expect(extractAcceptance({
      acceptance: { ...valid, assertions: [{ label: "x", kind: "equals", selector: "p" }] },
    })).toBeNull();
    expect(extractAcceptance({
      acceptance: { ...valid, assertions: [{ label: 1, kind: "count", selector: "p" }] },
    })).toBeNull();
  });

  it("accepts a boolean expected only for not-blank assertions", () => {
    const cleared = {
      steps: [{ action: "type", target: "input[name='amount']", value: "" }],
      assertions: [{ label: "amount empty", kind: "not-blank", selector: "input[name='amount']", expected: false }],
    };
    expect(extractAcceptance({ acceptance: cleared })).toEqual(cleared);

    expect(extractAcceptance({
      acceptance: {
        ...valid,
        assertions: [{ label: "one row", kind: "count", selector: "[data-testid='row']", expected: true }],
      },
    })).toEqual({
      ...valid,
      assertions: [{ label: "one row", kind: "count", selector: "[data-testid='row']" }],
    });
  });

  it("drops a string expected on not-blank without rejecting the acceptance block", () => {
    expect(extractAcceptance({
      acceptance: {
        ...valid,
        assertions: [{ label: "amount empty", kind: "not-blank", selector: "input[name='amount']", expected: "x" }],
      },
    })).toEqual({
      ...valid,
      assertions: [{ label: "amount empty", kind: "not-blank", selector: "input[name='amount']" }],
    });
  });

  it("rejects acceptance that exceeds the tool schema step or assertion bounds", () => {
    const manySteps = Array.from({ length: 11 }, (_, i) => ({
      action: "click", target: `button[data-i='${i}']`,
    }));
    const manyAssertions = Array.from({ length: 11 }, (_, i) => ({
      label: `row ${i}`, kind: "count", selector: "[data-testid='row']", expected: i,
    }));
    expect(extractAcceptance({ acceptance: { ...valid, steps: manySteps } })).toBeNull();
    expect(extractAcceptance({ acceptance: { ...valid, assertions: manyAssertions } })).toBeNull();
  });
});

describe("runPipelineForLevel: flowVerdict", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(generateText).mockReset();
  });

  it("uses the gate hook result 'current' when no phase ran a flow test", async () => {
    mockTextWithTools("Code");
    const onFlowCheck = vi.fn().mockResolvedValue({ ran: true, passed: true, failures: [] });

    const result = await runWithTriage(
      mockModel, makeMessages("Tiny tweak"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 1,
    );

    expect(result.flowVerdict).toBe("current");
    expect(result.flowFailures).toEqual([]);
    expect(onFlowCheck).toHaveBeenCalledWith(null);
  });

  it("uses the gate hook result 'failed' and keeps the failure labels", async () => {
    mockTextWithTools("Code");
    const onFlowCheck = vi.fn().mockResolvedValue({
      ran: true, passed: false, failures: ["list has 1 row"],
    });

    const result = await runWithTriage(
      mockModel, makeMessages("Tiny tweak"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 1,
    );

    expect(result.flowVerdict).toBe("failed");
    expect(result.flowFailures).toEqual(["list has 1 row"]);
  });

  it("reports 'not-run' when the hook returns null or did not run", async () => {
    for (const stub of [null, { ran: false, passed: false, failures: [] }]) {
      vi.mocked(generateText).mockReset();
      mockTextWithTools("Code");
      const onFlowCheck = vi.fn().mockResolvedValue(stub);

      const result = await runWithTriage(
        mockModel, makeMessages("Tiny tweak"), buildTools, controller.signal,
        undefined, undefined, { onFlowCheck }, undefined, undefined, 1,
      );

      expect(result.flowVerdict).toBe("not-run");
      expect(result.flowFailures).toEqual([]);
    }
  });

  it("reports 'not-run' when a phase tool output says the flow did not run", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verified");
    mockTextWithTools("Degraded preview", [{
      toolName: "run_flow_test", args: {},
      output: { ran: false, passed: false, failures: [] },
    }]);

    const result = await runWithTriage(
      mockModel, makeMessages("Build a new app"), buildTools, controller.signal,
      undefined, undefined, undefined, undefined, undefined, 4,
    );

    expect(result.flowVerdict).toBe("not-run");
    expect(result.flowFailures).toEqual([]);
  });

  it("passes acceptance extracted from the planner plan to the gate hook", async () => {
    const acceptance = {
      steps: [{ action: "click", target: "text=Add" }],
      assertions: [{ label: "row exists", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    };
    mockTextWithTools(`\`\`\`plan\n${JSON.stringify({ tasks: [], summary: "plan", acceptance })}\n\`\`\``);
    mockTextWithTools("Code");
    mockTextWithTools("Verified");
    const onFlowCheck = vi.fn().mockResolvedValue({ ran: true, passed: true, failures: [] });

    await runWithTriage(
      mockModel, makeMessages("Build a feature"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 3,
    );

    expect(onFlowCheck).toHaveBeenCalledWith(acceptance);
  });

  it("reports 'not-run' with no criteria when the planner plan exceeds the flow bounds", async () => {
    const acceptance = {
      steps: Array.from({ length: 11 }, (_, i) => ({
        action: "click", target: `button[data-i='${i}']`,
      })),
      assertions: [{ label: "row exists", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    };
    mockTextWithTools(`\`\`\`plan\n${JSON.stringify({ tasks: [], summary: "plan", acceptance })}\n\`\`\``);
    mockTextWithTools("Code");
    mockTextWithTools("Verified");
    const onFlowCheck = vi.fn().mockResolvedValue(null);

    const result = await runWithTriage(
      mockModel, makeMessages("Build a feature"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 3,
    );

    expect(onFlowCheck).toHaveBeenCalledWith(null);
    expect(result.flowVerdict).toBe("not-run");
  });

  it("uses a phase flow run after the last file change as 'current'", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verified");
    mockTextWithTools("✅ PASS", [{
      toolName: "run_flow_test", args: {},
      output: { ran: true, passed: true, failures: [] },
    }]);
    const onFlowCheck = vi.fn();

    const result = await runWithTriage(
      mockModel, makeMessages("Build a new app"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 4,
    );

    expect(result.flowVerdict).toBe("current");
    expect(result.flowFailures).toEqual([]);
    expect(onFlowCheck).not.toHaveBeenCalled();
  });

  it("uses a failing phase flow run as 'failed'", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verified");
    mockTextWithTools("✅ PASS", [{
      toolName: "run_flow_test", args: {},
      output: { ran: true, passed: false, failures: ["total is 19.5"] },
    }]);

    const result = await runWithTriage(
      mockModel, makeMessages("Build a new app"), buildTools, controller.signal,
      undefined, undefined, undefined, undefined, undefined, 4,
    );

    expect(result.flowVerdict).toBe("failed");
    expect(result.flowFailures).toEqual(["total is 19.5"]);
  });

  it("marks a flow run stale when a later file change follows it", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verified");
    mockTextWithTools("❌ FAIL", [{
      toolName: "run_flow_test", args: {},
      output: { ran: true, passed: true, failures: [] },
    }]);
    mockTextWithTools("Code fixed", [{ toolName: "apply_artifact", args: { id: "b" } }]);
    mockTextWithTools("Verified 1");
    mockTextWithTools("✅ PASS");

    const result = await runWithTriage(
      mockModel, makeMessages("Build a new app"), buildTools, controller.signal,
      undefined, undefined, undefined, undefined, undefined, 4,
    );

    expect(result.flowVerdict).toBe("stale");
    expect(result.flowFailures).toEqual([]);
  });

  it("does not run the gate hook after a user stop", async () => {
    mockTextWithTools(`\`\`\`plan\n${JSON.stringify({ tasks: [], summary: "plan", acceptance: {
      steps: [{ action: "click", target: "text=Add" }],
      assertions: [{ label: "row exists", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    } })}\n\`\`\``);
    vi.mocked(generateText).mockRejectedValueOnce(makeAbortError());
    const onFlowCheck = vi.fn().mockResolvedValue({ ran: true, passed: true, failures: [] });

    const result = await runWithTriage(
      mockModel, makeMessages("Build a feature"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 3,
    );

    expect(result.interruptedBy).toBe("aborted");
    expect(result.flowVerdict).toBe("not-run");
    expect(onFlowCheck).not.toHaveBeenCalled();
  });

  it("carries the phase tool note when the flow gate did not run", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verified");
    mockTextWithTools("Degraded preview", [{
      toolName: "run_flow_test", args: {},
      output: { ran: false, passed: false, results: [], failures: [], notes: ["preview not ready"] },
    }]);

    const result = await runWithTriage(
      mockModel, makeMessages("Build a new app"), buildTools, controller.signal,
      undefined, undefined, undefined, undefined, undefined, 4,
    );

    expect(result.flowVerdict).toBe("not-run");
    expect(result.flowNote).toBe("preview not ready");
  });

  it("carries the gate hook note when the flow gate did not run", async () => {
    mockTextWithTools("Code");
    const onFlowCheck = vi.fn().mockResolvedValue({
      ran: false, passed: false, failures: [], notes: ["preview iframe unavailable"],
    });

    const result = await runWithTriage(
      mockModel, makeMessages("Tiny tweak"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 1,
    );

    expect(result.flowVerdict).toBe("not-run");
    expect(result.flowNote).toBe("preview iframe unavailable");
  });

  it("leaves flowNote undefined when the gate hook returns null", async () => {
    mockTextWithTools("Code");
    const onFlowCheck = vi.fn().mockResolvedValue(null);

    const result = await runWithTriage(
      mockModel, makeMessages("Tiny tweak"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 1,
    );

    expect(result.flowVerdict).toBe("not-run");
    expect(result.flowNote).toBeUndefined();
  });

  it("leaves flowNote undefined when the flow gate ran", async () => {
    mockTextWithTools("Plan");
    mockTextWithTools("Code", [{ toolName: "apply_artifact", args: { id: "a" } }]);
    mockTextWithTools("Verified");
    mockTextWithTools("✅ PASS", [{
      toolName: "run_flow_test", args: {},
      output: { ran: true, passed: true, results: [], failures: [], notes: [] },
    }]);
    const onFlowCheck = vi.fn();

    const result = await runWithTriage(
      mockModel, makeMessages("Build a new app"), buildTools, controller.signal,
      undefined, undefined, { onFlowCheck }, undefined, undefined, 4,
    );

    expect(result.flowVerdict).toBe("current");
    expect(result.flowNote).toBeUndefined();
    expect(onFlowCheck).not.toHaveBeenCalled();
  });
});
