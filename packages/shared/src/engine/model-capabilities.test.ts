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
  expected: Partial<ModelCompat>;
}

const CASES: Case[] = [
  {
    name: 'openai + gpt-6-luna → 新しい reasoning 世代',
    input: { provider: 'openai', model: 'gpt-6-luna' },
    expected: {
      wire: 'openai-responses', protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false, supportsReasoning: true, source: 'pattern',
    },
  },
  {
    name: 'openai + gpt-5.6-luna → 小数付きでも reasoning',
    input: { provider: 'openai', model: 'gpt-5.6-luna' },
    expected: {
      wire: 'openai-responses', protocol: 'responses', maxTokensField: 'max_output_tokens',
      supportsTemperature: false,
    },
  },
  {
    name: 'openai + gpt-5-chat-latest → chat に残す',
    input: { provider: 'openai', model: 'gpt-5-chat-latest' },
    expected: { protocol: 'chat', maxTokensField: 'max_completion_tokens' },
  },
  {
    name: 'openai + gpt-4o → chat / max_completion_tokens / temperature あり',
    input: { provider: 'openai', model: 'gpt-4o' },
    expected: { protocol: 'chat', maxTokensField: 'max_completion_tokens', supportsTemperature: true },
  },
  {
    name: 'openai + gpt-3.5-turbo → chat',
    input: { provider: 'openai', model: 'gpt-3.5-turbo' },
    expected: { protocol: 'chat' },
  },
  {
    name: 'openai + o3-mini → responses',
    input: { provider: 'openai', model: 'o3-mini' },
    expected: { protocol: 'responses', supportsReasoning: true, supportsTemperature: false },
  },
  {
    name: 'openai + 未知 ID → modern 既定（responses）',
    input: { provider: 'openai', model: 'unknown-model-xyz' },
    expected: { protocol: 'responses', maxTokensField: 'max_output_tokens', supportsTemperature: false },
  },
  {
    name: 'openai-compatible + gpt-6-luna → chat / max_completion_tokens',
    input: { provider: 'openai-compatible', model: 'gpt-6-luna' },
    expected: { wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_completion_tokens' },
  },
  {
    name: 'openai-compatible + deepseek-chat → 古いフィールド',
    input: { provider: 'openai-compatible', model: 'deepseek-chat' },
    expected: { maxTokensField: 'max_tokens', source: 'pattern' },
  },
  {
    name: 'openai-compatible + Llama-3.1-8B → 大文字小文字を無視',
    input: { provider: 'openai-compatible', model: 'Llama-3.1-8B' },
    expected: { maxTokensField: 'max_tokens' },
  },
  {
    name: 'ollama + llama3.2 → max_tokens',
    input: { provider: 'ollama', model: 'llama3.2' },
    expected: { wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_tokens' },
  },
  {
    name: 'azure-foundry + gpt-6-luna → chat のまま max_completion_tokens',
    input: { provider: 'azure-foundry', model: 'gpt-6-luna' },
    expected: {
      wire: 'azure', protocol: 'chat', maxTokensField: 'max_completion_tokens',
      supportsTemperature: false, supportsReasoning: true,
    },
  },
  {
    name: 'google + gemini-2.5-pro → 既存の変換に触れない',
    input: { provider: 'google', model: 'gemini-2.5-pro' },
    expected: { wire: 'google', maxTokensField: 'max_tokens', supportsTemperature: true },
  },
];

describe('resolveModelCompat', () => {
  it.each(CASES)('$name', ({ input, expected }) => {
    expect(resolveModelCompat(input)).toMatchObject(expected);
  });

  it('override が catalog と ID パターンより優先され source も更新される', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { supportsTemperature: true, supportsReasoning: false },
      override: { maxTokensField: 'max_tokens', protocol: 'chat' },
    });
    expect(result).toMatchObject({
      protocol: 'chat',
      maxTokensField: 'max_tokens',
      source: 'user-override',
    });
  });

  it('catalog はプロバイダ既定より後、ID パターンより前に適用される', () => {
    const fromCatalog = resolveModelCompat({
      provider: 'openai-compatible',
      model: 'my-model',
      catalog: { supportsTemperature: false, supportsReasoning: true },
    });
    expect(fromCatalog).toMatchObject({
      supportsTemperature: false, supportsReasoning: true, source: 'catalog',
    });

    const fromPattern = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { supportsTemperature: true },
    });
    // reasoning パターンの方が catalog より後に来るので false が勝つ。
    expect(fromPattern.supportsTemperature).toBe(false);
    expect(fromPattern.source).toBe('pattern');
  });

  it('未知プロバイダーは modern 既定に倒れる', () => {
    const result = resolveModelCompat({ provider: 'some-unknown', model: 'foo' });
    expect(result).toMatchObject({
      wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_completion_tokens',
      source: 'provider-default',
    });
  });

  it('catalog.protocol が未知モデルに効く（openai + responses）', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'unknown-model-xyz',
      catalog: { protocol: 'responses' },
    });
    expect(result).toMatchObject({
      protocol: 'responses', wire: 'openai-responses',
      maxTokensField: 'max_output_tokens', source: 'catalog',
    });
  });

  it('catalog.protocol が chat なら openai も wire と maxTokensField を揃える', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'unknown-model-xyz',
      catalog: { protocol: 'chat' },
    });
    expect(result).toMatchObject({
      protocol: 'chat', wire: 'openai-chat',
      maxTokensField: 'max_completion_tokens', source: 'catalog',
    });
  });

  it('pattern が catalog を上書きする（gpt-6-luna は responses のまま）', () => {
    const result = resolveModelCompat({
      provider: 'openai',
      model: 'gpt-6-luna',
      catalog: { protocol: 'chat' },
    });
    expect(result).toMatchObject({
      protocol: 'responses', wire: 'openai-responses',
      maxTokensField: 'max_output_tokens', source: 'pattern',
    });
  });

  it('非 openai（anthropic）では catalog.protocol で wire が変わらない', () => {
    const result = resolveModelCompat({
      provider: 'anthropic',
      model: 'claude-sonnet-4',
      catalog: { protocol: 'responses' },
    });
    expect(result).toMatchObject({
      wire: 'anthropic', protocol: 'chat',
      maxTokensField: 'max_tokens', source: 'provider-default',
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
    ['yolo1', false],
    ['gpt-4o', false],
    ['gpt-35-turbo', false],
  ] as const)('%s → %s', (model, expected) => {
    expect(isOpenAIReasoningEraModelId(model)).toBe(expected);
  });
});
