/**
 * Browser-native model discovery for all supported providers.
 *
 * Ported from sidecar/src/models-fetcher.ts — runs entirely in the browser
 * without a sidecar HTTP server.
 *
 * Sources:
 *  - models.dev/api.json   → cached catalog of 75+ providers (in-memory)
 *  - Ollama /api/tags       → local models running on the host
 *  - Custom /v1/models      → OpenAI-compatible endpoint
 */
import type { ModelInfo, ModelCost } from "../types";
import { sidecarBase, sidecarFetch } from "./sidecar";
import { isDesktopEnv } from "./platform";

// ─── In-memory cache ───────────────────────────────────────────────────────────

let modelsDevCatalog: ModelsDevCatalog | null = null;
let modelsDevCachedAt = 0;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// ─── models.dev types ──────────────────────────────────────────────────────────

interface ModelsDevModel {
  id: string;
  name: string;
  family?: string;
  reasoning: boolean;
  temperature: boolean;
  tool_call: boolean;
  limit: { context: number; output: number };
  cost?: {
    input: number;
    output: number;
    cache_read?: number;
    cache_write?: number;
    reasoning?: number;
    [key: string]: unknown;
  };
  status?: string;
  modalities?: { input: string[]; output: string[] };
  open_weights?: boolean;
  release_date?: string;
  provider?: { npm?: string; shape?: string; api?: string };
}

interface ModelsDevProvider {
  name: string;
  npm?: string;
  api?: string;
  models: Record<string, ModelsDevModel>;
}

type ModelsDevCatalog = Record<string, ModelsDevProvider>;

export interface ModelCompatHints {
  protocol?: 'responses' | 'chat';
  supportsReasoning?: boolean;
  supportsTemperature?: boolean;
}

/**
 * 既に取得済みのキャッシュだけを見る（ネットワーク取得はしない）。未取得なら undefined。
 */
export function getModelCompatHints(provider: string, modelId: string): ModelCompatHints | undefined {
  if (!modelsDevCatalog) return undefined;

  const key = PROVIDER_TO_MODELSDEV[provider] ?? provider;
  if (!Object.hasOwn(modelsDevCatalog, key)) return undefined;
  const providerData = modelsDevCatalog[key];
  if (!providerData?.models || !Object.hasOwn(providerData.models, modelId)) return undefined;
  const model = providerData.models[modelId];
  if (!model) return undefined;

  const hints: ModelCompatHints = {};
  const shape = model.provider?.shape;
  if (shape === 'responses') {
    hints.protocol = 'responses';
  } else if (shape === 'completions' || shape === 'chat-completions') {
    hints.protocol = 'chat';
  }
  if (model.reasoning !== undefined) hints.supportsReasoning = model.reasoning;
  if (model.temperature !== undefined) hints.supportsTemperature = model.temperature;
  return hints;
}

/**
 * Map deskspawn provider IDs to models.dev keys
 * (実キーは https://models.dev/api.json で確認済み)。
 * ※ lm-studio はキー対応表のみ保持し、一覧取得は下の switch で
 *   ローカルの /v1/models を叩く（models.dev のカタログは
 *   ローカルサーバーに読み込まれたモデルを表さないため）。
 */
const PROVIDER_TO_MODELSDEV: Record<string, string> = {
  openai: "openai",
  anthropic: "anthropic",
  google: "google",
  "aws-bedrock": "amazon-bedrock",
  "gcp-vertexai": "google-vertex",
  "lm-studio": "lmstudio",
};

function convertModelsDevModel(raw: ModelsDevModel): ModelInfo {
  const inputModalities = raw.modalities?.input ?? [];
  const supportsImageInput = inputModalities.includes("image");

  return {
    id: raw.id,
    name: raw.name,
    supportsReasoning: raw.reasoning,
    supportsToolCall: raw.tool_call,
    supportsImageInput,
    contextLimit: raw.limit.context,
    maxOutput: raw.limit.output,
    cost: raw.cost
      ? {
          input: raw.cost.input,
          output: raw.cost.output,
          cacheRead: raw.cost.cache_read,
          cacheWrite: raw.cost.cache_write,
          reasoning: raw.cost.reasoning,
        }
      : undefined,
  };
}

/**
 * Look up pricing for a model ID from the cached models.dev catalog.
 * Searches all providers.  Returns undefined when the catalog hasn't
 * been fetched yet or the model ID isn't found.
 */
export function lookupModelCostById(modelId: string): ModelCost | undefined {
  if (!modelsDevCatalog) return undefined;
  for (const provider of Object.values(modelsDevCatalog)) {
    if (!provider.models || !Object.hasOwn(provider.models, modelId)) continue;
    const raw = provider.models[modelId];
    if (raw?.cost) {
      return {
        input: raw.cost.input,
        output: raw.cost.output,
        cacheRead: raw.cost.cache_read,
        cacheWrite: raw.cost.cache_write,
        reasoning: raw.cost.reasoning,
      };
    }
  }
  return undefined;
}

async function fetchModelsDevCatalog(): Promise<ModelsDevCatalog> {
  // Return cached catalog if still fresh
  if (modelsDevCatalog && Date.now() - modelsDevCachedAt < CACHE_TTL_MS) {
    return modelsDevCatalog;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);

  try {
    const res = await fetch("https://models.dev/api.json", { signal: controller.signal });
    if (!res.ok) throw new Error(`models.dev fetch failed: ${res.status}`);
    const data = (await res.json()) as ModelsDevCatalog;
    modelsDevCatalog = data;
    modelsDevCachedAt = Date.now();
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchModelsFromModelsDev(provider: string): Promise<ModelInfo[]> {
  const catalog = await fetchModelsDevCatalog();
  if (!Object.hasOwn(catalog, provider)) return [];
  const providerData = catalog[provider];
  if (!providerData?.models) return [];

  return Object.values(providerData.models)
    .filter((m) => m.status !== "deprecated")
    .filter((m) => {
      // Exclude embedding and non-text-generation models
      const family = (m.family ?? "").toLowerCase();
      const name = (m.name ?? "").toLowerCase();
      const id = (m.id ?? "").toLowerCase();
      if (family.includes("embed")) return false;
      if (name.includes("embed")) return false;
      if (id.includes("embed")) return false;
      if (family.includes("moderation")) return false;
      if (family.includes("tts")) return false;
      if (family.includes("whisper")) return false;
      if (family.includes("dall")) return false;
      if (family.includes("audio")) return false;
      return true;
    })
    .filter((m) => {
      // Exclude models that can't generate text: zero context or zero output
      if (m.limit.context <= 0) return false;
      if (m.limit.output <= 0) return false;
      return true;
    })
    .filter((m) => {
      // Exclude image-only generation models (e.g. DALL-E, Imagen)
      const outputModalities = m.modalities?.output ?? [];
      if (outputModalities.length > 0 && outputModalities.every((mod) => mod !== "text")) {
        return false;
      }
      return true;
    })
    .map(convertModelsDevModel)
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ─── Local providers (Ollama / LM Studio) ─────────────────────────────────────

type LocalModelProvider = "ollama" | "lm-studio";

const LOCAL_MODEL_DEFAULT_ENDPOINTS: Record<LocalModelProvider, string> = {
  ollama: "http://localhost:11434",
  "lm-studio": "http://localhost:1234/v1",
};

/** ローカルモデル ID を ModelInfo に変換する（全ローカルモデル共通の既定値）。 */
function toLocalModelInfo(id: string): ModelInfo {
  return {
    id,
    name: id,
    supportsReasoning: false,
    supportsToolCall: true,
    supportsImageInput: false,
    contextLimit: 8192,
    maxOutput: 4096,
  };
}

/**
 * サイドカー経由で Ollama / LM Studio のモデル一覧を取得する（デスクトップ専用）。
 * WebView2 から localhost を直接 fetch すると CORS でブロックされるため、
 * サイドカーの /api/local-models に中継させる。エラーは握り潰さず throw する。
 */
async function fetchLocalModelsViaSidecar(
  provider: LocalModelProvider,
  endpoint: string,
): Promise<ModelInfo[]> {
  const res = await sidecarFetch("/api/local-models", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ provider, endpoint }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`Local models fetch failed: ${res.status}`);
  }
  const data = (await res.json()) as { models?: string[] };
  return (data.models ?? []).map(toLocalModelInfo);
}

// ─── Ollama ────────────────────────────────────────────────────────────────────

interface OllamaModel {
  name: string;
  modified_at: string;
  size: number;
}

interface OllamaTagsResponse {
  models: OllamaModel[];
}

async function fetchOllamaModels(endpoint: string): Promise<ModelInfo[]> {
  const base = endpoint || LOCAL_MODEL_DEFAULT_ENDPOINTS.ollama;
  if (isDesktopEnv()) {
    return fetchLocalModelsViaSidecar("ollama", base);
  }
  const url = `${base.replace(/\/+$/, "")}/api/tags`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ollama /api/tags failed: ${res.status}`);
  const data = (await res.json()) as OllamaTagsResponse;
  return (data.models ?? []).map((m) => toLocalModelInfo(m.name));
}

// ─── LM Studio ─────────────────────────────────────────────────────────────────

async function fetchLmStudioModels(endpoint: string): Promise<ModelInfo[]> {
  const base = endpoint || LOCAL_MODEL_DEFAULT_ENDPOINTS["lm-studio"];
  if (isDesktopEnv()) {
    return fetchLocalModelsViaSidecar("lm-studio", base);
  }
  return fetchCustomModels(base, "");
}

// ─── Custom (OpenAI-compatible) ─────────────────────────────────────────────────

interface CustomModel {
  id: string;
  object?: string;
  created?: number;
  owned_by?: string;
}

interface CustomModelsResponse {
  data: CustomModel[];
}

async function fetchCustomModels(
  endpoint: string,
  apiKey?: string,
): Promise<ModelInfo[]> {
  // デスクトップ(Tauri)ではサイドカープロキシ経由で取得 (CORS回避)
  const isDesktop = isDesktopEnv();
  const base = (isDesktop ? `${sidecarBase()}/v1` : endpoint).replace(/\/+$/, "");
  const url = `${base}/models`;
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (apiKey) {
    headers["Authorization"] = `Bearer ${apiKey}`;
  }
  let res: Response;
  if (isDesktop) {
    // H1: x-upstream 廃止の代替 — 上流エンドポイントをサイドカーに事前同期してから
    // 認証トークン付きで /v1 プロキシを叩く（保存前のモデル一覧取得を可能にする）。
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      await invoke("sync_sidecar_config", { endpoint });
    } catch {
      // サイドカー未起動などは無視（下のリクエストがエラーを返す）
    }
    // 上流（custom endpoint）が応答しない場合、サイドカーのプロキシがハングし
    // 「読み込み中...」が永遠に続くことがある（実績 2026-08-15）。10秒で打ち切って
    // 手動入力モードへフォールバックさせる。
    res = await sidecarFetch("/v1/models", {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
  } else {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
  }
  if (!res.ok) throw new Error(`Custom /models fetch failed: ${res.status}`);
  const data = (await res.json()) as CustomModelsResponse;
  return (data.data ?? []).map((m) => ({
    id: m.id,
    name: m.id,
    supportsReasoning: false,
    supportsToolCall: true,
    supportsImageInput: false,
    contextLimit: 8192,
    maxOutput: 4096,
  }));
}

// ─── Public API ─────────────────────────────────────────────────────────────────

/**
 * Fetch available models for a given provider.
 * Runs entirely in the browser — no sidecar server needed.
 *
 * @param provider   - deskspawn provider ID
 * @param endpoint   - optional custom endpoint (used for ollama / lm-studio / openai-compatible)
 * @param apiKey     - optional API key (used for openai-compatible provider auth)
 */
export async function getModelsForProvider(
  provider: string,
  endpoint?: string,
  apiKey?: string,
): Promise<ModelInfo[]> {
  switch (provider) {
    case "openai":
    case "anthropic":
    case "google":
    case "aws-bedrock":
    case "gcp-vertexai": {
      const key = PROVIDER_TO_MODELSDEV[provider];
      return fetchModelsFromModelsDev(key);
    }
    // Azure Foundry にはモデル一覧 API がなく、ユーザーがデプロイしたモデル名を
    // 直接入力する必要があるため、空リストを返して UI で自由入力させる
    case "azure-foundry":
      return [];
    case "ollama":
      return fetchOllamaModels(endpoint ?? LOCAL_MODEL_DEFAULT_ENDPOINTS.ollama);
    case "lm-studio":
      // ローカルの LM Studio サーバーが読み込んでいるモデル一覧を取得する
      return fetchLmStudioModels(endpoint ?? LOCAL_MODEL_DEFAULT_ENDPOINTS["lm-studio"]);
    case "openai-compatible": {
      if (!endpoint) throw new Error("customEndpoint is required for openai-compatible provider");
      return fetchCustomModels(endpoint, apiKey ?? "");
    }
    default:
      throw new Error(`Unknown provider: ${provider}`);
  }
}
