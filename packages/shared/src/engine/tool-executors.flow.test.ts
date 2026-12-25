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

import {
  evaluateFlowAssertion,
  FLOW_PREVIEW_NOT_READY_NOTE,
  resolveFlowTarget,
  runFlowTest,
} from "./tool-executors";
import { getRightPane, setRightPane } from "../lib/preview/pane";
import type { FlowAssertion, FlowTestInput } from "./tools";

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

function assertion(overrides: Record<string, unknown>): FlowAssertion {
  return { label: "check", kind: "not-blank", ...overrides } as FlowAssertion;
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

  it("resolves an empty text= label to no target", () => {
    expect(resolveFlowTarget(document, "text=")).toBeNull();
    expect(resolveFlowTarget(document, "text=   ")).toBeNull();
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

    const booleanExpected = evaluateFlowAssertion(document, assertion({
      label: "boolean expected", kind: "count", selector: "[data-testid='expense-row']",
      expected: true,
    }));
    expect(booleanExpected).toMatchObject({ actual: undefined, passed: false });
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

  it("not-blank checks the document body text when no selector is given", () => {
    const pass = evaluateFlowAssertion(document, assertion({ label: "not blank" }));
    expect(pass.passed).toBe(true);
    expect(pass.actual).toContain("Save entry now");
    document.body.innerHTML = "<div></div>";
    const blank = evaluateFlowAssertion(document, assertion({ label: "blank" }));
    expect(blank.passed).toBe(false);
    expect(blank.actual).toBe("");
  });

  it("not-blank reads the value of a selected input and honours expected: false", () => {
    const selected = "[data-testid='amount-input']";
    const pass = evaluateFlowAssertion(document, assertion({ label: "amount filled", selector: selected }));
    expect(pass).toMatchObject({ actual: "1200", passed: true });

    expect(evaluateFlowAssertion(document, assertion({
      label: "string expected ignored", selector: selected, expected: "x",
    }))).toMatchObject({ actual: "1200", passed: true });

    const expectsEmpty = evaluateFlowAssertion(document, assertion({
      label: "amount empty", selector: selected, expected: false,
    }));
    expect(expectsEmpty).toMatchObject({ actual: "1200", passed: false });

    (document.querySelector(selected) as HTMLInputElement).value = "   ";
    const empty = evaluateFlowAssertion(document, assertion({ label: "amount empty", selector: selected }));
    expect(empty).toMatchObject({ actual: "", passed: false });

    const inverted = evaluateFlowAssertion(document, assertion({
      label: "amount cleared", selector: selected, expected: false,
    }));
    expect(inverted).toMatchObject({ actual: "", passed: true });

    expect(evaluateFlowAssertion(document, assertion({
      label: "string expected ignored on empty", selector: selected, expected: "x",
    }))).toMatchObject({ actual: "", passed: false });
  });

  it("not-blank reads the text of a non-input element and honours expected: false", () => {
    const pass = evaluateFlowAssertion(document, assertion({
      label: "receipt text", selector: "[data-testid='total']",
    }));
    expect(pass).toMatchObject({ actual: "Total: 19.5", passed: true });

    const expectsEmpty = evaluateFlowAssertion(document, assertion({
      label: "receipt empty", selector: "[data-testid='total']", expected: false,
    }));
    expect(expectsEmpty).toMatchObject({ actual: "Total: 19.5", passed: false });
  });

  it("not-blank reads textarea and select values", () => {
    document.body.innerHTML = `
      <textarea id="notes"></textarea>
      <select id="choice"><option value="">--</option><option value="yes">Yes</option></select>`;
    const notes = document.getElementById("notes") as HTMLTextAreaElement;
    const choice = document.getElementById("choice") as HTMLSelectElement;

    expect(evaluateFlowAssertion(document, assertion({
      label: "notes empty", selector: "#notes", expected: false,
    }))).toMatchObject({ actual: "", passed: true });
    notes.value = "hello";
    expect(evaluateFlowAssertion(document, assertion({
      label: "notes filled", selector: "#notes",
    }))).toMatchObject({ actual: "hello", passed: true });

    expect(evaluateFlowAssertion(document, assertion({
      label: "choice empty", selector: "#choice", expected: false,
    }))).toMatchObject({ actual: "", passed: true });
    choice.value = "yes";
    expect(evaluateFlowAssertion(document, assertion({
      label: "choice filled", selector: "#choice",
    }))).toMatchObject({ actual: "yes", passed: true });
  });

  it("not-blank fails with an undefined actual when the selector element is missing, even with expected: false", () => {
    const result = evaluateFlowAssertion(document, assertion({
      label: "missing field", selector: "[data-testid='does-not-exist']",
    }));
    expect(result.passed).toBe(false);
    expect(result.actual).toBeUndefined();

    const inverted = evaluateFlowAssertion(document, assertion({
      label: "missing field", selector: "[data-testid='does-not-exist']", expected: false,
    }));
    expect(inverted.passed).toBe(false);
    expect(inverted.actual).toBeUndefined();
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

  it("text-contains fails closed when expected is undefined or null", () => {
    document.body.innerHTML = '<p data-testid="status">value is undefined</p>';
    const missing = evaluateFlowAssertion(document, assertion({
      label: "missing expected", kind: "text-contains", selector: "[data-testid='status']",
      expected: undefined,
    }));
    expect(missing.passed).toBe(false);

    const nullish = evaluateFlowAssertion(document, assertion({
      label: "null expected", kind: "text-contains", selector: "[data-testid='status']",
      expected: null as unknown as string,
    }));
    expect(nullish.passed).toBe(false);
  });

  it("sum strips thousands separators before parsing numbers", () => {
    document.body.innerHTML = '<span data-testid="amount">1,200 USD</span>';
    const result = evaluateFlowAssertion(document, assertion({
      label: "sum with separators", kind: "sum", selector: "[data-testid='amount']", expected: 1200,
    }));
    expect(result.actual).toBe(1200);
    expect(result.passed).toBe(true);
  });
});

function mountSameOriginIframe(): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.id = "preview-iframe";
  document.body.appendChild(iframe);
  Object.defineProperty(iframe, "src", {
    configurable: true,
    value: `${window.location.origin}/`,
  });
  iframe.contentDocument!.body.innerHTML = '<div id="root"><div>ready</div></div>';
  return iframe;
}

describe("runFlowTest", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    setRightPane("preview");
  });

  it("returns ran: false when no preview iframe exists", async () => {
    const result = await runFlowTest(
      {
        steps: [{ action: "click", target: "text=Save entry" }],
        assertions: [{ label: "row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
      },
      { iframeWaitMs: 10, reload: false },
    );
    expect(result).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: ["preview iframe not available"],
    });
  });

  it("returns unavailable for an empty or about:blank iframe src", async () => {
    const criteria: FlowTestInput = {
      steps: [{ action: "click", target: "text=Save entry" }],
      assertions: [{ label: "row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
    };
    const expected = {
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: ["preview iframe not available"],
    };
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    document.body.appendChild(iframe);
    expect(await runFlowTest(criteria, { reload: false })).toEqual(expected);

    iframe.src = "about:blank";
    expect(await runFlowTest(criteria, { reload: false })).toEqual(expected);

    iframe.src = "about:blank#x";
    expect(await runFlowTest(criteria, { reload: false })).toEqual(expected);

    iframe.src = "javascript:void(0)";
    expect(await runFlowTest(criteria, { reload: false })).toEqual(expected);
  });

  it("reports failed assertion labels and captured console errors", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<p data-testid="status">ready</p>';
    (iframe.contentWindow as unknown as { __deskspawn_errors: string[] }).__deskspawn_errors = ["boom"];

    const result = await runFlowTest(
      {
        steps: [{ action: "click", target: "text=Save entry" }],
        assertions: [{ label: "missing row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(false);
    expect(result.failures).toEqual(["missing row"]);
    expect(result.results).toHaveLength(1);
    expect(result.notes).toContain("flow target not found: text=Save entry");
    expect(result.notes).toContain("boom");
  });

  it("does not click any button for an empty text= label", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<button id="danger">Delete everything</button>';
    const clickSpy = vi.fn();
    doc.getElementById("danger")!.addEventListener("click", clickSpy);

    await runFlowTest(
      {
        steps: [{ action: "click", target: "text=" }],
        assertions: [{ label: "has button", kind: "count", selector: "#danger", expected: 1 }],
      },
      { reload: false },
    );

    expect(clickSpy).not.toHaveBeenCalled();
  });

  it("settles even when the preview window never fires animation frames", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<button id="add">Add</button>';
    Object.defineProperty(iframe.contentWindow!, "requestAnimationFrame", {
      configurable: true,
      value: vi.fn(() => 0),
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    const guard = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("settle wait did not terminate")), 2000);
    });
    try {
      const result = await Promise.race([
        runFlowTest(
          {
            steps: [{ action: "click", target: "#add" }],
            assertions: [{ label: "has button", kind: "count", selector: "#add", expected: 1 }],
          },
          { reload: false },
        ),
        guard,
      ]);
      expect(result.ran).toBe(true);
      expect(result.passed).toBe(true);
    } finally {
      clearTimeout(timer);
    }
  });

  it("switches from the DB pane to preview and runs when the iframe mounts shortly after", async () => {
    setRightPane("db");
    const promise = runFlowTest(
      {
        steps: [{ action: "click", target: "#add" }],
        assertions: [{ label: "has button", kind: "count", selector: "#add", expected: 1 }],
      },
      { iframeWaitMs: 500, reload: false },
    );

    setTimeout(() => {
      const iframe = mountSameOriginIframe();
      iframe.contentDocument!.body.innerHTML = '<button id="add">Add</button>';
    }, 60);

    const result = await promise;
    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(getRightPane()).toBe("preview");
  });

  it("waits for the preview to render before running steps", async () => {
    const iframe = mountSameOriginIframe();
    const root = iframe.contentDocument!.getElementById("root")!;
    root.innerHTML = "";

    setTimeout(() => {
      root.innerHTML = '<button id="add">Add</button><div data-testid="row">1</div>';
    }, 40);

    const result = await runFlowTest(
      {
        steps: [{ action: "click", target: "#add" }],
        assertions: [{ label: "row", kind: "count", selector: "[data-testid='row']", expected: 1 }],
      },
      { reload: false, readyTimeoutMs: 1000, renderPollIntervalMs: 20, renderFallbackWaitMs: 10 },
    );

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(result.results[0]).toMatchObject({ label: "row", passed: true });
  });

  it("returns not-run instead of failed when the preview never renders", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<div id="root"></div><button id="danger">Delete everything</button>';
    const clickSpy = vi.fn();
    doc.getElementById("danger")!.addEventListener("click", clickSpy);

    const result = await runFlowTest(
      {
        steps: [{ action: "click", target: "#danger" }],
        assertions: [{ label: "no danger", kind: "count", selector: "#danger", expected: 0 }],
      },
      { reload: false, readyTimeoutMs: 120, renderPollIntervalMs: 20 },
    );

    expect(result).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_PREVIEW_NOT_READY_NOTE],
    });
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it("select action sets the select value and dispatches change", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category" data-testid="category">
          <option value="">--</option>
          <option value="food">Food</option>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    const events: string[] = [];
    select.addEventListener("input", () => events.push("input"));
    select.addEventListener("change", () => events.push("change"));

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: 'select[name="category"]', value: "food" }],
        assertions: [{ label: "category selected", kind: "not-blank", selector: 'select[name="category"]' }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(select.value).toBe("food");
    expect(events).toContain("input");
    expect(events).toContain("change");
  });

  it("select action honours an explicit empty value for a placeholder option", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category" data-testid="category">
          <option value="">選択してください</option>
          <option value="food" selected>食費</option>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    expect(select.value).toBe("food");
    const events: string[] = [];
    select.addEventListener("change", () => events.push("change"));

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: 'select[name="category"]', value: "" }],
        assertions: [{ label: "category cleared", kind: "not-blank", selector: 'select[name="category"]', expected: false }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(select.value).toBe("");
    expect(events).toContain("change");
    expect(result.notes).toEqual([]);
  });

  it("repairs a legacy click on an option by selecting the owning select", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category" data-testid="category">
          <option value="">--</option>
          <option value="food">Food</option>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    const option = doc.querySelector('select[name="category"] option[value="food"]') as HTMLOptionElement;
    let optionClicks = 0;
    const events: string[] = [];
    option.addEventListener("click", () => { optionClicks++; });
    select.addEventListener("change", () => events.push("change"));

    const result = await runFlowTest(
      {
        steps: [{ action: "click", target: 'select[name="category"] option[value="food"]' }],
        assertions: [{ label: "category selected", kind: "not-blank", selector: 'select[name="category"]' }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(select.value).toBe("food");
    expect(events).toContain("change");
    expect(optionClicks).toBe(0);
  });

  it("selects an option inside an optgroup and fires change", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category">
          <option value="">--</option>
          <optgroup label="Meals"><option value="food">Food</option></optgroup>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    const events: string[] = [];
    select.addEventListener("change", () => events.push("change"));

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: 'select[name="category"]', value: "food" }],
        assertions: [{ label: "category selected", kind: "not-blank", selector: 'select[name="category"]' }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(select.value).toBe("food");
    expect(events).toContain("change");
    expect(result.notes).toEqual([]);
  });

  it("notes a disabled option without changing the select value", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category">
          <option value="">--</option>
          <option value="food" disabled>Food</option>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    const target = 'select[name="category"] option[value="food"]';

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target, value: "food" }],
        assertions: [{ label: "root present", kind: "count", selector: "#root", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(select.value).toBe("");
    expect(result.notes).toContain(`flow target disabled: ${target}`);
  });

  it("notes an option inside a disabled optgroup without changing the select value", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category">
          <option value="">--</option>
          <optgroup label="Meals" disabled><option value="food">Food</option></optgroup>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    const target = 'option[value="food"]';

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target, value: "food" }],
        assertions: [{ label: "root present", kind: "count", selector: "#root", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(select.value).toBe("");
    expect(result.notes).toContain(`flow target disabled: ${target}`);
  });

  it("notes a disabled select without changing the select value", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category" disabled>
          <option value="">--</option>
          <option value="food">Food</option>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: 'select[name="category"]', value: "food" }],
        assertions: [{ label: "root present", kind: "count", selector: "#root", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(select.value).toBe("");
    expect(result.notes).toContain("flow target disabled: select[name=\"category\"]");
  });

  it("notes a detached option with no owning select without throwing", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<div id="root"><option id="detached" value="food">Food</option></div>';

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: "#detached", value: "food" }],
        assertions: [{ label: "root present", kind: "count", selector: "#root", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(result.notes).toContain("flow target has no owning select: #detached");
  });

  it("notes a select action on a non-select element", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<div id="root"><button id="danger">Delete</button></div>';
    let clicks = 0;
    doc.getElementById("danger")!.addEventListener("click", () => { clicks++; });

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: "#danger", value: "food" }],
        assertions: [{ label: "root present", kind: "count", selector: "#root", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(clicks).toBe(0);
    expect(result.notes).toContain("flow select target is not a <select> or <option>: #danger");
  });

  it("notes an unknown option value and keeps the previous selection", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = `
      <div id="root">
        <select name="category">
          <option value="">--</option>
          <option value="food" selected>Food</option>
        </select>
      </div>`;
    const select = doc.querySelector('select[name="category"]') as HTMLSelectElement;
    expect(select.value).toBe("food");

    const result = await runFlowTest(
      {
        steps: [{ action: "select", target: 'select[name="category"]', value: "bogus" }],
        assertions: [{ label: "root present", kind: "count", selector: "#root", expected: 1 }],
      },
      { reload: false },
    );

    expect(result.ran).toBe(true);
    expect(select.value).toBe("food");
    expect(result.notes).toContain("flow select option not found: bogus");
  });

  it("still clicks buttons and types into inputs normally", async () => {
    const iframe = mountSameOriginIframe();
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = '<div id="root"><input id="amount" /><button id="add">Add</button></div>';
    const input = doc.getElementById("amount") as HTMLInputElement;
    const button = doc.getElementById("add") as HTMLButtonElement;
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });

    const result = await runFlowTest(
      {
        steps: [
          { action: "type", target: "#amount", value: "42" },
          { action: "click", target: "#add" },
        ],
        assertions: [{ label: "amount filled", kind: "not-blank", selector: "#amount" }],
      },
      { reload: false },
    );

    expect(result.passed).toBe(true);
    expect(input.value).toBe("42");
    expect(clicks).toBe(1);
  });

  it("reloads the iframe and waits for its load event before running steps", async () => {
    const iframe = document.createElement("iframe");
    iframe.id = "preview-iframe";
    document.body.appendChild(iframe);
    Object.defineProperty(iframe, "src", {
      configurable: true,
      writable: true,
      value: `${window.location.origin}/`,
    });
    iframe.contentDocument!.body.innerHTML = '<div id="root"><button id="add">Add</button></div>';

    let settled = false;
    const promise = runFlowTest(
      {
        steps: [{ action: "click", target: "#add" }],
        assertions: [{ label: "has button", kind: "count", selector: "#add", expected: 1 }],
      },
      { readyTimeoutMs: 1000, renderPollIntervalMs: 20 },
    ).then((result) => {
      settled = true;
      return result;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);

    iframe.dispatchEvent(new Event("load"));
    const result = await promise;
    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
  });
});
