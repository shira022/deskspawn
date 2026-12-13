import { describe, it, expect } from 'vitest';
import {
  resolveModelCompat,
  isOpenAIReasoningEraModelId,
  PROVIDER_DEFAULTS,
  type ModelCompat,
  type ResolveModelCompatInput,
} from './model-capabilities';
import { providerCategories } from '../lib/constants';

interface Case {
  name: string;
  input: ResolveModelCompatInput;
  expected: ModelCompat;
}

const DEFAULT_CHAT: ModelCompat = {
  protocol: 'chat',
  supportsTemperature: true,
  supportsReasoning: false,
  source: 'provider-default',
};

const CASES: Case[] = [
  {
    name: 'openai + gpt-6-luna → 新しい reasoning 世代',
    input: { provider: 'openai', model: 'gpt-6-luna' },
    expected: {
      protocol: 'responses', supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5.6-luna → 小数付きでも reasoning',
    input: { provider: 'openai', model: 'gpt-5.6-luna' },
    expected: {
      protocol: 'responses', supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5-chat-latest → chat に残す（responses 非対応）',
    input: { provider: 'openai', model: 'gpt-5-chat-latest' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai + gpt-4o → 既定のまま（SDK が max_tokens を選ぶ）',
    input: { provider: 'openai', model: 'gpt-4o' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai + gpt-4.1 → 既定のまま',
    input: { provider: 'openai', model: 'gpt-4.1' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai + gpt-35-turbo → 既定のまま',
    input: { provider: 'openai', model: 'gpt-35-turbo' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai + gpt-3.5-turbo → 既定のまま',
    input: { provider: 'openai', model: 'gpt-3.5-turbo' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai + o3-mini → chat（o-series は SDK が max_completion_tokens を選ぶ）',
    input: { provider: 'openai', model: 'o3-mini' },
    expected: {
      protocol: 'chat', supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + o1-mini → chat / temperature なし',
    input: { provider: 'openai', model: 'o1-mini' },
    expected: {
      protocol: 'chat', supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + openai/gpt-4o（名前空間付き）→ chat',
    input: { provider: 'openai', model: 'openai/gpt-4o' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai + 未知 ID → 既定のまま',
    input: { provider: 'openai', model: 'unknown-model-xyz' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai-compatible + gpt-6-luna → modern allowlist で書き換え',
    input: { provider: 'openai-compatible', model: 'gpt-6-luna' },
    expected: {
      protocol: 'chat', rewriteMaxTokensTo: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'openai-compatible + o4-mini → modern allowlist で書き換え',
    input: { provider: 'openai-compatible', model: 'o4-mini' },
    expected: {
      protocol: 'chat', rewriteMaxTokensTo: 'max_completion_tokens',
      supportsTemperature: true, supportsReasoning: false, source: 'pattern',
    },
  },
  {
    name: 'openai-compatible + my-custom-model（未知名）→ 書き換えない',
    input: { provider: 'openai-compatible', model: 'my-custom-model' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai-compatible + deepseek-chat → legacy は書き換えない',
    input: { provider: 'openai-compatible', model: 'deepseek-chat' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai-compatible + Llama-3.1-8B → legacy は書き換えない',
    input: { provider: 'openai-compatible', model: 'Llama-3.1-8B' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai-compatible + gpt-5-chat-latest → gpt-5-chat は除外',
    input: { provider: 'openai-compatible', model: 'gpt-5-chat-latest' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'ollama + llama3.2 → 既定のまま（元から max_tokens）',
    input: { provider: 'ollama', model: 'llama3.2' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'ollama + llama3.2:3b → 既定のまま',
    input: { provider: 'ollama', model: 'llama3.2:3b' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'lm-studio + qwen2.5 → 既定のまま',
    input: { provider: 'lm-studio', model: 'qwen2.5' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'azure-foundry + gpt-6-luna → 既定のまま（catalog/pattern とも非適用）',
    input: { provider: 'azure-foundry', model: 'gpt-6-luna' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'anthropic / google / bedrock / vertex は書き換えない',
    input: { provider: 'google', model: 'gemini-2.5-pro' },
    expected: DEFAULT_CHAT,
  },
];

describe('resolveModelCompat', () => {
  it.each(CASES)('$name', ({ input, expected }) => {
    expect(resolveModelCompat(input)).toEqual(expected);
  });

  it.each(['anthropic', 'google', 'aws-bedrock', 'gcp-vertexai', 'azure-foundry'] as const)(
    '%s は rewriteMaxTokensTo を設定しない',
    (provider) => {
      expect(resolveModelCompat({ provider, model: 'gpt-6-luna' })).not.toHaveProperty('rewriteMaxTokensTo');
    },
  );

  it('override が catalog と ID パターンより優先され source も更新される', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { supportsTemperature: true, supportsReasoning: false },
      override: { rewriteMaxTokensTo: 'max_completion_tokens', protocol: 'chat' },
    });
    expect(result).toEqual({
      protocol: 'chat',
      rewriteMaxTokensTo: 'max_completion_tokens',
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
      protocol: 'chat',
      supportsTemperature: false, supportsReasoning: true, source: 'catalog',
    });

    const fromPattern = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { supportsTemperature: true },
    });
    expect(fromPattern).toEqual({
      protocol: 'responses',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    });
  });

  it('未知プロバイダーは modern 既定に倒れる', () => {
    expect(resolveModelCompat({ provider: 'some-unknown', model: 'foo' })).toEqual(DEFAULT_CHAT);
  });

  it('catalog.protocol が未知モデルに効く（openai + responses）', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'unknown-model-xyz',
      catalog: { protocol: 'responses' },
    })).toEqual({
      protocol: 'responses',
      supportsTemperature: true, supportsReasoning: false, source: 'catalog',
    });
  });

  it('catalog.protocol が chat なら openai も既定の chat のまま', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'unknown-model-xyz',
      catalog: { protocol: 'chat' },
    })).toEqual({ ...DEFAULT_CHAT, source: 'catalog' });
  });

  it('pattern が catalog を上書きする（gpt-5 系は temperature のみ false に倒れる）', () => {
    // gpt-5 系に temperature を送ると 400 になるため、catalog が true を返しても
    // safety 優先で pattern の false が勝つ。
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { protocol: 'chat', supportsTemperature: true },
    })).toEqual({
      protocol: 'responses',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    });
  });

  it('非 openai（anthropic）では catalog.protocol が無視される', () => {
    expect(resolveModelCompat({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      catalog: { protocol: 'responses' },
    })).toEqual(DEFAULT_CHAT);
  });

  it('azure は catalog(protocol: chat) でも既定のまま変化しない', () => {
    expect(resolveModelCompat({
      provider: 'azure-foundry',
      model: 'gpt-6-luna',
      catalog: { protocol: 'chat' },
    })).toEqual(DEFAULT_CHAT);
  });

  it('__proto__ を含む override は無視されプロトタイプも汚染されない', () => {
    const override = JSON.parse('{"__proto__":{"supportsTemperature":true}}');
    const compat = resolveModelCompat({ provider: 'openai', model: 'gpt-6-luna', override });
    expect(Object.getPrototypeOf(compat)).toBe(Object.prototype);
    expect(compat.supportsTemperature).toBe(false);
    expect(compat).toEqual({
      protocol: 'responses',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    });
  });

  it('不正な enum 値や boolean 以外の override は無視される', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'gpt-4o',
      override: {
        protocol: 'bogus',
        rewriteMaxTokensTo: 'bogus',
        supportsTemperature: 'yes',
      } as unknown as Partial<ModelCompat>,
    })).toEqual(DEFAULT_CHAT);
  });

  it('throw する getter の override でも例外にならず既定のまま', () => {
    const override = {
      get protocol() { throw new Error('x'); },
    } as unknown as Partial<ModelCompat>;
    expect(() => resolveModelCompat({ provider: 'openai', model: 'gpt-4o', override })).not.toThrow();
    expect(resolveModelCompat({ provider: 'openai', model: 'gpt-4o', override })).toEqual(DEFAULT_CHAT);
  });

  it('catalog の不正な protocol / boolean は無視され既定のまま', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'gpt-4o',
      catalog: { protocol: 'bogus', supportsTemperature: 'yes' } as unknown as ResolveModelCompatInput['catalog'],
    })).toEqual(DEFAULT_CHAT);
  });
});

describe('PROVIDER_DEFAULTS', () => {
  it('providerCategories のすべてのプロバイダ ID を含む（単一情報源チェック）', () => {
    const ids = Object.keys(PROVIDER_DEFAULTS);
    expect(ids).toEqual(expect.arrayContaining(Object.keys(providerCategories)));
  });
});

describe('isOpenAIReasoningEraModelId', () => {
  it.each([
    ['gpt-6-luna', true],
    ['gpt5-turbo', true],
    ['gpt-5.6-luna', true],
    ['o3-mini', true],
    ['o1', true],
    ['o4-mini', true],
    ['gpt-5-chat-latest', false],
    ['yolo1', false],
    ['gpt-4o', false],
    ['gpt-35-turbo', false],
  ] as const)('%s → %s', (model, expected) => {
    expect(isOpenAIReasoningEraModelId(model)).toBe(expected);
  });
});
