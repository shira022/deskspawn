import { describe, it, expect } from 'vitest';
import {
  resolveModelCompat,
  isOpenAIReasoningEraModelId,
  type ModelCompat,
  type ResolveModelCompatInput,
} from './model-capabilities';

interface Case {
  name: string;
  input: ResolveModelCompatInput;
  expected: ModelCompat;
}

const CASES: Case[] = [
  {
    name: 'openai + gpt-6-luna → 新しい reasoning 世代',
    input: { provider: 'openai', model: 'gpt-6-luna' },
    expected: {
      protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5.6-luna → 小数付きでも reasoning',
    input: { provider: 'openai', model: 'gpt-5.6-luna' },
    expected: {
      protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5-chat-latest → chat に残す',
    input: { provider: 'openai', model: 'gpt-5-chat-latest' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai + gpt-4o → 既定のまま',
    input: { provider: 'openai', model: 'gpt-4o' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai + gpt-4.1 → chat / max_completion_tokens / temperature あり',
    input: { provider: 'openai', model: 'gpt-4.1' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai + gpt-35-turbo → chat',
    input: { provider: 'openai', model: 'gpt-35-turbo' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai + gpt-3.5-turbo → chat',
    input: { provider: 'openai', model: 'gpt-3.5-turbo' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai + o3-mini → chat（Responses 非対応を含む o-series）',
    input: { provider: 'openai', model: 'o3-mini' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + o1-mini → chat / temperature なし',
    input: { provider: 'openai', model: 'o1-mini' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + openai/gpt-4o（名前空間付き）→ chat',
    input: { provider: 'openai', model: 'openai/gpt-4o' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai + 未知 ID → 既定のまま',
    input: { provider: 'openai', model: 'unknown-model-xyz' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai-compatible + gpt-6-luna → modern allowlist で max_completion_tokens',
    input: { provider: 'openai-compatible', model: 'gpt-6-luna' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'openai-compatible + my-custom-model（未知名）→ 既定の max_tokens',
    input: { provider: 'openai-compatible', model: 'my-custom-model' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'openai-compatible + deepseek-chat → denylist が max_tokens を強制',
    input: { provider: 'openai-compatible', model: 'deepseek-chat' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'openai-compatible + Llama-3.1-8B → 大文字小文字を無視',
    input: { provider: 'openai-compatible', model: 'Llama-3.1-8B' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'ollama + llama3.2 → max_tokens',
    input: { provider: 'ollama', model: 'llama3.2' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'ollama + llama3.2:3b → max_tokens',
    input: { provider: 'ollama', model: 'llama3.2:3b' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'azure-foundry + gpt-6-luna → 既定のまま（catalog/pattern とも非適用）',
    input: { provider: 'azure-foundry', model: 'gpt-6-luna' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
  {
    name: 'google + gemini-2.5-pro → 既存の変換に触れない',
    input: { provider: 'google', model: 'gemini-2.5-pro' },
    expected: {
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    },
  },
];

describe('resolveModelCompat', () => {
  it.each(CASES)('$name', ({ input, expected }) => {
    expect(resolveModelCompat(input)).toEqual(expected);
  });

  it('override が catalog と ID パターンより優先され source も更新される', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { supportsTemperature: true, supportsReasoning: false },
      override: { maxTokensField: 'max_tokens', protocol: 'chat' },
    });
    expect(result).toEqual({
      protocol: 'chat',
      maxTokensField: 'max_tokens',
      supportsTemperature: false,
      supportsReasoning: true,
      source: 'user-override',
    });
  });

  it('catalog はプロバイダ既定より後、ID パターンより前に適用される', () => {
    const fromCatalog = resolveModelCompat({
      provider: 'openai-compatible',
      model: 'my-model',
      catalog: { supportsTemperature: false, supportsReasoning: true },
    });
    expect(fromCatalog).toEqual({
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'catalog',
    });

    const fromPattern = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { supportsTemperature: true },
    });
    expect(fromPattern).toEqual({
      protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    });
  });

  it('未知プロバイダーは modern 既定に倒れる', () => {
    expect(resolveModelCompat({ provider: 'some-unknown', model: 'foo' })).toEqual({
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    });
  });

  it('catalog.protocol が未知モデルに効く（openai + responses）', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'unknown-model-xyz',
      catalog: { protocol: 'responses' },
    })).toEqual({
      protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'catalog',
    });
  });

  it('catalog.protocol が chat なら openai も maxTokensField を揃える', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'unknown-model-xyz',
      catalog: { protocol: 'chat' },
    })).toEqual({
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'catalog',
    });
  });

  it('pattern が catalog を上書きする（gpt-5 系は temperature のみ false に倒れる）', () => {
    // gpt-5 系に temperature を送ると 400 になるため、catalog が true を返しても
    // safety 優先で pattern の false が勝つ。
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { protocol: 'chat', supportsTemperature: true },
    })).toEqual({
      protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    });
  });

  it('非 openai（anthropic）では catalog.protocol が無視される', () => {
    expect(resolveModelCompat({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      catalog: { protocol: 'responses' },
    })).toEqual({
      protocol: 'chat', maxTokensField: 'max_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    });
  });

  it('azure は catalog(protocol: chat) でも既定のまま変化しない', () => {
    expect(resolveModelCompat({
      provider: 'azure-foundry',
      model: 'gpt-6-luna',
      catalog: { protocol: 'chat' },
    })).toEqual({
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    });
  });

  it('__proto__ を含む override は無視されプロトタイプも汚染されない', () => {
    const override = JSON.parse('{"__proto__":{"supportsTemperature":true}}');
    const compat = resolveModelCompat({ provider: 'openai', model: 'gpt-6-luna', override });
    expect(Object.getPrototypeOf(compat)).toBe(Object.prototype);
    expect(compat.supportsTemperature).toBe(false);
    expect(compat).toEqual({
      protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    });
  });

  it('不正な enum 値や boolean 以外の override は無視される', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'gpt-4o',
      override: {
        protocol: 'bogus',
        maxTokensField: 'bogus',
        supportsTemperature: 'yes',
      } as unknown as Partial<ModelCompat>,
    })).toEqual({
      protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'provider-default',
    });
  });
});

describe('isOpenAIReasoningEraModelId', () => {
  it.each([
    ['gpt-6-luna', true],
    ['gpt5-turbo', true],
    ['gpt-5.6-luna', true],
    ['o3-mini', true],
    ['o1', true],
    ['gpt-5-chat-latest', false],
    ['yolo1', false],
    ['gpt-4o', false],
    ['gpt-35-turbo', false],
  ] as const)('%s → %s', (model, expected) => {
    expect(isOpenAIReasoningEraModelId(model)).toBe(expected);
  });
});
