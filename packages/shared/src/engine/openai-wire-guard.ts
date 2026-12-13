/**
 * OpenAI wire 向けの 1 回だけ再送ガード。
 *
 * 事前書き換えとエラー駆動の修復を 1 つのラッパに統合し、
 * 「実際に送るボディ」をこの 1 か所で決める。モデル名の判定が新しいモデルに
 * 追随できず古いパラメータ名を送った場合でも、パラメータ名違いの 400/422 を
 * 黙って 1 回だけ修復する。修復できない場合は素のエラーを返す。
 *
 * 対象は OpenAI wire の 3 プロバイダ（openai / openai-compatible /
 * azure-foundry）のみ。google / anthropic / bedrock / vertex には付けない。
 */

type FetchFn = typeof fetch;

export interface OpenAIWireGuardOptions {
  /** compat が max_completion_tokens を要求している場合、初回からキーを書き換える */
  rewriteMaxCompletionTokens?: boolean;
  /** 元の fetch（未指定なら呼び出し時に globalThis.fetch を解決） */
  baseFetch?: FetchFn;
}

const RETRYABLE_STATUSES = new Set([400, 422]);
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const REQUEST_HEADERS_TO_DROP = [
  "content-length",
  "content-encoding",
  "content-md5",
  "digest",
];
const RESPONSE_HEADERS_TO_DROP = ["content-length", "content-encoding"];

const NEGATIVE_PATTERN =
  /(?:not\s+supported|unsupported|does\s+not\s+support|unknown|invalid|extra\s+fields|not\s+permitted)/gi;
const REJECTED_KEYS = ["max_tokens", "max_completion_tokens", "temperature"] as const;
type RejectedKey = (typeof REJECTED_KEYS)[number];
const KEY_PROXIMITY = 32;
const DISTANCE_TIE_EPSILON = 1;

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method !== undefined) return init.method.toUpperCase();
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.method.toUpperCase();
  }
  return "GET";
}

interface AcquiredRequest {
  url: RequestInfo | URL;
  init: RequestInit;
  body: string;
}

/** 送るボディを 1 か所で確定する。読めない形なら null（書き換え不能）。 */
async function acquireBody(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<AcquiredRequest | null> {
  if (typeof init?.body === "string") {
    return { url: input, init, body: init.body };
  }
  if (typeof Request !== "undefined" && input instanceof Request && init?.body == null) {
    const body = await input.clone().text();
    return {
      url: input.url,
      init: {
        ...init,
        method: init?.method ?? input.method,
        headers: init?.headers ?? input.headers,
        body,
      },
      body,
    };
  }
  return null;
}

function shouldReadErrorBody(response: Response): boolean {
  const contentType = response.headers.get("content-type") ?? "";
  if (!/json/i.test(contentType)) return false;
  const rawLength = response.headers.get("content-length");
  if (rawLength === null) return true;
  const length = Number(rawLength);
  return Number.isFinite(length) && length <= MAX_ERROR_BODY_BYTES;
}

function stripHeaders(headers: HeadersInit | undefined, names: string[]): Headers {
  const result = new Headers(headers);
  for (const name of names) result.delete(name);
  return result;
}

/** 読んだ本文からレスポンスを組み立て直す。 */
function rebuildResponse(response: Response, text: string): Response {
  const headers = stripHeaders(response.headers, RESPONSE_HEADERS_TO_DROP);
  // new Response() では元の url / type は復元できない（url="" / type="default" になる）。
  return new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** 否定語の近傍にあるキーを距離つきで集め、両 max キーが競合したら近い方だけ残す。 */
function detectRejectedKeys(text: string): Set<RejectedKey> {
  const lower = text.toLowerCase();
  const distances = new Map<RejectedKey, number>();
  for (const negative of lower.matchAll(NEGATIVE_PATTERN)) {
    const negativeIndex = negative.index ?? 0;
    for (const key of REJECTED_KEYS) {
      const pattern = new RegExp(`\\b${key}\\b`, "g");
      for (const found of lower.matchAll(pattern)) {
        const distance = Math.abs((found.index ?? 0) - negativeIndex);
        if (distance <= KEY_PROXIMITY) {
          const current = distances.get(key);
          if (current === undefined || distance < current) {
            distances.set(key, distance);
          }
        }
      }
    }
  }

  const maxTokensDistance = distances.get("max_tokens");
  const maxCompletionDistance = distances.get("max_completion_tokens");
  if (maxTokensDistance !== undefined && maxCompletionDistance !== undefined) {
    if (Math.abs(maxTokensDistance - maxCompletionDistance) <= DISTANCE_TIE_EPSILON) {
      distances.delete("max_tokens");
      distances.delete("max_completion_tokens");
    } else if (maxTokensDistance < maxCompletionDistance) {
      distances.delete("max_completion_tokens");
    } else {
      distances.delete("max_tokens");
    }
  }

  return new Set(distances.keys());
}

interface RewriteMode {
  toMaxCompletionTokens?: boolean;
  toMaxTokens?: boolean;
  dropTemperature?: boolean;
}

/** JSON 文字列のリクエストボディを書き換える。変更が無い/壊れた JSON なら null。 */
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
  if (mode.toMaxCompletionTokens && hasOwn(body, "max_tokens")) {
    const value = body.max_tokens;
    delete body.max_tokens;
    if (!hasOwn(body, "max_completion_tokens")) body.max_completion_tokens = value;
    changed = true;
  }
  if (mode.toMaxTokens && hasOwn(body, "max_completion_tokens")) {
    const value = body.max_completion_tokens;
    delete body.max_completion_tokens;
    if (!hasOwn(body, "max_tokens")) body.max_tokens = value;
    changed = true;
  }
  if (mode.dropTemperature && hasOwn(body, "temperature")) {
    delete body.temperature;
    changed = true;
  }
  return changed ? JSON.stringify(body) : null;
}

export function createOpenAIWireGuardFetch(options: OpenAIWireGuardOptions = {}): FetchFn {
  const { rewriteMaxCompletionTokens = false, baseFetch } = options;
  return async (input, init) => {
    const base = baseFetch ?? globalThis.fetch;
    if (requestMethod(input, init) !== "POST") return base(input, init);

    const acquired = await acquireBody(input, init);
    // ストリーム等、ボディを読めない場合は書き換えられないので 1 回だけ送る。
    if (acquired === null) return base(input, init);

    let { url, init: sendingInit, body: sentBody } = acquired;

    if (rewriteMaxCompletionTokens) {
      const rewritten = rewriteBody(sentBody, { toMaxCompletionTokens: true });
      if (rewritten !== null && rewritten !== sentBody) {
        sentBody = rewritten;
        sendingInit = {
          ...sendingInit,
          body: rewritten,
          headers: stripHeaders(sendingInit.headers, REQUEST_HEADERS_TO_DROP),
        };
      }
    }

    const response = await base(url, sendingInit);
    // 200（JSON / SSE）は本文を消費せず同じ Response を返す。
    if (!RETRYABLE_STATUSES.has(response.status)) return response;
    // JSON 系かつ 64KB 以下だけ読む。非 JSON / 巨大な本文は読まずに素通し。
    if (!shouldReadErrorBody(response)) return response;

    const text = await response.text();
    const rejected = detectRejectedKeys(text);
    if (rejected.size === 0) return rebuildResponse(response, text);

    const rewritten = rewriteBody(sentBody, {
      toMaxCompletionTokens: rejected.has("max_tokens"),
      toMaxTokens: rejected.has("max_completion_tokens"),
      dropTemperature: rejected.has("temperature"),
    });
    // 書き換え後のボディが実際に送ったものと同じなら、無意味な重複 POST はしない。
    if (rewritten === null || rewritten === sentBody) return rebuildResponse(response, text);

    // 再送は最大 1 回（結果が 400 でも 3 回目には行かない）。
    // Request をそのまま再送せず URL + init に正規化する。
    return base(url, {
      ...sendingInit,
      body: rewritten,
      headers: stripHeaders(sendingInit.headers, REQUEST_HEADERS_TO_DROP),
    });
  };
}
