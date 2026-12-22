// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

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
  FLOW_HARNESS_NO_RESPONSE_NOTE,
  FLOW_HARNESS_ORIGIN_SOURCE,
  FLOW_HARNESS_REQUEST_TYPE,
  FLOW_HARNESS_RESULT_SOURCE,
  FLOW_HARNESS_RESULT_TYPE,
  FLOW_IFRAME_UNAVAILABLE_NOTE,
  runFlowTestViaPostMessage,
  type FlowPostMessageRequest,
} from "./flow-harness";
import { runFlowTest } from "./tool-executors";
import type { FlowTestInput } from "./tools";

const PREVIEW_ORIGIN = "http://localhost:5174";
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

describe("runFlowTestViaPostMessage", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sends the exact protocol request to the preview origin and resolves on a valid reply", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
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

  it("ignores replies from a different origin or a different source window and times out", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 150, retryMs: 50 });
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;

    dispatchReply(iframe, id, "http://evil.example");
    dispatchReply(iframe, id, PREVIEW_ORIGIN, {}, window);
    dispatchReply(iframe, "other-id", PREVIEW_ORIGIN);

    expect(await promise).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_HARNESS_NO_RESPONSE_NOTE],
    });
  });

  it("retries up to three sends total and resolves on the second send", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 60 });
    expect(postSpy).toHaveBeenCalledTimes(1);

    await new Promise((resolve) => setTimeout(resolve, 90));
    expect(postSpy).toHaveBeenCalledTimes(2);
    const id = (postSpy.mock.calls[1][0] as FlowPostMessageRequest).id;
    dispatchReply(iframe, id, PREVIEW_ORIGIN);

    expect((await promise).ran).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(postSpy).toHaveBeenCalledTimes(2);
  });

  it("times out honestly when the harness never replies", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const result = await runFlowTestViaPostMessage(iframe, input, { timeoutMs: 160, retryMs: 50 });
    expect(result).toEqual({
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: [FLOW_HARNESS_NO_RESPONSE_NOTE],
    });
    expect(postSpy).toHaveBeenCalledTimes(3);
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
    vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const promise = runFlowTestViaPostMessage(iframe, input, { timeoutMs: 1000, retryMs: 300 });
    const id = (vi.mocked(iframe.contentWindow!.postMessage).mock.calls[0][0] as FlowPostMessageRequest).id;
    dispatchReply(iframe, id, PREVIEW_ORIGIN);
    expect((await promise).ran).toBe(true);

    const messageAdds = addSpy.mock.calls.filter(([type]) => type === "message");
    const messageRemoves = removeSpy.mock.calls.filter(([type]) => type === "message");
    expect(messageAdds).toHaveLength(1);
    expect(messageRemoves).toHaveLength(1);
    expect(messageRemoves[0][1]).toBe(messageAdds[0][1]);

    expect(() => dispatchReply(iframe, id, PREVIEW_ORIGIN)).not.toThrow();
  });
});

describe("runFlowTest with a cross-origin preview iframe", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("delegates through postMessage instead of returning unavailable", async () => {
    const iframe = mountIframe();
    const postSpy = vi.spyOn(iframe.contentWindow!, "postMessage").mockImplementation(() => {});

    const promise = runFlowTest(input);
    expect(postSpy).toHaveBeenCalled();
    const id = (postSpy.mock.calls[0][0] as FlowPostMessageRequest).id;
    dispatchReply(iframe, id, PREVIEW_ORIGIN, { passed: true });

    const result = await promise;
    expect(result.ran).toBe(true);
    expect(result.passed).toBe(true);
    expect(result.notes).toEqual(["ok"]);
  });
});
