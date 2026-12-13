import { describe, it, expect, vi } from "vitest";
import { createOpenAIWireGuardFetch } from "./openai-wire-guard";

const URL = "https://api.example.com/v1/chat/completions";

function post(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): RequestInit {
  return {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  };
}

function errorText(message: string): string {
  return JSON.stringify({ error: { message } });
}

function errorResponse(
  text: string,
  status = 400,
  options: {
    contentType?: string;
    contentLength?: number;
    headers?: Record<string, string>;
  } = {},
): Response {
  return new Response(text, {
    status,
    statusText: status === 422 ? "Unprocessable Entity" : "Bad Request",
    headers: {
      "content-type": options.contentType ?? "application/json",
      "content-length": String(options.contentLength ?? text.length),
      "x-request-id": "req-1",
      ...options.headers,
    },
  });
}

function okResponse(): Response {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function baseFetch(...responses: Response[]): typeof fetch {
  const fn = vi.fn();
  for (const response of responses) fn.mockResolvedValueOnce(response);
  return fn as unknown as typeof fetch;
}

function callBody(base: typeof fetch, index: number): Record<string, unknown> {
  const init = vi.mocked(base).mock.calls[index][1];
  return JSON.parse(init?.body as string) as Record<string, unknown>;
}

const ERROR_CASES = [
  {
    name: "1. OpenAI 400: max_tokens → max_completion_tokens に移して再送",
    text: errorText(
      "'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
    ),
    status: 400,
    sent: { model: "gpt-6-x", max_tokens: 64 },
    expected: { model: "gpt-6-x", max_completion_tokens: 64 },
    retry: true,
  },
  {
    name: "2. 代替名なしの 400 でも再送",
    text: errorText("Unsupported parameter: 'max_tokens' is not supported with this model."),
    status: 400,
    sent: { model: "gpt-6-x", max_tokens: 64 },
    expected: { model: "gpt-6-x", max_completion_tokens: 64 },
    retry: true,
  },
  {
    name: "3. LiteLLM の 400 で再送",
    text: errorText("Invalid request: max_tokens is not supported by this model."),
    status: 400,
    sent: { model: "my-model", max_tokens: 64 },
    expected: { model: "my-model", max_completion_tokens: 64 },
    retry: true,
  },
  {
    name: "4. FastAPI 422: extra fields not permitted で再送",
    text: '{"detail":[{"loc":["body","max_tokens"],"msg":"extra fields not permitted"}]}',
    status: 422,
    sent: { model: "my-model", max_tokens: 64 },
    expected: { model: "my-model", max_completion_tokens: 64 },
    retry: true,
  },
  {
    name: "5. max_completion_tokens 非対応なら max_tokens へ戻す",
    text: errorText(
      "Unsupported parameter: 'max_completion_tokens' is not supported with this model. Please use 'max_tokens' instead.",
    ),
    status: 400,
    sent: { model: "x", max_completion_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "6. temperature 非対応なら temperature を削除",
    text: errorText("Unsupported value: 'temperature' is not supported with this model."),
    status: 400,
    sent: { model: "x", temperature: 0.2, max_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "7. top_p の話で temperature に言及しても誤発火しない",
    text: errorText(
      "Unsupported parameter: 'top_p' with this model. temperature is unchanged and fully supported as documented.",
    ),
    status: 400,
    sent: { model: "x", temperature: 0.2, max_tokens: 64 },
    expected: { model: "x", temperature: 0.2, max_tokens: 64 },
    retry: false,
  },
  {
    name: "8. 無関係な 400（invalid_api_key）は再送せず本文一致",
    text: errorText("Incorrect API key provided: sk-invalid_api_key"),
    status: 400,
    sent: { model: "gpt-4o", max_tokens: 64 },
    expected: { model: "gpt-4o", max_tokens: 64 },
    retry: false,
  },
];

describe("createOpenAIWireGuardFetch", () => {
  it.each(ERROR_CASES)("$name", async ({ text, status, sent, expected, retry }) => {
    const base = baseFetch(errorResponse(text, status), okResponse());
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post(sent));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(retry ? 2 : 1);
    if (retry) {
      expect(callBody(base, 1)).toEqual(expected);
      expect(result.status).toBe(200);
    } else {
      expect(callBody(base, 0)).toEqual(expected);
      expect(result.status).toBe(status);
      expect(await result.text()).toBe(text);
    }
  });

  it.each([429, 500, 503])("%i は本文を読まず再送しない", async (status) => {
    const original = errorResponse(
      errorText("'max_tokens' is not supported. Use 'max_completion_tokens'."),
      status,
    );
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(result.bodyUsed).toBe(false);
  });

  it.each([
    {
      name: "200 JSON",
      contentType: "application/json",
      body: JSON.stringify({ choices: [] }),
    },
    {
      name: "200 text/event-stream",
      contentType: "text/event-stream",
      body: 'data: {"choices":[]}\n\ndata: [DONE]\n\n',
    },
  ])("$name は同一 Response を返し本文を消費しない", async ({ contentType, body }) => {
    const original = new Response(body, {
      status: 200,
      headers: { "content-type": contentType },
    });
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x" }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(result.bodyUsed).toBe(false);
  });

  it("再送結果も 400 なら 3 回目を呼ばない", async () => {
    const first = errorResponse(
      errorText("'max_tokens' is not supported. Use 'max_completion_tokens'."),
    );
    const second = errorResponse(errorText("still a bad request after retry"));
    const base = baseFetch(first, second);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(400);
  });

  it("content-length が 200KB の 400 は本文を読まず素通しする", async () => {
    const text = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const original = errorResponse(text, 400, { contentLength: 200 * 1024 });
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(result.bodyUsed).toBe(false);
    expect(await result.text()).toBe(text);
  });

  it("非 JSON の 400 は本文を読まず素通しする", async () => {
    const original = errorResponse(
      "'max_tokens' is not supported. Use 'max_completion_tokens'.",
      400,
      { contentType: "text/plain" },
    );
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
  });

  it("再送で authorization を保持し転送系ヘッダを落とす", async () => {
    const base = baseFetch(
      errorResponse(errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.")),
      okResponse(),
    );
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    await guarded(
      URL,
      post(
        { model: "x", max_tokens: 64 },
        {
          authorization: "Bearer sk-test",
          "content-length": "123",
          "content-encoding": "gzip",
          "content-md5": "abc",
          digest: "sha256=def",
        },
      ),
    );

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    const headers = new Headers(vi.mocked(base).mock.calls[1][1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer sk-test");
    for (const name of ["content-length", "content-encoding", "content-md5", "digest"]) {
      expect(headers.has(name)).toBe(false);
    }
  });

  it("Request 入力（init.body 無し）でボディを読み URL + init に正規化して再送する", async () => {
    const base = baseFetch(
      errorResponse(errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.")),
      okResponse(),
    );
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });
    const request = new Request(URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer sk-test" },
      body: JSON.stringify({ model: "x", max_tokens: 64 }),
    });

    const result = await guarded(request);

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    const [secondUrl, secondInit] = vi.mocked(base).mock.calls[1];
    expect(String(secondUrl)).toBe(URL);
    expect(secondInit?.body).toBe(JSON.stringify({ model: "x", max_completion_tokens: 64 }));
    expect(new Headers(secondInit?.headers).get("authorization")).toBe("Bearer sk-test");
    expect(result.status).toBe(200);
  });

  it("rewriteMaxCompletionTokens: true なら初回から max_completion_tokens になる", async () => {
    const base = baseFetch(okResponse(), okResponse());
    const guarded = createOpenAIWireGuardFetch({
      baseFetch: base,
      rewriteMaxCompletionTokens: true,
    });

    await guarded(URL, post({ model: "x", max_tokens: 64 }));
    await guarded(URL, post({ model: "x", max_tokens: 1, max_completion_tokens: 2 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(callBody(base, 0)).toEqual({ model: "x", max_completion_tokens: 64 });
    // 既に max_completion_tokens があればその値を優先する。
    expect(callBody(base, 1)).toEqual({ model: "x", max_completion_tokens: 2 });
  });

  it("azure 相当の合成では再送ボディが初回と異なる", async () => {
    const sentBodies: string[] = [];
    const base = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      sentBodies.push(String(init?.body));
      if (sentBodies.length === 1) {
        return errorResponse(
          errorText(
            "Unsupported parameter: 'max_completion_tokens' is not supported with this model. Please use 'max_tokens' instead.",
          ),
        );
      }
      return okResponse();
    }) as unknown as typeof fetch;
    const guarded = createOpenAIWireGuardFetch({
      baseFetch: base,
      rewriteMaxCompletionTokens: true,
    });

    await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(sentBodies).toHaveLength(2);
    expect(sentBodies[0]).toBe(JSON.stringify({ model: "x", max_completion_tokens: 64 }));
    expect(sentBodies[1]).toBe(JSON.stringify({ model: "x", max_tokens: 64 }));
    expect(sentBodies[1]).not.toBe(sentBodies[0]);
  });

  it("両方の max キーが非対応扱いなら曖昧なので再送しない", async () => {
    const text = errorText(
      "Unsupported parameter: 'max_tokens' is not supported. 'max_completion_tokens' is also not supported.",
    );
    const base = baseFetch(errorResponse(text), okResponse());
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(callBody(base, 0)).toEqual({ model: "x", max_tokens: 64 });
    expect(result.status).toBe(400);
    expect(await result.text()).toBe(text);
  });

  it("両方の max キーが同じ距離なら曖昧なので再送しない", async () => {
    const text = errorText("max_tokens is not supported max_completion_tokens");
    const base = baseFetch(errorResponse(text), okResponse());
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(callBody(base, 0)).toEqual({ model: "x", max_tokens: 64 });
    expect(result.status).toBe(400);
  });

  it("距離が離れていれば近い方の max キーだけを採用して再送する", async () => {
    const text = errorText(
      "'max_tokens' is not supported" + "x".repeat(200) + "max_completion_tokens",
    );
    const base = baseFetch(errorResponse(text), okResponse());
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(callBody(base, 1)).toEqual({ model: "x", max_completion_tokens: 64 });
    expect(result.status).toBe(200);
  });

  it("rewriteMaxCompletionTokens: true の初回書き換えで content-length 等を落とす", async () => {
    const base = baseFetch(okResponse());
    const guarded = createOpenAIWireGuardFetch({
      baseFetch: base,
      rewriteMaxCompletionTokens: true,
    });

    await guarded(
      URL,
      post(
        { model: "x", max_tokens: 64 },
        {
          authorization: "Bearer sk-test",
          "content-length": "999",
          "content-encoding": "gzip",
          "content-md5": "abc",
          digest: "sha256=def",
        },
      ),
    );

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(callBody(base, 0)).toEqual({ model: "x", max_completion_tokens: 64 });
    const headers = new Headers(vi.mocked(base).mock.calls[0][1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer sk-test");
    for (const name of ["content-length", "content-encoding", "content-md5", "digest"]) {
      expect(headers.has(name)).toBe(false);
    }
  });

  it("POST 以外（GET）は素通しする", async () => {
    const text = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const original = errorResponse(text);
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, { method: "GET" });

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(await result.text()).toBe(text);
  });
});
