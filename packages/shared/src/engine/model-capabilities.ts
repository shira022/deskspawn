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
  rewriteMaxTokensTo?: 'max_completion_tokens' | 'max_tokens';
  supportsTemperature: boolean;
  source: 'provider-default' | 'pattern' | 'user-override';
}

export interface ResolveModelCompatInput {
  provider: string;
  model: string;
  override?: Partial<ModelCompat>;
}

type ProviderDefaults = Pick<
  ModelCompat,
  'protocol' | 'rewriteMaxTokensTo' | 'supportsTemperature'
>;

// 既定は変更前と同じ chat。responses に倒すのは ID パターンの gpt-5〜9 と o-series だけ。
// rewriteMaxTokensTo は未設定が既定（= 書き換えない）。pattern が modern ID に設定し、
// override の 'max_tokens' で明示的に無効化できる。
export const DEFAULT_COMPAT: Readonly<ProviderDefaults> = Object.freeze({
  protocol: 'chat',
  supportsTemperature: true,
});

// 将来プロバイダ固有の差分が必要になったら
// Partial<Record<ProviderKind, Partial<ProviderDefaults>>> で戻す（現状は全プロバイダ共通）。

const GPT_5_TO_9 = /(^|[^a-z0-9])gpt-?[5-9](?=$|[^a-z0-9])/;
// gpt-5-chat / gpt-5.1-chat 系は Responses 非対応のため除外する。
const GPT_5_CHAT = /(^|[^a-z0-9])gpt-5(?:\.\d+)?-chat(?=$|[^a-z0-9])/;
// SDK が扱う o1*, o3*, o4-mini より広めに o1 / o3 / o4 を倒して安全側にする。
const O_SERIES = /(^|[^a-z0-9])o[134](?=$|[^a-z0-9])/;

const OVERRIDE_KEYS = ['protocol', 'rewriteMaxTokensTo', 'supportsTemperature'] as const;
const PROTOCOL_VALUES = ['responses', 'chat'] as const;
// 'max_tokens' は「書き換えない」という明示値。
const REWRITE_VALUES = ['max_completion_tokens', 'max_tokens'] as const;

type OverrideKey = (typeof OVERRIDE_KEYS)[number];

function allowedValues(key: OverrideKey): readonly string[] | 'boolean' {
  if (key === 'protocol') return PROTOCOL_VALUES;
  if (key === 'rewriteMaxTokensTo') return REWRITE_VALUES;
  return 'boolean';
}

/**
 * getter を起動せずに own data property だけを読み、許可された値なら返す。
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

function isOpenAIReasoningEraModelId(model: string): boolean {
  // gpt-5-chat* の除外は isOpenAIResponsesEraModelId に集約している。
  return isOpenAIResponsesEraModelId(model) || O_SERIES.test(model.toLowerCase());
}

function applyOverride(
  compat: ModelCompat,
  override: Partial<ModelCompat>,
  provider: string,
): void {
  let applied = false;
  for (const key of OVERRIDE_KEYS) {
    // protocol は OpenAI SDK が決めるため openai 以外では無視する。
    if (key === 'protocol' && provider !== 'openai') continue;
    // rewriteMaxTokensTo は adapter が書き換える先なので openai では無視する。
    if (key === 'rewriteMaxTokensTo'
      && provider !== 'openai-compatible' && provider !== 'azure-foundry') continue;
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

/** 解決順: プロバイダ既定 → ID パターン → ユーザー上書き。 */
export function resolveModelCompat(input: ResolveModelCompatInput): ModelCompat {
  const { provider, model, override } = input;
  const compat: ModelCompat = { ...DEFAULT_COMPAT, source: 'provider-default' };

  if (provider === 'openai') {
    if (isOpenAIResponsesEraModelId(model)) {
      compat.protocol = 'responses';
      compat.supportsTemperature = false;
      compat.source = 'pattern';
    } else if (GPT_5_CHAT.test(model.toLowerCase())) {
      // gpt-5-chat* は Responses 非対応のため protocol は chat を維持。
      // temperature の受付は未検証のため安全側で false にする（gpt-5 と同じ扱い）。
      compat.supportsTemperature = false;
      compat.source = 'pattern';
    } else if (isOpenAIReasoningEraModelId(model)) {
      // o1-mini / o1-preview は Responses 非対応のため chat に残す。
      compat.protocol = 'chat';
      compat.supportsTemperature = false;
      compat.source = 'pattern';
    }
    // それ以外（gpt-4o / gpt-4.1 / gpt-3.5 / 未知ID）も既定のまま何もしない。
    // openai は SDK がモデル世代に応じて max_tokens / max_completion_tokens を選ぶため書き換えない。
  } else if (provider === 'openai-compatible' || provider === 'azure-foundry') {
    // gpt-5-chat 系の temperature 落としは openai のみ。互換先は実装差があるため受付可否が不明で、temperature は落とさない（非対称は意図）。
    // modern ID だけが新しいフィールドを要求する。denylist（deepseek 等）や
    // gpt-4 世代は従来どおり max_tokens を送る（Azure は gpt-4 で
    // max_completion_tokens を拒否する実績があるため一切書き換えない）。
    if (isOpenAIReasoningEraModelId(model)) {
      compat.rewriteMaxTokensTo = 'max_completion_tokens';
      compat.supportsTemperature = false;
      compat.source = 'pattern';
    }
  }

  if (override) applyOverride(compat, override, provider);

  return compat;
}
