/**
 * @deskspawn/browser-engine — モデルごとの wire 仕様を解決する互換レイヤ。
 *
 * 同じ OpenAPI 互換 API でもモデル世代によって受け付けるフィールドが異なるため、
 * 呼び出し側ではなくここで「どの wire / どの max tokens フィールドか」を一本化する。
 */

export type ProbeWire =
  | 'openai-responses' | 'openai-chat' | 'anthropic' | 'google' | 'bedrock' | 'vertex' | 'azure';

export interface ModelCompat {
  wire: ProbeWire;
  protocol: 'responses' | 'chat';
  maxTokensField: 'max_output_tokens' | 'max_completion_tokens' | 'max_tokens';
  supportsTemperature: boolean;
  supportsTools: boolean;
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
  'wire' | 'protocol' | 'maxTokensField' | 'supportsTemperature' | 'supportsTools' | 'supportsReasoning'
>;

const PROVIDER_DEFAULTS: Record<string, ProviderDefaults> = {
  openai: {
    wire: 'openai-responses', protocol: 'responses', maxTokensField: 'max_output_tokens',
    supportsTemperature: false, supportsTools: true, supportsReasoning: false,
  },
  'azure-foundry': {
    wire: 'azure', protocol: 'chat', maxTokensField: 'max_completion_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  'openai-compatible': {
    wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_completion_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  ollama: {
    wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  'lm-studio': {
    wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  anthropic: {
    wire: 'anthropic', protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  google: {
    wire: 'google', protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  'aws-bedrock': {
    wire: 'bedrock', protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
  'gcp-vertexai': {
    wire: 'vertex', protocol: 'chat', maxTokensField: 'max_tokens',
    supportsTemperature: true, supportsTools: true, supportsReasoning: false,
  },
};

// 未知プロバイダーは新しい呼び出し規約（max_completion_tokens）側に倒す。
const MODERN_DEFAULT: ProviderDefaults = {
  wire: 'openai-chat', protocol: 'chat', maxTokensField: 'max_completion_tokens',
  supportsTemperature: true, supportsTools: true, supportsReasoning: false,
};

const REASONING_O = /(^|[^a-z0-9])o[134](?=$|[^a-z0-9])/;
const REASONING_GPT = /(^|[^a-z0-9])gpt-?[5-9](?=$|[^a-z0-9])/;
const LEGACY_MAX_TOKENS = /deepseek|moonshot|kimi|together|glm|z\.?ai|cerebras|llama|qwen|mistral|gemma|phi|command-r/i;

export function isOpenAIReasoningEraModelId(model: string): boolean {
  const id = model.toLowerCase();
  return REASONING_O.test(id) || REASONING_GPT.test(id);
}

function isChatOnlyModelId(id: string): boolean {
  // gpt-5-chat は reasoning 判定に引っかかるが Responses API 非対応なので chat に残す。
  return id.startsWith('gpt-5-chat') || id.startsWith('gpt-3.5') || (id.startsWith('gpt-4-') && !id.includes('gpt-4o'));
}

export function resolveModelCompat(input: ResolveModelCompatInput): ModelCompat {
  const { provider, model, catalog, override } = input;
  const compat: ModelCompat = {
    ...(PROVIDER_DEFAULTS[provider] ?? MODERN_DEFAULT),
    source: 'provider-default',
  };

  // openai 系だけ catalog の protocol を wire / maxTokensField まで反映する（他は SDK の変換に任せる）。
  if (catalog?.protocol !== undefined && (provider === 'openai' || provider === 'azure-foundry')) {
    compat.protocol = catalog.protocol;
    if (provider === 'openai' && catalog.protocol === 'responses') {
      compat.wire = 'openai-responses';
      compat.maxTokensField = 'max_output_tokens';
    } else if (catalog.protocol === 'chat') {
      compat.wire = 'openai-chat';
      compat.maxTokensField = 'max_completion_tokens';
    }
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

  // pattern は安全側（temperature を落とす方向）にのみ倒す。
  const id = model.toLowerCase();
  if (provider === 'openai' || provider === 'azure-foundry') {
    if (isChatOnlyModelId(id)) {
      compat.protocol = 'chat';
      compat.maxTokensField = 'max_completion_tokens';
      compat.supportsTemperature = true;
      compat.supportsReasoning = false;
      compat.source = 'pattern';
    } else if (isOpenAIReasoningEraModelId(id)) {
      // gpt-5 前方一致では gpt-6 以降を取りこぼすためアンカー付きパターンで判定する。
      if (provider === 'openai') {
        compat.protocol = 'responses';
        compat.wire = 'openai-responses';
      }
      compat.maxTokensField = provider === 'openai' ? 'max_output_tokens' : 'max_completion_tokens';
      compat.supportsTemperature = false;
      compat.supportsReasoning = true;
      compat.source = 'pattern';
    } else if (id.includes('gpt-4o')) {
      compat.protocol = 'chat';
      compat.maxTokensField = 'max_completion_tokens';
      compat.supportsTemperature = true;
      compat.source = 'pattern';
    }
  } else if (provider === 'openai-compatible' || provider === 'ollama' || provider === 'lm-studio') {
    // 古い互換エンドポイントは max_tokens しか受け付けない（新旧の両方を送ると 400）。
    if (LEGACY_MAX_TOKENS.test(id)) {
      compat.maxTokensField = 'max_tokens';
      compat.source = 'pattern';
    }
  }

  if (override) {
    for (const [key, value] of Object.entries(override)) {
      if (value !== undefined) {
        (compat as unknown as Record<string, unknown>)[key] = value;
        compat.source = 'user-override';
      }
    }
  }

  return compat;
}
