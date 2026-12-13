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
  {
    name: "9. Pydantic v2 の実物 422（extra_forbidden）で再送",
    text: '{"detail":[{"type":"extra_forbidden","loc":["body","max_tokens"],"msg":"Extra inputs are not permitted","input":64}]}',
    status: 422,
    sent: { model: "my-model", max_tokens: 64 },
    expected: { model: "my-model", max_completion_tokens: 64 },
    retry: true,
  },
  {
    name: "10. 値エラー（invalid_value + above maximum）ではキーを差し替えない",
    text: '{"error":{"message":"Invalid \'max_tokens\': integer above maximum value. Expected a value <= 16384, but got 200000 instead.","param":"max_tokens","code":"invalid_value"}}',
    status: 400,
    sent: { model: "gpt-4o", max_tokens: 200000 },
    expected: { model: "gpt-4o", max_tokens: 200000 },
    retry: false,
  },
  {
    name: "11. 値エラー（out of range）では temperature を落とさない",
    text: JSON.stringify({
      error: {
        message: "Invalid request: temperature out of range for max_tokens budget of 10",
        param: "temperature",
        code: "invalid_request_error",
      },
    }),
    status: 400,
    sent: { model: "gpt-4o", temperature: 0.2, max_tokens: 64 },
    expected: { model: "gpt-4o", temperature: 0.2, max_tokens: 64 },
    retry: false,
  },
  {
    name: "12. minimum の要求は非対応扱いにしない",
    text: JSON.stringify({
      error: {
        message: "This model requires a minimum of 1 token of output.",
        param: "max_tokens",
        code: "invalid_request_error",
      },
    }),
    status: 400,
    sent: { model: "gpt-4o", max_tokens: 64 },
    expected: { model: "gpt-4o", max_tokens: 64 },
    retry: false,
  },
  {
    name: "13. Unrecognized request argument（param/code null）は max_tokens へ戻す",
    text: '{"error":{"message":"Unrecognized request argument supplied: max_completion_tokens","type":"invalid_request_error","param":null,"code":null}}',
    status: 400,
    sent: { model: "x", max_completion_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "14. Unrecognized request argument の temperature を削除",
    text: '{"error":{"message":"Unrecognized request argument supplied: temperature","type":"invalid_request_error","param":null,"code":null}}',
    status: 400,
    sent: { model: "x", temperature: 0.2, max_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "15. LiteLLM ラップ形の Unrecognized request argument で再送",
    text: JSON.stringify({
      error: {
        message:
          "litellm.BadRequestError: OpenAIException - Unrecognized request argument supplied: max_completion_tokens",
        type: "invalid_request_error",
        param: null,
        code: null,
      },
    }),
    status: 400,
    sent: { model: "x", max_completion_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "16. Azure 形（code BadRequest）の Unrecognized request argument で再送",
    text: '{"error":{"message":"Unrecognized request argument supplied: max_completion_tokens","code":"BadRequest","param":null}}',
    status: 400,
    sent: { model: "x", max_completion_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "17. Invalid value for 'temperature' は再送しない",
    text: '{"message":"Invalid value for \'temperature\': 5.0 is not supported. Supported values are 0 to 2.","param":"temperature","code":null}',
    status: 400,
    sent: { model: "x", temperature: 5, max_tokens: 64 },
    expected: { model: "x", temperature: 5, max_tokens: 64 },
    retry: false,
  },
  {
    name: "18. 非対応キー＋無関係な値エラー（must be <= 2）は近接判定で再送する",
    text: '{"message":"\'temperature\' is not supported by this model, must be <= 2","param":"temperature","code":null}',
    status: 400,
    sent: { model: "x", temperature: 0.2, max_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "19. gpt-5 の Unsupported value は値エラー語が無く修復を維持",
    text: errorText("Unsupported value: 'temperature' does not support 0.2 with this model"),
    status: 400,
    sent: { model: "x", temperature: 0.2, max_tokens: 64 },
    expected: { model: "x", max_tokens: 64 },
    retry: true,
  },
  {
    name: "20. context_length_exceeded（param: messages）は再送しない",
    text: JSON.stringify({
      error: {
        message:
          "This model's maximum context length is 128000 tokens. However, you requested 130000 tokens (128000 in the messages, 2000 in the completion). Please reduce the length of the messages or completion.",
        type: "invalid_request_error",
        param: "messages",
        code: "context_length_exceeded",
      },
    }),
    status: 400,
    sent: { model: "gpt-4o", max_tokens: 64 },
    expected: { model: "gpt-4o", max_tokens: 64 },
    retry: false,
  },
  {
    name: "21. content_filter（param: null）は再送しない",
    text: JSON.stringify({
      error: {
        message:
          "The response was filtered due to the prompt triggering our Azure OpenAI's content management policy.",
        type: "content_filter",
        param: null,
        code: "content_filter",
      },
    }),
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

  it("再送結果も 400 なら 3 回目を呼ばず 1 回目の本文を返す", async () => {
    const firstText = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const first = errorResponse(firstText);
    const second = errorResponse(errorText("still a bad request after retry"));
    const base = baseFetch(first, second);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(400);
    expect(await result.text()).toBe(firstText);
  });

  it("再送が失敗しても 1 回目の status / 本文を保持する", async () => {
    const firstText = JSON.stringify({
      error: {
        message: "Invalid 'max_tokens': integer below minimum value.",
        param: "max_tokens",
        code: "unsupported_parameter",
      },
    });
    const secondText = errorText("a different error from the retried request");
    const first = errorResponse(firstText, 400);
    const second = errorResponse(secondText, 422);
    const base = baseFetch(first, second);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(callBody(base, 1)).toEqual({ model: "x", max_completion_tokens: 64 });
    expect(result.status).toBe(400);
    expect(await result.text()).toBe(firstText);
  });

  it.each([408, 429, 500, 503])("再送が %i なら再送結果を返す", async (status) => {
    const firstText = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const retriedText = errorText("retryable failure from the retried request");
    const base = baseFetch(errorResponse(firstText), errorResponse(retriedText, status));
    const onRepair = vi.fn();
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base, onRepair });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(status);
    expect(await result.text()).toBe(retriedText);
    expect(onRepair).not.toHaveBeenCalled();
  });

  it("再送が例外を投げても 1 回目の status / 本文を返す", async () => {
    const firstText = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const base = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(firstText))
      .mockRejectedValueOnce(new Error("network down")) as unknown as typeof fetch;
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(result.status).toBe(400);
    expect(await result.text()).toBe(firstText);
  });

  it("再送が AbortError なら rethrow する", async () => {
    const firstText = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    const base = vi
      .fn()
      .mockResolvedValueOnce(errorResponse(firstText))
      .mockRejectedValueOnce(abort) as unknown as typeof fetch;
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    await expect(guarded(URL, post({ model: "x", max_tokens: 64 }))).rejects.toBe(abort);
  });

  it("1 回目の url / redirected を再構築したレスポンスにも保持する", async () => {
    const first = errorResponse(errorText("'max_tokens' is not supported."));
    Object.defineProperty(first, "url", { value: URL });
    Object.defineProperty(first, "redirected", { value: true });
    const base = baseFetch(first, errorResponse(errorText("still bad")));
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(result.url).toBe(URL);
    expect(result.redirected).toBe(true);
  });

  it("onRepair は再送時に 1 回だけ呼ばれ書き換えたキーを含む", async () => {
    const base = baseFetch(
      errorResponse(errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.")),
      okResponse(),
    );
    const onRepair = vi.fn();
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base, onRepair });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(onRepair).toHaveBeenCalledTimes(1);
    expect(onRepair).toHaveBeenCalledWith({ keys: ["max_tokens"], status: 400 });
    expect(result.status).toBe(200);
  });

  it("onRepair は再送が < 400 のときだけ呼ばれる", async () => {
    const firstText = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const failed = baseFetch(errorResponse(firstText), errorResponse(errorText("still bad")));
    const failedRepair = vi.fn();
    await createOpenAIWireGuardFetch({ baseFetch: failed, onRepair: failedRepair })(
      URL,
      post({ model: "x", max_tokens: 64 }),
    );
    expect(failedRepair).not.toHaveBeenCalled();

    const succeeded = baseFetch(errorResponse(firstText), okResponse());
    const succeededRepair = vi.fn();
    await createOpenAIWireGuardFetch({ baseFetch: succeeded, onRepair: succeededRepair })(
      URL,
      post({ model: "x", max_tokens: 64 }),
    );
    expect(succeededRepair).toHaveBeenCalledTimes(1);
  });

  it("再送失敗時に再送レスポンスの body をキャンセルする", async () => {
    const firstText = errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.");
    const first = errorResponse(firstText);
    const second = errorResponse(errorText("still bad"));
    const cancel = vi.spyOn(second.body!, "cancel").mockResolvedValue(undefined);
    const base = baseFetch(first, second);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(400);
    expect(await result.text()).toBe(firstText);
  });

  it("signal を再送にも引き継ぐ", async () => {
    const base = baseFetch(
      errorResponse(errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.")),
      okResponse(),
    );
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });
    const controller = new AbortController();

    await guarded(URL, { ...post({ model: "x", max_tokens: 64 }), signal: controller.signal });

    expect(vi.mocked(base).mock.calls[1][1]?.signal).toBe(controller.signal);
  });

  it("content-length が無く 64KB を超える本文は読まず素通しする", async () => {
    const text = errorText("'max_tokens' is not supported.") + "x".repeat(64 * 1024);
    const original = new Response(text, {
      status: 400,
      headers: { "content-type": "application/json" },
    });
    expect(original.headers.has("content-length")).toBe(false);
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(result.bodyUsed).toBe(false);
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

  it("content-length が小さくても実バイトが 64KB 超なら素通しする", async () => {
    const text = errorText("'max_tokens' is not supported.") + "x".repeat(64 * 1024);
    const original = errorResponse(text, 400, { contentLength: 10 });
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
    expect(result).toBe(original);
    expect(result.bodyUsed).toBe(false);
  });

  it("content-encoding 付きでも展開済み本文を読んで修復する", async () => {
    const first = errorResponse(
      errorText("'max_tokens' is not supported. Use 'max_completion_tokens'."),
      400,
      { headers: { "content-encoding": "gzip" } },
    );
    const base = baseFetch(first, okResponse());
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    const result = await guarded(URL, post({ model: "x", max_tokens: 64 }));

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(callBody(base, 1)).toEqual({ model: "x", max_completion_tokens: 64 });
    expect(result.status).toBe(200);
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

  it.each(["authorization", "api-key", "x-api-key", "Ocp-Apim-Subscription-Key"])(
    "再送で %s を保持し転送系ヘッダを落とす",
    async (name) => {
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
            [name]: "sk-test",
            "content-length": "123",
            "content-encoding": "gzip",
            "content-md5": "abc",
            digest: "sha256=def",
          },
        ),
      );

      expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
      const headers = new Headers(vi.mocked(base).mock.calls[1][1]?.headers);
      expect(headers.get(name)).toBe("sk-test");
      for (const dropped of ["content-length", "content-encoding", "content-md5", "digest"]) {
        expect(headers.has(dropped)).toBe(false);
      }
    },
  );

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

  it("headers 未指定なら再送にも undefined を渡す", async () => {
    const base = baseFetch(
      errorResponse(errorText("'max_tokens' is not supported. Use 'max_completion_tokens'.")),
      okResponse(),
    );
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });

    await guarded(URL, {
      method: "POST",
      body: JSON.stringify({ model: "x", max_tokens: 64 }),
    });

    expect(vi.mocked(base)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(base).mock.calls[1][1]?.headers).toBeUndefined();
  });

  it("Request.clone() が失敗したら素のリクエストを 1 回だけ送る", async () => {
    const original = errorResponse(errorText("'max_tokens' is not supported."));
    const base = baseFetch(original);
    const guarded = createOpenAIWireGuardFetch({ baseFetch: base });
    const request = new Request(URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "x", max_tokens: 64 }),
    });
    const clone = vi.spyOn(Request.prototype, "clone").mockImplementationOnce(() => {
      throw new Error("clone failed");
    });

    try {
      const result = await guarded(request);

      expect(vi.mocked(base)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(base).mock.calls[0][0]).toBe(request);
      expect(result).toBe(original);
    } finally {
      clone.mockRestore();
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
