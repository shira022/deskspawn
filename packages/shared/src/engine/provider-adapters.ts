/**
 * @deskspawn/browser-engine — プロバイダー別の Model 生成アダプター。
 *
 * model-capabilities からは型のみ import する（compat は呼び出し側が解決して渡す）。
 * これにより capabilities ↔ adapters の循環依存を避けている。
 */

import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createAmazonBedrock } from '@ai-sdk/amazon-bedrock';
import { createAzure } from '@ai-sdk/azure';
import { createVertex } from '@ai-sdk/google-vertex/edge';
import type { LanguageModel } from 'ai';
import type { ProviderConfig } from '@deskspawn/ai-core';
import type { ModelCompat } from './model-capabilities';
import { createOpenAIWireGuardFetch } from './openai-wire-guard';
import { sidecarBase, sidecarFetchWithToken } from '../lib/sidecar';
import { isDesktopEnv } from '../lib/platform';

export interface ProviderAdapter {
  provider: string;
  build(config: ProviderConfig, compat: ModelCompat): LanguageModel;
}

const LOCAL_MODEL_CHAT_ENDPOINTS = {
  ollama: 'http://localhost:11434/v1',
  'lm-studio': 'http://localhost:1234/v1',
} as const;

/**
 * デスクトップ用: サイドカーの /local/v1 プロキシへ x-local-endpoint を付与して
 * 転送する fetch ラッパー。WebView2 の CORS を回避しつつ H1 トークンも付与する。
 */
function createLocalProxyFetch(endpoint: string) {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set('x-local-endpoint', endpoint);
    return sidecarFetchWithToken(input, { ...init, headers });
  };
}

/** openai-compatible 専用: 新旧の max tokens フィールドを同時に送らないよう、古い方を新しい方へ移す。 */
export function toMaxCompletionTokensRequestBody(
  body: Record<string, any>,
): Record<string, any> {
  const { max_tokens, ...rest } = body;
  // 既に max_completion_tokens が来ていればそれを優先し、max_tokens は捨てる。
  if (rest.max_completion_tokens === undefined && max_tokens !== undefined) {
    rest.max_completion_tokens = max_tokens;
  }
  return rest;
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** transformRequestBody 非対応のプロバイダ用: 共通の書き換え関数を fetch 層で適用する。 */
function withMaxCompletionTokensRewrite(next: FetchLike): FetchLike {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return next(input, init);
    let body: Record<string, any>;
    try {
      body = JSON.parse(init.body) as Record<string, any>;
    } catch {
      return next(input, init);
    }
    return next(input, {
      ...init,
      body: JSON.stringify(toMaxCompletionTokensRequestBody(body)),
    });
  };
}

export const PROVIDERS: Readonly<Record<string, ProviderAdapter>> = Object.freeze({
  openai: {
    provider: 'openai',
    build(config, compat) {
      const { apiKey, customEndpoint, model } = config;
      if (!apiKey) {
        throw new Error(
          'OpenAI API key is not configured. Please enter your API key in the settings.',
        );
      }
      // wire の max tokens フィールドは SDK 側がモデル世代で選ぶ（gpt-4系=max_tokens、
      // o-series / responses=max_completion_tokens）。判定が外れても 400 を 1 回だけ
      // 黙って修復できるよう、OpenAI wire ガードを外側に付ける。
      const client = createOpenAI({
        apiKey,
        baseURL: customEndpoint,
        fetch: createOpenAIWireGuardFetch(),
      });
      // gpt-5 前方一致では gpt-6 以降を拾えないため、解決済みの protocol を使う。
      return (compat.protocol === 'responses' ? client.responses(model) : client.chat(model)) as unknown as LanguageModel;
    },
  },

  anthropic: {
    provider: 'anthropic',
    build(config) {
      const { apiKey, customEndpoint, model } = config;
      if (!apiKey) {
        throw new Error(
          'Anthropic API key is not configured. Please enter your API key in the settings.',
        );
      }
      // Direct browser access supported via opt-in header
      // (anthropic-dangerous-direct-browser-access: true).
      // Users can optionally provide a customEndpoint for a private proxy.
      const client = createAnthropic({
        apiKey,
        baseURL: customEndpoint,
        headers: {
          'anthropic-dangerous-direct-browser-access': 'true',
        },
      });
      return client.messages(model) as unknown as LanguageModel;
    },
  },

  google: {
    provider: 'google',
    build(config) {
      const { apiKey, customEndpoint, model } = config;
      if (!apiKey) {
        throw new Error(
          'Google AI API key is not configured. Please enter your API key in the settings.',
        );
      }
      const client = createGoogleGenerativeAI({ apiKey, baseURL: customEndpoint });
      return client.chat(model) as unknown as LanguageModel;
    },
  },

  ollama: {
    provider: 'ollama',
    build(config) {
      const { model, customEndpoint } = config;
      if (!model) {
        throw new Error(
          'Ollama model is not specified. Please enter a model name in the settings (e.g. llama3.2, qwen2.5).',
        );
      }
      const endpoint = customEndpoint ?? LOCAL_MODEL_CHAT_ENDPOINTS.ollama;
      // デスクトップでは CORS 回避のためサイドカーの /local/v1 経由にする。
      const isDesktop = isDesktopEnv();
      const ollama = createOpenAICompatible({
        name: 'ollama',
        baseURL: isDesktop ? `${sidecarBase()}/local/v1` : endpoint,
        ...(isDesktop ? { fetch: createLocalProxyFetch(endpoint) } : {}),
      });
      return ollama.chatModel(model) as unknown as LanguageModel;
    },
  },

  'lm-studio': {
    provider: 'lm-studio',
    build(config) {
      const { model, customEndpoint } = config;
      if (!model) {
        throw new Error(
          'LM Studio model is not specified. Please enter a model name in the settings (e.g. qwen2.5-7b-instruct).',
        );
      }
      const endpoint = customEndpoint ?? LOCAL_MODEL_CHAT_ENDPOINTS['lm-studio'];
      // デスクトップでは CORS 回避のためサイドカーの /local/v1 経由にする。
      const isDesktop = isDesktopEnv();
      const lmStudio = createOpenAICompatible({
        name: 'lm-studio',
        baseURL: isDesktop ? `${sidecarBase()}/local/v1` : endpoint,
        ...(isDesktop ? { fetch: createLocalProxyFetch(endpoint) } : {}),
      });
      return lmStudio.chatModel(model) as unknown as LanguageModel;
    },
  },

  'openai-compatible': {
    provider: 'openai-compatible',
    build(config, compat) {
      const { model, apiKey, customEndpoint } = config;
      if (!customEndpoint) {
        throw new Error(
          'OpenAI-compatible provider requires an endpoint URL. Please enter the endpoint in the settings.',
        );
      }
      if (!apiKey) {
        throw new Error(
          'OpenAI-compatible provider API key is not configured. Please enter your API key in the settings.',
        );
      }
      // デスクトップ(Tauri)ではサイドカープロキシ経由で呼ぶ (CORS回避)
      const isDesktop = isDesktopEnv();
      const client = createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: isDesktop ? `${sidecarBase()}/v1` : customEndpoint,
        apiKey,
        // H1: サイドカープロキシには X-DeskSpawn-Token 必須（無いと401）。
        // Web（素のfetch）ではトークン不要なので undefined のまま。
        // ガードは外側、sidecar トークン付与は内側（デスクトップのみ）。
        fetch: createOpenAIWireGuardFetch(
          isDesktop ? sidecarFetchWithToken : undefined,
        ),
        // 新しいフィールドしか受け付けない modern ID だけ max_tokens を書き換える。
        ...(compat.rewriteMaxTokensTo === 'max_completion_tokens'
          ? { transformRequestBody: toMaxCompletionTokensRequestBody }
          : {}),
      });
      return client.chatModel(model) as unknown as LanguageModel;
    },
  },

  'aws-bedrock': {
    provider: 'aws-bedrock',
    build(config) {
      const { apiKey, model, region } = config;
      if (!apiKey) {
        throw new Error(
          'AWS Bedrock API key is not configured. Please enter your API key in the settings.',
        );
      }
      if (!region) {
        throw new Error(
          'AWS Bedrock region is not configured. Please enter the AWS region in the settings.',
        );
      }
      const client = createAmazonBedrock({ apiKey, region });
      return client(model) as unknown as LanguageModel;
    },
  },

  'azure-foundry': {
    provider: 'azure-foundry',
    build(config, compat) {
      const { apiKey, customEndpoint, model } = config;
      if (!apiKey) {
        throw new Error(
          'Azure Foundry API key is not configured. Please enter your API key in the settings.',
        );
      }
      if (!customEndpoint) {
        throw new Error(
          'Azure Foundry endpoint is not configured. Please enter your endpoint URL in the settings.',
        );
      }
      const client = createAzure({
        apiKey,
        baseURL: customEndpoint,
        // allowlist だけ書き換える。gpt-4 世代は max_completion_tokens を拒否する。
        // 既存の能動的書き換えは内側に残し、その外側で 400 を 1 回だけ修復する。
        ...(compat.rewriteMaxTokensTo === 'max_completion_tokens'
          ? {
              fetch: createOpenAIWireGuardFetch(
                withMaxCompletionTokensRewrite(fetch),
              ),
            }
          : {}),
      });
      // Azure の gpt-4 世代は Responses の max_output_tokens を拒否する実績があるため、
      // chat 経由で wire を制御する（書き換えは compat 側で allowlist に限定）。
      return client.chat(model) as unknown as LanguageModel;
    },
  },

  'gcp-vertexai': {
    provider: 'gcp-vertexai',
    build(config) {
      const { apiKey, model, region } = config;
      if (!apiKey) {
        throw new Error(
          'Google Cloud (Vertex AI) API key is not configured. Please enter your API key in the settings.',
        );
      }
      if (!region) {
        throw new Error(
          'Google Cloud (Vertex AI) region is not configured. Please enter the GCP region in the settings.',
        );
      }
      const client = createVertex({ apiKey, location: region });
      return client(model) as unknown as LanguageModel;
    },
  },
});
