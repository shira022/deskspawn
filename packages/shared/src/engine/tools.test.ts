import { describe, it, expect, vi } from "vitest";
import { z } from "zod";

// ── Mock "ai" module ───────────────────────────────────────────────────────────
// The real `tool()` returns a complex AI SDK type, but we only need the shape.
vi.mock("ai", () => ({
  tool: vi.fn(
    ({ description, inputSchema }: { description: string; inputSchema: unknown }) => ({
      description,
      parameters: inputSchema,
      execute: undefined,
    }),
  ),
}));

// ── Imports (after vi.mock) ────────────────────────────────────────────────────

import { tools, readFileTool, listFilesTool, applyArtifactTool, getErrorsTool, takeScreenshotTool, runFlowTestTool, FlowTestInputSchema } from "./tools";

// Helper: access parameters regardless of TS types (mock returns different shape)
function params(t: any) {
  return t.parameters;
}

// ── Tests ──────────────────────────────────────────────────────────────────────

describe("tools", () => {
  it("exports all 6 tools with correct keys", () => {
    const keys = Object.keys(tools);
    expect(keys).toHaveLength(6);
    expect(keys).toEqual([
      "read_file",
      "list_files",
      "apply_artifact",
      "get_errors",
      "take_screenshot",
      "run_flow_test",
    ]);
  });

  it("each tool has description, parameters, and execute", () => {
    for (const [, toolDef] of Object.entries(tools)) {
      const t: any = toolDef;
      expect(t).toHaveProperty("description");
      expect(t).toHaveProperty("parameters");
      expect(t).toHaveProperty("execute");
      expect(typeof t.description).toBe("string");
      expect(t.description.length).toBeGreaterThan(0);
    }
  });

  describe("readFileTool", () => {
    it("has path parameter mentioning path", () => {
      const shape = params(readFileTool)._def?.innerType?._def?.shape
        ?? params(readFileTool)._def?.shape;
      expect(shape).toHaveProperty("path");
    });

    it("parses valid input", () => {
      const result = params(readFileTool).safeParse({ path: "src/App.tsx" });
      expect(result.success).toBe(true);
    });

    it("rejects missing path", () => {
      const result = params(readFileTool).safeParse({});
      expect(result.success).toBe(false);
    });

    it("rejects non-string path", () => {
      const result = params(readFileTool).safeParse({ path: 123 });
      expect(result.success).toBe(false);
    });
  });

  describe("listFilesTool", () => {
    it("has empty object input schema", () => {
      const result = params(listFilesTool).safeParse({});
      expect(result.success).toBe(true);
    });

    it("strips extra keys (z.object strips by default)", () => {
      const result = params(listFilesTool).safeParse({ extra: "key" });
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data).not.toHaveProperty("extra");
      }
    });
  });

  describe("applyArtifactTool", () => {
    it("has description mentioning code changes", () => {
      expect(applyArtifactTool.description).toMatch(/apply|code|change/i);
    });

    it("parses a valid artifact with file actions", () => {
      const result = params(applyArtifactTool).safeParse({
        id: "change-1",
        title: "Add button component",
        actions: [
          {
            type: "file" as const,
            mode: "file" as const,
            filePath: "src/Button.tsx",
            content: "export const Button = () => null;",
          },
        ],
      });
      expect(result.success).toBe(true);
    });

    it("parses artifact with diff action", () => {
      const result = params(applyArtifactTool).safeParse({
        id: "change-2",
        title: "Update text",
        actions: [
          {
            type: "file" as const,
            mode: "diff" as const,
            filePath: "src/App.tsx",
            search: "old text",
            replace: "new text",
          },
        ],
      });
      expect(result.success).toBe(true);
    });

    it("parses artifact with template action", () => {
      const result = params(applyArtifactTool).safeParse({
        id: "change-3",
        title: "Generate CRUD",
        actions: [
          {
            type: "template" as const,
            template: "crud" as const,
            tableName: "users",
            columns: [
              { name: "name", sqlType: "TEXT", nullable: false, primaryKey: false, unique: false },
            ],
          },
        ],
      });
      expect(result.success).toBe(true);
    });

    it("rejects empty actions array", () => {
      const result = params(applyArtifactTool).safeParse({
        id: "change-4",
        title: "Empty",
        actions: [],
      });
      expect(result.success).toBe(false);
    });

    it("rejects more than 30 actions", () => {
      const actions = Array.from({ length: 31 }, (_, i) => ({
        type: "file" as const,
        mode: "file" as const,
        filePath: `file${i}.ts`,
        content: "",
      }));
      const result = params(applyArtifactTool).safeParse({
        id: "too-many",
        title: "Too many actions",
        actions,
      });
      expect(result.success).toBe(false);
    });

    it("rejects invalid action type", () => {
      const result = params(applyArtifactTool).safeParse({
        id: "bad",
        title: "Bad action",
        actions: [{ type: "invalid", foo: "bar" }],
      });
      expect(result.success).toBe(false);
    });
  });

  describe("getErrorsTool", () => {
    it("has description mentioning error check", () => {
      expect(getErrorsTool.description).toMatch(/error|check/i);
    });

    it("parses empty input", () => {
      const result = params(getErrorsTool).safeParse({});
      expect(result.success).toBe(true);
    });
  });

  describe("takeScreenshotTool", () => {
    it("has description mentioning screenshot", () => {
      expect(takeScreenshotTool.description).toMatch(/screenshot|visual|verify/i);
    });

    it("parses valid screenshot options", () => {
      const result = params(takeScreenshotTool).safeParse({
        target: "#preview",
        fullPage: true,
        width: 1280,
        height: 720,
      });
      expect(result.success).toBe(true);
    });

    it("parses with viewports array", () => {
      const result = params(takeScreenshotTool).safeParse({
        viewports: [
          { width: 375, height: 667, label: "mobile" },
          { width: 768, height: 1024, label: "tablet" },
        ],
      });
      expect(result.success).toBe(true);
    });

    it("rejects viewport with invalid width (< 320)", () => {
      const result = params(takeScreenshotTool).safeParse({
        viewports: [{ width: 100, height: 500 }],
      });
      expect(result.success).toBe(false);
    });

    it("rejects too many viewports (> 10)", () => {
      const viewports = Array.from({ length: 11 }, (_, i) => ({
        width: 1280,
        height: 720,
        label: `vp-${i}`,
      }));
      const result = params(takeScreenshotTool).safeParse({ viewports });
      expect(result.success).toBe(false);
    });

    it("applies defaults for optional fields", () => {
      const result = params(takeScreenshotTool).safeParse({});
      expect(result.success).toBe(true);
      if (result.success) {
        expect(result.data.fullPage).toBe(true);
        expect(result.data.width).toBe(1280);
        expect(result.data.height).toBe(720);
        expect(result.data.mode).toBe("browser");
        expect(result.data.waitAfterLoad).toBe(1500);
        expect(result.data.compareWithPrevious).toBe(false);
      }
    });
  });

  describe("runFlowTestTool", () => {
    const validInput = {
      steps: [{ action: "type", target: "input[name='amount']", value: "1200" }],
      assertions: [{ label: "list has 1 row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    };

    it("is registered as run_flow_test with an informative description", () => {
      expect(tools.run_flow_test).toBe(runFlowTestTool);
      expect(runFlowTestTool.description).toMatch(/clicking|typing|assert|visible|action/i);
      expect(runFlowTestTool.description).toMatch(/clicking\/typing\/selecting/);
    });

    it("accepts a select step with or without value and rejects unknown actions", () => {
      const selectWithValue = {
        steps: [{ action: "select", target: 'select[name="category"]', value: "food" }],
        assertions: validInput.assertions,
      };
      expect(FlowTestInputSchema.safeParse(selectWithValue).success).toBe(true);
      expect(params(runFlowTestTool).safeParse(selectWithValue).success).toBe(true);
      expect(FlowTestInputSchema.safeParse({
        ...selectWithValue,
        steps: [{ action: "select", target: 'select[name="category"]' }],
      }).success).toBe(true);
      expect(FlowTestInputSchema.safeParse({
        ...selectWithValue,
        steps: [{ action: "hover", target: 'select[name="category"]' }],
      }).success).toBe(false);
    });

    it("parses valid steps and assertions", () => {
      const result = params(runFlowTestTool).safeParse(validInput);
      expect(result.success).toBe(true);
    });

    it("rejects empty steps", () => {
      const result = params(runFlowTestTool).safeParse({ ...validInput, steps: [] });
      expect(result.success).toBe(false);
    });

    it("rejects empty assertions", () => {
      const result = params(runFlowTestTool).safeParse({ ...validInput, assertions: [] });
      expect(result.success).toBe(false);
    });

    it("rejects unknown action and assertion kind", () => {
      expect(params(runFlowTestTool).safeParse({
        ...validInput,
        steps: [{ action: "delete", target: "button" }],
      }).success).toBe(false);
      expect(params(runFlowTestTool).safeParse({
        ...validInput,
        assertions: [{ label: "x", kind: "equals", selector: "p", expected: "x" }],
      }).success).toBe(false);
    });

    it("accepts a boolean expected for not-blank assertions", () => {
      const result = params(runFlowTestTool).safeParse({
        ...validInput,
        assertions: [
          { label: "amount cleared", kind: "not-blank", selector: "input[name='amount']", expected: false },
        ],
      });
      expect(result.success).toBe(true);
    });

    it("rejects a boolean expected on count assertions", () => {
      const result = params(runFlowTestTool).safeParse({
        ...validInput,
        assertions: [{ label: "one row", kind: "count", selector: "[data-testid='row']", expected: true }],
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0].path).toEqual(["assertions", 0, "expected"]);
      }
    });

    it("rejects a non-boolean expected on not-blank assertions", () => {
      for (const expected of ["x", 1]) {
        const result = params(runFlowTestTool).safeParse({
          ...validInput,
          assertions: [{ label: "amount cleared", kind: "not-blank", selector: "input[name='amount']", expected }],
        });
        expect(result.success).toBe(false);
      }
    });

    it("converts to draft-7 JSON Schema with boolean expected only on the not-blank branch", () => {
      const schema = z.toJSONSchema(FlowTestInputSchema, {
        target: 'draft-7',
        io: 'input',
        reused: 'inline',
      });
      expect(schema).toBeDefined();
      const branches = (schema as any).properties.assertions.items.oneOf as Array<{
        properties: { kind: { const: string }; expected?: { type: string | string[] } };
      }>;
      expect(branches).toHaveLength(4);
      const notBlank = branches.find((b) => b.properties.kind.const === 'not-blank');
      expect(notBlank?.properties.expected?.type).toBe('boolean');
      for (const branch of branches.filter((b) => b.properties.kind.const !== 'not-blank')) {
        expect(branch.properties.expected?.type).toEqual(expect.arrayContaining(['string', 'number']));
        expect(branch.properties.expected?.type).not.toContain('boolean');
      }
    });
  });

  describe("tool descriptions are informative", () => {
    it("readFileTool description mentions path or file", () => {
      expect(readFileTool.description).toMatch(/path|file/i);
    });

    it("applyArtifactTool description mentions actions or changes", () => {
      expect(applyArtifactTool.description).toMatch(/action|change|file/i);
    });
  });
});
