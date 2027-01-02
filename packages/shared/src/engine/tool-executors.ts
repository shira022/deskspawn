/**
 * @deskspawn/browser-engine — Tool executors (browser-compatible)
 *
 * Implements the actual execution of AI agent tools using browser APIs:
 * - File read/write via OPFS/IndexedDB (storage-opfs)
 * - Screenshot via html2canvas (future)
 * - Checkpoints via IndexedDB snapshots
 */

import {
  readAppFile,
  writeAppFile,
  deleteAppFile,
  listAppFiles,
} from "../lib/storage-opfs";
import { saveChatHistory as saveChatToStorage } from "../lib/storage";
import type { Artifact, FileAction, DiffAction, TemplateAction } from "@deskspawn/ai-core";
import { isDesktopEnv } from "../lib/platform";
import { ensurePreviewPane, getRightPane } from "../lib/preview/pane";
import type { CheckpointRestoreResponse } from "../lib/db-safety";
import type { FlowAssertion, FlowStep, FlowTestInput } from "./tools";
import {
  FLOW_IFRAME_UNAVAILABLE_NOTE,
  runFlowTestViaPostMessage,
  type FlowAssertionResult,
  type FlowTestResult,
} from "./flow-harness";

// Preserves the pre-ADR-027 export surface for downstream consumers.
export type { FlowAssertionResult, FlowTestResult } from "./flow-harness";

// ── App ID management ──────────────────────────────────────────────────────

let _currentAppId = "";

export function setAppId(appId: string) {
  _currentAppId = appId;
}

export function getAppId(): string {
  return _currentAppId;
}

// ── File Operations ────────────────────────────────────────────────────────────

/**
 * アプリ内のファイルを読み込む。
 * @/ エイリアスを ./src/ に変換して解決する。
 */
export async function readFile(relativePath: string): Promise<string> {
  const pid = getAppId();
  if (!pid) throw new Error("No app selected. Create or switch to an app first.");

  // @/ エイリアスを実際のパスに変換
  const resolvedPath = relativePath.replace(/^@\//, "src/");
  const content = await readAppFile(pid, resolvedPath);
  if (content === null) {
    throw new Error(`File not found: ${relativePath}`);
  }
  return content;
}

/**
 * アプリ内の全ファイルを一覧表示する。
 */
export async function listFiles(): Promise<Array<{ path: string; size: number; lastModified: string; isDirectory: boolean }>> {
  const pid = getAppId();
  if (!pid) return [];
  return listAppFiles(pid);
}

// ── Apply Artifact ─────────────────────────────────────────────────────────────

export interface ApplyResult {
  success: boolean;
  filesChanged: string[];
  errors?: string[];
}

// ── M4: AI生成コードの危険パターン検証 ─────────────────────────────────────────
// Rust 側（engine/security.rs の FORBIDDEN_TS_PATTERNS）と同期させること。
// fetch / require / process.env 等の正当な API 呼び出しは許可（生成アプリで一般的）。
const FORBIDDEN_TS_PATTERNS: Array<{ pattern: string; hint: string }> = [
  { pattern: "eval(", hint: "avoid dynamic evaluation; call the target function directly instead" },
  { pattern: "new Function(", hint: "avoid dynamic evaluation; define a normal function instead" },
  { pattern: "document.write(", hint: "render content via React instead of document.write()" },
  { pattern: ".innerHTML", hint: "use textContent or JSX children instead of .innerHTML" },
  { pattern: "child_process", hint: "generated apps cannot spawn processes; use browser APIs instead" },
  { pattern: "exec(", hint: "generated apps cannot spawn processes; use browser APIs instead" },
  { pattern: "execSync(", hint: "generated apps cannot spawn processes; use browser APIs instead" },
  { pattern: "spawn(", hint: "generated apps cannot spawn processes; use browser APIs instead" },
  { pattern: "spawnSync(", hint: "generated apps cannot spawn processes; use browser APIs instead" },
];

function isTsSourceFile(path: string): boolean {
  return /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(path);
}

/** 危険パターンを含む TS/JS コードを拒否する（違反時は throw）。 */
function checkTsSecurity(path: string, content: string): void {
  if (!isTsSourceFile(path)) return;
  const violations = FORBIDDEN_TS_PATTERNS.filter(({ pattern }) => content.includes(pattern));
  if (violations.length > 0) {
    const details = violations.map(({ pattern, hint }) => `${pattern} (${hint})`).join("; ");
    throw new Error(`Security check failed for ${path}: ${details}`);
  }
}

/**
 * AIからのアーティファクト（コード変更）を適用する。
 * ファイル作成/編集、CRUDテンプレート生成に対応。
 */
export async function applyArtifact(artifact: Artifact): Promise<ApplyResult> {
  const pid = getAppId();
  if (!pid) {
    return { success: false, filesChanged: [], errors: ["No app selected."] };
  }

  const result: ApplyResult = {
    success: true,
    filesChanged: [],
    errors: [],
  };

  if (!artifact.actions || artifact.actions.length === 0) {
    return { success: false, filesChanged: [], errors: ["Missing actions array"] };
  }

  for (const action of artifact.actions) {
    try {
      if (action.type === "file" && action.mode === "file") {
        await executeFileAction(pid, action, result);
      } else if (action.type === "file" && action.mode === "diff") {
        await executeDiffAction(pid, action, result);
      } else if (action.type === "template") {
        await executeTemplateAction(pid, action, result);
      }
    } catch (e: any) {
      result.errors!.push(`${action.type}: ${e.message || e}`);
      result.success = false;
    }
  }

  return result;
}

/**
 * ファイル作成/上書きアクションを実行する。
 */
async function executeFileAction(pid: string, action: FileAction, result: ApplyResult): Promise<void> {
  const resolvedPath = action.filePath.replace(/^@\//, "src/");
  // M4: AI生成コードの危険パターン検証（デスクトップは Rust 側でも検証される）
  checkTsSecurity(resolvedPath, action.content);
  await writeAppFile(pid, resolvedPath, action.content);
  result.filesChanged.push(action.filePath);
}

/**
 * 差分適用（search/replace）アクションを実行する。
 */
async function executeDiffAction(pid: string, action: DiffAction, result: ApplyResult): Promise<void> {
  const resolvedPath = action.filePath.replace(/^@\//, "src/");
  const existing = await readAppFile(pid, resolvedPath);
  if (existing === null) {
    throw new Error(`File not found for diff: ${action.filePath}`);
  }

  if (!existing.includes(action.search)) {
    throw new Error(
      `Search string not found in '${action.filePath}'. The content may have already been modified.`,
    );
  }

  const count = existing.split(action.search).length - 1;
  if (count > 1) {
    console.warn(`[diff] Search string appears ${count} times in '${action.filePath}'. Using first occurrence.`);
  }

  const newContent = existing.replace(action.search, action.replace);
  // M4: 検証（search/replace 後の内容を検査）
  checkTsSecurity(resolvedPath, newContent);
  await writeAppFile(pid, resolvedPath, newContent);
  result.filesChanged.push(action.filePath);
}

/**
 * AI 制御の識別子（テーブル名・列名）を TypeScript 識別子として安全な形に
 * サニタイズする（監査 High-3 2026-08-28）。
 *
 * - [^A-Za-z0-9_] を全て除去（引用符・セミコロン・バッククォート等の
 *   コード注入に使える文字を確実に排除する）
 * - 先頭が数字なら '_' を前置（数値リテラル化を防止）
 * - 空になった場合は 'item' を返す（空識別子でコードを壊さない）
 */
export function sanitizeIdentifier(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_]/g, "");
  if (!cleaned) return "item";
  return /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
}

export const DESKTOP_CRUD_TEMPLATE_ERROR =
  'The "crud" template is web-only and is not available in desktop apps: the desktop template does not ship src/lib/storage.ts, so generated getStorage() hooks would have broken imports. For desktop apps, model each entity as a real SQLite table with append-only migrations in src/lib/db.ts and expose one REST resource per entity under /api/<plural> in src/server.ts (ADR-025). Write that code with mode="file" actions instead of a template action.';

/**
 * CRUDテンプレートアクションを実行する。
 * IndexedDBストレージアダプター用のTypeScriptフックを生成する。
 *
 * High-3（監査 2026-08-28）: tableName / 列名は AI 制御の入力であり、
 * コード補間前に必ず sanitizeIdentifier を通す（引用符突破による
 * コード注入を防止）。生成後は checkTsSecurity で危険パターンを再検証する。
 */
async function executeTemplateAction(pid: string, action: TemplateAction, result: ApplyResult): Promise<void> {
  if (isDesktopEnv()) {
    throw new Error(DESKTOP_CRUD_TEMPLATE_ERROR);
  }

  const { tableName, columns: rawColumns } = action;
  const AUTO_COLUMNS = ["created_at", "updated_at"];
  // 補間前に必ずサニタイズ。列名はスネークケース化 → ID 化の順で正規化する
  // （"createdAt" は AUTO_COLUMNS の "created_at" として検出できる）。
  const snakeName = toSnakeCase(tableName);
  const pascalName = toPascalCase(snakeName);
  const columns = rawColumns
    .map((c) => ({ ...c, name: toSnakeCase(c.name) }))
    .filter((c) => !AUTO_COLUMNS.includes(c.name));

  const idTsType = "string"; // IndexedDBはstring IDを推奨

  const tsColumns = columns.filter((c) => c.name !== "id");
  const tsFields = tsColumns.map((c) => `  ${c.name}: ${sqlToTsType(c.sqlType, c.nullable)};`).join("\n");
  const collectionName = snakeName;

  const tsHooks = `// @deskspawn:generated table=${snakeName}
// Auto-generated React hooks for ${pascalName}
// Uses the storage adapter (@/lib/storage).

import { getStorage } from "../lib/storage";

export interface ${pascalName} {
  id: ${idTsType};
${tsFields}
  created_at: string;
  updated_at: string | null;
}

const COLLECTION = "${collectionName}";

export async function get${pascalName}s(): Promise<${pascalName}[]> {
  return getStorage().getAll<${pascalName}>(COLLECTION);
}

export async function get${pascalName}ById(id: ${idTsType}): Promise<${pascalName} | null> {
  return getStorage().getById<${pascalName}>(COLLECTION, String(id));
}

export async function create${pascalName}(data: Omit<${pascalName}, "id" | "created_at" | "updated_at">): Promise<${pascalName}> {
  return getStorage().create<${pascalName}>(COLLECTION, data);
}

export async function update${pascalName}(id: ${idTsType}, data: Partial<Omit<${pascalName}, "id">>): Promise<${pascalName}> {
  return getStorage().update<${pascalName}>(COLLECTION, String(id), data);
}

export async function delete${pascalName}(id: ${idTsType}): Promise<void> {
  return getStorage().remove(COLLECTION, String(id));
}
// @deskspawn:end
`;

  const hooksPath = `src/hooks/use${pascalName}.ts`;
  // High-3: サニタイズ後も、万一の危険パターン混入を検知するため再検証する
  // （checkTsSecurity は .ts ファイルに対して FORBIDDEN_TS_PATTERNS を検査）。
  checkTsSecurity(hooksPath, tsHooks);
  await writeAppFile(pid, hooksPath, tsHooks);
  result.filesChanged.push(hooksPath);
}

// ── Error Checking ─────────────────────────────────────────────────────────────

export interface ErrorEntry {
  type: "typescript" | "syntax" | "missing-package" | "vite";
  message: string;
  filePath?: string;
  line?: number;
  column?: number;
}

/**
 * アプリのエラーをチェックする。
 * WebContainer 内で tsc --noEmit を実行し、型エラーを収集する。
 *
 * WebContainer が起動していない場合や tsc が利用できない場合は
 * 空配列を返す（プレビューが Vite 画面上にエラーを表示する）。
 */
export async function getErrors(): Promise<ErrorEntry[]> {
  const pid = getAppId();
  if (!pid) return [];

  try {
    const { previewManager } = await import("../lib/preview");

    // WebContainer が未起動なら起動を待つ（最大約60秒）
    // AI が verifier フェーズで get_errors を呼んだときに、まだコンテナが
    // 準備できていないと空配列が返り、エラーがないと誤認識されるのを防ぐ。
    if (!previewManager.isBooted) {
      try {
        await previewManager.boot(pid);
      } catch (e: any) {
        console.warn("[getErrors] WebContainer boot failed:", e?.message || e);
        return [{
          type: "syntax" as const,
          message: `⚠️ WebContainer failed to boot: ${e?.message || e}. Type checking is unavailable.`,
          filePath: "",
        }];
      }
    }

    // 【重要】tsc 実行前に OPFS の最新ファイルをコンテナに同期する
    // AI が apply_artifact で書き込んだ最新コードで型チェックを行うため。
    // package.json が変更されている場合は npm install + dev server 再起動まで行う。
    await previewManager.syncForErrors(pid);

    // 【重要】checkApp() は以下のチェックを実行する:
    //   - tsc --noEmit（TypeScript 型チェック）
    //   - 不足パッケージ検出（import されているが package.json にないパッケージ）
    //   - Vite dev server エラー検出（CSS パース、プラグイン、モジュール解決失敗など）
    const errors = await previewManager.checkApp(pid);
    if (errors.length > 0) {
      const byType = errors.reduce((acc, e) => { acc[e.type] = (acc[e.type] || 0) + 1; return acc; }, {} as Record<string, number>);
      console.log(`[getErrors] Found ${errors.length} error(s):`, JSON.stringify(byType));
    } else {
      console.log(`[getErrors] No errors found`);
    }
    return errors;
  } catch (e: any) {
    console.warn("[getErrors] Error checking failed:", e?.message || e);
    return [];
  }
}

// ── Checkpoint System ──────────────────────────────────────────────────────────

interface CheckpointData {
  id: string;
  appId: string;
  createdAt: string;
  files: Record<string, string>;
}

const CHECKPOINTS_KEY = "deskspawn_checkpoints";

/**
 * チェックポイント API 呼び出し（デスクトップ: sidecar 実ファイル保存）。
 * Web では使用しない。
 */
async function checkpointApi<T>(path: string, init?: RequestInit): Promise<T> {
  const { sidecarFetch } = await import("../lib/sidecar");
  const res = await sidecarFetch(path, init);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Checkpoint API ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}

/**
 * プレビュー（vite dev server）を停止する（デスクトップのみ・全停止）。
 * アプリ削除前に呼ぶ: プレビューがアプリのディレクトリをロックし、Windows の
 * remove_dir_all が失敗するため（実績 2026-08-15・E2E で検出）。
 */
export async function stopAppPreviews(): Promise<void> {
  if (!isDesktopEnv()) return;
  await checkpointApi<{ stopped: boolean }>("/api/preview/stop", { method: "POST" });
}

/**
 * チェックポイントをメモリに作成する。
 * デスクトップ: sidecar が実ファイル（<app>/.deskspawn/checkpoints/<id>/）に保存。
 * Web: ファイル一覧のスナップショットを IndexedDB に保存。
 */
export async function createCheckpoint(appId: string, checkpointId?: string): Promise<string> {
  const pid = appId || getAppId();
  if (!pid) throw new Error("No app selected.");

  if (isDesktopEnv()) {
    const data = await checkpointApi<{ id: string }>("/api/checkpoints", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: pid, checkpointId }),
    });
    return data.id;
  }

  const id = checkpointId || crypto.randomUUID();
  const files = await listAppFiles(pid);

  // ソースファイルのみをチェックポイントに保存
  const snapshot: Record<string, string> = {};
  for (const file of files) {
    if (file.isDirectory) continue;
    const content = await readAppFile(pid, file.path);
    if (content !== null) {
      snapshot[file.path] = content;
    }
  }

  // IndexedDBに保存
  const { getSetting, setSetting } = await import("../lib/storage");
  const existing = (await getSetting<Record<string, CheckpointData>>(CHECKPOINTS_KEY)) || {};
  existing[id] = { id, appId: pid, createdAt: new Date().toISOString(), files: snapshot };
  await setSetting(CHECKPOINTS_KEY, existing);

  return id;
}

/**
 * チェックポイントから復元する。
 *
 * デスクトップ版の「全削除 → 復元」戦略を踏襲し、復元前にチェックポイント
 * スナップショットに含まれないファイルを削除する（orphaned files 対策）。
 */
export async function restoreCheckpoint(
  appId: string,
  checkpointId: string,
): Promise<CheckpointRestoreResponse | undefined> {
  const pid = appId || getAppId();
  if (!pid) throw new Error("No app selected.");

  if (isDesktopEnv()) {
    return checkpointApi<CheckpointRestoreResponse>("/api/checkpoints/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: pid, checkpointId }),
    });
  }

  const { getSetting } = await import("../lib/storage");
  const checkpoints = (await getSetting<Record<string, CheckpointData>>(CHECKPOINTS_KEY)) || {};
  const cp = checkpoints[checkpointId] as CheckpointData | undefined;
  if (!cp) throw new Error(`Checkpoint not found: ${checkpointId}`);

  // ── Orphaned files cleanup ──
  // Delete any current app files that aren't in the checkpoint snapshot.
  // This mirrors the desktop version's clearAppFilesSync() behavior.
  const currentFiles = await listAppFiles(pid);
  const snapshotPaths = new Set(Object.keys(cp.files));
  for (const file of currentFiles) {
    if (!file.isDirectory && !snapshotPaths.has(file.path)) {
      try {
        await deleteAppFile(pid, file.path);
      } catch (e) {
        console.warn(`[checkpoint] Failed to clean up orphaned file: ${file.path}`, e);
      }
    }
  }

  // ── Restore files from checkpoint ──
  for (const [filePath, content] of Object.entries(cp.files)) {
    await writeAppFile(pid, filePath, content);
  }
  return undefined;
}

export async function applyCheckpointDataRestore(
  appId: string,
  checkpointId: string,
): Promise<CheckpointRestoreResponse> {
  if (!isDesktopEnv()) {
    throw new Error("Not available on web");
  }
  return checkpointApi<CheckpointRestoreResponse>("/api/checkpoints/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, checkpointId, restoreDb: true, restoreCode: false }),
  });
}

/**
 * チェックポイント一覧を取得する（アプリスコープ）。
 */
export async function listCheckpoints(appId: string): Promise<Array<{ id: string; createdAt: Date }>> {
  if (isDesktopEnv()) {
    const data = await checkpointApi<{
      checkpoints: Array<{ id: string; createdAt: string }>;
    }>(`/api/checkpoints?appId=${encodeURIComponent(appId)}`);
    return data.checkpoints
      .map((cp) => ({ id: cp.id, createdAt: new Date(cp.createdAt) }))
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
  const { getSetting } = await import("../lib/storage");
  const checkpoints = (await getSetting<Record<string, CheckpointData>>(CHECKPOINTS_KEY)) || {};
  return Object.values(checkpoints)
    .filter((cp): cp is CheckpointData => cp.appId === appId)
    .map((cp) => ({ id: cp.id, createdAt: new Date(cp.createdAt) }))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * 指定したチェックポイントより後のものを削除する（アプリスコープ）。
 */
export async function deleteCheckpointsAfter(appId: string, keepCheckpointId: string): Promise<void> {
  if (isDesktopEnv()) {
    await checkpointApi("/api/checkpoints/delete-after", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId, keepId: keepCheckpointId }),
    });
    return;
  }
  const { getSetting, setSetting } = await import("../lib/storage");
  const checkpoints = (await getSetting<Record<string, CheckpointData>>(CHECKPOINTS_KEY)) || {};
  const all = Object.entries(checkpoints)
    .filter(([, cp]) => cp.appId === appId)
    .sort(([, a], [, b]) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const keepIdx = all.findIndex(([id]) => id === keepCheckpointId);
  if (keepIdx === -1) return;

  const toDelete = all.slice(0, keepIdx);
  for (const [id] of toDelete) {
    delete checkpoints[id];
  }
  await setSetting(CHECKPOINTS_KEY, checkpoints);
}

/**
 * 指定したアプリの全チェックポイントを削除する（アプリ削除時に呼ぶ）。
 */
export async function deleteAppCheckpoints(appId: string): Promise<void> {
  if (isDesktopEnv()) {
    await checkpointApi(`/api/checkpoints?appId=${encodeURIComponent(appId)}`, {
      method: "DELETE",
    });
    return;
  }
  const { getSetting, setSetting } = await import("../lib/storage");
  const checkpoints = (await getSetting<Record<string, CheckpointData>>(CHECKPOINTS_KEY)) || {};
  let changed = false;
  for (const [id, cp] of Object.entries(checkpoints)) {
    if (cp.appId === appId) {
      delete checkpoints[id];
      changed = true;
    }
  }
  if (changed) {
    await setSetting(CHECKPOINTS_KEY, checkpoints);
  }
}

// ── Screenshot ─────────────────────────────────────────────────────────────────

/**
 * iframe 内で検出された問題の構造化データ。
 */
export interface DetectedIssue {
  /** 問題の種類 */
  type: "console-error" | "console-warn" | "dom-error-element" | "vite-error-overlay" | "error-text" | "missing-ui";
  /** 問題の説明 */
  message: string;
  /** 関連するソース（ファイル名やDOMセレクタ） */
  source?: string;
  /** 重大度 */
  severity: "error" | "warning" | "info";
}

export interface ScreenshotResult {
  success: boolean;
  dataUrl?: string;
  error?: string;
  /** メタデータ: DOM要素の要約 */
  elements?: Array<{ tag: string; text?: string; visible: boolean }>;
  /** コンソールエラー（iframeから取得） */
  consoleErrors?: string[];
  /** 構造化された検出済み問題（consoleエラー、DOMエラー表示など） */
  detectedIssues?: DetectedIssue[];
}

interface ScreenshotOptions {
  width?: number;
  height?: number;
  /** 前回のスクリーンショットとピクセル差分を取る */
  compareWithPrevious?: boolean;
  /**
   * iframe の load イベント後にさらに待つ時間（ミリ秒）。
   * アプリ（React/Vite）がレンダリングを完了するのを待つための猶予。
   * デフォルト: 2000ms
   */
  waitAfterLoad?: number;
  /**
   * 撮影前に #root が描画されるのを待つポーリングの上限（ミリ秒）。
   * デフォルト: 15000ms（テストで短縮するために指定可能）
   */
  renderTimeoutMs?: number;
  /** #root 描画待ちのポーリング間隔（ミリ秒）。デフォルト: 500ms */
  renderPollIntervalMs?: number;
  /**
   * How long to wait for #preview-iframe to mount after switching to the
   * preview pane (milliseconds). Default: 3000ms
   */
  iframeWaitMs?: number;
  /**
   * クロスオリジンで `contentDocument` に触れられない場合に追加で待つ固定時間
   * （ミリ秒）。デフォルト: 5000ms（テストで短縮するために指定可能）
   */
  renderFallbackWaitMs?: number;
}

/** 撮影前の描画待ち: #root に子要素が現れるまでポーリングする上限（ミリ秒） */
const RENDER_POLL_TIMEOUT_MS = 15_000;
/** 描画待ちポーリングの間隔（ミリ秒） */
const RENDER_POLL_INTERVAL_MS = 500;
/**
 * クロスオリジンで #root を直接確認できない場合に追加で待つ固定時間（ミリ秒）。
 * 実機（Tauri シェル → localhost プレビュー）では contentDocument が取れないため、
 * 「即 return して待たない」のではなく、この時間だけ段階的に待ってから撮影する。
 */
const RENDER_CROSS_ORIGIN_FALLBACK_MS = 5_000;
/** iframe 強制リロード後の load イベント待ちの安全タイムアウト（ミリ秒） */
const RELOAD_LOAD_TIMEOUT_MS = 10_000;

let _previousScreenshot: ImageData | null = null;

/**
 * ブラウザのCSSパーサーを使ってoklch値をrgbaに解決する。
 * html2canvasがoklch()に対応していないため、解決済みの色で上書きCSSを注入するために使う。
 */
function resolveOklchValue(doc: Document, oklchValue: string): string {
  try {
    const el = doc.createElement("div");
    el.style.setProperty("color", oklchValue);
    doc.body.appendChild(el);
    const computed = getComputedStyle(el).color;
    doc.body.removeChild(el);
    // computed returns "rgb(r,g,b)" or "rgba(r,g,b,a)" — valid CSS colors
    if (computed && (computed.startsWith("rgb") || computed.startsWith("rgba"))) {
      return computed;
    }
  } catch {
    // fallthrough
  }
  return oklchValue; // fallback — keep original if resolution fails
}

/**
 * ドキュメント内の全スタイルシートをスキャンし、oklchを含むCSSルールに
 * 解決済みの色(rgba/hex)で上書きルールを注入する。
 * html2canvasがoklch()パースエラーで落ちるのを防ぐ。
 *
 * @returns 注入した<style>要素を削除するクリーンアップ関数。何も注入しなければnull。
 */
function injectOklchFallback(doc: Document): (() => void) | null {
  const overrides: string[] = [];

  const oklchRegex = /oklch\([^)]*\)/g;

  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      // CSSStyleSheet.cssRules にアクセスすると SecurityError が稀に出るので try
      for (const rule of Array.from(sheet.cssRules)) {
        if (rule instanceof CSSStyleRule) {
          const style = rule.style;
          const ruleOverrides: string[] = [];
          for (let i = 0; i < style.length; i++) {
            const prop = style[i];
            const val = style.getPropertyValue(prop);
            if (val && oklchRegex.test(val)) {
              oklchRegex.lastIndex = 0;
              const resolved = val.replace(oklchRegex, (match) => resolveOklchValue(doc, match));
              if (resolved !== val) {
                ruleOverrides.push(`${prop}: ${resolved} !important;`);
              }
            }
          }
          if (ruleOverrides.length > 0) {
            overrides.push(`${rule.selectorText} {\n  ${ruleOverrides.join("\n  ")}\n}`);
          }
        }

        // @keyframes ルール
        if (rule instanceof CSSKeyframesRule) {
          for (const kf of Array.from(rule.cssRules)) {
            if (kf instanceof CSSKeyframeRule) {
              const style = kf.style;
              const kfOverrides: string[] = [];
              for (let i = 0; i < style.length; i++) {
                const prop = style[i];
                const val = style.getPropertyValue(prop);
                if (val && oklchRegex.test(val)) {
                  oklchRegex.lastIndex = 0;
                  const resolved = val.replace(oklchRegex, (match) => resolveOklchValue(doc, match));
                  if (resolved !== val) {
                    kfOverrides.push(`${prop}: ${resolved} !important;`);
                  }
                }
              }
              if (kfOverrides.length > 0) {
                overrides.push(`${rule.name} ${kf.keyText} {\n  ${kfOverrides.join("\n  ")}\n}`);
              }
            }
          }
        }
      }
    } catch {
      // クロスオリジンのスタイルシートなど — スキップ
    }
  }

  if (overrides.length > 0) {
    const style = doc.createElement("style");
    style.id = "html2canvas-color-fix";
    style.textContent = overrides.join("\n");
    doc.head.appendChild(style);
    return () => style.remove();
  }

  return null;
}

/**
 * iframe の contentWindow.eval() を安全に呼び出す。
 */
function tryEval(win: { eval: (code: string) => any }, code: string): any {
  try {
    return win.eval(code);
  } catch {
    return undefined;
  }
}

/**
 * iframe 内を検査し、表示・コンソール上のエラーを構造化して返す。
 *
 * 同一オリジンのため contentWindow / contentDocument へのアクセスが可能。
 * 以下のチェックを実行:
 * 1. console.error/warn の横取り（既存の capture + 新規インジェクション）
 * 2. DOM 上のエラー要素（Viteエラーオーバーレイ、エラーバウンダリ、エラーテキスト）
 * 3. ページ内のエラー関連テキストのスキャン
 */
async function detectIframeErrors(iframe: HTMLIFrameElement): Promise<DetectedIssue[]> {
  const issues: DetectedIssue[] = [];
  const errorPatterns = [
    /error/i, /typeerror/i, /referenceerror/i, /syntaxerror/i,
    /rangeerror/i, /uriError/i, /failed/i, /cannot read/i,
    /is not defined/i, /unexpected token/i, /unhandled/i,
    /rejected/i, /not found/i, /404/i, /500/i,
  ];

  try {
    const win = iframe.contentWindow;
    const doc = iframe.contentDocument || win?.document;
    if (!win || !doc) return issues;

    // ── 1. Console error capture ──
    // すでに注入済みの guard 変数をチェックし、なければ console.error/warn を横取り
    const iw = win as unknown as { eval: (code: string) => any };

    if (typeof iw.eval === "function") {
      const hasCapture = (() => {
        try {
          return iw.eval("typeof window.__deskspawn_errors !== 'undefined'");
        } catch {
          return false;
        }
      })();

      if (!hasCapture) {
        try {
          iw.eval(`
            (function() {
              if (window.__deskspawn_errors) return;
              window.__deskspawn_errors = [];
              window.__deskspawn_warnings = [];

              var origError = console.error;
              console.error = function() {
                var msg = Array.prototype.slice.call(arguments).map(function(a) {
                  return typeof a === 'string' ? a : (a && a.message) ? a.message : String(a);
                }).join(' ');
                window.__deskspawn_errors.push(msg);
                return origError.apply(this, arguments);
              };

              var origWarn = console.warn;
              console.warn = function() {
                var msg = Array.prototype.slice.call(arguments).map(function(a) {
                  return typeof a === 'string' ? a : (a && a.message) ? a.message : String(a);
                }).join(' ');
                window.__deskspawn_warnings.push(msg);
                return origWarn.apply(this, arguments);
              };

              // グローバルエラーハンドラ
              window.addEventListener('error', function(e) {
                window.__deskspawn_errors.push('Uncaught: ' + (e.message || String(e)));
              });

              window.addEventListener('unhandledrejection', function(e) {
                window.__deskspawn_errors.push('Unhandled Promise: ' + (e.reason && e.reason.message ? e.reason.message : String(e.reason)));
              });
            })();
          `);
        } catch {
          // eval が失敗しても処理続行
        }
      }
    }

    // 保存されたエラー/警告を読み取り
    try {
      const errorsRaw = tryEval(iw, "window.__deskspawn_errors || []");
      const warningsRaw = tryEval(iw, "window.__deskspawn_warnings || []");
      const errors: string[] = Array.isArray(errorsRaw) ? errorsRaw : [];
      const warnings: string[] = Array.isArray(warningsRaw) ? warningsRaw : [];

      for (const err of errors.slice(-10)) {
        issues.push({
          type: "console-error",
          message: err,
          severity: "error",
          source: "iframe:console.error",
        });
      }
      for (const warn of warnings.slice(-10)) {
        issues.push({
          type: "console-warn",
          message: warn,
          severity: "warning",
          source: "iframe:console.warn",
        });
      }
    } catch {
      // 読み取り失敗 — スキップ
    }

    // ── 2. DOM error element scan ──
    // Vite error overlay
    const viteOverlay = doc.querySelector("vite-error-overlay, error-overlay, #vite-error-overlay");
    if (viteOverlay) {
      const text = (viteOverlay.textContent || "").trim().substring(0, 500);
      issues.push({
        type: "vite-error-overlay",
        message: text || "Vite error overlay detected",
        source: "iframe:dom",
        severity: "error",
      });
    }

    // Error boundary / error display elements
    const errorSelectors = [
      '[data-testid="error-boundary"]',
      '[role="alert"]',
      '.error-boundary',
      '.error-fallback',
      '.error-container',
      '#error-boundary',
      '[class*="error"]:not([class*="hover"]):not([class*="focus"]):not([class*="active"])',
    ];
    // より具体的なセレクタから順にチェック
    for (const sel of errorSelectors) {
      try {
        const els = doc.querySelectorAll(sel);
        for (const el of Array.from(els)) {
          const text = (el as HTMLElement).textContent?.trim().substring(0, 300);
          const tag = (el as HTMLElement).tagName.toLowerCase();
          const visible = (el as HTMLElement).offsetParent !== null;
          if (visible && text && text.length > 0) {
            issues.push({
              type: "dom-error-element",
              message: `<${tag}> ${text.substring(0, 200)}`,
              source: `iframe:dom${sel}`,
              severity: "error",
            });
          }
        }
      } catch {
        // 個別セレクタのエラーは無視
      }
    }

    // ── 3. Error text content scan ──
    // ページ内の主要テキストノードからエラーパターンを検出
    const textElements = doc.querySelectorAll("h1, h2, h3, h4, p, li, pre, code, div:not([class*=\"nav\"]):not([class*=\"header\"]):not([class*=\"footer\"])");
    const scanned = new Set<string>();

    for (const el of Array.from(textElements).slice(0, 100)) {
      const text = (el as HTMLElement).textContent?.trim();
      if (!text || text.length < 3 || scanned.has(text)) continue;
      scanned.add(text);

      const visible = (el as HTMLElement).offsetParent !== null;
      if (!visible) continue;

      for (const pattern of errorPatterns) {
        if (pattern.test(text) && text.length < 500) {
          // スタックトレースの一部でないかチェック（at File:line:col パターン）
          const isStackFrame = /^\s*at\s/.test(text);
          if (isStackFrame) continue;

          issues.push({
            type: "error-text",
            message: `<${(el as HTMLElement).tagName.toLowerCase()}> ${text.substring(0, 200)}`,
            source: "iframe:dom:text-scan",
            severity: text.toLowerCase().includes("error") || text.toLowerCase().includes("fail") ? "error" : "warning",
          });
          break; // 最初のマッチのみ
        }
      }
    }

  } catch {
    // iframeへのアクセス自体が失敗 — エラー情報なしで続行
  }

  return issues;
}

/** setTimeout ベースのスリープ（テストで fake timers 化できるよう分離） */
const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Returns the preview iframe, first asking the layout to show the preview pane
 * (the DB inspector unmounts it) and then polling until the iframe is mounted.
 * Returns null when it does not appear within timeoutMs.
 */
async function waitForPreviewIframe(timeoutMs = 3000): Promise<HTMLIFrameElement | null> {
  const existing = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
  if (existing) return existing;

  const switchedToPreview = getRightPane() !== "preview";
  ensurePreviewPane();
  const immediate = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
  if (immediate) return immediate;
  if (!isDesktopEnv() && !switchedToPreview) return null;

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await delay(50);
    const iframe = document.getElementById("preview-iframe") as HTMLIFrameElement | null;
    if (iframe) return iframe;
    if (Date.now() >= deadline) return null;
  }
}

// ── Runtime Flow Test ──────────────────────────────────────────────────────────

type FlowWindow = Window & {
  HTMLInputElement: typeof HTMLInputElement;
  HTMLTextAreaElement: typeof HTMLTextAreaElement;
  HTMLSelectElement: typeof HTMLSelectElement;
  Event: typeof Event;
  MouseEvent: typeof MouseEvent;
};

export const FLOW_PREVIEW_NOT_READY_NOTE = "preview not ready";

const FLOW_LABEL_SELECTOR =
  'button, a, [role="button"], [role="link"], input[type="submit"], input[type="button"]';

function flowTargetLabel(el: Element): string {
  if (el.tagName.toLowerCase() === 'input') {
    return ((el as HTMLInputElement).value || '').trim();
  }
  return (el.textContent || '').trim();
}

function safeQuery(doc: Document, selector: string): Element | null {
  try {
    return doc.querySelector(selector);
  } catch {
    return null;
  }
}

function safeQueryAll(doc: Document, selector: string): Element[] {
  try {
    return Array.from(doc.querySelectorAll(selector));
  } catch {
    return [];
  }
}

export function resolveFlowTarget(doc: Document, target: string): Element | null {
  if (target.startsWith('text=')) {
    const label = target.slice('text='.length).trim();
    if (!label) return null;
    const candidates = safeQueryAll(doc, FLOW_LABEL_SELECTOR);
    const exact = candidates.find((el) => flowTargetLabel(el) === label);
    if (exact) return exact;
    return candidates.find((el) => flowTargetLabel(el).includes(label)) ?? null;
  }
  return safeQuery(doc, target);
}

function firstNumber(text: string): number | null {
  const normalized = text.replace(/(\d),(?=\d)/g, '$1');
  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  return match ? Number(match[0]) : null;
}

export function evaluateFlowAssertion(doc: Document, a: FlowAssertion): FlowAssertionResult {
  const base = { label: a.label, kind: a.kind, expected: a.expected };
  switch (a.kind) {
    case 'count': {
      if (!a.selector || typeof a.expected === 'boolean') return { ...base, actual: undefined, passed: false };
      const actual = safeQueryAll(doc, a.selector).length;
      return { ...base, actual, passed: actual === Number(a.expected) };
    }
    case 'text-contains': {
      if (!a.selector) return { ...base, actual: undefined, passed: false };
      if (a.expected === undefined || a.expected === null || typeof a.expected === 'boolean') {
        return { ...base, actual: undefined, passed: false };
      }
      const text = safeQuery(doc, a.selector)?.textContent ?? '';
      return { ...base, actual: text, passed: text.includes(String(a.expected)) };
    }
    case 'sum': {
      if (!a.selector || typeof a.expected === 'boolean') return { ...base, actual: undefined, passed: false };
      let actual = 0;
      for (const el of safeQueryAll(doc, a.selector)) {
        const raw = el.getAttribute('data-value') ?? el.textContent ?? '';
        const value = firstNumber(raw);
        if (value !== null && Number.isFinite(value)) actual += value;
      }
      const expected = Number(a.expected);
      return { ...base, actual, passed: Number.isFinite(expected) && Math.abs(actual - expected) <= 0.01 };
    }
    case 'not-blank': {
      let raw: string;
      if (a.selector !== undefined) {
        const el = safeQuery(doc, a.selector);
        if (!el) return { ...base, actual: undefined, passed: false };
        const tag = el.tagName.toLowerCase();
        raw = tag === 'input' || tag === 'textarea' || tag === 'select'
          ? String((el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value ?? '')
          : (el.textContent ?? '');
      } else {
        const body = doc.body;
        raw = body?.innerText ?? body?.textContent ?? '';
      }
      const trimmed = raw.trim();
      return { ...base, actual: trimmed, passed: (trimmed.length > 0) === (a.expected !== false) };
    }
  }
}

async function settleAfterStep(win: Window): Promise<void> {
  const nextFrame = (): Promise<void> =>
    new Promise((resolve) => {
      if (typeof win.requestAnimationFrame === 'function') {
        win.requestAnimationFrame(() => resolve());
      } else {
        setTimeout(resolve, 16);
      }
    });
  await Promise.race([nextFrame(), delay(100)]);
  await Promise.race([nextFrame(), delay(100)]);
  await delay(60);
}

function typeIntoTarget(win: FlowWindow, el: Element, value: string): void {
  const tag = el.tagName.toLowerCase();
  const ctor =
    tag === 'input'
      ? win.HTMLInputElement
      : tag === 'textarea'
        ? win.HTMLTextAreaElement
        : tag === 'select'
          ? win.HTMLSelectElement
          : null;
  const descriptor = ctor ? Object.getOwnPropertyDescriptor(ctor.prototype, 'value') : null;
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    (el as HTMLInputElement).value = value;
  }
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
}

type SelectStepOutcome =
  | "applied"
  | "disabled"
  | "not-select"
  | "no-owner-select"
  | "option-not-found";

function isOptionDisabled(el: Element): boolean {
  if ((el as HTMLOptionElement).disabled === true) return true;
  try {
    return typeof el.closest === 'function' && el.closest('optgroup[disabled]') !== null;
  } catch {
    return false;
  }
}

function hasEnabledOption(select: HTMLSelectElement, value: string): boolean {
  const options = select.options;
  if (!options) return false;
  for (const option of Array.from(options)) {
    if (option.value === value && !isOptionDisabled(option)) return true;
  }
  return false;
}

function selectStepNote(outcome: Exclude<SelectStepOutcome, "applied">, step: FlowStep): string {
  switch (outcome) {
    case "disabled":
      return `flow target disabled: ${step.target}`;
    case "not-select":
      return `flow select target is not a <select> or <option>: ${step.target}`;
    case "no-owner-select":
      return `flow target has no owning select: ${step.target}`;
    case "option-not-found":
      return `flow select option not found: ${step.value ?? ''}`;
  }
}

/** Apply a value to a <select>, or to the owning <select> when given an <option>. */
function applySelectValue(win: FlowWindow, el: Element, value: string | undefined): SelectStepOutcome {
  const tag = el.tagName.toLowerCase();
  if (tag === 'select') {
    const select = el as HTMLSelectElement;
    if (select.disabled === true) return "disabled";
    if (value !== undefined) {
      if (!hasEnabledOption(select, value)) return "option-not-found";
      typeIntoTarget(win, select, value);
      return "applied";
    }
    const resolved = select.value ?? '';
    if (!hasEnabledOption(select, resolved)) return "option-not-found";
    typeIntoTarget(win, select, resolved);
    return "applied";
  }
  if (tag === 'option') {
    const option = el as HTMLOptionElement;
    let select: Element | null;
    try {
      select = typeof el.closest === 'function' ? el.closest('select') : null;
    } catch {
      select = null;
    }
    if (isOptionDisabled(option) || (select && (select as HTMLSelectElement).disabled === true)) {
      return "disabled";
    }
    if (!select) return "no-owner-select";
    const resolved = value === undefined ? option.value : value;
    if (!hasEnabledOption(select as HTMLSelectElement, resolved)) return "option-not-found";
    typeIntoTarget(win, select, resolved);
    return "applied";
  }
  return "not-select";
}

interface FlowPreviewOptions {
  iframeWaitMs?: number;
  reload?: boolean;
  readyTimeoutMs?: number;
  renderPollIntervalMs?: number;
  renderFallbackWaitMs?: number;
}

async function preparePreviewDocument(
  iframe: HTMLIFrameElement,
  opts: FlowPreviewOptions,
): Promise<boolean> {
  if (opts.reload !== false) {
    const reloadResult = await reloadPreviewIframe(iframe);
    if (reloadResult === "timeout") return false;
  }
  return waitForRenderedRoot(
    iframe,
    opts.readyTimeoutMs ?? 8000,
    opts.renderPollIntervalMs ?? 250,
    opts.renderFallbackWaitMs ?? 2000,
  );
}

export async function runFlowTest(
  input: FlowTestInput,
  options?: FlowPreviewOptions,
): Promise<FlowTestResult> {
  const unavailable: FlowTestResult = {
    ran: false,
    passed: false,
    results: [],
    failures: [],
    notes: [FLOW_IFRAME_UNAVAILABLE_NOTE],
  };
  const notReady: FlowTestResult = {
    ran: false,
    passed: false,
    results: [],
    failures: [],
    notes: [FLOW_PREVIEW_NOT_READY_NOTE],
  };

  const iframe = await waitForPreviewIframe(options?.iframeWaitMs ?? 3000);
  if (!iframe) return unavailable;

  const src = iframe.src;
  if (!src) return unavailable;

  let parsed: URL;
  try {
    parsed = new URL(src, window.location.href);
  } catch {
    return unavailable;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return unavailable;
  const sameOrigin = parsed.origin === window.location.origin;

  const desktop = isDesktopEnv();
  if (!sameOrigin && !desktop) return unavailable;

  const ready = await preparePreviewDocument(iframe, {
    reload: options?.reload,
    readyTimeoutMs: options?.readyTimeoutMs,
    renderPollIntervalMs: options?.renderPollIntervalMs,
    renderFallbackWaitMs: options?.renderFallbackWaitMs,
  });
  if (!ready) return notReady;

  if (!sameOrigin) {
    return runFlowTestViaPostMessage(iframe, input);
  }

  let win: FlowWindow | null;
  let doc: Document | null;
  try {
    win = iframe.contentWindow as FlowWindow | null;
    doc = iframe.contentDocument ?? win?.document ?? null;
  } catch {
    return desktop ? runFlowTestViaPostMessage(iframe, input) : unavailable;
  }
  if (!win || !doc) return desktop ? runFlowTestViaPostMessage(iframe, input) : unavailable;

  const notes: string[] = [];
  for (const step of input.steps) {
    try {
      const el = resolveFlowTarget(doc, step.target);
      if (!el) {
        notes.push(`flow target not found: ${step.target}`);
        await settleAfterStep(win);
        continue;
      }
      if (step.action === 'click') {
        if (el.tagName.toLowerCase() === 'option') {
          const outcome = applySelectValue(win, el, undefined);
          if (outcome !== "applied") notes.push(selectStepNote(outcome, step));
        } else {
          const clickable = el as Element & { click?: () => void };
          if (typeof clickable.click === 'function') {
            clickable.click();
          } else {
            el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
          }
        }
      } else if (step.action === 'select') {
        const outcome = applySelectValue(win, el, step.value);
        if (outcome !== "applied") notes.push(selectStepNote(outcome, step));
      } else {
        (el as HTMLElement).focus?.();
        typeIntoTarget(win, el, step.value ?? '');
      }
      await settleAfterStep(win);
    } catch (e: any) {
      notes.push(`flow step failed: ${e?.message || e}`);
    }
  }

  const results: FlowAssertionResult[] = [];
  const failures: string[] = [];
  for (const assertion of input.assertions) {
    let result = evaluateFlowAssertion(doc, assertion);
    for (let attempt = 1; attempt < 3 && !result.passed; attempt++) {
      await delay(150);
      result = evaluateFlowAssertion(doc, assertion);
    }
    results.push(result);
    if (!result.passed) failures.push(assertion.label);
  }

  const errors = (win as unknown as { __deskspawn_errors?: unknown }).__deskspawn_errors;
  if (Array.isArray(errors)) {
    for (const error of errors.slice(-10)) notes.push(String(error));
  }

  return { ran: true, passed: failures.length === 0, results, failures, notes };
}

export const run_flow_test = runFlowTest;

/**
 * iframe のドキュメントが実際に描画されたかを判定する。
 *
 * - `#root` があれば子要素の有無で判断する（React の描画完了）。
 * - `#root` が無いテンプレートでは body の描画要素（script/style/link/template
 *   以外）の有無で判断する。判定できない場合は「まだ描画されていない」とみなす。
 *
 * ⚠️ 本当に真っ白なアプリを PASS させるためのものではない。描画待ちに使うだけ。
 */
function isPreviewRendered(doc: Document): boolean {
  const root = doc.getElementById("root");
  if (root) return root.children.length > 0;

  const body = doc.body;
  if (!body) return false;
  return Array.from(body.children).some((el) => {
    const tag = el.tagName.toLowerCase();
    return tag !== "script" && tag !== "style" && tag !== "link" && tag !== "template";
  });
}

/**
 * 撮影前にプレビュー iframe を強制リロードし、新しい load イベントを待つ。
 *
 * 直前の coder の apply_artifact によるファイル変更は、Vite の HMR / モジュール
 * キャッシュのため iframe を再読込しないと反映されないことがある。フロントの
 * 再同期経路（triggerReload → iframe.src 再設定）と同じく src を再代入して
 * キャッシュを捨て、最新ファイルを取得させる。
 *
 * 戻り値で reload の成否を返す。呼び出し側は「load を受信済み（reloaded）」なら
 * `waitForIframeReady` の load 待ちをスキップできる。受信済みの load をもう一度
 * `waitForIframeReady` で待つと、クロスオリジンでは readyState を確認できず
 * 30 秒の安全タイムアウトまで無駄に待ってしまうため。
 *
 * - "reloaded": src を再代入し、新しい load イベントを受信した
 * - "no-src": src が無い / 再代入に失敗した（リロード未実施）
 * - "timeout": load が安全タイムアウト内に来なかった
 */
type PreviewReloadResult = "reloaded" | "no-src" | "timeout";

async function reloadPreviewIframe(iframe: HTMLIFrameElement): Promise<PreviewReloadResult> {
  let src: string | null = null;
  try {
    src = iframe.getAttribute("src");
    if (!src && iframe.src && iframe.src !== "about:blank") {
      src = iframe.src;
    }
  } catch {
    src = null;
  }
  if (!src) return "no-src";

  return new Promise<PreviewReloadResult>((resolve) => {
    let settled = false;
    const finish = (outcome: PreviewReloadResult) => {
      if (settled) return;
      settled = true;
      iframe.removeEventListener("load", onLoad);
      resolve(outcome);
    };
    const onLoad = () => finish("reloaded");

    iframe.addEventListener("load", onLoad, { once: true });
    try {
      // 同一 URL を再代入してモジュールキャッシュを捨てる
      iframe.src = src as string;
    } catch {
      finish("no-src");
      return;
    }
    setTimeout(() => finish("timeout"), RELOAD_LOAD_TIMEOUT_MS);
  });
}

/**
 * `#root` に子要素が現れるまで（＝アプリが描画されるまで）上限付きでポーリングする。
 *
 * waitAfterLoad の固定待ちだけに頼らず、描画が確認できるまで追加で待つ。
 * 上限に達したら打ち切る（＝本当に真っ白なアプリはそのまま撮影され、既存の
 * missing-ui 検出で FAIL する。判定を甘くしない）。
 *
 * クロスオリジンのプレビュー（実機の Tauri シェル → `http://localhost:<port>`）では
 * `contentDocument` が null・`contentWindow.document` が SecurityError となり
 * DOM を直接確認できない。その場合でも「即 return して一切待たない」のではなく、
 * `crossOriginFallbackMs` だけ段階的に固定待機してから撮影する。オリジン非依存で
 * 効くリロード完了待ち（reloadPreviewIframe）と組み合わせて、実機でも
 * 最新ファイルが描画される猶予を与える。
 */
async function waitForRenderedRoot(
  iframe: HTMLIFrameElement,
  timeoutMs: number,
  intervalMs: number,
  crossOriginFallbackMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    let doc: Document | null;
    try {
      doc = iframe.contentDocument || iframe.contentWindow?.document || null;
    } catch {
      doc = null; // クロスオリジン: contentWindow.document が SecurityError
    }
    if (!doc) {
      // クロスオリジンで DOM を覗けない: #root の描画は確認できないが、
      // 固定時間だけ段階的に待つ（判定は甘くしない。白いアプリは白いまま撮影）。
      const fallbackDeadline = Date.now() + Math.max(0, crossOriginFallbackMs);
      while (Date.now() < fallbackDeadline) {
        await delay(Math.min(intervalMs, fallbackDeadline - Date.now()));
      }
      return true;
    }
    if (isPreviewRendered(doc)) return true;
    if (Date.now() >= deadline) return false; // 上限で打ち切り（描画されないまま撮影）
    await delay(intervalMs);
  }
}

/**
 * iframe 内のコンテンツ読み込み完了とレンダリング完了を待つ。
 *
 * 1. iframe の load イベントを待つ（初期HTML読み込み）
 * 2. その後に waitAfterLoad ミリ秒待つ（React/Vite のレンダリング完了待ち）
 * 3. 安全策として 30 秒でタイムアウト
 */
async function waitForIframeReady(iframe: HTMLIFrameElement, waitAfterLoad: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let resolved = false;

    const done = () => {
      if (resolved) return;
      resolved = true;

      // load 完了後さらに waitAfterLoad ms 待ってレンダリング完了を待つ
      setTimeout(resolve, waitAfterLoad);
    };

    // すでに読み込み済みなら即座にレンダリング待機へ
    try {
      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (doc && doc.readyState === "complete") {
        setTimeout(resolve, waitAfterLoad);
        return;
      }
    } catch {
      // クロスオリジン — load イベントだけ待つ
    }

    iframe.addEventListener("load", done, { once: true });

    // 安全タイムアウト（最長 30 秒）
    setTimeout(() => {
      if (!resolved) {
        resolved = true;
        iframe.removeEventListener("load", done);
        resolve();
      }
    }, 30000);
  });
}

/**
 * スクリーンショットを撮影する（html2canvas + pixelmatch 差分比較）。
 *
 * html2canvas v1.4.1 は oklch() 色関数に対応していないため、撮影前に
 * iframe内のCSSをスキャンして oklch → rgba の上書きルールを注入する。
 *
 * 撮影前には下記の順で準備を行う:
 * 1. iframe を強制リロードし、直前のファイル変更を反映させる
 * 2. iframe の load イベント完了を待つ
 * 3. waitAfterLoad ms 待ってアプリのレンダリング完了を待つ
 * 4. #root に子要素が現れるまで上限付きで追加ポーリングする
 *    （クロスオリジンでは #root を確認できないため固定時間だけ段階的に待つ）
 * 5. oklch フォールバックCSSを注入
 * 6. html2canvas で撮影
 */
export async function takeScreenshot(options?: ScreenshotOptions): Promise<ScreenshotResult> {
  try {
    const previewIframe = await waitForPreviewIframe(options?.iframeWaitMs ?? 3000);
    if (!previewIframe) {
      return { success: false, error: "Preview iframe not found." };
    }

    // --- 撮影前に iframe を強制リロードして最新ファイルを反映させる ---
    console.log(`[takeScreenshot] Reloading preview iframe to pick up the latest files...`);
    const reloadResult = await reloadPreviewIframe(previewIframe);

    // --- iframe コンテンツの読み込み + レンダリング完了を待つ ---
    const waitMs = options?.waitAfterLoad ?? 2000;
    if (reloadResult === "no-src") {
      // リロード未実施（src なし等）の場合のみ、従来の load 待ちを使う。
      console.log(`[takeScreenshot] Waiting for iframe content load + ${waitMs}ms render time...`);
      await waitForIframeReady(previewIframe, waitMs);
    } else {
      // reload 側で新しい load を受信済み（またはタイムアウト）なので、既に消費した
      // load を `waitForIframeReady` が再度待って 30 秒待つことを避け、レンダリング
      // 猶予（waitAfterLoad）だけ与える。
      console.log(`[takeScreenshot] Reload ${reloadResult}; waiting ${waitMs}ms render time...`);
      if (waitMs > 0) await delay(waitMs);
    }

    // --- #root が実際に描画されるまで追加で待つ（固定待ちだけに頼らない）---
    const renderTimeoutMs = options?.renderTimeoutMs ?? RENDER_POLL_TIMEOUT_MS;
    const renderPollIntervalMs = options?.renderPollIntervalMs ?? RENDER_POLL_INTERVAL_MS;
    const renderFallbackWaitMs =
      options?.renderFallbackWaitMs ?? RENDER_CROSS_ORIGIN_FALLBACK_MS;
    console.log(
      `[takeScreenshot] Waiting up to ${renderTimeoutMs}ms for #root to render (cross-origin fallback ${renderFallbackWaitMs}ms)...`,
    );
    await waitForRenderedRoot(
      previewIframe,
      renderTimeoutMs,
      renderPollIntervalMs,
      renderFallbackWaitMs,
    );
    console.log(`[takeScreenshot] Iframe ready, capturing...`);

    // --- oklch fallback: html2canvasがoklchをパースできない問題を回避 ---
    try {
      const iframeDoc = previewIframe.contentDocument || previewIframe.contentWindow?.document;
      if (iframeDoc) {
        injectOklchFallback(iframeDoc);
      }
    } catch {
      // iframeがクロスオリジン等 — fallbackなしでも撮影を試みる
    }

    const html2canvas = (await import("html2canvas")).default;
    const canvas = await html2canvas(previewIframe, {
      width: options?.width || 1280,
      height: options?.height || 720,
      useCORS: true,
      allowTaint: true,
    });

    // iframe 内のエラー検出（console + DOM）
    let detectedIssues: DetectedIssue[] = [];
    try {
      detectedIssues = await detectIframeErrors(previewIframe);
      if (detectedIssues.length > 0) {
        console.log(`[takeScreenshot] Detected ${detectedIssues.length} issue(s):`, detectedIssues.map(i => `[${i.severity}] ${i.type}: ${i.message.substring(0, 60)}`));
      }
    } catch {
      // エラー検出の失敗は無視
    }

    // DOM要素のメタデータ収集（iframe内のDOMにアクセス試行）
    let elements: Array<{ tag: string; text?: string; visible: boolean }> = [];
    const consoleErrors: string[] = detectedIssues
      .filter(i => i.type === "console-error")
      .map(i => i.message);
    try {
      const iframeDoc = previewIframe.contentDocument || previewIframe.contentWindow?.document;
      if (iframeDoc) {
        // #root が空かチェック（真っ白画面の検出）
        const rootEl = iframeDoc.getElementById("root");
        const rootEmpty = !rootEl || rootEl.children.length === 0;

        elements = Array.from(iframeDoc.querySelectorAll("h1, h2, h3, button, p, span, div[class]")).slice(0, 50).map((el) => ({
          tag: (el as HTMLElement).tagName.toLowerCase(),
          text: elementLabel(el).substring(0, 100) || undefined,
          visible: (el as HTMLElement).offsetParent !== null,
        }));

        if (rootEmpty) {
          detectedIssues.push({
            type: "missing-ui",
            message: "⚠️ Page appears blank: #root element has no children. React did not render any content. This likely indicates a runtime error (e.g., missing import, ReferenceError, multiple React instances) that was silently caught.",
            source: "iframe:dom:root-check",
            severity: "error",
          });
        }
      }
    } catch {
      // iframeがsandbox/クロスオリジンでDOMにアクセスできない
    }

    // ピクセル差分（pixelmatch）
    if (options?.compareWithPrevious && _previousScreenshot) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const current = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const diffCanvas = document.createElement("canvas");
        diffCanvas.width = canvas.width;
        diffCanvas.height = canvas.height;
        const diffCtx = diffCanvas.getContext("2d");
        if (diffCtx) {
          const diffData = diffCtx.createImageData(canvas.width, canvas.height);
          const pixelmatch = (await import("pixelmatch")).default;
          pixelmatch(_previousScreenshot.data, current.data, diffData.data, canvas.width, canvas.height, { threshold: 0.1 });
          diffCtx.putImageData(diffData, 0, 0);
          // 差分オーバーレイ付きの画像を生成
          diffCtx.globalAlpha = 0.5;
          diffCtx.drawImage(canvas, 0, 0);
          // 元画像を元に戻し、差分を重ねる
          const changedPixels = diffData.data.filter((_, i) => i % 4 === 0 && diffData.data[i] > 0).length;
          if (changedPixels > 0) {
            // 差分がある場合のみオーバーレイ
            const merged = document.createElement("canvas");
            merged.width = canvas.width;
            merged.height = canvas.height;
            const mergedCtx = merged.getContext("2d")!;
            mergedCtx.putImageData(current, 0, 0);
            // 差分領域を赤く着色
            const visibleDiff = new Uint8ClampedArray(diffData.data.length);
            for (let i = 0; i < diffData.data.length; i += 4) {
              if (diffData.data[i] > 0) {
                visibleDiff[i] = 255;     // R
                visibleDiff[i + 1] = 0;   // G
                visibleDiff[i + 2] = 0;   // B  
                visibleDiff[i + 3] = 128; // A
              }
            }
            mergedCtx.putImageData(new ImageData(visibleDiff, canvas.width, canvas.height), 0, 0);
            return {
              success: true,
              dataUrl: merged.toDataURL("image/jpeg", 0.85),
              elements,
              consoleErrors,
              detectedIssues,
            };
          }
        }
      }
    }

    // 前回のスクリーンショットとして保存
    const ctx = canvas.getContext("2d");
    if (ctx) {
      _previousScreenshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
    }

    return {
      success: true,
      dataUrl: canvas.toDataURL("image/jpeg", 0.85),
      elements,
      consoleErrors,
      detectedIssues,
    };
  } catch (e: any) {
    return { success: false, error: e.message || String(e) };
  }
}

/**
 * 要素の表示名を textContent / aria-label / title の順で取得する。
 * takeScreenshot で使用される。
 */
function elementLabel(el: Element): string {
  return (
    el.textContent?.trim()
    || (el as HTMLElement).getAttribute?.("aria-label")?.trim()
    || (el as HTMLElement).getAttribute?.("title")?.trim()
    || (el as HTMLElement).getAttribute?.("alt")?.trim()
    || el.tagName.toLowerCase()
  );
}

// ── Chat History ───────────────────────────────────────────────────────────────

/**
 * 直近に保存成功した (appId, メッセージ内容) のスナップショット。
 * 内容が完全に同一の連続保存（例: 同一ステートでの updateMessage 多重呼び出し）を
 * スキップし、無駄な全件置換（JSON.stringify + IPC + DELETE/INSERT）を防ぐ。
 * 保存失敗時はキャッシュを更新しないため、次回必ず再試行される。
 */
let lastSavedSnapshot: { appId: string; snapshot: string } | null = null;

/**
 * チャット履歴を永続化する（Web: IndexedDB / Desktop: SQLite via Rust）。
 *
 * エラーは握りつぶさず false を返す（呼び出し側が UI に保存失敗を表示できる）。
 * Desktop の書き込みは enqueueWrite により直列化されるため、
 * addMessage/updateMessage の連続呼び出しでも lost-update が起きない。
 * 内容が前回保存時と同一の場合は書き込み自体をスキップする（重複保存の抑制）。
 */
export async function persistChatHistory(appId: string, messages: any[]): Promise<boolean> {
  // 同一内容の連続保存はスキップ（stepLogs 更新の多重化で同内容が来ることがある）
  const snapshot = JSON.stringify(messages);
  if (lastSavedSnapshot && lastSavedSnapshot.appId === appId && lastSavedSnapshot.snapshot === snapshot) {
    return true;
  }
  try {
    await saveChatToStorage(appId, messages);
    lastSavedSnapshot = { appId, snapshot };
    return true;
  } catch (e) {
    console.error("[persistChatHistory] Failed to save chat history:", e);
    return false;
  }
}

/**
 * チャット履歴をIndexedDBから読み込む。
 */
export async function loadChatHistory(appId: string): Promise<any[]> {
  const { getChatHistory } = await import("../lib/storage");
  return getChatHistory(appId);
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function toPascalCase(s: string): string {
  return s
    .split("_")
    .filter(Boolean)
    .map((p) => sanitizeIdentifier(p.charAt(0).toUpperCase() + p.slice(1)))
    .join("");
}

function toSnakeCase(s: string): string {
  // camelCase → snake_case 変換後、識別子として安全な形にサニタイズする
  // （High-3: AI 制御入力に含まれる引用符等のコード注入文字を確実に排除）。
  const snake = s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()).replace(/^_/, "");
  return sanitizeIdentifier(snake);
}

function sqlToTsType(sqlType: string, nullable: boolean): string {
  let base = "string";
  switch (sqlType.toUpperCase()) {
    case "INTEGER": case "INT": case "BIGINT": base = "number"; break;
    case "REAL": case "FLOAT": case "DOUBLE": base = "number"; break;
    case "BOOLEAN": case "BOOL": base = "boolean"; break;
  }
  return nullable ? `${base} | null` : base;
}
