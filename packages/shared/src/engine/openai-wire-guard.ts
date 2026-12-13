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
  /** 再送が成功（ステータス < 400）したときだけ呼ばれる（ログは出さない） */
  onRepair?: (info: { keys: string[]; status: number }) => void;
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
  /(?:not\s+supported|unsupported|does\s+not\s+support|unrecognized\s+(?:request\s+)?(?:parameter|argument|field)|unknown\s+(?:parameter|field|argument)|extra\s+(?:fields|inputs)\s+(?:are\s+)?not\s+permitted|not\s+permitted)/gi;
const VALUE_ERROR_PATTERN =
  /below\s+minimum|above\s+maximum|expected\s+a\s+value|out\s+of\s+range|must\s+be|too\s+(?:large|small)|integer|decimal|minimum|maximum|supported\s+values\s+are|invalid\s+value\s+for|should\s+be|less\s+than\s+or\s+equal/i;
const VALUE_ERROR_GLOBAL_PATTERN = new RegExp(VALUE_ERROR_PATTERN.source, "gi");
const REJECTED_KEYS = ["max_tokens", "max_completion_tokens", "temperature"] as const;
type RejectedKey = (typeof REJECTED_KEYS)[number];
const KEY_PATTERNS = REJECTED_KEYS.map((key) => ({
  key,
  pattern: new RegExp(`\\b${key}\\b`, "g"),
}));
const KEY_PROXIMITY = 32;
const DISTANCE_TIE_EPSILON = 1;
const STRUCTURED_ERROR_CODES = new Set([
  "unsupported_parameter",
  "unsupported_value",
  "unknown_parameter",
  "invalid_request_error",
]);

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

function requestSignal(input: RequestInfo | URL, init?: RequestInit): AbortSignal | undefined {
  if (init?.signal != null) return init.signal;
  if (typeof Request !== "undefined" && input instanceof Request) return input.signal;
  return undefined;
}

function isRejectedKey(value: unknown): value is RejectedKey {
  return typeof value === "string" && (REJECTED_KEYS as readonly string[]).includes(value);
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
        signal: requestSignal(input, init),
        body,
      },
      body,
    };
  }
  return null;
}

/** JSON 系かつ 64KB 以下のエラー本文だけ読む。読まない場合は null。 */
async function readErrorBody(response: Response): Promise<string | null> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!/json/i.test(contentType)) return null;

  if (response.headers.has("content-encoding")) return null;

  const rawLength = response.headers.get("content-length");
  if (rawLength !== null) {
    const length = Number(rawLength);
    if (!Number.isFinite(length) || length > MAX_ERROR_BODY_BYTES) return null;
  }

  const reader = response.clone().body?.getReader();
  if (reader === undefined) return await response.text();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_ERROR_BODY_BYTES) {
        void reader.cancel();
        return null;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return await response.text();
}

function stripHeaders(headers: HeadersInit | undefined, names: string[]): Headers | undefined {
  if (headers === undefined) return undefined;
  const result = new Headers(headers);
  for (const name of names) result.delete(name);
  return result;
}

/** 読んだ本文からレスポンスを組み立て直す。 */
function rebuildResponse(response: Response, text: string): Response {
  const headers = stripHeaders(response.headers, RESPONSE_HEADERS_TO_DROP);
  const rebuilt = new Response(text, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
  Object.defineProperty(rebuilt, "url", { value: response.url });
  Object.defineProperty(rebuilt, "redirected", { value: response.redirected });
  return rebuilt;
}

function valueErrorIndexes(lower: string): number[] {
  return [...lower.matchAll(VALUE_ERROR_GLOBAL_PATTERN)].map((match) => match.index ?? 0);
}

function hasValueError(text: string): boolean {
  return VALUE_ERROR_PATTERN.test(text);
}

/** 両 max キーが競合したら近い方だけ残す（同距離なら曖昧なので両方捨てる）。 */
function resolveMaxKeyConflict(distances: Map<RejectedKey, number>): Set<RejectedKey> {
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

/** 否定語の近傍にあるキーを距離つきで集める（値エラーの方が近ければ非対応扱いにしない）。 */
function detectProximityKeys(text: string): Set<RejectedKey> {
  const lower = text.toLowerCase();
  const valueErrors = valueErrorIndexes(lower);
  const negatives = [...lower.matchAll(NEGATIVE_PATTERN)].map((match) => {
    const start = match.index ?? 0;
    return { start, end: start + match[0].length };
  });
  const distances = new Map<RejectedKey, number>();
  for (const { key, pattern } of KEY_PATTERNS) {
    for (const found of lower.matchAll(pattern)) {
      const keyIndex = found.index ?? 0;
      let distance = Number.POSITIVE_INFINITY;
      let conflictDistance = Number.POSITIVE_INFINITY;
      for (const negative of negatives) {
        distance = Math.min(
          distance,
          Math.abs(keyIndex - negative.start),
          Math.abs(keyIndex - negative.end),
        );
        conflictDistance = Math.min(conflictDistance, Math.abs(keyIndex - negative.start));
      }
      if (distance > KEY_PROXIMITY) continue;
      const valueDistance = valueErrors.reduce(
        (min, index) => Math.min(min, Math.abs(index - keyIndex)),
        Number.POSITIVE_INFINITY,
      );
      if (valueDistance <= distance) continue;
      const current = distances.get(key);
      if (current === undefined || conflictDistance < current) {
        distances.set(key, conflictDistance);
      }
    }
  }
  return resolveMaxKeyConflict(distances);
}

interface StructuredDetection {
  rejected: Set<RejectedKey>;
  sawValueError: boolean;
}

/** JSON を parse できたら距離判定より先に構造化シグナルを見る。 */
function detectStructuredKeys(text: string, parsed: unknown): StructuredDetection {
  const rejected = new Set<RejectedKey>();
  const sawValueError = hasValueError(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { rejected, sawValueError };
  }
  const root = parsed as Record<string, unknown>;

  const error = root.error;
  if (error !== null && typeof error === "object" && !Array.isArray(error)) {
    const structured = error as Record<string, unknown>;
    if (
      isRejectedKey(structured.param) &&
      typeof structured.code === "string" &&
      STRUCTURED_ERROR_CODES.has(structured.code) &&
      !(structured.code === "invalid_request_error" && sawValueError)
    ) {
      rejected.add(structured.param);
    }
  }

  const detail = root.detail;
  if (Array.isArray(detail)) {
    for (const entry of detail) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
      const item = entry as Record<string, unknown>;
      const loc = item.loc;
      if (!Array.isArray(loc) || loc.length === 0) continue;
      const key = loc[loc.length - 1];
      if (!isRejectedKey(key)) continue;
      if (item.type === "extra_forbidden") rejected.add(key);
      if (
        typeof item.msg === "string" &&
        item.msg.toLowerCase() === "extra inputs are not permitted"
      ) {
        rejected.add(key);
      }
    }
  }

  if (rejected.has("max_tokens") && rejected.has("max_completion_tokens")) {
    rejected.delete("max_tokens");
    rejected.delete("max_completion_tokens");
  }
  return { rejected, sawValueError };
}

function detectRejectedKeys(text: string, parsed: unknown): Set<RejectedKey> {
  const structured = detectStructuredKeys(text, parsed);
  if (structured.rejected.size > 0) return structured.rejected;
  if (structured.sawValueError) return new Set();
  return detectProximityKeys(text);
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
  const { rewriteMaxCompletionTokens = false, baseFetch, onRepair } = options;
  return async (input, init) => {
    const base = baseFetch ?? globalThis.fetch;
    if (requestMethod(input, init) !== "POST") return base(input, init);

    let acquired: AcquiredRequest | null;
    try {
      acquired = await acquireBody(input, init);
    } catch {
      return base(input, init);
    }
    // ストリーム等、ボディを読めない場合は書き換えられないので 1 回だけ送る。
    if (acquired === null) return base(input, init);

    const { url } = acquired;
    let { init: sendingInit, body: sentBody } = acquired;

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
    const text = await readErrorBody(response);
    if (text === null) return response;

    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      parsed = undefined;
    }

    const rejected = detectRejectedKeys(text, parsed);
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
    const retried = await base(url, {
      ...sendingInit,
      body: rewritten,
      headers: stripHeaders(sendingInit.headers, REQUEST_HEADERS_TO_DROP),
      signal: requestSignal(input, init),
    });
    // 再送が失敗しても 1 回目の真因を消さない（1 回目本文は保持済み）。
    if (retried.status >= 400) {
      void retried.body?.cancel().catch(() => undefined);
      return rebuildResponse(response, text);
    }
    onRepair?.({ keys: [...rejected], status: response.status });
    return retried;
  };
}
