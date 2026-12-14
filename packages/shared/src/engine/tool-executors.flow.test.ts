// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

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

vi.mock("html2canvas", () => ({ default: vi.fn() }));
vi.mock("pixelmatch", () => ({ default: vi.fn() }));

import { evaluateFlowAssertion, resolveFlowTarget, runFlowTest } from "./tool-executors";
import type { FlowAssertion } from "./tools";

function mountFixture(): Document {
  document.body.innerHTML = `
    <div id="root">
      <a href="#" class="candidate">Save entry now</a>
      <button class="candidate" data-testid="add-btn">Save entry</button>
      <input name="amount" data-testid="amount-input" value="1200" />
      <ul>
        <li data-testid="expense-row" data-value="12.5">12.5 USD</li>
        <li data-testid="expense-row">7 USD</li>
        <li data-testid="plain-row">12 apples</li>
        <li data-testid="plain-row">3 oranges</li>
      </ul>
      <p data-testid="total">Total: 19.5</p>
    </div>`;
  return document;
}

function assertion(overrides: Partial<FlowAssertion>): FlowAssertion {
  return { label: "check", kind: "not-blank", ...overrides };
}

describe("resolveFlowTarget", () => {
  beforeEach(() => {
    mountFixture();
  });

  it("resolves text= targets by exact label before a containing label", () => {
    const target = resolveFlowTarget(document, "text=Save entry");
    expect(target?.tagName.toLowerCase()).toBe("button");
    expect(target?.getAttribute("data-testid")).toBe("add-btn");
  });

  it("falls back to a containing label", () => {
    expect(resolveFlowTarget(document, "text=Save entry now")?.tagName.toLowerCase()).toBe("a");
  });

  it("resolves CSS selectors and returns null for invalid ones", () => {
    expect(resolveFlowTarget(document, "[data-testid='total']")?.textContent).toContain("19.5");
    expect(resolveFlowTarget(document, "[")).toBeNull();
  });
});

describe("evaluateFlowAssertion", () => {
  beforeEach(() => {
    mountFixture();
  });

  it("count compares the number of matched elements", () => {
    const pass = evaluateFlowAssertion(document, assertion({
      label: "two rows", kind: "count", selector: "[data-testid='expense-row']", expected: 2,
    }));
    expect(pass).toMatchObject({ label: "two rows", kind: "count", actual: 2, passed: true });

    const fail = evaluateFlowAssertion(document, assertion({
      label: "one row", kind: "count", selector: "[data-testid='expense-row']", expected: 1,
    }));
    expect(fail.passed).toBe(false);
  });

  it("text-contains reads the matched element text", () => {
    expect(evaluateFlowAssertion(document, assertion({
      label: "total", kind: "text-contains", selector: "[data-testid='total']", expected: "19.5",
    })).passed).toBe(true);
    expect(evaluateFlowAssertion(document, assertion({
      label: "total", kind: "text-contains", selector: "[data-testid='total']", expected: "99",
    })).passed).toBe(false);
  });

  it("sum prefers data-value and otherwise parses the first number", () => {
    const withDataValue = evaluateFlowAssertion(document, assertion({
      label: "sum", kind: "sum", selector: "[data-testid='expense-row']", expected: 19.5,
    }));
    expect(withDataValue.actual).toBe(19.5);
    expect(withDataValue.passed).toBe(true);

    const withoutDataValue = evaluateFlowAssertion(document, assertion({
      label: "sum", kind: "sum", selector: "[data-testid='plain-row']", expected: 15,
    }));
    expect(withoutDataValue.actual).toBe(15);
    expect(withoutDataValue.passed).toBe(true);
  });

  it("not-blank checks the document body text", () => {
    expect(evaluateFlowAssertion(document, assertion({ label: "not blank" })).passed).toBe(true);
    document.body.innerHTML = "<div></div>";
    expect(evaluateFlowAssertion(document, assertion({ label: "blank" })).passed).toBe(false);
  });

  it("a missing selector never passes and reports an undefined actual", () => {
    const result = evaluateFlowAssertion(document, assertion({
      label: "bad", kind: "count", expected: 1,
    }));
    expect(result.passed).toBe(false);
    expect(result.actual).toBeUndefined();
  });

  it("an invalid selector never passes", () => {
    const result = evaluateFlowAssertion(document, assertion({
      label: "bad", kind: "text-contains", selector: "[", expected: "19.5",
    }));
    expect(result.passed).toBe(false);
  });
});

describe("runFlowTest", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  it("returns ran: false when no preview iframe exists", async () => {
    const result = await runFlowTest({
      steps: [{ action: "click", target: "text=Save entry" }],
      assertions: [{ label: "row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    });
    expect(result).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: ["preview iframe not available"],
    });
  });

  it("reports failed assertion labels and captured console errors", async () => {
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<p data-testid="status">ready</p>';
    (iframe.contentWindow as unknown as { __deskspawn_errors: string[] }).__deskspawn_errors = ["boom"];

    const result = await runFlowTest({
      steps: [{ action: "click", target: "text=Save entry" }],
      assertions: [{ label: "missing row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    });

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(false);
    expect(result.failures).toEqual(["missing row"]);
    expect(result.results).toHaveLength(1);
    expect(result.notes).toContain("flow target not found: text=Save entry");
    expect(result.notes).toContain("boom");
  });
});
