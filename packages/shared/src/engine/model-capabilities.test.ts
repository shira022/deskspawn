import { describe, it, expect } from 'vitest';
import {
  resolveModelCompat,
  DEFAULT_COMPAT,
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
  source: 'provider-default',
};

const CASES: Case[] = [
  {
    name: 'openai + gpt-6-luna → 新しい reasoning 世代',
    input: { provider: 'openai', model: 'gpt-6-luna' },
    expected: {
      protocol: 'responses', supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5.6-luna → 小数付きでも reasoning',
    input: { provider: 'openai', model: 'gpt-5.6-luna' },
    expected: {
      protocol: 'responses', supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5-chat-latest → chat を維持し temperature を落とす（未検証のため安全側）',
    input: { provider: 'openai', model: 'gpt-5-chat-latest' },
    expected: {
      protocol: 'chat', supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5.1-chat-latest → 小数付き chat も同様に temperature を落とす',
    input: { provider: 'openai', model: 'gpt-5.1-chat-latest' },
    expected: {
      protocol: 'chat', supportsTemperature: false, source: 'pattern',
    },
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
      protocol: 'chat', supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'openai + o1-mini → chat / temperature なし',
    input: { provider: 'openai', model: 'o1-mini' },
    expected: {
      protocol: 'chat', supportsTemperature: false, source: 'pattern',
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
    name: 'openai-compatible + gpt-6-luna → modern allowlist で書き換え + temperature なし',
    input: { provider: 'openai-compatible', model: 'gpt-6-luna' },
    expected: {
      protocol: 'chat', rewriteMaxTokensTo: 'max_completion_tokens',
      supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'openai-compatible + o4-mini → modern allowlist で書き換え + temperature なし',
    input: { provider: 'openai-compatible', model: 'o4-mini' },
    expected: {
      protocol: 'chat', rewriteMaxTokensTo: 'max_completion_tokens',
      supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'openai-compatible + my-custom-model（未知名）→ 書き換えない',
    input: { provider: 'openai-compatible', model: 'my-custom-model' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'openai-compatible + deepseek-chat → denylist は温度の扱いを変えない',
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
    name: 'openai-compatible + gpt-5.1-chat-latest → 小数付き chat も除外',
    input: { provider: 'openai-compatible', model: 'gpt-5.1-chat-latest' },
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
    name: 'azure-foundry + gpt-6-luna → allowlist で書き換え + temperature なし',
    input: { provider: 'azure-foundry', model: 'gpt-6-luna' },
    expected: {
      protocol: 'chat', rewriteMaxTokensTo: 'max_completion_tokens',
      supportsTemperature: false, source: 'pattern',
    },
  },
  {
    name: 'azure-foundry + gpt-4o → gpt-4 世代は一切書き換えない',
    input: { provider: 'azure-foundry', model: 'gpt-4o' },
    expected: DEFAULT_CHAT,
  },
  {
    name: 'azure-foundry + gpt-5-chat-latest → chat 系は除外',
    input: { provider: 'azure-foundry', model: 'gpt-5-chat-latest' },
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

  it.each(['anthropic', 'google', 'aws-bedrock', 'gcp-vertexai'] as const)(
    '%s は rewriteMaxTokensTo を設定しない',
    (provider) => {
      expect(resolveModelCompat({ provider, model: 'gpt-6-luna' })).not.toHaveProperty('rewriteMaxTokensTo');
    },
  );

  it('override の protocol が ID パターンより優先され source も更新される', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      override: { protocol: 'chat' },
    });
    expect(result).toEqual({
      protocol: 'chat',
      supportsTemperature: false,
      source: 'user-override',
    });
  });

  it('google の supportsTemperature override は受け付けられ source も更新される', () => {
    const result = resolveModelCompat({
      provider: 'google',
      model: 'gemini-2.5-pro',
      override: { supportsTemperature: false },
    });
    expect(result.supportsTemperature).toBe(false);
    expect(result.source).toBe('user-override');
  });

  it('anthropic の rewriteMaxTokensTo override は無視され source も更新されない', () => {
    const result = resolveModelCompat({
      provider: 'anthropic',
      model: 'claude-sonnet-4-20250514',
      override: { rewriteMaxTokensTo: 'max_completion_tokens' },
    });
    expect(result.rewriteMaxTokensTo).toBeUndefined();
    expect(result.source).not.toBe('user-override');
  });

  it('azure-foundry の protocol override は無視され source も更新されない', () => {
    const result = resolveModelCompat({
      provider: 'azure-foundry',
      model: 'gpt-4o',
      override: { protocol: 'responses' },
    });
    expect(result.protocol).toBe('chat');
    expect(result.source).not.toBe('user-override');
  });

  it('openai の rewriteMaxTokensTo override は SDK が決めるため無視される', () => {
    expect(resolveModelCompat({
      provider: 'openai',
      model: 'gpt-4o',
      override: { rewriteMaxTokensTo: 'max_completion_tokens' },
    })).toEqual(DEFAULT_CHAT);
  });

  it('override の rewriteMaxTokensTo: max_tokens が書き換えを無効化する', () => {
    expect(resolveModelCompat({
      provider: 'openai-compatible',
      model: 'gpt-6-luna',
      override: { rewriteMaxTokensTo: 'max_tokens' },
    })).toEqual({
      protocol: 'chat',
      rewriteMaxTokensTo: 'max_tokens',
      supportsTemperature: false,
      source: 'user-override',
    });
  });

  it('未知プロバイダーは既定に倒れる', () => {
    expect(resolveModelCompat({ provider: 'some-unknown', model: 'foo' })).toEqual(DEFAULT_CHAT);
  });

  it('__proto__ を含む override は無視されプロトタイプも汚染されない', () => {
    const override = JSON.parse('{"__proto__":{"supportsTemperature":true}}');
    const compat = resolveModelCompat({ provider: 'openai', model: 'gpt-6-luna', override });
    expect(Object.getPrototypeOf(compat)).toBe(Object.prototype);
    expect(compat.supportsTemperature).toBe(false);
    expect(compat).toEqual({
      protocol: 'responses',
      supportsTemperature: false,
      source: 'pattern',
    });
  });

  it('constructor / prototype キーを持つ override は無視される', () => {
    const override = {
      constructor: { protocol: 'responses' },
      prototype: { supportsTemperature: true },
    } as unknown as Partial<ModelCompat>;
    expect(resolveModelCompat({ provider: 'openai', model: 'gpt-4o', override }))
      .toEqual(DEFAULT_CHAT);
  });

  it('継承プロパティの override は無視される', () => {
    const override = Object.create({ protocol: 'responses' }) as Partial<ModelCompat>;
    expect(resolveModelCompat({ provider: 'openai', model: 'gpt-4o', override }))
      .toEqual(DEFAULT_CHAT);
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

  it('getter は呼ばれない', () => {
    let invoked = false;
    const override = {
      get protocol() {
        invoked = true;
        return 'responses';
      },
    } as unknown as Partial<ModelCompat>;
    expect(resolveModelCompat({ provider: 'openai', model: 'gpt-4o', override })).toEqual(DEFAULT_CHAT);
    expect(invoked).toBe(false);
  });
});

describe('DEFAULT_COMPAT', () => {
  it('providerCategories のすべてのプロバイダ ID が既定で解決できる（exact 比較）', () => {
    expect(DEFAULT_COMPAT).toEqual({ protocol: 'chat', supportsTemperature: true });
    const expected: ModelCompat = { ...DEFAULT_CHAT };
    for (const provider of Object.keys(providerCategories)) {
      expect(resolveModelCompat({ provider, model: 'gpt-4o' })).toEqual(expected);
    }
  });

  it('参照共有されず Object.freeze 済み', () => {
    expect(Object.isFrozen(DEFAULT_COMPAT)).toBe(true);
    const a = resolveModelCompat({ provider: 'openai', model: 'gpt-4o' });
    const b = resolveModelCompat({ provider: 'openai', model: 'gpt-4o' });
    expect(a).not.toBe(b);
  });
});

describe('resolveModelCompat の reasoning era 判定（openai-compatible の書き換えで担保）', () => {
  it.each([
    ['gpt-6-luna', true],
    ['gpt5-turbo', true],
    ['gpt-5.6-luna', true],
    ['o3-mini', true],
    ['o1', true],
    ['o4-mini', true],
    ['gpt-5-chat-latest', false],
    ['gpt-5.1-chat-latest', false],
    ['yolo1', false],
    ['gpt-4o', false],
    ['gpt-35-turbo', false],
  ] as const)('%s → %s', (model, expected) => {
    const compat = resolveModelCompat({ provider: 'openai-compatible', model });
    expect(compat.rewriteMaxTokensTo === 'max_completion_tokens').toBe(expected);
  });
});
