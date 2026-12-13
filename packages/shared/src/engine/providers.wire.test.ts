import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateText } from "ai";
import { getModel } from "./providers";
import { resolveModelCompat } from "./model-capabilities";
import { buildCallSettings } from "./call-settings";
import type { ProviderConfig } from "./types";

interface CapturedRequest {
  url: string;
  body: Record<string, unknown>;
}

describe("provider wire golden — 実 @ai-sdk クライアントの送出内容", () => {
  let requests: CapturedRequest[];
  let fetchStub: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    requests = [];
    fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({
        url: String(input),
        body: JSON.parse(typeof init?.body === "string" ? init.body : "{}") as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({ error: { message: "captured", type: "invalid_request_error" } }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    });
    vi.stubGlobal("fetch", fetchStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function send(config: ProviderConfig): Promise<CapturedRequest> {
    const compat = resolveModelCompat({ provider: config.provider, model: config.model });
    const model = getModel(config, compat);
    await expect(
      generateText({
        model,
        prompt: "hello",
        ...buildCallSettings(compat, { temperature: 0.2, maxOutputTokens: 64 }),
      }),
    ).rejects.toThrow();
    expect(requests).toHaveLength(1);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    return requests[0];
  }

  it("openai + gpt-6-luna → /v1/responses に max_output_tokens のみ", async () => {
    const { url, body } = await send({
      provider: "openai", model: "gpt-6-luna", apiKey: "sk-test",
    });

    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(body.max_output_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("temperature");
  });

  it("openai + gpt-4o → /v1/chat/completions に max_completion_tokens と temperature", async () => {
    const { url, body } = await send({
      provider: "openai", model: "gpt-4o", apiKey: "sk-test",
    });

    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(body.max_completion_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_tokens");
    expect(body.temperature).toBe(0.2);
  });

  it("openai-compatible + gpt-6-luna → modern モデルのみ max_completion_tokens", async () => {
    const { url, body } = await send({
      provider: "openai-compatible",
      model: "gpt-6-luna",
      apiKey: "sk-test",
      customEndpoint: "https://compat.example.com/v1",
    });

    expect(url).toBe("https://compat.example.com/v1/chat/completions");
    expect(body.max_completion_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_tokens");
  });

  it("openai-compatible + 未知名モデル → 従来の max_tokens", async () => {
    const { url, body } = await send({
      provider: "openai-compatible",
      model: "my-custom-model",
      apiKey: "sk-test",
      customEndpoint: "https://compat.example.com/v1",
    });

    expect(url).toBe("https://compat.example.com/v1/chat/completions");
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
  });
});
