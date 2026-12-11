/**
 * @deskspawn/browser-engine — Web AI service implementation
 *
 * Uses @ai-sdk/* directly in the browser.
 */

import type {
  AiService,
  GenerateTextParams,
  StreamTextParams,
  ModelInfo,
} from "@deskspawn/ai-core";
import type { ProviderConfig } from "../../engine/types";
import { resolveModelCompat } from "../../engine/model-capabilities";
import { buildCallSettings } from "../../engine/call-settings";
import { getModelCompatHints, getModelsForProvider } from "../../lib/models-fetcher";

type ProvidersModule = typeof import("../../engine/providers");

let providersPromise: Promise<ProvidersModule> | null = null;

function loadProviders(): Promise<ProvidersModule> {
  if (!providersPromise) {
    providersPromise = import("../../engine/providers").catch((error) => {
      providersPromise = null;
      throw error;
    });
  }
  return providersPromise;
}

export class WebAiService implements AiService {
  async generateText(params: GenerateTextParams): Promise<string> {
    const { messages, config, systemPrompt, maxSteps } = params;
    const [{ generateText, stepCountIs }, { getModel }] = await Promise.all([
      import("ai"),
      loadProviders(),
    ]);
    const cfg = config as ProviderConfig;
    // compat は getModel と呼び出し設定の両方で同じ解決結果を使う。
    const compat = resolveModelCompat({
      provider: cfg.provider,
      model: cfg.model,
      catalog: getModelCompatHints(cfg.provider, cfg.model),
      override: cfg.modelCompat,
    });
    const model = getModel(cfg, compat);
    // chat 経路は従来 temperature 未指定。互換層の目的は未対応パラメータの除去なので、ここでは新たに送らない。
    const callSettings = buildCallSettings(compat, {
      maxOutputTokens: cfg.maxTokens,
    });

    const result = await generateText({
      model,
      messages: (systemPrompt
        ? [{ role: "system" as const, content: systemPrompt }, ...messages]
        : messages) as any,
      // ai v6: maxSteps は廃止 → stopWhen: stepCountIs() でステップ上限を指定
      ...(maxSteps ? { stopWhen: stepCountIs(maxSteps) } : {}),
      ...callSettings,
    });

    return result.text;
  }

  async streamText(params: StreamTextParams): Promise<void> {
    const { messages, config, systemPrompt, onChunk, onError, signal, tools, maxSteps } = params;

    try {
      const [{ streamText, stepCountIs }, { getModel }] = await Promise.all([
        import("ai"),
        loadProviders(),
      ]);
      const cfg = config as ProviderConfig;
      // compat は getModel と呼び出し設定の両方で同じ解決結果を使う。
      const compat = resolveModelCompat({
        provider: cfg.provider,
        model: cfg.model,
        override: cfg.modelCompat,
      });
      const model = getModel(cfg);
      // chat 経路は従来 temperature 未指定。互換層の目的は未対応パラメータの除去なので、ここでは新たに送らない。
      const callSettings = buildCallSettings(compat, {
        maxOutputTokens: cfg.maxTokens,
      });

      const result = streamText({
        model,
        messages: (systemPrompt
          ? [{ role: "system" as const, content: systemPrompt }, ...messages]
          : messages) as any,
        ...(tools ? { tools: tools as any } : {}),
        abortSignal: signal,
        // ai v6: maxSteps は廃止 → stopWhen: stepCountIs() でステップ上限を指定
        ...(maxSteps ? { stopWhen: stepCountIs(maxSteps) } : {}),
        ...callSettings,
      });

      for await (const chunk of result.textStream) {
        onChunk({ type: "text", content: chunk });
      }
      onChunk({ type: "finish", content: "" });
    } catch (error) {
      if (onError) onError(error as Error);
      onChunk({ type: "error", content: (error as Error).message });
    }
  }

  async getModels(provider: string, apiKey?: string): Promise<ModelInfo[]> {
    if (!apiKey) return [];
    // getModelsForProvider は (provider, endpoint?, apiKey?) のシグネチャのため
    // apiKey を第3引数に渡す（第2引数 endpoint は指定しない）
    const models = await getModelsForProvider(provider, undefined, apiKey);
    // Convert web ModelInfo to shared ModelInfo
    return models.map((m: any) => ({
      id: m.id,
      name: m.name ?? m.id,
      supportsTemperature: m.supportsTemperature ?? true,
      supportsReasoning: m.supportsReasoning ?? false,
      supportsToolCall: m.supportsToolCall ?? true,
      supportsImageInput: m.supportsImageInput ?? false,
      contextLimit: m.contextLimit ?? 128000,
      maxOutput: m.maxOutput ?? 4096,
      cost: m.cost,
    }));
  }

  async isAvailable(): Promise<boolean> {
    return true;
  }
}
