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

  it("openai + gpt-4o → /v1/chat/completions に max_tokens（後方互換）", async () => {
    const { url, body } = await send({
      provider: "openai", model: "gpt-4o", apiKey: "sk-test",
    });

    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body.temperature).toBe(0.2);
  });

  it("openai + gpt-3.5-turbo → 同上の max_tokens", async () => {
    const { url, body } = await send({
      provider: "openai", model: "gpt-3.5-turbo", apiKey: "sk-test",
    });

    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body.temperature).toBe(0.2);
  });

  it("openai + o3-mini → /v1/chat/completions に max_completion_tokens、temperature なし", async () => {
    const { url, body } = await send({
      provider: "openai", model: "o3-mini", apiKey: "sk-test",
    });

    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(body.max_completion_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("temperature");
  });

  it("openai + gpt-5-chat-latest → chat の max_tokens を維持し temperature なし", async () => {
    // gpt-5-chat* は Responses API に対応しないため、SDK の chat 経由を使う。
    // temperature の受付は未検証のため安全側で送らない。max_tokens は書き換えない。
    const { url, body } = await send({
      provider: "openai", model: "gpt-5-chat-latest", apiKey: "sk-test",
    });

    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body).not.toHaveProperty("temperature");
  });

  it("google + gemini-2.5-pro → generationConfig.maxOutputTokens（トップレベルに max_tokens なし）", async () => {
    const { url, body } = await send({
      provider: "google", model: "gemini-2.5-pro", apiKey: "sk-test",
    });

    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
    );
    expect(body).not.toHaveProperty("max_tokens");
    expect((body.generationConfig as Record<string, unknown>).maxOutputTokens).toBe(64);
  });

  it("ollama + llama3.2 → ローカル chat 経由の max_tokens", async () => {
    const { url, body } = await send({
      provider: "ollama", model: "llama3.2",
    });

    expect(url).toBe("http://localhost:11434/v1/chat/completions");
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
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
    expect(body).not.toHaveProperty("temperature");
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

  it("azure-foundry + gpt-6-luna → allowlist のみ max_completion_tokens、temperature なし", async () => {
    const { url, body } = await send({
      provider: "azure-foundry",
      model: "gpt-6-luna",
      apiKey: "sk-test",
      customEndpoint: "https://my-resource.openai.azure.com",
    });

    expect(url).toBe("https://my-resource.openai.azure.com/v1/chat/completions?api-version=v1");
    expect(body.max_completion_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("temperature");
  });

  it("azure-foundry + gpt-4o → 書き換えず max_tokens と temperature を維持", async () => {
    const { url, body } = await send({
      provider: "azure-foundry",
      model: "gpt-4o",
      apiKey: "sk-test",
      customEndpoint: "https://my-resource.openai.azure.com",
    });

    expect(url).toBe("https://my-resource.openai.azure.com/v1/chat/completions?api-version=v1");
    expect(body.max_tokens).toBe(64);
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body.temperature).toBe(0.2);
  });
});
