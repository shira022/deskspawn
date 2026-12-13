import { describe, it, expect, vi } from "vitest";
import { createOpenAIWireGuardFetch } from "./openai-wire-guard";

const URL = "https://api.example.com/v1/chat/completions";

function post(body: Record<string, unknown>): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function errorResponse(message: string, status = 400): { response: Response; text: string } {
  const text = JSON.stringify({ error: { message, type: "invalid_request_error" } });
  return {
    text,
    response: new Response(text, {
      status,
      statusText: "Bad Request",
      headers: {
        "content-type": "application/json",
        "content-length": String(text.length),
        "x-request-id": "req-1",
      },
    }),
  };
}

function baseFetch(...responses: Response[]): typeof fetch {
  const fn = vi.fn();
  for (const response of responses) fn.mockResolvedValueOnce(response);
  return fn as unknown as typeof fetch;
}

function secondBody(base: typeof fetch): Record<string, unknown> {
  const calls = vi.mocked(base).mock.calls;
  return JSON.parse(calls[1][1]?.body as string) as Record<string, unknown>;
}

describe("createOpenAIWireGuardFetch", () => {
  it("max_tokens 非対応の 400 は max_completion_tokens に移して 1 回再送し、2 回目の 200 を返す", async () => {
    const err = errorResponse(
      "'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
    );
    const success = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const base = baseFetch(err.response, success);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-6-x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(secondBody(base)).toEqual({
      model: "gpt-6-x",
      max_completion_tokens: 64,
    });
    expect(secondBody(base)).not.toHaveProperty("max_tokens");
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true });
  });

  it("temperature 非対応の 400 は temperature を落として 1 回再送する", async () => {
    const err = errorResponse("Unsupported value: 'temperature' does not support this model.");
    const base = baseFetch(err.response, new Response("{}", { status: 200 }));
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-6-x", temperature: 0.2 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(secondBody(base)).not.toHaveProperty("temperature");
    expect(result.status).toBe(200);
  });

  it("無関係な 400（invalid_api_key）は再送せず本文とヘッダをそのまま返す", async () => {
    const err = errorResponse("Incorrect API key provided: invalid_api_key");
    const base = baseFetch(err.response);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-4o", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(400);
    expect(result.statusText).toBe("Bad Request");
    expect(await result.text()).toBe(err.text);
    expect(result.headers.get("x-request-id")).toBe("req-1");
    expect(result.headers.has("content-length")).toBe(false);
  });

  it("content-encoding 付きの無関係な 400 は content-encoding を落として本文をそのまま返す", async () => {
    const text = JSON.stringify({ error: { message: "Incorrect API key provided: invalid_api_key" } });
    const original = new Response(text, {
      status: 400,
      statusText: "Bad Request",
      headers: {
        "content-type": "application/json",
        "content-encoding": "gzip",
        "content-length": String(text.length),
      },
    });
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-4o", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(400);
    expect(result.headers.get("content-encoding")).toBeNull();
    expect(await result.text()).toBe(text);
  });

  it("200（JSON）はボディを消費せずそのまま返す", async () => {
    const text = JSON.stringify({ choices: [] });
    const original = new Response(text, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-4o" }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(await result.text()).toBe(text);
  });

  it("200（text/event-stream）はボディを消費せずそのまま返す", async () => {
    const sse = 'data: {"choices":[]}\n\ndata: [DONE]\n\n';
    const original = new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-4o" }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(await result.text()).toBe(sse);
  });

  it("再送結果が 400 でも 3 回目は呼ばない", async () => {
    const first = errorResponse(
      "'max_tokens' is not supported. Use 'max_completion_tokens' instead.",
    );
    const second = errorResponse("still a bad request after retry");
    const base = baseFetch(first.response, second.response);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, post({ model: "gpt-6-x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(400);
  });

  it("ボディが壊れた JSON でも例外を投げず素通しする", async () => {
    const err = errorResponse(
      "'max_tokens' is not supported. Use 'max_completion_tokens' instead.",
    );
    const base = baseFetch(err.response);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, {
      method: "POST",
      body: "{not json",
    });

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(await result.text()).toBe(err.text);
  });

  it("POST 以外（GET）は素通しする", async () => {
    const err = errorResponse(
      "'max_tokens' is not supported. Use 'max_completion_tokens' instead.",
    );
    const base = baseFetch(err.response);
    const guarded = createOpenAIWireGuardFetch(base);

    const result = await guarded(URL, { method: "GET" });

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(err.response);
    expect(await result.text()).toBe(err.text);
  });
});
