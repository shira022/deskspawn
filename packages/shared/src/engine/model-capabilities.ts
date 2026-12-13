/**
 * @deskspawn/browser-engine — モデルごとの wire 仕様を解決する互換レイヤ。
 *
 * 同じ OpenAPI 互換 API でもモデル世代によって受け付けるフィールドが異なるため、
 * 呼び出し側ではなくここで「どの protocol / どの max tokens フィールドか」を一本化する。
 */

import type { ModelCompatOverride } from '@deskspawn/ai-core';

declare global {
  interface ObjectConstructor {
    hasOwn(o: object, v: PropertyKey): boolean;
  }
}

export interface ModelCompat extends ModelCompatOverride {
  protocol: 'responses' | 'chat';
  maxTokensField: 'max_output_tokens' | 'max_completion_tokens' | 'max_tokens';
  supportsTemperature: boolean;
  supportsReasoning: boolean;
  source: 'provider-default' | 'catalog' | 'pattern' | 'user-override';
}

export interface ResolveModelCompatInput {
  provider: string;
  model: string;
  catalog?: {
    protocol?: 'responses' | 'chat';
    supportsReasoning?: boolean;
    supportsTemperature?: boolean;
  };
  override?: Partial<ModelCompat>;
}

type ProviderDefaults = Pick<
  ModelCompat,
  'protocol' | 'maxTokensField' | 'supportsTemperature' | 'supportsReasoning'
>;

// 既定は変更前と同じ chat。responses に倒すのは gpt-5〜9 とカタログ明示のみ。
const PROVIDER_DEFAULTS: Record<string, ProviderDefaults> = {
  openai: {
    protocol: 'chat', maxTokensField: 'max_completion_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  'azure-foundry': {
    protocol: 'chat', maxTokensField: 'max_completion_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  'openai-compatible': {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  ollama: {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  'lm-studio': {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  anthropic: {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  google: {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  'aws-bedrock': {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
  'gcp-vertexai': {
    protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsReasoning: false,
  },
};

const MODERN_DEFAULT: ProviderDefaults = {
  protocol: 'chat', maxTokensField: 'max_completion_tokens',
  supportsTemperature: true, supportsReasoning: false,
};

const GPT_5_TO_9 = /(^|[^a-z0-9])gpt-?[5-9](?=$|[^a-z0-9])/;
const GPT_5_CHAT = /(^|[^a-z0-9])gpt-5-chat(?=$|[^a-z0-9])/;
const O_SERIES = /(^|[^a-z0-9])o[134](?=$|[^a-z0-9])/;
const LEGACY_MAX_TOKENS = /deepseek|moonshot|kimi|together|glm|z\.?ai|cerebras|llama|qwen|mistral|gemma|phi|command-r/i;

const OVERRIDE_KEYS = ['protocol', 'maxTokensField', 'supportsTemperature', 'supportsReasoning'] as const;
const PROTOCOL_VALUES = ['responses', 'chat'] as const;
const FIELD_VALUES = ['max_output_tokens', 'max_completion_tokens', 'max_tokens'] as const;

export function isOpenAIReasoningEraModelId(model: string): boolean {
  const id = model.toLowerCase();
  return (GPT_5_TO_9.test(id) && !GPT_5_CHAT.test(id)) || O_SERIES.test(id);
}

function applyOverride(compat: ModelCompat, override: Partial<ModelCompat>): void {
  const raw = override as Record<string, unknown>;
  let applied = false;
  for (const key of OVERRIDE_KEYS) {
    if (!Object.hasOwn(override, key)) continue;
    const value = raw[key];
    if (key === 'protocol' || key === 'maxTokensField') {
      const allowed = key === 'protocol' ? PROTOCOL_VALUES : FIELD_VALUES;
      if (!allowed.some((candidate) => candidate === value)) continue;
    } else if (typeof value !== 'boolean') {
      continue;
    }
    Object.defineProperty(compat, key, {
      value, enumerable: true, configurable: true, writable: true,
    });
    applied = true;
  }
  if (applied) {
    Object.defineProperty(compat, 'source', {
      value: 'user-override', enumerable: true, configurable: true, writable: true,
    });
  }
}

export function resolveModelCompat(input: ResolveModelCompatInput): ModelCompat {
  const { provider, model, catalog, override } = input;
  const defaults = Object.hasOwn(PROVIDER_DEFAULTS, provider)
    ? PROVIDER_DEFAULTS[provider]
    : MODERN_DEFAULT;
  const compat: ModelCompat = { ...defaults, source: 'provider-default' };

  if (catalog?.protocol !== undefined && provider === 'openai') {
    compat.protocol = catalog.protocol;
    compat.maxTokensField = catalog.protocol === 'responses' ? 'max_output_tokens' : 'max_completion_tokens';
    compat.source = 'catalog';
  }
  if (catalog?.supportsReasoning !== undefined) {
    compat.supportsReasoning = catalog.supportsReasoning;
    compat.source = 'catalog';
  }
  if (catalog?.supportsTemperature !== undefined) {
    compat.supportsTemperature = catalog.supportsTemperature;
    compat.source = 'catalog';
  }

  const id = model.toLowerCase();
  if (provider === 'openai') {
    if (GPT_5_TO_9.test(id) && !GPT_5_CHAT.test(id)) {
      compat.protocol = 'responses';
      compat.maxTokensField = 'max_output_tokens';
      compat.supportsTemperature = false;
      compat.supportsReasoning = true;
      compat.source = 'pattern';
    } else if (O_SERIES.test(id)) {
      // o1-mini / o1-preview は Responses 非対応のため chat に残す。
      compat.protocol = 'chat';
      compat.maxTokensField = 'max_completion_tokens';
      compat.supportsTemperature = false;
      compat.supportsReasoning = true;
      compat.source = 'pattern';
    }
    // それ以外（gpt-4o / gpt-4.1 / gpt-3.5 / 未知ID）は既定のまま何もしない。
  } else if (provider === 'openai-compatible') {
    // 古い互換エンドポイントは max_tokens しか受け付けない（denylist を allowlist より優先）。
    if (LEGACY_MAX_TOKENS.test(id)) {
      compat.maxTokensField = 'max_tokens';
      compat.source = 'pattern';
    } else if (GPT_5_TO_9.test(id) || O_SERIES.test(id)) {
      compat.maxTokensField = 'max_completion_tokens';
      compat.source = 'pattern';
    }
  } else if (provider === 'ollama' || provider === 'lm-studio') {
    if (LEGACY_MAX_TOKENS.test(id)) {
      compat.maxTokensField = 'max_tokens';
      compat.source = 'pattern';
    }
  }

  if (override) applyOverride(compat, override);

  return compat;
}
