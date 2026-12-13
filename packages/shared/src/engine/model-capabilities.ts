/**
 * @deskspawn/browser-engine — モデルごとの wire 仕様を解決する互換レイヤ。
 *
 * 同じ OpenAPI 互換 API でもモデル世代によって受け付けるフィールドが異なるため、
 * 呼び出し側ではなくここで「どの protocol / max_tokens を書き換えるか」を一本化する。
 */

import type { ModelCompatOverride } from '@deskspawn/ai-core';
import { hasOwn } from '../lib/has-own';

export interface ModelCompat extends ModelCompatOverride {
  protocol: 'responses' | 'chat';
  rewriteMaxTokensTo?: 'max_completion_tokens';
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
  'protocol' | 'rewriteMaxTokensTo' | 'supportsTemperature' | 'supportsReasoning'
>;

// 既定は変更前と同じ chat。responses に倒すのは gpt-5〜9 とカタログ明示のみ。
// rewriteMaxTokensTo は未設定が既定（= 書き換えない）。設定するのは openai-compatible の modern ID だけ。
export const PROVIDER_DEFAULTS: Record<string, ProviderDefaults> = {
  openai: {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  'azure-foundry': {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  'openai-compatible': {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  ollama: {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  'lm-studio': {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  anthropic: {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  google: {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  'aws-bedrock': {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
  'gcp-vertexai': {
    protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
  },
};

// 未知プロバイダー用の安全側フォールバック。既知 9 種はすべて PROVIDER_DEFAULTS に
// 載っているため、通常の設定経路（ProviderKind）では実質到達しない。
const MODERN_DEFAULT: ProviderDefaults = {
  protocol: 'chat', supportsTemperature: true, supportsReasoning: false,
};

const GPT_5_TO_9 = /(^|[^a-z0-9])gpt-?[5-9](?=$|[^a-z0-9])/;
const GPT_5_CHAT = /(^|[^a-z0-9])gpt-5-chat(?=$|[^a-z0-9])/;
const O_SERIES = /(^|[^a-z0-9])o[134](?=$|[^a-z0-9])/;

const OVERRIDE_KEYS = ['protocol', 'rewriteMaxTokensTo', 'supportsTemperature', 'supportsReasoning'] as const;
const PROTOCOL_VALUES = ['responses', 'chat'] as const;
const REWRITE_VALUES = ['max_completion_tokens'] as const;

type OverrideKey = (typeof OVERRIDE_KEYS)[number];

function allowedValues(key: OverrideKey): readonly string[] | 'boolean' {
  if (key === 'protocol') return PROTOCOL_VALUES;
  if (key === 'rewriteMaxTokensTo') return REWRITE_VALUES;
  return 'boolean';
}

/**
 * getter を起動せずに own data property だけを読み、許可された値なら返す。
 * override と catalog の両方で同じ検証を使う（JSON 経由の値も安全に扱う）。
 */
function readValidated<K extends OverrideKey>(source: object, key: K): ModelCompat[K] | undefined {
  if (!hasOwn(source, key)) return undefined;
  const desc = Object.getOwnPropertyDescriptor(source, key);
  if (!desc || !('value' in desc)) return undefined;
  const value = desc.value;
  const allowed = allowedValues(key);
  if (allowed === 'boolean') {
    return typeof value === 'boolean' ? (value as ModelCompat[K]) : undefined;
  }
  return allowed.some((candidate) => candidate === value) ? (value as ModelCompat[K]) : undefined;
}

function isOpenAIResponsesEraModelId(model: string): boolean {
  const id = model.toLowerCase();
  return GPT_5_TO_9.test(id) && !GPT_5_CHAT.test(id);
}

export function isOpenAIReasoningEraModelId(model: string): boolean {
  // gpt-5-chat* の除外は isOpenAIResponsesEraModelId に集約している。
  return isOpenAIResponsesEraModelId(model) || O_SERIES.test(model.toLowerCase());
}

function applyOverride(compat: ModelCompat, override: Partial<ModelCompat>): void {
  let applied = false;
  for (const key of OVERRIDE_KEYS) {
    const value = readValidated(override, key);
    if (value === undefined) continue;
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
  const defaults = hasOwn(PROVIDER_DEFAULTS, provider)
    ? PROVIDER_DEFAULTS[provider]
    : MODERN_DEFAULT;
  const compat: ModelCompat = { ...defaults, source: 'provider-default' };

  if (catalog) {
    const protocol = readValidated(catalog, 'protocol');
    if (protocol !== undefined && provider === 'openai') {
      compat.protocol = protocol;
      compat.source = 'catalog';
    }
    const supportsReasoning = readValidated(catalog, 'supportsReasoning');
    if (supportsReasoning !== undefined) {
      compat.supportsReasoning = supportsReasoning;
      compat.source = 'catalog';
    }
    const supportsTemperature = readValidated(catalog, 'supportsTemperature');
    if (supportsTemperature !== undefined) {
      compat.supportsTemperature = supportsTemperature;
      compat.source = 'catalog';
    }
  }

  if (provider === 'openai') {
    if (isOpenAIResponsesEraModelId(model)) {
      compat.protocol = 'responses';
      compat.supportsTemperature = false;
      compat.supportsReasoning = true;
      compat.source = 'pattern';
    } else if (isOpenAIReasoningEraModelId(model)) {
      // o1-mini / o1-preview は Responses 非対応のため chat に残す。
      compat.protocol = 'chat';
      compat.supportsTemperature = false;
      compat.supportsReasoning = true;
      compat.source = 'pattern';
    }
    // gpt-5-chat* は Responses 非対応のため chat に残す（isOpenAIResponsesEraModelId で除外）。
    // それ以外（gpt-4o / gpt-4.1 / gpt-3.5 / 未知ID）も既定のまま何もしない。
    // openai は SDK がモデル世代に応じて max_tokens / max_completion_tokens を選ぶため書き換えない。
  } else if (provider === 'openai-compatible') {
    // modern ID だけが新しいフィールドを要求する。それ以外は書き換えず
    // 従来どおり max_tokens を送る（旧エンドポイントとの後方互換）。
    if (isOpenAIReasoningEraModelId(model)) {
      compat.rewriteMaxTokensTo = 'max_completion_tokens';
      compat.source = 'pattern';
    }
  }

  if (override) applyOverride(compat, override);

  return compat;
}
