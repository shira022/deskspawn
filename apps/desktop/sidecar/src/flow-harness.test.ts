import { describe, it, expect, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import { pathToFileURL } from "url";
import { FLOW_HARNESS_SCRIPT, patchViteConfigForFlowHarness } from "./flow-harness.js";

const createdDirs: string[] = [];

function makeProjectDir(): string {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".flow-harness-test-"));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("patchViteConfigForFlowHarness", () => {
  it("patches a one-line plugins array and is idempotent", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = "import { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [tailwindcss(), react()] });\n";
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("deskspawn-flow-harness");
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("plugins: [flowHarnessPlugin(), tailwindcss(), react()]");
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(true);

    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("patches a multi-line plugins array", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "import { defineConfig } from 'vite';",
      "export default defineConfig({",
      "  plugins: [",
      "    tailwindcss(),",
      "    react(),",
      "  ],",
      "});",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("plugins: [flowHarnessPlugin(),");
    expect(patched).toContain("tailwindcss(),");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("returns false without touching anything when vite.config.ts or the anchor is absent", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(warn).toHaveBeenCalled();

    const config = path.join(dir, "vite.config.ts");
    fs.writeFileSync(config, "export default {};\n", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe("export default {};\n");
  });
});

describe("generated Vite plugin", () => {
  it("injects the harness script before </body> and serves it from middleware", async () => {
    const dir = makeProjectDir();
    fs.writeFileSync(path.join(dir, "vite.config.ts"), "export default { plugins: [] };\n", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(true);

    const pluginPath = path.join(dir, "deskspawn-flow-harness.plugin.mjs");
    const mod = await import(pathToFileURL(pluginPath).href) as {
      default: () => {
        name: string;
        apply: string;
        transformIndexHtml: (html: string) => string;
        configureServer: (server: { middlewares: { use: (fn: (req: unknown, res: unknown, next: () => void) => void) => void } }) => void;
      };
    };
    const plugin = mod.default();
    expect(plugin.name).toBe("deskspawn-flow-harness");
    expect(plugin.apply).toBe("serve");

    const html = "<html><body><div id=\"root\"></div></body></html>";
    const transformed = plugin.transformIndexHtml(html);
    expect(transformed).toBe(
      "<html><body><div id=\"root\"></div><script type=\"module\" src=\"/__deskspawn/flow-harness.js\"></script>\n</body></html>",
    );
    expect(plugin.transformIndexHtml(transformed)).toBe(transformed);

    let middleware: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
    plugin.configureServer({ middlewares: { use: (fn) => { middleware = fn; } } });
    expect(middleware).toBeTypeOf("function");

    const headers: Record<string, string> = {};
    let body = "";
    let nextCalls = 0;
    const res = {
      setHeader: (k: string, v: string) => { headers[k] = v; },
      end: (data: string) => { body = data; },
    };
    middleware!({ url: "/__deskspawn/flow-harness.js?v=1" }, res, () => { nextCalls++; });
    expect(nextCalls).toBe(0);
    expect(headers["Content-Type"]).toBe("text/javascript");
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(body).toBe(FLOW_HARNESS_SCRIPT);

    middleware!({ url: "/src/main.tsx" }, res, () => { nextCalls++; });
    expect(nextCalls).toBe(1);
  });
});

interface FakeElement {
  tagName: string;
  textContent: string;
  value?: string;
  attrs: Record<string, string>;
  click: () => void;
  focus: () => void;
  dispatchEvent: (event: { type: string }) => boolean;
  addEventListener: (type: string, fn: () => void) => void;
  getAttribute: (name: string) => string | null;
}

function fakeElement(
  tagName: string,
  opts: { text?: string; attrs?: Record<string, string>; value?: string } = {},
): FakeElement {
  const listeners: Record<string, Array<() => void>> = {};
  const el: FakeElement = {
    tagName,
    textContent: opts.text ?? "",
    value: opts.value,
    attrs: opts.attrs ?? {},
    click: () => { for (const fn of listeners.click ?? []) fn(); },
    focus: () => {},
    dispatchEvent: (event) => {
      for (const fn of listeners[event.type] ?? []) fn();
      return true;
    },
    addEventListener: (type, fn) => {
      (listeners[type] ??= []).push(fn);
    },
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : null),
  };
  if (tagName.toLowerCase() === "input") {
    Object.defineProperty(el, "value", {
      configurable: true,
      get: () => (el as FakeElement & { _value?: string })._value ?? opts.value ?? "",
      set: (v: string) => { (el as FakeElement & { _value?: string })._value = v; },
    });
  }
  return el;
}

function matchesOne(el: FakeElement, selector: string): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (sel.startsWith("#")) return el.attrs.id === sel.slice(1);
  if (sel.startsWith("[")) {
    const attr = /^\[([^\]=]+)=['"]?([^'"\]]+)['"]?\]$/.exec(sel);
    if (attr) return el.attrs[attr[1]] === attr[2];
    const presence = /^\[([^\]]+)\]$/.exec(sel);
    return presence ? el.attrs[presence[1]] !== undefined : false;
  }
  const tagAttr = /^([a-z0-9]+)\[([^\]=]+)=['"]?([^'"\]]+)['"]?\]$/.exec(sel);
  if (tagAttr) {
    return el.tagName.toLowerCase() === tagAttr[1].toLowerCase() && el.attrs[tagAttr[2]] === tagAttr[3];
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function createHarness(elements: FakeElement[]) {
  const doc = {
    body: { innerText: undefined, textContent: elements.map((e) => e.textContent).join(" ") },
    querySelector: (selector: string) => elements.find((e) => selector.split(",").some((s) => matchesOne(e, s))) ?? null,
    querySelectorAll: (selector: string) => elements.filter((e) => selector.split(",").some((s) => matchesOne(e, s))),
  };
  const handlers: Array<(event: unknown) => void> = [];
  const replies: Array<Record<string, unknown>> = [];
  const replyTargets: string[] = [];
  class FakeEvent {
    type: string;
    constructor(type: string, _init?: unknown) { this.type = type; }
  }
  class FakeInput {
    _value = "";
    get value(): string { return this._value; }
    set value(v: string) { this._value = v; }
  }
  const win = {
    document: doc,
    parent: {
      postMessage: (data: Record<string, unknown>, targetOrigin: string) => {
        replies.push(data);
        replyTargets.push(targetOrigin);
      },
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      if (type === "message") handlers.push(fn);
    },
    Event: FakeEvent,
    MouseEvent: FakeEvent,
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeInput,
    HTMLSelectElement: FakeInput,
    requestAnimationFrame: (cb: () => void) => { setTimeout(cb, 0); },
    __deskspawn_errors: [] as string[],
    __deskspawnFlowHarnessInstalled: false as boolean,
  };
  new Function("window", "document", FLOW_HARNESS_SCRIPT)(win, doc);
  return {
    win,
    replies,
    replyTargets,
    emit: (data: unknown, source: unknown = win.parent, origin?: string) => {
      for (const fn of handlers) fn({ data, source, origin });
    },
  };
}

async function waitForReply(
  replies: Array<Record<string, unknown>>,
  minCount = 1,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (replies.length < minCount && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (replies.length < minCount) throw new Error("no flow-result reply received");
  return replies[minCount - 1];
}

describe("FLOW_HARNESS_SCRIPT", () => {
  const step = { action: "click", target: "text=Save entry" };
  const assertion = { label: "one row", kind: "count", selector: "[data-testid='row']", expected: 1 };

  it("installs only once and ignores requests from a non-parent source", async () => {
    const addSpy = vi.fn();
    const elements = [fakeElement("button", { text: "Save entry" })];
    const h = createHarness(elements);
    expect(h.win.__deskspawnFlowHarnessInstalled).toBe(true);

    const original = h.win.addEventListener;
    h.win.addEventListener = ((type: string, fn: (event: unknown) => void) => {
      addSpy(type, fn);
      original(type, fn);
    }) as typeof original;
    new Function("window", "document", FLOW_HARNESS_SCRIPT)(h.win, h.win.document);
    expect(addSpy).not.toHaveBeenCalled();

    h.emit({ source: "deskspawn-shell", type: "flow-request", id: "wrong-source", steps: [step], assertions: [assertion] }, {});
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);
  });

  it("rejects payloads over the 10 step or 10 assertion cap", async () => {
    const h = createHarness([fakeElement("button", { text: "Save entry" })]);
    const many = (n: number) => Array.from({ length: n }, () => step);

    h.emit({ source: "deskspawn-shell", type: "flow-request", id: "too-many-steps", steps: many(11), assertions: [assertion] });
    h.emit({ source: "deskspawn-shell", type: "flow-request", id: "too-many-assertions", steps: [step], assertions: many(11) });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);
  });

  it("executes steps and count/not-blank assertions and replies with the same id", async () => {
    const button = fakeElement("button", { text: "Save entry" });
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });
    const h = createHarness([
      button,
      fakeElement("li", { text: "1,200 USD", attrs: { "data-testid": "row" } }),
    ]);
    h.win.__deskspawn_errors.push("console noise");

    h.emit({
      source: "deskspawn-shell",
      type: "flow-request",
      id: "req-1",
      steps: [step],
      assertions: [
        assertion,
        { label: "page not blank", kind: "not-blank" },
      ],
    });

    const reply = await waitForReply(h.replies);
    expect(reply).toMatchObject({
      source: "deskspawn-flow-harness",
      type: "flow-result",
      id: "req-1",
      ran: true,
      passed: true,
      failures: [],
      notes: ["console noise"],
    });
    expect(clicks).toBe(1);
    expect(reply.results).toEqual([
      { label: "one row", kind: "count", expected: 1, actual: 1, passed: true },
      { label: "page not blank", kind: "not-blank", expected: undefined, actual: "Save entry 1,200 USD", passed: true },
    ]);
  });

  it("sets input values via the native setter and notes missing targets", async () => {
    const input = fakeElement("input", { attrs: { id: "amount" } });
    const events: string[] = [];
    input.addEventListener("input", () => { events.push("input"); });
    input.addEventListener("change", () => { events.push("change"); });
    const h = createHarness([input]);

    h.emit({
      source: "deskspawn-shell",
      type: "flow-request",
      id: "req-2",
      steps: [
        { action: "type", target: "#amount", value: "42" },
        { action: "click", target: "text=" },
      ],
      assertions: [{ label: "input value", kind: "text-contains", selector: "#amount", expected: "42" }],
    });

    const reply = await waitForReply(h.replies);
    expect(input.value).toBe("42");
    expect(events).toEqual(["input", "change"]);
    expect(reply).toMatchObject({ id: "req-2", ran: true, passed: false, failures: ["input value"] });
    expect(reply.notes).toContain("flow target not found: text=");
  });

  it("ignores duplicate request ids and drops requests while another is running", async () => {
    const button = fakeElement("button", { text: "Save entry" });
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });
    const h = createHarness([button]);
    const req = (id: string) => ({
      source: "deskspawn-shell",
      type: "flow-request",
      id,
      steps: [step],
      assertions: [],
    });

    h.emit(req("dup"));
    h.emit(req("dup"));
    h.emit(req("other"));

    const reply = await waitForReply(h.replies);
    expect(reply).toMatchObject({ id: "dup", ran: true, passed: true });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(clicks).toBe(1);
    expect(h.replies).toHaveLength(1);

    h.emit(req("other"));
    const second = await waitForReply(h.replies, 2);
    expect(second).toMatchObject({ id: "other", ran: true });
    expect(clicks).toBe(2);
  });

  it("caps the processed id set so the oldest id can be reused", async () => {
    const h = createHarness([]);
    const req = (id: string) => ({
      source: "deskspawn-shell",
      type: "flow-request",
      id,
      steps: [],
      assertions: [],
    });

    for (let i = 0; i < 21; i++) {
      h.emit(req(`id-${i}`));
      await waitForReply(h.replies, i + 1);
    }
    expect(h.replies).toHaveLength(21);

    h.emit(req("id-0"));
    const reply = await waitForReply(h.replies, 22);
    expect(reply).toMatchObject({ id: "id-0", ran: true });
  });

  it("replies to a non-empty http(s) event origin and falls back to '*' otherwise", async () => {
    const h = createHarness([]);
    const req = (id: string) => ({
      source: "deskspawn-shell",
      type: "flow-request",
      id,
      steps: [],
      assertions: [],
    });

    h.emit(req("http-origin"), h.win.parent, "http://localhost:5173");
    await waitForReply(h.replies, 1);
    expect(h.replyTargets[0]).toBe("http://localhost:5173");

    h.emit(req("https-origin"), h.win.parent, "https://preview.example");
    await waitForReply(h.replies, 2);
    expect(h.replyTargets[1]).toBe("https://preview.example");

    h.emit(req("null-origin"), h.win.parent, "null");
    await waitForReply(h.replies, 3);
    expect(h.replyTargets[2]).toBe("*");

    h.emit(req("missing-origin"));
    await waitForReply(h.replies, 4);
    expect(h.replyTargets[3]).toBe("*");
  });
});
