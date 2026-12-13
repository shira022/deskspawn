/**
 * OpenAI wire 向けの 1 回だけ再送ガード。
 *
 * モデル名の判定が新しいモデルに追随できず、古いパラメータ名を送ってしまった
 * 場合でも、「パラメータ名が違う」400/422 を黙って 1 回だけ修復する。
 * 修復できなかった場合は素のエラーをそのまま返す（無限再送しない）。
 *
 * 対象は OpenAI wire の 3 プロバイダ（openai / openai-compatible /
 * azure-foundry）のみ。google / anthropic / bedrock / vertex には付けない。
 */

type FetchFn = typeof fetch;

const RETRYABLE_STATUSES = new Set([400, 422]);

function includesAll(text: string, needles: string[]): boolean {
  const lower = text.toLowerCase();
  return needles.every((needle) => lower.includes(needle.toLowerCase()));
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method !== undefined) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }
  return "GET";
}

/** 読んだ本文から元と同じレスポンスを組み立て直す（content-length は破棄）。 */
function rebuildResponse(response: Response, text: string): Response {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  // text() はデコード済みなので content-encoding を残すと下流が二重デコードする。
  headers.delete("content-encoding");
  return new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

interface RewriteMode {
  maxTokens: boolean;
  temperature: boolean;
}

/** JSON 文字列のリクエストボディを書き換える。壊れた JSON なら null。 */
function rewriteBody(raw: string, mode: RewriteMode): string | null {
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return null;
  }

  let changed = false;
  if (mode.maxTokens && Object.prototype.hasOwnProperty.call(body, "max_tokens")) {
    const value = body.max_tokens;
    delete body.max_tokens;
    if (!Object.prototype.hasOwnProperty.call(body, "max_completion_tokens")) {
      body.max_completion_tokens = value;
    }
    changed = true;
  }
  if (mode.temperature && Object.prototype.hasOwnProperty.call(body, "temperature")) {
    delete body.temperature;
    changed = true;
  }
  return changed ? JSON.stringify(body) : null;
}

export function createOpenAIWireGuardFetch(base: FetchFn = fetch): FetchFn {
  return async (input, init) => {
    if (requestMethod(input, init) !== "POST") return base(input, init);

    const response = await base(input, init);
    // 200 の SSE 等はボディを消費せずそのまま返す。
    if (!RETRYABLE_STATUSES.has(response.status)) return response;

    const text = await response.text();
    const wantsMaxTokens = includesAll(text, ["max_tokens", "max_completion_tokens"]);
    const wantsTemperatureDrop =
      includesAll(text, ["temperature"]) &&
      (includesAll(text, ["does not support"]) || includesAll(text, ["Unsupported value"]));

    if (!wantsMaxTokens && !wantsTemperatureDrop) {
      return rebuildResponse(response, text);
    }

    const rawBody = init?.body;
    const rewritten =
      typeof rawBody === "string"
        ? rewriteBody(rawBody, {
            maxTokens: wantsMaxTokens,
            temperature: wantsTemperatureDrop,
          })
        : null;

    // ボディが JSON でない/ストリームの場合は書き換えず素通し。
    if (rewritten === null) return rebuildResponse(response, text);

    // 再送は最大 1 回。結果が 400 でもそのまま返す（3 回目には行かない）。
    return base(input, { ...init, body: rewritten });
  };
}
