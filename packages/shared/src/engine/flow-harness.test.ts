// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import fs from "node:fs";
import path from "node:path";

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
  FLOW_ASSERTION_LIMIT,
  FLOW_HARNESS_BUSY_NOTE,
  FLOW_HARNESS_NO_RESPONSE_NOTE,
  FLOW_HARNESS_ORIGIN_SOURCE,
  FLOW_HARNESS_REQUEST_TYPE,
  FLOW_HARNESS_RESULT_SOURCE,
  FLOW_HARNESS_RESULT_TYPE,
  FLOW_HARNESS_URL_PATH,
  FLOW_IFRAME_UNAVAILABLE_NOTE,
  FLOW_MAX_STRING_LENGTH,
  FLOW_PAYLOAD_REJECTED_NOTE,
  FLOW_STEP_LIMIT,
  runFlowTestViaPostMessage,
  type FlowPostMessageRequest,
} from "./flow-harness";
import { runFlowTest } from "./tool-executors";
import type { FlowTestInput } from "./tools";

const PREVIEW_ORIGIN = "https://localhost:5174";
const input: FlowTestInput = {
  steps: [{ action: "click", target: "#add" }],
  assertions: [{ label: "one row", kind: "count", selector: ".row", expected: 1 }],
};

function mountIframe(src = `${PREVIEW_ORIGIN}/`): HTMLIFrameElement {
  document.body.innerHTML = "";
  const iframe = document.createElement("iframe");
  iframe.id = "preview-iframe";
  if (src) iframe.src = src;
  document.body.appendChild(iframe);
  return iframe;
}

function dispatchReply(
  iframe: HTMLIFrameElement,
  id: string,
  origin: string,
  overrides: Record<string, unknown> = {},
  source: unknown = iframe.contentWindow,
): void {
  window.dispatchEvent(new MessageEvent("message", {
    source: source as MessageEventSource | null,
    origin,
    data: {
      source: FLOW_HARNESS_RESULT_SOURCE,
      type: FLOW_HARNESS_RESULT_TYPE,
      id,
      ran: true,
      passed: true,
      results: [{ label: "one row", kind: "count", expected: 1, actual: 1, passed: true }],
      failures: [],
      notes: ["ok"],
      ...overrides,
    },
  }));
}

async function waitForPost(
  postSpy: MockInstance,
  expectedCalls = 1,
): Promise<void> {
  await vi.waitFor(() => {
    expect(postSpy).toHaveBeenCalledTimes(expectedCalls);
  });
}

function setDesktopEnv(value: boolean): void {
  (window as unknown as { __DESKSPAWN_DESKTOP__?: boolean }).__DESKSPAWN_DESKTOP__ = value;
}

function renderPreviewRoot(iframe: HTMLIFrameElement): void {
  const doc = document.implementation.createHTMLDocument("preview");
  doc.body.innerHTML = '<div id="root"><div>ready</div></div>';
  Object.defineProperty(iframe, "contentDocument", { configurable: true, value: doc });
}

describe("runFlowTestViaPostMessage", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("sends the exact protocol request to the preview origin and resolves on a valid reply", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    expect(postSpy).toHaveBeenCalledTimes(1);
    const [request, targetOrigin] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request).toMatchObject({
      source: FLOW_HARNESS_ORIGIN_SOURCE,
      type: FLOW_HARNESS_REQUEST_TYPE,
      steps: input.steps,
      assertions: input.assertions,
    });
    expect(typeof request.id).toBe("string");
    expect(targetOrigin).toBe(PREVIEW_ORIGIN);

    dispatchReply(iframe, request.id, PREVIEW_ORIGIN, {
      passed: false,
      results: [{ label: "one row", kind: "count", expected: 1, actual: 0, passed: false }],
      failures: ["one row"],
      notes: ["a".repeat(600), "boom"],
    });

    expect(await promise).toEqual({
      ran: true,
      passed: false,
      results: [{ label: "one row", kind: "count", expected: 1, actual: 0, passed: false }],
      failures: ["one row"],
      notes: ["a".repeat(500), "boom"],
    });
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it("accepts a payload containing a select step and preserves its value", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const selectInput: FlowTestInput = {
      steps: [{ action: "select", target: 'select[name="category"]', value: "food" }],
      assertions: input.assertions,
    };

    const promise = runFlowTestViaPostMessage(iframe, selectInput, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const [request] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request.steps).toEqual(selectInput.steps);
    dispatchReply(iframe, request.id, PREVIEW_ORIGIN);
    expect((await promise).ran).toBe(true);
  });

  it("clamps request strings and drops invalid expected values without mutating caller objects", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const longInput: FlowTestInput = {
      steps: [{ action: "type", target: "t".repeat(600), value: "v".repeat(600) }],
      assertions: [
        { label: "l".repeat(600), kind: "count", selector: "s".repeat(600), expected: "e".repeat(600) },
        { label: "bad expected", kind: "sum", selector: "#sum", expected: Number.POSITIVE_INFINITY },
      ],
    };

    const promise = runFlowTestViaPostMessage(iframe, longInput, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const [request] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request.steps[0].target).toBe("t".repeat(FLOW_MAX_STRING_LENGTH));
    expect(request.steps[0].value).toBe("v".repeat(FLOW_MAX_STRING_LENGTH));
    expect(request.assertions[0].label).toBe("l".repeat(FLOW_MAX_STRING_LENGTH));
    expect(request.assertions[0].selector).toBe("s".repeat(FLOW_MAX_STRING_LENGTH));
    expect(request.assertions[0].expected).toBe("e".repeat(FLOW_MAX_STRING_LENGTH));
    expect(request.assertions[1].expected).toBeUndefined();
    expect(longInput.steps[0].target).toBe("t".repeat(600));
    expect(request.steps).not.toBe(longInput.steps);
    expect(request.assertions).not.toBe(longInput.assertions);

    dispatchReply(iframe, request.id, PREVIEW_ORIGIN);
    expect((await promise).ran).toBe(true);
  });

  it("drops a boolean expected from non-not-blank assertions in the request", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const criteria: FlowTestInput = {
      steps: [{ action: "click", target: "#add" }],
      assertions: [
        { label: "one row", kind: "count", selector: ".row", expected: true as unknown as number },
        { label: "field cleared", kind: "not-blank", selector: "#amount", expected: false },
      ],
    };

    const promise = runFlowTestViaPostMessage(iframe, criteria, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const [request] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request.assertions[0]).toEqual({ label: "one row", kind: "count", selector: ".row" });
    expect(request.assertions[0]).not.toHaveProperty("expected");
    expect(request.assertions[1].expected).toBe(false);

    dispatchReply(iframe, request.id, PREVIEW_ORIGIN);
    expect((await promise).ran).toBe(true);
  });

  it("strips a boolean actual and drops a boolean expected on non-not-blank results", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, id, PREVIEW_ORIGIN, {
      results: [
        { label: "one row", kind: "count", expected: true, actual: true, passed: true },
        { label: "field cleared", kind: "not-blank", expected: false, actual: false, passed: true },
      ],
    });
    const result = await promise;
    expect(result.results[0]).toEqual({ label: "one row", kind: "count", passed: true });
    expect(result.results[0].expected).toBeUndefined();
    expect(result.results[0].actual).toBeUndefined();
    expect(result.results[1]).toEqual({
      label: "field cleared", kind: "not-blank", expected: false, passed: true,
    });
    expect(result.results[1].actual).toBeUndefined();
  });

  it("drops a string expected on not-blank and a boolean expected on count in both directions", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const criteria: FlowTestInput = {
      steps: [{ action: "click", target: "#add" }],
      assertions: [
        { label: "blank", kind: "not-blank", selector: "#amount", expected: "x" as unknown as boolean },
        { label: "one row", kind: "count", selector: ".row", expected: true as unknown as number },
      ],
    };

    const promise = runFlowTestViaPostMessage(iframe, criteria, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const [request] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request.assertions[0]).not.toHaveProperty("expected");
    expect(request.assertions[1]).not.toHaveProperty("expected");

    dispatchReply(iframe, request.id, PREVIEW_ORIGIN, {
      results: [
        { label: "blank", kind: "not-blank", expected: "x", actual: "", passed: true },
        { label: "one row", kind: "count", expected: true, actual: 1, passed: true },
      ],
    });
    const result = await promise;
    expect(result.results[0].expected).toBeUndefined();
    expect(result.results[1].expected).toBeUndefined();
  });

  it("passes a boolean expected through the request and reply sanitizers for not-blank", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const criteria: FlowTestInput = {
      steps: [{ action: "type", target: "#amount", value: "" }],
      assertions: [
        { label: "field cleared", kind: "not-blank", selector: "#amount", expected: false },
      ],
    };

    const promise = runFlowTestViaPostMessage(iframe, criteria, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const [request] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request.assertions[0].expected).toBe(false);

    dispatchReply(iframe, request.id, PREVIEW_ORIGIN, {
      results: [
        { label: "field cleared", kind: "not-blank", expected: false, actual: "", passed: true },
      ],
    });
    const result = await promise;
    expect(result.results).toEqual([
      { label: "field cleared", kind: "not-blank", expected: false, actual: "", passed: true },
    ]);
  });

  it("ignores replies from a different origin or a different source window and times out", async () => {
    vi.useFakeTimers();
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 150, retryMs: 50 });
    await vi.advanceTimersByTimeAsync(0);
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, id, "http://evil.example");
    dispatchReply(iframe, id, PREVIEW_ORIGIN, {}, window);
    dispatchReply(iframe, "other-id", PREVIEW_ORIGIN);

    await vi.advanceTimersByTimeAsync(150);
    expect(await promise).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_HARNESS_NO_RESPONSE_NOTE],
    });
  });

  it("rejects replies with a wrong type, wrong source or non-boolean ran/passed", async () => {
    vi.useFakeTimers();
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 150, retryMs: 50 });
    await vi.advanceTimersByTimeAsync(0);
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, id, PREVIEW_ORIGIN, { type: "wrong-type" });
    dispatchReply(iframe, id, PREVIEW_ORIGIN, { source: "wrong-source" });
    dispatchReply(iframe, id, PREVIEW_ORIGIN, { ran: "true" });
    dispatchReply(iframe, id, PREVIEW_ORIGIN, { passed: 1 });

    await vi.advanceTimersByTimeAsync(150);
    expect(await promise).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_HARNESS_NO_RESPONSE_NOTE],
    });
  });

  it("keeps retrying until the timeout and resolves on the second send", async () => {
    vi.useFakeTimers();
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 60 });
    await vi.advanceTimersByTimeAsync(0);
    expect(postSpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(60);
    expect(postSpy).toHaveBeenCalledTimes(2);
    const id = (postSpy.mock.calls[1][0] as FlowPostMessageRequest).id;
    dispatchReply(iframe, id, PREVIEW_ORIGIN);

    expect((await promise).ran).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(postSpy).toHaveBeenCalledTimes(2);
  });

  it("times out honestly when the harness never replies", async () => {
    vi.useFakeTimers();
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 160, retryMs: 50 });
    await vi.advanceTimersByTimeAsync(160);
    const result = await promise;
    expect(result).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_HARNESS_NO_RESPONSE_NOTE],
    });
    expect(postSpy).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(500);
    expect(postSpy).toHaveBeenCalledTimes(4);
  });

  it("clears the retry interval when the timeout fires", async () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");
    const iframe = mountIframe();
    vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 150, retryMs: 50 });
    await vi.advanceTimersByTimeAsync(0);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const intervalId = setIntervalSpy.mock.results[0].value;

    await vi.advanceTimersByTimeAsync(150);
    await promise;
    expect(clearIntervalSpy).toHaveBeenCalledWith(intervalId);
  });

  it("serializes concurrent calls and produces distinct ids", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const firstPromise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    const secondPromise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    expect(postSpy).toHaveBeenCalledTimes(1);
    const firstId = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, firstId, PREVIEW_ORIGIN);
    expect((await firstPromise).ran).toBe(true);
    await waitForPost(postSpy, 2);
    expect(postSpy).toHaveBeenCalledTimes(2);
    const secondId = (postSpy.mock.calls[1][0] as FlowPostMessageRequest).id;
    expect(secondId).not.toBe(firstId);

    dispatchReply(iframe, secondId, PREVIEW_ORIGIN);
    expect((await secondPromise).ran).toBe(true);
  });

  it("returns the existing unavailable shape for missing or non-http iframe src", async () => {
    const expected = {
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_IFRAME_UNAVAILABLE_NOTE],
    };
    expect(await runFlowTestViaPostMessage(mountIframe(""), input)).toEqual(expected);
    expect(await runFlowTestViaPostMessage(mountIframe("about:blank"), input)).toEqual(expected);
    expect(await runFlowTestViaPostMessage(mountIframe("data:text/html,hi"), input)).toEqual(expected);
    expect(await runFlowTestViaPostMessage(mountIframe("javascript:void(0)"), input)).toEqual(expected);
  });

  it("removes the message listener after resolving", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const id = (vi.mocked(iframe.contentWindow!.postMessage).mock.calls[0][0] as FlowPostMessageRequest).id;
    dispatchReply(iframe, id, PREVIEW_ORIGIN);
    expect((await promise).ran).toBe(true);

    const messageAdds = addSpy.mock.calls.filter(([type]) => type === "message");
    const messageRemoves = removeSpy.mock.calls.filter(([type]) => type === "message");
    expect(messageAdds).toHaveLength(1);
    expect(messageRemoves).toHaveLength(1);
    expect(messageRemoves[0][1]).toBe(messageAdds[0][1]);
  });

  it("accepts a ran: true reply whose captured console error mentions the busy note", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    await waitForPost(postSpy);
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, id, PREVIEW_ORIGIN, {
      ran: true,
      notes: [FLOW_HARNESS_BUSY_NOTE, "captured console error"],
    });
    const result = await promise;
    expect(result).toMatchObject({
      ran: true,
      passed: true,
      notes: [FLOW_HARNESS_BUSY_NOTE, "captured console error"],
    });
  });

  it("ignores a busy reply and resolves on the later real reply with the same id", async () => {
    vi.useFakeTimers();
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 60 });
    await vi.advanceTimersByTimeAsync(0);
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, id, PREVIEW_ORIGIN, {
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_HARNESS_BUSY_NOTE],
    });
    await vi.advanceTimersByTimeAsync(60);
    let settled = false;
    void promise.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);

    dispatchReply(iframe, id, PREVIEW_ORIGIN, { passed: true });
    const result = await promise;
    expect(result).toMatchObject({ ran: true, passed: true, notes: ["ok"] });
  });

  it("rejects invalid payloads immediately without posting", async () => {
    vi.useFakeTimers();
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const tooManySteps: FlowTestInput = {
      steps: Array.from({ length: FLOW_STEP_LIMIT + 1 }, () => ({ action: "click", target: "#a" })),
      assertions: [],
    };
    const tooManyAssertions: FlowTestInput = {
      steps: [],
      assertions: Array.from({ length: FLOW_ASSERTION_LIMIT + 1 }, () => ({ label: "x", kind: "not-blank" })),
    };
    const invalidAction = {
      steps: [{ action: "drag", target: "#a" }],
      assertions: [],
    } as unknown as FlowTestInput;
    const invalidKind = {
      steps: [],
      assertions: [{ label: "x", kind: "regex" }],
    } as unknown as FlowTestInput;

    const expected = {
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_PAYLOAD_REJECTED_NOTE],
    };
    expect(await runFlowTestViaPostMessage(iframe, tooManySteps)).toEqual(expected);
    expect(await runFlowTestViaPostMessage(iframe, tooManyAssertions)).toEqual(expected);
    expect(await runFlowTestViaPostMessage(iframe, invalidAction)).toEqual(expected);
    expect(await runFlowTestViaPostMessage(iframe, invalidKind)).toEqual(expected);
    expect(postSpy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(15000);
    expect(postSpy).not.toHaveBeenCalled();
  });
});

describe("protocol-constant parity", () => {
  it("uses the same protocol literals as the sidecar harness script", () => {
    const sidecarSource = fs.readFileSync(
      path.resolve(__dirname, "../../../../apps/desktop/sidecar/src/flow-harness.ts"),
      "utf-8",
    );
    expect(sidecarSource).toContain(FLOW_HARNESS_URL_PATH);
    expect(sidecarSource).toContain(FLOW_HARNESS_ORIGIN_SOURCE);
    expect(sidecarSource).toContain(FLOW_HARNESS_RESULT_SOURCE);
    expect(sidecarSource).toContain(FLOW_HARNESS_REQUEST_TYPE);
    expect(sidecarSource).toContain(FLOW_HARNESS_RESULT_TYPE);
    expect(sidecarSource).toContain(FLOW_HARNESS_BUSY_NOTE);
    expect(sidecarSource).toMatch(/id\.length\s*>\s*100/);
    expect(sidecarSource).toMatch(/MAX_STEPS\s*=\s*10/);
    expect(sidecarSource).toMatch(/MAX_ASSERTIONS\s*=\s*10/);
    expect(sidecarSource).toMatch(/MAX_STRING_LENGTH\s*=\s*500/);
    expect(sidecarSource).toMatch(/['"]deskspawn-shell['"]/);
    expect(sidecarSource).toMatch(/['"]flow-request['"]/);
    expect(sidecarSource).toMatch(/['"]flow-result['"]/);

    const allowlistBlock = /FLOW_HARNESS_ALLOWED_ORIGINS[\s\S]*?=\s*\[([^\]]*)\]/.exec(sidecarSource)?.[1] ?? "";
    const origins = [...allowlistBlock.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(origins.length).toBeGreaterThan(0);
    for (const origin of origins) {
      const port = Number(new URL(origin).port);
      expect(port < 5174 || port > 5179).toBe(true);
    }
  });
});

describe("runFlowTest with a cross-origin preview iframe", () => {
  beforeEach(() => {
    setDesktopEnv(true);
  });

  afterEach(() => {
    setDesktopEnv(false);
    vi.restoreAllMocks();
  });

  it("delegates through postMessage instead of returning unavailable", async () => {
    const iframe = mountIframe();
    renderPreviewRoot(iframe);
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTest(input, { reload: false });
    await waitForPost(postSpy);
    expect(postSpy).toHaveBeenCalled();
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;
    dispatchReply(iframe, id, PREVIEW_ORIGIN, { passed: true });

    const result = await promise;
    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(result.notes).toEqual(["ok"]);
  });

  it("reloads the cross-origin preview and posts the flow request on the production default path", async () => {
    const listeners: Record<string, Array<(e: Event) => void>> = {};
    const postSpy = vi.fn();
    const iframe = {
      src: `${PREVIEW_ORIGIN}/`,
      getAttribute: (name: string) => (name === "src" ? `${PREVIEW_ORIGIN}/` : null),
      addEventListener: (type: string, cb: (e: Event) => void) => {
        (listeners[type] ||= []).push(cb);
      },
      removeEventListener: (type: string, cb: (e: Event) => void) => {
        listeners[type] = (listeners[type] || []).filter((f) => f !== cb);
      },
      contentDocument: null,
      contentWindow: { postMessage: postSpy },
    } as unknown as HTMLIFrameElement;
    vi.spyOn(document, "getElementById").mockReturnValue(iframe);

    const promise = runFlowTest(input, { renderFallbackWaitMs: 20, readyTimeoutMs: 200 });
    await vi.waitFor(() => expect(listeners["load"]?.length ?? 0).toBeGreaterThan(0));
    for (const cb of [...(listeners["load"] || [])]) cb(new Event("load"));

    await waitForPost(postSpy);
    const [request, targetOrigin] = postSpy.mock.calls[0] as [FlowPostMessageRequest, string];
    expect(request).toMatchObject({
      source: FLOW_HARNESS_ORIGIN_SOURCE,
      type: FLOW_HARNESS_REQUEST_TYPE,
      steps: input.steps,
      assertions: input.assertions,
    });
    expect(targetOrigin).toBe(PREVIEW_ORIGIN);

    dispatchReply(iframe, request.id, PREVIEW_ORIGIN);
    expect((await promise).ran).toBe(true);
  });

  it("does not use the bridge outside desktop", async () => {
    setDesktopEnv(false);
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    expect(await runFlowTest(input)).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_IFRAME_UNAVAILABLE_NOTE],
    });
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("never posts to the child window for a same-origin iframe", async () => {
    const iframe = mountIframe(`${window.location.origin}/`);
    renderPreviewRoot(iframe);
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const result = await runFlowTest(
      {
        steps: [{ action: "click", target: "#add" }],
        assertions: [{ label: "not blank", kind: "not-blank" }],
      },
      { reload: false },
    );
    expect(result.ran).toBe(true);
    expect(postSpy).not.toHaveBeenCalled();
  });
});
