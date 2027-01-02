/**
 * HTTP server for the DeskSpawn sidecar.
 * Provides a REST API for the frontend (WebView) to manage projects, previews,
 * checkpoints, installs, and the /v1 OpenAI-compatible proxy.
 */
import express, { type Express } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { createHash } from 'node:crypto';

// HTML entity escaping helper — prevents XSS when embedding user input in HTML templates
function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
}
import os from 'os';
import { ChildProcess, spawn, spawnSync, execSync, execFileSync } from 'child_process';
import * as executors from './tool-executors.js';
import { createSerialQueue } from './install-queue.js';
import { initMCPClients, closeMCPClients } from './mcp-client.js';
import { findListeningPids, nextFallbackPort } from './port-utils.js';
import { writeFileAtomic } from './atomic-write.js';

import { safeChildEnv } from './safe-child.js';
import { FLOW_HARNESS_ALLOWED_ORIGINS, patchViteConfigForFlowHarness } from './flow-harness.js';
import {
  inspectFailedSummary,
  summarizePendingMigrations,
  type PendingMigrationSummary,
} from './migration-guard.js';
// preview import removed — no longer needed (no Tauri backend)

// ── In-memory API key store (received from Rust backend, never from frontend) ─
// 一元管理ルート（ADR-007）: ~/deskspawn 配下に全データを集約。
// bun compile の exe では __dirname が実行時cwd依存（B:等の一時ドライブに
// 解決されうる）ため、プロジェクト保存先は確実に存在するホーム基準にする。
const DESKSPAWN_ROOT = process.env.DESKSPAWN_ROOT || path.join(os.homedir(), 'deskspawn');
// #98 project→app rename: Rust/フロントは ~/deskspawn/apps + apps.json を使用（ADR-007〜012）。
// ここが projects のまま残っていると、プレビューが存在しないディレクトリを参照して
// 「Project has no package.json」になる（実績 2026-08-07）。旧env名は互換のため維持。
const PROJECTS_DIR = process.env.DESKSPAWN_PROJECTS_DIR || path.join(DESKSPAWN_ROOT, 'apps');
const PROJECTS_JSON = path.join(PROJECTS_DIR, 'apps.json');
const TEMPLATE_DIR = process.env.DESKSPAWN_TEMPLATES_DIR || path.join(DESKSPAWN_ROOT, 'templates', 'react-template');
const WORKSPACE_DEV_PORT = 5174;
let workspaceDevActualPort = WORKSPACE_DEV_PORT;

/**
 * Bun executable path resolution — the Windows host is kept minimal
 * (no Node.js/npm), so all package install / dev-server commands go through Bun.
 *
 * 監査(2026-08-27)で検出: 以前は実ユーザー名入りの絶対パスがハードコードされており、
 * public リポジトリへの情報混入 + 他マシンで preview 機能が全滅する問題があった。
 * 環境非依存の解決順:
 *   1. process.env.BUN_PATH（明示指定があれば最優先。配布時の同梱bun切替にも使用）
 *   2. PATH 探索（Windows: `where bun` / Unix: `which bun`）
 *   3. ~/.bun/bin/bun（Windows は bun.exe）
 *   4. %LOCALAPPDATA%\Microsoft\WinGet\Links\bun.exe（Windows のみ）
 *   5. ~/dev/tools/bun/bun-windows-x64/bun.exe（os.homedir() ベースの既定レイアウト）
 * 全て見つからなければ null を返す（呼び出し側で明示的エラーにする）。
 */
function isExecutableFile(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveBunPath(): string | null {
  const fromEnv = process.env.BUN_PATH;
  if (fromEnv) {
    try {
      return fs.lstatSync(fromEnv).isFile() && isExecutableFile(fromEnv) ? fromEnv : null;
    } catch {
      return null;
    }
  }

  try {
    const lookupCmd = process.platform === 'win32' ? 'where' : 'which';
    const res = spawnSync(lookupCmd, ['bun'], { encoding: 'utf-8' });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/)[0].trim();
      if (first && fs.existsSync(first)) return first;
    }
  } catch {
    // PATH 探索に失敗してもフォールバックへ進む
  }

  const home = os.homedir();
  const homeBun = path.join(
    home,
    '.bun',
    'bin',
    process.platform === 'win32' ? 'bun.exe' : 'bun',
  );
  if (fs.existsSync(homeBun)) return homeBun;

  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const wingetBun = path.join(
      process.env.LOCALAPPDATA,
      'Microsoft',
      'WinGet',
      'Links',
      'bun.exe',
    );
    if (fs.existsSync(wingetBun)) return wingetBun;
  }

  const homeFallback = path.join(home, 'dev', 'tools', 'bun', 'bun-windows-x64', 'bun.exe');
  if (fs.existsSync(homeFallback)) return homeFallback;

  return null;
}

/** Bun が見つからない場合の共通エラー（エラー文字列に絶対パスは含めない）。 */
const BUN_NOT_FOUND_MESSAGE =
  '[sidecar] Bun 実行ファイルが見つかりません。BUN_PATH 環境変数で bun のパスを指定するか、' +
    'bun を PATH に追加して再試行してください。';

function bunNotFoundError(): Error {
  return new Error(BUN_NOT_FOUND_MESSAGE);
}

// ── セキュリティ検証ヘルパー（監査 2026-08-28）────────────────────────────────
// Critical-1（devスクリプト任意実行）/ Critical-2（SSRF・APIキー漏洩）/
// High-1（appId/projectId パストラバーサル）の対策。
// 各関数は純粋・自己完結。エラー文字列に絶対パスや内部情報は含めない。

/** UUID 形式（sidecar のプロジェクトID）または Rust 形式 app-<32hex> のみ許可。 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RUST_APP_ID_RE = /^app-[0-9a-f]{32}$/;

/**
 * appId / projectId として安全な形式かを検証する（High-1 パストラバーサル対策）。
 * path.join(PROJECTS_DIR, id) に渡す前に必ず通すこと。../ や絶対パス、
 * ドライブ文字、スラッシュ等を含む文字列は全て拒否する。
 */
function validateAppIdLike(id: string): boolean {
  if (typeof id !== 'string' || id.length === 0 || id.length > 64) return false;
  const lower = id.toLowerCase();
  return UUID_RE.test(lower) || RUST_APP_ID_RE.test(lower);
}

/** Checkpoint ID — alphanumeric, hyphens, underscores, max 64 chars. */
function validateCheckpointId(id: string): boolean {
  return typeof id === 'string' && id.length > 0 && id.length <= 64 && /^[a-zA-Z0-9_-]+$/.test(id);
}

/** IPv4 がプライベート/リンクローカル/ループバック/未指定かを判定する。 */
function isPrivateIPv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 169 && b === 254) return true; // 169.254.0.0/16（リンクローカル・メタデータ）
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 ループバック全体
  return false;
}

/** IPv6 アドレスを 8 グループの数値配列に展開する。パース不能なら null。 */
function parseIPv6Groups(host: string): number[] | null {
  // IPv4 射影のドット表記（::ffff:a.b.c.d）— WHATWG URL は16進正規化するため通常は来ないが保険
  const v4mapped = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (v4mapped) {
    const parts = v4mapped[1].split('.').map(Number);
    if (parts.some((p) => p < 0 || p > 255)) return null;
    return [0, 0, 0, 0, 0, 0xffff, (parts[0] << 8) | parts[1], (parts[2] << 8) | parts[3]];
  }
  const halves = host.split('::');
  if (halves.length > 2) return null;
  const isCompressed = host.includes('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  if (!isCompressed && left.length !== 8) return null;
  const parseGroup = (s: string): number | null => (/^[0-9a-f]{1,4}$/i.test(s) ? parseInt(s, 16) : null);
  const groups: number[] = [];
  for (const g of left) {
    const v = parseGroup(g);
    if (v === null) return null;
    groups.push(v);
  }
  if (isCompressed) {
    const fill = 8 - left.length - right.length;
    if (fill < 1) return null;
    for (let i = 0; i < fill; i++) groups.push(0);
  }
  for (const g of right) {
    const v = parseGroup(g);
    if (v === null) return null;
    groups.push(v);
  }
  if (groups.length !== 8) return null;
  return groups;
}

/**
 * 上流URL（カスタムエンドポイント）を検証する（Critical-2 SSRF対策）。
 * https のみ・localhost/ループバック/プライベートIP/*.local/IPv6ローカルを拒否。
 * クエリ/パスは到達許可（API パスは /v1 が付与される）。
 * 注意: WHATWG URL は 10進/16進IP（2130706433 等）を正規化するため、
 * 正規化後の hostname を検査すれば変形IPも捕捉できる。
 */
function validateUpstreamUrl(raw: string): { ok: boolean; error?: string; url?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'URL が指定されていません' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'URL を解析できません' };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: 'https の URL のみ許可されます' };
  }
  // WHATWG URL は変形IPv4（10進/16進/末尾ドット等）を正規化するため、
  // 正規化後の hostname を検査すれば変形IPも捕捉できる。
  let host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase(); // IPv6 の [] を除去
  if (host.endsWith('.')) host = host.slice(0, -1); // 末尾ドット形式（FQDN IP）対策
  if (!host) {
    return { ok: false, error: 'ホスト名が指定されていません' };
  }
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '::' ||
    host === '0.0.0.0' ||
    host.endsWith('.localhost')
  ) {
    return { ok: false, error: 'ローカルアドレスへの接続は許可されません' };
  }
  if (host.endsWith('.local')) {
    return { ok: false, error: 'ローカルアドレスへの接続は許可されません' };
  }
  // IPv6: 8グループに展開してリンクローカル / ユニークローカル / IPv4射影を検査する
  const v6 = parseIPv6Groups(host);
  if (v6) {
    const g0 = v6[0];
    // リンクローカル fe80::/10 と旧サイトローカル fec0::/10
    if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) {
      return { ok: false, error: 'ローカルアドレスへの接続は許可されません' };
    }
    // ユニークローカル fc00::/7（fc00:/fd00: を含む）
    if ((g0 & 0xfe00) === 0xfc00) {
      return { ok: false, error: 'ローカルアドレスへの接続は許可されません' };
    }
    // IPv4射影 ::ffff:0:0/96 → 埋め込みIPv4を通常検査に回す
    if (v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff) {
      const ipv4 = `${(v6[6] >> 8) & 0xff}.${v6[6] & 0xff}.${(v6[7] >> 8) & 0xff}.${v6[7] & 0xff}`;
      if (isPrivateIPv4(ipv4)) {
        return { ok: false, error: 'ローカルアドレスへの接続は許可されません' };
      }
    }
    // 上記以外の IPv6 は公開アドレスとして許可
    return { ok: true, url: url.origin + url.pathname };
  }
  if (isPrivateIPv4(host)) {
    return { ok: false, error: 'プライベートアドレスへの接続は許可されません' };
  }
  // 検証済みの URL のみを返す（CodeQL taint: 呼び出し元はこの url のみを上流転送に使う）
  return { ok: true, url: url.origin + url.pathname };
}

// ── ローカルモデル取得（Ollama / LM Studio）─────────────────────────────────
// デスクトップ（WebView2 / tauri.localhost オリジン）から localhost の
// Ollama / LM Studio を直接 fetch すると CORS でブロックされる。サイドカー
// （bun）経由で取得すればブラウザの CORS 制約を受けない。
//
// 注意: /v1 プロキシ用の validateUpstreamUrl（https のみ・localhost 拒否）とは
// 用途が異なるため、ローカル用の検証関数を別に用意する。こちらは http を許可し、
// ループバック / プライベートIP のみを許可する（クラウドメタデータ等は明示拒否）。

export type LocalModelProvider = 'ollama' | 'lm-studio';

const LOCAL_MODEL_DEFAULT_ENDPOINTS: Record<LocalModelProvider, string> = {
  ollama: 'http://localhost:11434',
  'lm-studio': 'http://localhost:1234/v1',
};

/** ループバック（127.0.0.0/8）またはプライベートIPv4（RFC1918）か。 */
function isLoopbackOrPrivateIPv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts;
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  return false;
}

/** クラウドメタデータ等、明示的に拒否するホスト。 */
const BLOCKED_LOCAL_HOSTS = new Set([
  '169.254.169.254',
  '100.100.100.200',
  '0.0.0.0',
  'metadata.google.internal',
]);

/**
 * ローカルモデル取得用エンドポイントを検証する（SSRF対策）。
 * - スキームは http: / https: のみ
 * - ユーザー情報（user:pass@）を含めない
 * - ホストはループバック（localhost / 127.0.0.0/8 / ::1）または
 *   プライベートIPv4（10/8, 172.16/12, 192.168/16）のみ
 * - クラウドメタデータ（169.254.169.254 等）は明示的に拒否
 * WHATWG URL は変形IPv4（10進/16進）を正規化するため、正規化後の hostname を検査する。
 */
export function validateLocalEndpoint(raw: string): { ok: boolean; error?: string; url?: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: 'URL が指定されていません' };
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, error: 'URL を解析できません' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'http または https の URL のみ許可されます' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'URL にユーザー情報を含めることはできません' };
  }
  let host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase(); // IPv6 の [] を除去
  if (host.endsWith('.')) host = host.slice(0, -1); // 末尾ドット形式（FQDN IP）対策
  if (!host) {
    return { ok: false, error: 'ホスト名が指定されていません' };
  }
  if (BLOCKED_LOCAL_HOSTS.has(host)) {
    return { ok: false, error: 'このホストへの接続は許可されません' };
  }
  const v6 = parseIPv6Groups(host);
  if (v6) {
    // ::1（ループバック）のみ許可。IPv4射影は埋め込みIPv4を検査する。
    const isLoopbackV6 = v6.every((g, i) => (i === 7 ? g === 1 : g === 0));
    if (isLoopbackV6) {
      return { ok: true, url: `${url.origin}${url.pathname}`.replace(/\/+$/, '') };
    }
    const isMapped =
      v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0xffff;
    if (isMapped) {
      const ipv4 = `${(v6[6] >> 8) & 0xff}.${v6[6] & 0xff}.${(v6[7] >> 8) & 0xff}.${v6[7] & 0xff}`;
      if (isLoopbackOrPrivateIPv4(ipv4)) {
        return { ok: true, url: `${url.origin}${url.pathname}`.replace(/\/+$/, '') };
      }
    }
    return { ok: false, error: 'ローカルまたはプライベートアドレスのみ許可されます' };
  }
  if (host === 'localhost') {
    return { ok: true, url: `${url.origin}${url.pathname}`.replace(/\/+$/, '') };
  }
  if (!isLoopbackOrPrivateIPv4(host)) {
    return { ok: false, error: 'ローカルまたはプライベートアドレスのみ許可されます' };
  }
  return { ok: true, url: `${url.origin}${url.pathname}`.replace(/\/+$/, '') };
}

/** 上流レスポンスを最大 maxBytes まで読み取り、超過時は打ち切ってエラーにする。 */
async function readCappedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).length > maxBytes) {
      throw new Error('upstream response too large');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('upstream response too large');
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** provider に応じた上流モデル一覧 URL を組み立てる。 */
function buildLocalModelsUrl(provider: LocalModelProvider, base: string): string {
  const trimmed = base.replace(/\/+$/, '');
  if (provider === 'ollama') {
    return trimmed.endsWith('/api/tags') ? trimmed : `${trimmed}/api/tags`;
  }
  // lm-studio の既定 base は .../v1。既に /v1 で終わる場合は /models のみ付与する。
  return /\/v1$/i.test(trimmed) ? `${trimmed}/models` : `${trimmed}/v1/models`;
}

export type LocalModelsResult =
  | { ok: true; models: string[] }
  | {
      ok: false;
      status: number;
      error: string;
      errorCode: 'INVALID_LOCAL_ENDPOINT' | 'LOCAL_UPSTREAM_FAILED';
    };

const LOCAL_MODELS_MAX_BYTES = 2 * 1024 * 1024;

/**
 * Ollama / LM Studio からモデル一覧を取得する。
 * エンドポイント不正は 400、上流の失敗は 502 を表す結果を返す。
 */
export async function fetchLocalModels(
  provider: LocalModelProvider,
  endpoint?: string,
): Promise<LocalModelsResult> {
  const raw =
    typeof endpoint === 'string' && endpoint.trim()
      ? endpoint
      : LOCAL_MODEL_DEFAULT_ENDPOINTS[provider];
  const check = validateLocalEndpoint(raw);
  if (!check.ok || !check.url) {
    return {
      ok: false,
      status: 400,
      error: check.error || 'Invalid local endpoint',
      errorCode: 'INVALID_LOCAL_ENDPOINT',
    };
  }
  const target = buildLocalModelsUrl(provider, check.url);
  try {
    // codeql[js/request-forgery]
    const upstream = await fetch(target, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
    if (!upstream.ok) {
      return {
        ok: false,
        status: 502,
        error: `Local upstream responded with ${upstream.status}`,
        errorCode: 'LOCAL_UPSTREAM_FAILED',
      };
    }
    const text = await readCappedText(upstream, LOCAL_MODELS_MAX_BYTES);
    const data = JSON.parse(text) as { models?: unknown; data?: unknown };
    const rawModels = provider === 'ollama' ? data.models : data.data;
    const items = Array.isArray(rawModels) ? (rawModels as Array<Record<string, unknown>>) : [];
    const models = items
      .map((m) => (provider === 'ollama' ? m?.name : m?.id))
      .filter((v): v is string => typeof v === 'string' && v.length > 0);
    return { ok: true, models };
  } catch (e) {
    return {
      ok: false,
      status: 502,
      error: e instanceof Error ? e.message : 'Local upstream request failed',
      errorCode: 'LOCAL_UPSTREAM_FAILED',
    };
  }
}

const ALLOWED_SCRIPTS: Record<string, string> = {
  dev: 'vite',
  build: 'tsc -b && vite build',
  preview: 'vite preview',
  'dev:api': 'bun --watch src/server.ts',
  test: 'bun test',
};
const REQUIRED_SCRIPTS = ['dev', 'build', 'preview'] as const;
const OPTIONAL_SCRIPTS = ['dev:api', 'test'] as const;

function checkTemplateScript(
  scripts: unknown,
  name: string,
  expected: string,
): { ok: boolean; error?: string } {
  const value =
    scripts && typeof scripts === 'object'
      ? (scripts as Record<string, unknown>)[name]
      : undefined;
  if (typeof value !== 'string') {
    return { ok: false, error: `missing script: ${name}` };
  }
  if (value !== expected) {
    return { ok: false, error: `script was modified: ${name}` };
  }
  return { ok: true };
}

function validateDevScript(dir: string): { ok: boolean; error?: string } {
  // 深層防御: 呼び出し元は previewDir()/getWorkspaceDir()（検証済み）のみだが、
  // 万一の経路追加に備えて dir が PROJECTS_DIR 配下であることを保険として確認する。
  const resolved = path.resolve(dir);
  const root = path.resolve(PROJECTS_DIR);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    return { ok: false, error: '不正なディレクトリが指定されました' };
  }
  let raw: string;
  try {
    // 検証済みの resolved（PROJECTS_DIR 配下確定済み）からパスを構築する。
    // basename 抽出で構造的にトラバーサル不可能を保証（CodeQL path-injection 対応）。
    const safeDir = path.join(PROJECTS_DIR, path.basename(resolved));
    raw = fs.readFileSync(path.join(safeDir, 'package.json'), 'utf-8');
  } catch {
    return { ok: false, error: 'package.json を読み込めません' };
  }
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'package.json が壊れています' };
  }
  const scripts = (pkg && typeof pkg === 'object' ? (pkg as { scripts?: unknown }).scripts : undefined);
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
    return { ok: false, error: 'missing script: dev' };
  }
  const scriptMap = scripts as Record<string, unknown>;
  for (const name of Object.keys(scriptMap)) {
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_SCRIPTS, name)) {
      return { ok: false, error: `unexpected script: ${name}` };
    }
  }
  for (const name of REQUIRED_SCRIPTS) {
    const check = checkTemplateScript(scriptMap, name, ALLOWED_SCRIPTS[name]);
    if (!check.ok) return check;
  }
  for (const name of OPTIONAL_SCRIPTS) {
    if (Object.prototype.hasOwnProperty.call(scriptMap, name)) {
      const check = checkTemplateScript(scriptMap, name, ALLOWED_SCRIPTS[name]);
      if (!check.ok) return check;
    }
  }
  return { ok: true };
}

export const app: Express = express();

// ── H1: 認証トークン ──────────────────────────────────────────────────────────
// Rust が起動時に生成し DESKSPAWN_AUTH_TOKEN で渡す。外部オリジン（任意の
// Web サイトのタブ）からの無認証アクセスを防ぐ。未設定時は開発モードとみなし
// 警告ログを出して認証をスキップする（bun run server.ts での単体起動用）。
const AUTH_TOKEN = process.env.DESKSPAWN_AUTH_TOKEN || '';
if (!AUTH_TOKEN) {
  console.warn('[sidecar] DESKSPAWN_AUTH_TOKEN not set — running WITHOUT auth (dev mode only!)');
}

// CORS: DeskSpawn の WebView / 開発サーバー オリジンのみ許可。
// 任意オリジン許可（cors() デフォルト）はブラウザタブ攻撃を許すため禁止。
const ALLOWED_ORIGINS: string[] = [
  ...FLOW_HARNESS_ALLOWED_ORIGINS,
  'http://localhost:5178',
  'http://127.0.0.1:5178',
];
app.use(cors({ origin: ALLOWED_ORIGINS }));

// 認証ミドルウェア: X-DeskSpawn-Token ヘッダ必須（トークン設定時）。
// トークンは Rust の IPC（get_sidecar_token）経由でのみ WebView 内 JS が取得でき、
// 外部オリジンの Web ページからは到達できない。
// 注意: bun ランタイムでは `req.headers['x-deskpawn-token']` のブラケットアクセスが
// 効かない（null を返す）ため、Express の req.get() + Object.keys フォールバックを使う。
function getHeader(req: any, name: string): string {
  const viaGet = req.get(name);
  if (typeof viaGet === 'string') return viaGet;
  const lower = name.toLowerCase();
  const keys = Object.keys(req.headers);
  for (const k of keys) {
    if (k.toLowerCase() === lower) {
      const raw = req.headers[k];
      return typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw[0] ?? '') : '';
    }
  }
  return '';
}

app.use((req, res, next) => {
  if (!AUTH_TOKEN) return next(); // dev モード（トークン未設定）
  if (getHeader(req, 'X-DeskSpawn-Token') !== AUTH_TOKEN) {
    res.status(401).json({ error: 'Unauthorized', errorCode: 'UNAUTHORIZED' });
    return;
  }
  next();
});

app.use(express.json({ limit: '10mb' }));

// ── Port resolution with fallback ────────────────────────────────────────────
const DESIRED_PORT = process.env.PORT ? parseInt(process.env.PORT) : 3009;
let ACTUAL_PORT = DESIRED_PORT;

// ── Unhandled error resilience ───────────────────────────────────────────────
// 起動フェーズ（startServer 成功まで）の例外・rejection は握りつぶさず再 throw して、
// 異常な状態のまま起動し続けるのを防ぐ。起動完了後はログのみで継続する。
let serverStarted = false;
process.on('uncaughtException', (err) => {
  console.error('[sidecar] UNCAUGHT EXCEPTION — sidecar continuing:', err);
  if (!serverStarted) throw err;
});
process.on('unhandledRejection', (reason) => {
  console.error('[sidecar] UNHANDLED REJECTION — sidecar continuing:', reason);
  if (!serverStarted) throw reason;
});

// ── Workspace dev server process management ─────────────────────────────────

let workspaceDevProcess: ChildProcess | null = null;
let workspaceDevReady = false;
/** 直近のdev server出力（Viteエラー検出用・上限200行） */
const workspaceDevLog: string[] = [];
const MAX_DEV_LOG_LINES = 200;

/** Viteエラーと判定するパターン（1行単位・webcontainer.ts と同等） */
const VITE_ERROR_PATTERNS: RegExp[] = [
  /✗\s*\[vite\]/,
  /✗\s*Internal server error/,
  /✗\s*\[plugin:/,
  /\[vite\] Internal server error/,
  /Failed to resolve import/,
  /Could not resolve/,
  /Module not found/,
  /✗\s*(?:Error|error)/,
  /error when starting dev server/i,
  /✗\s*Build error/,
];

// ── Project registry helpers ─────────────────────────────────────────────────

interface ProjectMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

function ensureProjectsDir() {
  fs.mkdirSync(PROJECTS_DIR, { recursive: true });
}

function readProjectsJson(): ProjectMeta[] {
  ensureProjectsDir();
  try {
    if (fs.existsSync(PROJECTS_JSON)) {
      const raw = fs.readFileSync(PROJECTS_JSON, 'utf-8');
      return JSON.parse(raw) as ProjectMeta[];
    }
  } catch (e) {
    console.warn('[projects] Failed to read projects.json, starting fresh:', e);
  }
  return [];
}

function saveProjectsJson(projects: ProjectMeta[]) {
  ensureProjectsDir();
  fs.writeFileSync(PROJECTS_JSON, JSON.stringify(projects, null, 2), 'utf-8');
}

function createProjectDir(projectId: string, name: string): string {
  const projectDir = path.join(PROJECTS_DIR, assertNoPathTraversal(projectId, 'projectId'));
  fs.mkdirSync(projectDir, { recursive: true });

  // Copy template files
  if (fs.existsSync(TEMPLATE_DIR)) {
    copyDir(TEMPLATE_DIR, projectDir);
    console.log(`[projects] Copied template to ${projectDir}`);
  } else {
    // Minimal scaffold (fallback)
    fs.mkdirSync(path.join(projectDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'src', 'main.tsx'), `
import React from 'react';
import ReactDOM from 'react-dom/client';

function App() {
  return <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-8">
    <div className="text-center space-y-4">
      <h1 className="text-2xl font-bold">${escapeHtml(name)}</h1>
      <p className="text-muted-foreground">Your new app has been created.</p>
      <p className="text-sm text-muted-foreground">Use the AI chat to build your app.</p>
    </div>
  </div>;
}

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
`);
    fs.writeFileSync(path.join(projectDir, 'index.html'), `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="UTF-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><rect width=%22100%22 height=%22100%22 rx=%2220%22 fill=%22%236366f1%22/><polygon points=%2256,12 20,54 46,54 40,88 78,40 52,40%22 fill=%22white%22/></svg>" /><title>${escapeHtml(name)}</title></head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>`);

    const pkg = {
      name: name.toLowerCase().replace(/\s+/g, '-'),
      private: true, version: '0.1.0', type: 'module',
      scripts: { dev: 'vite', build: 'tsc -b && vite build', preview: 'vite preview' },
      dependencies: {
        react: '^18.3.1', 'react-dom': '^18.3.1',
        clsx: '^2.1.1', 'tailwind-merge': '^2.6.0',
      },
      devDependencies: {
        '@tailwindcss/vite': '^4.3.0', '@types/react': '^18.3.12',
        '@types/react-dom': '^18.3.1', '@vitejs/plugin-react': '^4.3.4',
        tailwindcss: '^4.3.0', typescript: '~5.6.3', vite: '^6.0.0',
      },
    };
    fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify(pkg, null, 2));
    fs.writeFileSync(path.join(projectDir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: {
        target: 'ES2020', module: 'ESNext', moduleResolution: 'bundler',
        jsx: 'react-jsx', strict: true, esModuleInterop: true,
        skipLibCheck: true, forceConsistentCasingInFileNames: true,
        baseUrl: '.', paths: { '@/*': ['./src/*'] },
      }, include: ['src'],
    }, null, 2));
    fs.writeFileSync(path.join(projectDir, 'vite.config.ts'), `
import path from "path";
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [tailwindcss(), react()],
  resolve: { alias: { "@": path.resolve(__dirname, "./src") } },
  server: { port: ${WORKSPACE_DEV_PORT}, strictPort: false, watch: { ignored: ['**/.deskspawn/**'] } },
  css: { transformer: 'lightningcss' },
});
`);
  }

  // Generate IndexedDB storage adapter
  generateStorageAdapterFiles(projectDir);

  // Write project metadata
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(projectDir, 'project.json'), JSON.stringify({
    name, createdAt: now, updatedAt: now,
  }, null, 2));

  return projectDir;
}

/**
 * Generate IndexedDB storage adapter files in src/lib/.
 */
function generateStorageAdapterFiles(projectDir: string) {
  const libDir = path.join(projectDir, 'src', 'lib');
  fs.mkdirSync(libDir, { recursive: true });

  // ── Common interface ──────────────────────────────────────────────
  fs.writeFileSync(path.join(libDir, 'storage.ts'), `// ============================================================
// Storage Adapter Interface
// ============================================================
//
// 全てのデータ保存操作はこのインターフェースを通じて行います。
// 実装は storage-idb.ts (IndexedDB) にあります。
//
// ============================================================

export interface StorageAdapter {
  getAll<T extends { id: string }>(collection: string): Promise<T[]>;
  getById<T extends { id: string }>(collection: string, id: string): Promise<T | null>;
  create<T extends { id: string }>(collection: string, item: Omit<T, 'id' | 'created_at' | 'updated_at'>): Promise<T>;
  update<T extends { id: string }>(collection: string, id: string, item: Partial<Omit<T, 'id'>>): Promise<T>;
  remove(collection: string, id: string): Promise<void>;
  clear(collection: string): Promise<void>;
}

let _instance: StorageAdapter | null = null;

export function getStorage(): StorageAdapter {
  if (!_instance) throw new Error('Storage not initialized. Call initStorage() first.');
  return _instance;
}

export async function initStorage(appId?: string): Promise<StorageAdapter> {
  const { IndexedDBAdapter } = await import('./storage-idb');
  _instance = await IndexedDBAdapter.create(appId);
  return _instance!;
}
`);

  // ── IndexedDB with auto file backup ───────────────────────────────
  fs.writeFileSync(path.join(libDir, 'storage-idb.ts'), `// ============================================================
// IndexedDB Storage Adapter + Auto File Backup
// ============================================================
//
// IndexedDB をプライマリストレージとして使用し、全変更を
// DeskSpawn サイドカー経由でファイルにも書き出します。
// アプリ起動時に IndexedDB が空の場合はバックアップから復元します。
//
// ============================================================

import type { StorageAdapter } from './storage';

export class IndexedDBAdapter implements StorageAdapter {
  private db: IDBDatabase | null = null;
  private dbName: string;

  private constructor(dbName: string) {
    this.dbName = dbName;
  }

  static async create(appId?: string): Promise<IndexedDBAdapter> {
    const name = appId ? \`deskspawn_app_\${appId}\` : 'deskspawn_app';
    const adapter = new IndexedDBAdapter(name);
    await adapter.init();
    return adapter;
  }

  private async init() {
    this.db = await openDB(this.dbName);
    // 起動時: IndexedDB が空ならバックアップから復元
    if (this.db && (await this.isEmpty())) {
      await this.restoreFromBackup();
    }
  }

  private async isEmpty(): Promise<boolean> {
    // Check if any collection exists with data
    const storeNames = Array.from(this.db!.objectStoreNames).filter(n => n !== '_meta');
    for (const name of storeNames) {
      const count = await new Promise<number>((resolve, reject) => {
        const tx = this.db!.transaction(name, 'readonly');
        const req = tx.objectStore(name).count();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      if (count > 0) return false;
    }
    return true;
  }

  private async exportAllCollections(): Promise<Record<string, unknown[]>> {
    const data: Record<string, unknown[]> = {};
    const storeNames = Array.from(this.db!.objectStoreNames).filter(n => n !== '_meta');
    for (const name of storeNames) {
      const items = await new Promise<unknown[]>((resolve, reject) => {
        const tx = this.db!.transaction(name, 'readonly');
        const req = tx.objectStore(name).getAll();
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      data[name] = items;
    }
    return data;
  }

  private async syncBackup(): Promise<void> {
    try {
      const data = await this.exportAllCollections();
      await fetch(BACKUP_URL, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ collections: data }),
      });
    } catch {
      // サイドカーが利用不可でもアプリは動作継続
    }
  }

  private async restoreFromBackup(): Promise<void> {
    try {
      const res = await fetch(BACKUP_URL);
      if (!res.ok) return;
      const { collections } = await res.json();
      if (!collections || typeof collections !== 'object') return;

      for (const [collection, items] of Object.entries(collections)) {
        if (!Array.isArray(items) || items.length === 0) continue;
        await this.ensureCollection(collection);
        const tx = this.db!.transaction(collection, 'readwrite');
        const store = tx.objectStore(collection);
        for (const item of items) {
          store.put(item);
        }
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      }
      console.log(\`[storage] Restored \${Object.keys(collections).length} collections from backup\`);
    } catch {
      // サイドカーが利用不可でもアプリは動作継続
    }
  }

  // ── Private helpers ──────────────────────────────────────────────

  private async ensureCollection(collection: string): Promise<void> {
    const newDb = await ensureCollectionInternal(this.db!, collection);
    if (newDb) this.db = newDb;
  }

  private async mutate<T>(fn: () => Promise<T>): Promise<T> {
    const result = await fn();
    this.syncBackup(); // fire-and-forget: 変更のたびにファイルバックアップ
    return result;
  }

  // ── StorageAdapter implementation ─────────────────────────────────

  async getAll<T extends { id: string }>(collection: string): Promise<T[]> {
    await this.ensureCollection(collection);
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(collection, 'readonly');
      const req = tx.objectStore(collection).getAll();
      req.onsuccess = () => resolve(req.result as T[]);
      req.onerror = () => reject(req.error);
    });
  }

  async getById<T extends { id: string }>(collection: string, id: string): Promise<T | null> {
    await this.ensureCollection(collection);
    return new Promise((resolve, reject) => {
      const tx = this.db!.transaction(collection, 'readonly');
      const req = tx.objectStore(collection).get(id);
      req.onsuccess = () => resolve((req.result as T) || null);
      req.onerror = () => reject(req.error);
    });
  }

  async create<T extends { id: string }>(collection: string, item: Omit<T, 'id' | 'created_at' | 'updated_at'>): Promise<T> {
    return this.mutate(async () => {
      await this.ensureCollection(collection);
      const now = new Date().toISOString();
      const doc = { ...item, id: crypto.randomUUID(), created_at: now, updated_at: now };
      return new Promise<T>((resolve, reject) => {
        const tx = this.db!.transaction(collection, 'readwrite');
        const req = tx.objectStore(collection).add(doc);
        req.onsuccess = () => resolve(doc as unknown as T);
        req.onerror = () => reject(req.error);
      });
    });
  }

  async update<T extends { id: string }>(collection: string, id: string, item: Partial<Omit<T, 'id'>>): Promise<T> {
    return this.mutate(async () => {
      await this.ensureCollection(collection);
      return new Promise<T>((resolve, reject) => {
        const tx = this.db!.transaction(collection, 'readwrite');
        const store = tx.objectStore(collection);
        const getReq = store.get(id);
        getReq.onsuccess = () => {
          const updated = { ...getReq.result, ...item, id, updated_at: new Date().toISOString() };
          const putReq = store.put(updated);
          putReq.onsuccess = () => resolve(updated as T);
          putReq.onerror = () => reject(putReq.error);
        };
        getReq.onerror = () => reject(getReq.error);
      });
    });
  }

  async remove(collection: string, id: string): Promise<void> {
    return this.mutate(async () => {
      await this.ensureCollection(collection);
      return new Promise<void>((resolve, reject) => {
        const tx = this.db!.transaction(collection, 'readwrite');
        const req = tx.objectStore(collection).delete(id);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }

  async clear(collection: string): Promise<void> {
    return this.mutate(async () => {
      await this.ensureCollection(collection);
      return new Promise<void>((resolve, reject) => {
        const tx = this.db!.transaction(collection, 'readwrite');
        const req = tx.objectStore(collection).clear();
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    });
  }
}

// ── Module-level helpers ───────────────────────────────────────────────

function openDB(dbName: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains('_meta')) {
        db.createObjectStore('_meta', { keyPath: 'key' });
      }
    };
    request.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result);
    request.onerror = (event) => reject((event.target as IDBOpenDBRequest).error);
  });
}

async function ensureCollectionInternal(db: IDBDatabase, collection: string): Promise<IDBDatabase | null> {
  if (db.objectStoreNames.contains(collection)) return null;
  return new Promise((resolve, reject) => {
    const version = db.version + 1;
    db.close();
    const request = indexedDB.open(db.name, version);
    request.onupgradeneeded = (event) => {
      const newDb = (event.target as IDBOpenDBRequest).result;
      if (!newDb.objectStoreNames.contains(collection)) {
        newDb.createObjectStore(collection, { keyPath: 'id' });
      }
    };
    request.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result);
    request.onerror = (event) => reject((event.target as IDBOpenDBRequest).error);
  });
}
`);
}


function copyDir(src: string, dst: string) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      if (executors.IGNORED_DIRS.includes(entry.name)) continue;
      copyDir(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

// ── Workspace dev server management ──────────────────────────────────────────

/**
 * Ensure the project's Vite config ignores .deskspawn/ so checkpoint
 * file operations don't trigger unnecessary HMR full-page reloads.
 */
export function patchViteConfigForDotDeskspawn(projectDir: string) {
  const viteConfigPath = path.join(projectDir, 'vite.config.ts');
  try {
    try {
      if (fs.lstatSync(viteConfigPath).isSymbolicLink()) {
        console.warn('[devserver] Refusing to patch symlinked vite.config.ts');
        return;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      console.warn(`[devserver] Failed to inspect vite.config.ts:`, e);
      return;
    }

    const projectRealPath = fs.realpathSync(projectDir);
    const configRealPath = fs.realpathSync(viteConfigPath);
    if (!configRealPath.startsWith(projectRealPath + path.sep)) {
      console.warn('[devserver] Refusing to patch vite.config.ts outside project dir');
      return;
    }

    let content = fs.readFileSync(viteConfigPath, 'utf-8');
    // Only patch if the watch.ignored for .deskspawn is not already present
    if (content.includes('.deskspawn')) return;

    // Add watch.ignored before the closing of the server block.
    // Heuristic: find `strictPort: false` and insert after it.
    const search = 'strictPort: false';
    if (content.includes(search)) {
      const replacement = `${search},\n    watch: { ignored: ['**/.deskspawn/**'] }`;
      content = content.replace(search, replacement);
      writeFileAtomic(projectDir, 'vite.config.ts', content);
      console.log(`[devserver] Patched vite.config.ts to ignore .deskspawn/`);
    }
  } catch (e) {
    console.warn(`[devserver] Failed to patch vite.config.ts:`, e);
  }
}

// ── Windows-aware process tree kill ─────────────────────────────────────────
// Windows では child.kill('SIGTERM') は直接の子（bun.exe）しか殺せず、detached:true で
// 起動した vite 本体（node.exe）は orphan 化する。process.kill(-pid) も Windows では
// 負PIDが無効でthrowするため、必ず platform 分岐して taskkill /T /F を使う。
function killProcessTree(pid: number) {
  if (!pid) return;
  // 自分自身を kill しない防御（netstat/lsof が自分の LISTENING を拾った場合など）
  if (pid === process.pid) {
    console.warn(`[kill] Refusing to kill self (PID ${pid})`);
    return;
  }
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { timeout: 5000, stdio: 'pipe' });
    } else {
      try { process.kill(-pid, 'SIGTERM'); } catch { /* already gone */ }
      try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ }
    }
  } catch {
    // 既に死んでいる/権限なし — 無害
  }
}

/** Parse and validate a PID before any kill; never return our own or an invalid PID. */
function safeKillPid(raw: string | number, label: string): number | null {
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    console.warn(`[${label}] Skipping unparseable PID`);
    return null;
  }
  const pid = Number(text);
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) {
    console.warn(`[${label}] Skipping unsafe PID ${pid}`);
    return null;
  }
  return pid;
}

/** ポートを掴むプロセスを特定してツリーごと殺す。 */
function killPortOwner(port: number, label: string) {
  // Unit tests must never kill a developer's real listeners; require an explicit opt-in.
  if (process.env.VITEST && process.env.DESKSPAWN_ALLOW_PORT_KILL !== '1') return;
  if (process.platform !== 'win32') {
    try {
      const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], {
        encoding: 'utf-8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of out.split(/\r?\n/)) {
        const raw = line.trim();
        if (!raw) continue;
        const pid = safeKillPid(raw, label);
        if (pid === null) continue;
        console.log(`[${label}] Killing orphan PID ${pid} holding port ${port}...`);
        execFileSync('kill', ['-9', String(pid)], { timeout: 3000, stdio: 'ignore' });
      }
    } catch { /* no orphan */ }
    return;
  }
  try {
    // -p tcp を付けると [::1] (IPv6) の LISTENING 行が出力されない → 付けない
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf-8', timeout: 5000 });
    for (const rawPid of findListeningPids(out, [port])) {
      const pid = safeKillPid(rawPid, label);
      if (pid === null) continue;
      console.log(`[${label}] Killing orphan PID ${pid} holding port ${port}...`);
      killProcessTree(pid);
    }
  } catch { /* no orphan */ }
}

/**
 * ポート帯 [start, start+count) を掴むプロセスを一括掃除する。
 *
 * ⚠️ 注意: このポート帯は DeskSpawn 専用とみなして LISTENING 中のプロセスを
 * 無差別に kill する（Windows では orphan 化した vite を特定できないため）。
 * 他アプリが同じポート帯を使っている場合は巻き込まれる可能性がある。
 */
function killPortOwnersInBand(startPort: number, count: number, label: string) {
  // Unit tests must never kill a developer's real listeners; require an explicit opt-in.
  if (process.env.VITEST && process.env.DESKSPAWN_ALLOW_PORT_KILL !== '1') return;
  if (process.platform !== 'win32') {
    for (let p = startPort; p < startPort + count; p++) killPortOwner(p, label);
    return;
  }
  try {
    const out = execFileSync('netstat', ['-ano'], { encoding: 'utf-8', timeout: 5000 });
    const ports = Array.from({ length: count }, (_, i) => startPort + i);
    for (const rawPid of findListeningPids(out, ports)) {
      const pid = safeKillPid(rawPid, label);
      if (pid === null) continue;
      console.log(`[${label}] Killing orphan PID ${pid} holding dev port...`);
      killProcessTree(pid);
    }
  } catch { /* no orphan */ }
}

/** kill後、ポートが応答しなくなるまでポーリング（Windowsは解放にラグがある）。 */
async function waitForPortFree(port: number, timeoutMs = 4000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    let responding = false;
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
      try {
        const res = await fetch(`http://${host}:${port}/`, { signal: AbortSignal.timeout(400) });
        if (res) { responding = true; break; }
      } catch { /* not responding */ }
    }
    if (!responding) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function stopWorkspaceDevServer() {
  if (workspaceDevProcess && workspaceDevProcess.pid) {
    console.log('[devserver] Stopping workspace dev server (tree kill)...');
    killProcessTree(workspaceDevProcess.pid);
  }
  workspaceDevProcess = null;
  workspaceDevReady = false;
}

/**
 * Kill any orphan process that might be holding the workspace dev ports,
 * e.g. from a previous Tauri session that didn't clean up.
 */
function killOrphanDevServer() {
  killPortOwnersInBand(WORKSPACE_DEV_PORT, 6, 'devserver');
}

// ── Generated-app API server (full-stack, ADR-010) ─────────────────────────
// The desktop template includes a Hono backend (src/server.ts, bun:sqlite).
// The sidecar spawns it as a child (default port 4174, auto-fallback up to
// +10) and patches vite.config.ts's /api proxy target to the actual port.

const API_DESIRED_PORT = 4174;
const API_MAX_FALLBACK = 10;
const API_RESTART_BUDGET_MS = 10_000;
let apiProcess: ReturnType<typeof spawn> | null = null;
let apiActualPort = 0;
let apiReady = false;
let apiEntryHash: string | null = null;
let apiRunningDir: string | null = null;
// Dir of the app currently shown in the preview pane; null means no active preview.
// Set by /api/preview/start before installing deps and starting the API server,
// restored on start failure, and cleared only by /api/preview/stop.
// ensureApiServerFresh ignores syncs for any dir other than activePreviewDir.
let activePreviewDir: string | null = null;
// Bumped on stop and on each new preview start so an in-flight API spawn cannot
// adopt a child after the preview lifecycle moved on.
let apiEpoch = 0;

export interface MigrationGateResult {
  pendingMigrations: PendingMigrationSummary;
}

type MigrationInspector = (dir: string) => Promise<PendingMigrationSummary>;
let migrationInspectorOverride: MigrationInspector | null = null;
const approvedMigrationIds = new Map<string, Map<string, string>>();

function migrationSqlHash(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

function clearDirApproval(dir: string): void {
  approvedMigrationIds.delete(path.resolve(dir));
}

export function setMigrationInspectorForTests(fn: MigrationInspector | null): void {
  migrationInspectorOverride = fn;
}

export function resetMigrationGateStateForTests(): void {
  approvedMigrationIds.clear();
}

async function currentPendingSummary(dir: string): Promise<PendingMigrationSummary> {
  if (!fs.existsSync(path.join(dir, 'data', 'app.db'))) {
    return { databaseExists: false, destructive: false, pending: [] };
  }
  try {
    const resolved = path.resolve(dir);
    return migrationInspectorOverride
      ? await migrationInspectorOverride(resolved)
      : await summarizePendingMigrations(resolved, { bunPath: resolveBunPath() });
  } catch {
    return inspectFailedSummary();
  }
}

export async function evaluateMigrationGate(dir: string): Promise<PendingMigrationSummary | null> {
  const resolvedDir = path.resolve(dir);
  if (!fs.existsSync(path.join(resolvedDir, 'data', 'app.db'))) return null;
  const summary = await currentPendingSummary(resolvedDir);
  const approved = approvedMigrationIds.get(resolvedDir);
  const pending = summary.pending.filter((item) => {
    const hash = approved?.get(item.id);
    return hash === undefined || hash !== migrationSqlHash(item.sql);
  });
  if (pending.length === 0) return null;
  return {
    ...summary,
    destructive: pending.some((item) => item.destructive),
    pending,
  };
}

/** Serialize API-server lifecycle operations (start, restart, stop) on one chain. */
let apiQueue: Promise<unknown> = Promise.resolve();
export function enqueueApiOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = apiQueue.then(fn);
  apiQueue = next.catch(() => undefined);
  return next;
}

/** Test-only: set the active preview dir without going through /api/preview/start. */
export function setActivePreviewDirForTests(dir: string | null): void {
  activePreviewDir = dir === null ? null : path.resolve(dir);
}

export type ServerEntryHash =
  | { state: 'ok'; hash: string }
  | { state: 'missing' }
  | { state: 'error'; message: string };

export interface ApiFreshnessResult {
  apiChanged: boolean;
  restarted: boolean;
  stopped: boolean;
  apiPort: number;
  apiError?: string;
  ignored?: boolean;
  needsApproval?: boolean;
  pendingMigrations?: PendingMigrationSummary;
}

/** Inspect src/server.ts once and return a sha256 hash or a typed failure. */
export function serverEntryHash(dir: string): ServerEntryHash {
  const entry = path.join(dir, 'src', 'server.ts');
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(entry);
  } catch (e: any) {
    if (e?.code === 'ENOENT') return { state: 'missing' };
    return { state: 'error', message: `Failed to inspect src/server.ts: ${e?.code || 'unknown error'}` };
  }
  if (stats.isSymbolicLink()) return { state: 'error', message: 'src/server.ts is a symlink' };
  if (!stats.isFile()) return { state: 'error', message: 'src/server.ts is not a regular file' };
  if (stats.size > 2 * 1024 * 1024) {
    return { state: 'error', message: 'src/server.ts exceeds 2 MiB' };
  }
  try {
    return { state: 'ok', hash: createHash('sha256').update(fs.readFileSync(entry)).digest('hex') };
  } catch (e: any) {
    return { state: 'error', message: `Failed to read src/server.ts: ${e?.code || 'unknown error'}` };
  }
}

/** Pure planner: decide whether the tracked API server must stop, start, report an error, or stay as-is. */
export function planApiServerAction(input: {
  dir: string;
  entry: ServerEntryHash;
  runningDir: string | null;
  runningHash: string | null;
  alive: boolean;
}): 'none' | 'stop' | 'start' | 'error' {
  if (input.entry.state === 'error') return 'error';
  if (input.entry.state === 'missing') {
    return input.runningDir === input.dir ? 'stop' : 'none';
  }
  if (
    !input.alive ||
    input.runningDir !== input.dir ||
    input.runningHash !== input.entry.hash
  ) {
    return 'start';
  }
  return 'none';
}

/** Kill the tracked API child and clear its state; does not bump the epoch or touch activePreviewDir. */
function stopApiChild(): void {
  if (apiProcess && apiProcess.pid) {
    console.log('[apiserver] Stopping API server (tree kill)...');
    killProcessTree(apiProcess.pid);
  }
  apiProcess = null;
  apiReady = false;
  apiEntryHash = null;
  apiRunningDir = null;
  apiActualPort = 0;
}

/** Invalidate any in-flight API start and stop the tracked child. */
function stopApiServer(): void {
  apiEpoch++;
  stopApiChild();
}

/** Wait up to timeoutMs for a killed child to report exit/close. */
function waitForChildExit(child: ChildProcess, timeoutMs = 500): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      child.off('exit', done);
      child.off('close', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    child.once('exit', done);
    child.once('close', done);
  });
}

async function stopApiServerAndWait(): Promise<void> {
  const child = apiProcess;
  const pid = child?.pid;
  stopApiServer();
  if (!child || !pid) return;
  await waitForChildExit(child, 1500);
  if (child.exitCode === null && child.signalCode === null && process.platform !== 'win32') {
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    await waitForChildExit(child, 1500);
  }
  if (child.exitCode === null && child.signalCode === null) {
    throw new Error('API server did not stop');
  }
}

/** Patch vite.config.ts's /api proxy target to the actual API port, only when it changes. */
function patchViteConfigApiProxy(dir: string, apiPort: number) {
  const viteConfigPath = path.join(dir, 'vite.config.ts');
  try {
    try {
      if (fs.lstatSync(viteConfigPath).isSymbolicLink()) {
        console.warn('[apiserver] Refusing to patch symlinked vite.config.ts');
        return;
      }
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      console.warn('[apiserver] Failed to inspect vite.config.ts:', e);
      return;
    }

    const projectRealPath = fs.realpathSync(dir);
    const configRealPath = fs.realpathSync(viteConfigPath);
    if (!configRealPath.startsWith(projectRealPath + path.sep)) {
      console.warn('[apiserver] Refusing to patch vite.config.ts outside project dir');
      return;
    }

    const config = fs.readFileSync(viteConfigPath, 'utf-8');
    // Replace any localhost:port in the proxy target block with the real port.
    const updated = config.replace(
      /(target:\s*"http:\/\/localhost:)\d+(")/,
      `$1${apiPort}$2`,
    );
    if (updated === config) return;
    writeFileAtomic(dir, 'vite.config.ts', updated);
    console.log(`[apiserver] vite proxy patched to http://localhost:${apiPort}`);
  } catch (e) {
    console.warn('[apiserver] Failed to patch vite.config.ts:', e);
  }
}

/**
 * Start the generated app's Hono backend (bun src/server.ts) with port
 * fallback: try 4174..4174+10, detect the actual port via HTTP polling.
 * Returns the actual port or 0 on failure.
 */
async function startApiServer(
  dir: string,
  startedHash?: string,
  opts?: { sweepBand?: boolean },
): Promise<number> {
  const previousChild = apiProcess;
  stopApiChild();
  if (previousChild) await waitForChildExit(previousChild, 500);
  const epoch = apiEpoch;
  if (opts?.sweepBand === true) {
    killPortOwnersInBand(API_DESIRED_PORT, API_MAX_FALLBACK + 1, 'apiserver');
  }
  const preSpawnHash =
    startedHash ??
    (() => {
      const entry = serverEntryHash(dir);
      return entry.state === 'ok' ? entry.hash : null;
    })();
  if (preSpawnHash === null) return 0;

  const bun = resolveBunPath();
  if (!bun) throw bunNotFoundError();

  const budgetStart = Date.now();
  for (let attempt = 0; attempt <= API_MAX_FALLBACK; attempt++) {
    const remainingBudgetMs = API_RESTART_BUDGET_MS - (Date.now() - budgetStart);
    if (remainingBudgetMs <= 0) break;
    const port = API_DESIRED_PORT + attempt;
    console.log(`[apiserver] Starting API server on port ${port}...`);
    const child = spawn(bun, ['src/server.ts'], {
      cwd: dir,
      stdio: 'pipe',
      detached: true,
      env: safeChildEnv({ PORT: String(port), NODE_ENV: 'development' }),
    });
    let childAlive = true;
    let spawnError: Error | null = null;
    const settleState = (detail?: number | string | null) => {
      childAlive = false;
      if (apiProcess === child) {
        console.log(`[apiserver] Child terminated (${detail ?? 'unknown'})`);
        apiProcess = null;
        apiEntryHash = null;
        apiRunningDir = null;
        apiActualPort = 0;
        apiReady = false;
      }
    };
    child.stdout?.on('data', (d: Buffer) => console.log(`[apiserver] ${d.toString().trim()}`));
    child.stderr?.on('data', (d: Buffer) => {
      const msg = d.toString();
      console.warn(`[apiserver:err] ${msg.trim()}`);
      // Port-in-use detection: Bun prints EADDRINUSE on stderr.
      if (/EADDRINUSE|Address already in use|listen EADDRINUSE/.test(msg)) {
        child.kill('SIGTERM');
        childAlive = false;
        return;
      }
    });
    child.on('error', (err) => {
      console.error(`[apiserver] Failed to start child: ${err.message}`);
      spawnError = err;
      settleState(err.message);
    });
    child.on('exit', (code, signal) => {
      settleState(code ?? signal);
    });

    // A dead child (EADDRINUSE etc.) must not be adopted even if the port answers.
    const pollAbort = new AbortController();
    const exited = new Promise<boolean>((resolve) =>
      child.once('exit', () => {
        pollAbort.abort();
        resolve(false);
      }),
    );
    const errored = new Promise<boolean>((resolve) =>
      child.once('error', () => {
        pollAbort.abort();
        resolve(false);
      }),
    );
    let ready: boolean;
    try {
      ready = await Promise.race([
        waitForApiPort(port, Math.min(3000, remainingBudgetMs), pollAbort.signal),
        exited,
        errored,
      ]);
    } finally {
      pollAbort.abort();
    }

    if (epoch !== apiEpoch) {
      killProcessTree(child.pid ?? 0);
      await waitForChildExit(child, 500);
      return 0;
    }
    if (spawnError) throw spawnError;
    if (
      ready &&
      childAlive &&
      child.exitCode === null &&
      child.signalCode === null
    ) {
      apiProcess = child;
      apiActualPort = port;
      apiReady = true;
      apiEntryHash = preSpawnHash;
      apiRunningDir = path.resolve(dir);
      console.log(`[apiserver] API server ready at http://localhost:${port}`);
      try {
        patchViteConfigApiProxy(dir, port);
      } catch (e) {
        console.warn('[apiserver] Failed to patch vite.config.ts:', e);
      }
      return port;
    }
    // Not ready — likely port conflict; kill tree, wait for the child to die, then escalate.
    killProcessTree(child.pid ?? 0);
    await waitForChildExit(child, 500);
    if (process.platform !== 'win32' && child.exitCode === null && child.signalCode === null) {
      try { process.kill(-(child.pid ?? 0), 'SIGKILL'); } catch { /* already gone */ }
      try { process.kill(child.pid ?? 0, 'SIGKILL'); } catch { /* already gone */ }
    }
    if (API_RESTART_BUDGET_MS - (Date.now() - budgetStart) <= 0) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  console.error('[apiserver] Failed to start API server after fallback attempts');
  return 0;
}

/**
 * Restart the generated app's API server when src/server.ts changed on disk.
 * Serialized on apiQueue so concurrent syncs observe the recorded hash once the
 * in-flight restart finishes. Best effort: failures are reported in the result.
 */
export async function ensureApiServerFresh(dir: string): Promise<ApiFreshnessResult> {
  const resolvedDir = path.resolve(dir);
  const ignored = (): ApiFreshnessResult => ({
    apiChanged: false,
    restarted: false,
    stopped: false,
    apiPort: apiActualPort,
    ignored: true,
  });
  // Cheap per-caller check: work for another dir must not wait for a restart.
  if (activePreviewDir === null || activePreviewDir !== resolvedDir) return ignored();
  return enqueueApiOp(async (): Promise<ApiFreshnessResult> => {
    // Re-check inside the queue: activePreviewDir may have changed while waiting.
    if (activePreviewDir === null || activePreviewDir !== resolvedDir) return ignored();
    const entry = serverEntryHash(dir);
    const action = planApiServerAction({
      dir: resolvedDir,
      entry,
      runningDir: apiRunningDir,
      runningHash: apiEntryHash,
      alive: apiReady && apiProcess !== null,
    });
    if (action === 'start') {
      const gate = await evaluateMigrationGate(resolvedDir);
      if (gate) {
        await stopApiServerAndWait();
        return {
          apiChanged: true,
          restarted: false,
          stopped: true,
          apiPort: 0,
          needsApproval: true,
          pendingMigrations: gate,
        };
      }
    }
    if (action === 'none') {
      return { apiChanged: false, restarted: false, stopped: false, apiPort: apiActualPort };
    }
    if (action === 'error') {
      return {
        apiChanged: false,
        restarted: false,
        stopped: false,
        apiPort: apiActualPort,
        apiError: entry.state === 'error' ? entry.message : undefined,
      };
    }
    if (action === 'stop') {
      stopApiServer();
      return { apiChanged: true, restarted: false, stopped: true, apiPort: 0 };
    }
    try {
      const port = await startApiServer(dir, entry.state === 'ok' ? entry.hash : undefined);
      if (port === 0) {
        return {
          apiChanged: true,
          restarted: false,
          stopped: false,
          apiPort: apiActualPort,
          apiError: 'API server restart failed',
        };
      }
      return { apiChanged: true, restarted: true, stopped: false, apiPort: port };
    } catch (e: any) {
      console.error('[apiserver] Failed to restart API server:', e);
      const apiError =
        e instanceof Error && e.message === BUN_NOT_FOUND_MESSAGE
          ? BUN_NOT_FOUND_MESSAGE
          : 'API server restart failed';
      return { apiChanged: true, restarted: false, stopped: false, apiPort: apiActualPort, apiError };
    }
  });
}

/** Poll http://localhost:<port>/api/health until ready, timeout, or abort. */
function waitForApiPort(port: number, timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    const handles: {
      timer?: ReturnType<typeof setInterval>;
      deadline?: ReturnType<typeof setTimeout>;
    } = {};
    let onAbort: () => void = () => undefined;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (handles.timer !== undefined) clearInterval(handles.timer);
      if (handles.deadline !== undefined) clearTimeout(handles.deadline);
      signal?.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    onAbort = () => finish(false);
    signal?.addEventListener('abort', onAbort, { once: true });
    const poll = async () => {
      try {
        const res = await fetch(`http://localhost:${port}/api/health`, {
          signal: AbortSignal.timeout(800),
        });
        if (res.ok) {
          finish(true);
          return;
        }
      } catch { /* retry */ }
    };
    void poll();
    handles.timer = setInterval(() => { void poll(); }, 400);
    handles.deadline = setTimeout(() => finish(false), timeoutMs);
  });
}

async function startWorkspaceDevServer(dir: string) {
  // Critical-1: package.json の scripts.dev が "vite" 以外（例: AI が書き換えた任意コード）なら
  // 起動しない。エラーは呼び出し元の try/catch で 500 系応答になる（内容にパスは含めない）。
  const devCheck = validateDevScript(dir);
  if (!devCheck.ok) {
    throw new Error(`[sidecar] ${devCheck.error || 'dev script validation failed'}`);
  }
  stopWorkspaceDevServer();
  killOrphanDevServer();
  const bun = resolveBunPath();
  if (!bun) throw bunNotFoundError();
  // Windows は taskkill 後のポート解放にラグがある → 解放を待ってから起動
  await waitForPortFree(WORKSPACE_DEV_PORT);
  // 起動前に既応答ポートをベースライン記録（旧残骸をポーリングで拾わない）
  await recordBaselineDevPorts();

  console.log(`[devserver] Starting dev server in ${dir}...`);
  workspaceDevReady = false;
  // Ensure the project's vite.config.ts ignores .deskspawn/ to prevent
  // unnecessary HMR reloads when checkpoints are created/restored.
  patchViteConfigForDotDeskspawn(dir);
  patchViteConfigForFlowHarness(dir);

  // Host has no npm — use Bun (resolveBunPath() で解決, shell:false).
  // PORT env は vite に効かないため CLI オプションでポートを固定する
  const child = spawn(bun, ['run', 'dev', '--', '--port', String(WORKSPACE_DEV_PORT)], {
    cwd: dir,
    stdio: 'pipe',
    detached: true,
    env: safeChildEnv({ PORT: String(WORKSPACE_DEV_PORT) }),
  });

  workspaceDevProcess = child;

  // チャンク分割で行が分断されても確実にパースするための行バッファ
  let devLineBuf = '';
  child.stdout?.on('data', (data: Buffer) => {
    devLineBuf += data.toString();
    const lines = devLineBuf.split('\n');
    devLineBuf = lines.pop() || ''; // 最後の不完全行は次チャンクへ持ち越し
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      // 直近出力をバッファ（Viteエラー検出用）
      workspaceDevLog.push(line);
      if (workspaceDevLog.length > MAX_DEV_LOG_LINES) workspaceDevLog.shift();
      console.log(`[devserver] ${line}`);
      // Parse actual port from Vite's "Local:" line, e.g. "➜  Local:   http://localhost:5174/"
      const portMatch = line.match(/Local:\s+https?:\/\/localhost:(\d+)/);
      if (portMatch) {
        const parsedPort = parseInt(portMatch[1], 10);
        if (!isNaN(parsedPort)) {
          workspaceDevActualPort = parsedPort;
          console.log(`[devserver] Detected actual port: ${parsedPort}`);
        }
        workspaceDevReady = true;
        console.log('[devserver] Workspace dev server is ready');
      }
    }
  });

  child.stderr?.on('data', (data: Buffer) => {
    console.warn(`[devserver:err] ${data.toString().trim()}`);
  });

  child.on('exit', (code) => {
    console.log(`[devserver] Exited with code ${code}`);
    workspaceDevReady = false;
    if (workspaceDevProcess === child) {
      workspaceDevProcess = null;
    }
  });

  child.on('error', (err) => {
    console.error(`[devserver] Failed to start: ${err.message}`);
    workspaceDevReady = false;
    workspaceDevProcess = null;
  });
}

/**
 * bun install はグローバルキャッシュ（%USERPROFILE%\.bun）を共有するため、
 * 並行実行するとロック競合で失敗する（実績 2026-08-12: アプリ連続作成時に
 * 「npm install exited with code 1」が発生）。直列キューで同時実行を防ぐ。
 */
const enqueueInstall = createSerialQueue();

/** install 本体（直列キュー経由で呼ばれる）。失敗時は一度だけリトライする。 */
async function runInstall(dir: string): Promise<void> {
  try {
    await spawnInstall(dir);
  } catch (e) {
    console.warn(`[projects] install failed, retrying once: ${e instanceof Error ? e.message : e}`);
    await spawnInstall(dir);
  }
}

function spawnInstall(dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const bun = resolveBunPath();
    if (!bun) {
      reject(bunNotFoundError());
      return;
    }
    console.log(`[projects] Installing dependencies in ${dir}...`);
    // Host has no npm — use Bun (resolveBunPath() で解決, shell:false).
    const child = spawn(bun, ['install', '--ignore-scripts'], {
      cwd: dir,
      stdio: 'pipe',
    });
    let output = '';
    child.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { output += d.toString(); });
    child.on('exit', (code) => {
      if (code === 0) {
        console.log('[projects] Dependencies installed');
        resolve();
      } else {
        reject(new Error(`npm install exited with code ${code}: ${output.slice(-200)}`));
      }
    });
    child.on('error', reject);
  });
}

function installDeps(dir: string): Promise<void> {
  return enqueueInstall(() => runInstall(dir));
}

// ── Project Management Endpoints ─────────────────────────────────────────────

// List all projects
app.get('/projects/list', (_req, res) => {
  try {
    const projects = readProjectsJson();
    res.json({ projects });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// Create new project
app.post('/projects/new', async (req, res) => {
  try {
    const { name } = req.body;
    if (!name || typeof name !== 'string') {
      res.status(400).json({ error: 'Project name is required', errorCode: 'PROJECT_NAME_REQUIRED' });
      return;
    }
    if (name.length > 100) {
      res.status(400).json({ error: 'Project name must be 100 characters or less', errorCode: 'PROJECT_NAME_TOO_LONG' });
      return;
    }

    const projectId = crypto.randomUUID();
    const now = new Date().toISOString();
    const projectMeta: ProjectMeta = {
      id: projectId,
      name: name.trim(),
      createdAt: now,
      updatedAt: now,
    };

    // Create project directory
    const projectDir = createProjectDir(projectId, projectMeta.name);

    // Register in registry
    const projects = readProjectsJson();
    projects.push(projectMeta);
    saveProjectsJson(projects);

    // Switch workspace to new project
    executors.setWorkspaceDir(projectDir);

    // Kill old dev server while npm install runs
    stopWorkspaceDevServer();

    // Install deps and start dev server
    installDeps(projectDir)
      .then(async () => {
        startWorkspaceDevServer(projectDir);
        // Create initial checkpoint
        try {
          await executors.createCheckpoint(projectDir, 'initial');
          console.log('[projects] Initial checkpoint created');
        } catch (e) {
          console.warn('[projects] Failed to create initial checkpoint:', e);
        }
      })
      .catch((e) => console.error('[projects] Failed to setup:', e));

    res.json({ project: projectMeta, projects });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// Switch to an existing project
app.post('/projects/switch', (req, res) => {
  try {
    const { projectId } = req.body;
    if (!projectId) {
      res.status(400).json({ error: 'projectId is required', errorCode: 'PROJECT_ID_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(projectId)) {
      res.status(400).json({ error: 'Invalid projectId', errorCode: 'INVALID_PROJECT_ID' });
      return;
    }

    const projects = readProjectsJson();
    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      res.status(404).json({ error: 'Project not found', errorCode: 'PROJECT_NOT_FOUND' });
      return;
    }

    const projectDir = previewDir(projectId);
    if (!fs.existsSync(projectDir)) {
      res.status(404).json({ error: 'Project directory not found', errorCode: 'PROJECT_DIR_NOT_FOUND' });
      return;
    }

    // Update metadata
    project.updatedAt = new Date().toISOString();
    saveProjectsJson(projects);

    // Switch workspace
    executors.setWorkspaceDir(projectDir);

    startWorkspaceDevServer(projectDir);

    res.json({ project, projects });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// ── Checkpoints (real files under <app>/.deskspawn/checkpoints/) ─────────────
// Desktop persistence for the frontend checkpoint system. Previously the
// frontend wrote full file snapshots into WebView IndexedDB on every AI run
// (web-storage audit 2026-08-12) — now the sidecar owns them as real files.

function resolveAppDir(appId: string): string {
  // High-1: パストラバーサル防御。path.join に渡す前に ID 形式を検証する。
  // エンドポイント側でも 400 で事前拒否するが、ここは全コールサイト共通の最終防壁。
  if (!validateAppIdLike(appId)) {
    throw new Error('[sidecar] Invalid appId');
  }
  return path.join(PROJECTS_DIR, assertNoPathTraversal(appId, 'appId'));
}

// Create a checkpoint for an app
app.post('/api/checkpoints', async (req, res) => {
  try {
    const { appId, checkpointId } = req.body || {};
    if (!appId) {
      res.status(400).json({ error: 'appId is required', errorCode: 'APP_ID_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    const dir = resolveAppDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(404).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    if (checkpointId && !validateCheckpointId(checkpointId)) {
      res.status(400).json({ error: 'Invalid checkpointId', errorCode: 'INVALID_CHECKPOINT_ID' });
      return;
    }
    const id = await executors.createCheckpoint(dir, checkpointId);
    res.json({ id });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'CHECKPOINT_CREATE_FAILED' });
  }
});

// Restore an app from a checkpoint
app.post('/api/checkpoints/restore', async (req, res) => {
  try {
    const { appId, checkpointId, restoreDb, restoreCode } = req.body || {};
    if (!appId || !checkpointId) {
      res.status(400).json({ error: 'appId and checkpointId are required', errorCode: 'PARAMS_REQUIRED' });
      return;
    }
    if (restoreDb !== undefined && typeof restoreDb !== 'boolean') {
      res.status(400).json({ error: 'Invalid restoreDb', errorCode: 'INVALID_RESTORE_DB' });
      return;
    }
    if (restoreCode !== undefined && typeof restoreCode !== 'boolean') {
      res.status(400).json({ error: 'Invalid restoreCode', errorCode: 'INVALID_RESTORE_CODE' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    if (!validateCheckpointId(checkpointId)) {
      res.status(400).json({ error: 'Invalid checkpointId', errorCode: 'INVALID_CHECKPOINT_ID' });
      return;
    }
    const dir = resolveAppDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(404).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    const result = restoreCode === false
      ? await executors.evaluateCheckpointDb(dir, checkpointId)
      : await executors.restoreCheckpoint(dir, checkpointId);
    if (restoreCode !== false) patchViteConfigForFlowHarness(dir);
    if (result.dbState !== 'diverged' || restoreDb !== true) {
      res.json({ ok: true, ...result });
      return;
    }
    if (!result.snapshotAvailable) {
      res.status(409).json({
        error: 'Checkpoint DB snapshot not found',
        errorCode: 'CHECKPOINT_DB_SNAPSHOT_MISSING',
      });
      return;
    }
    await enqueueApiOp(async () => {
      await stopApiServerAndWait();
      await executors.applyCheckpointDbRestore(dir, checkpointId);
      clearDirApproval(dir);
    });
    res.json({ ok: true, ...result, dbRestored: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'CHECKPOINT_RESTORE_FAILED' });
  }
});

// List checkpoints for an app (newest first)
app.get('/api/checkpoints', (req, res) => {
  try {
    const appId = String(req.query.appId || '');
    if (!appId) {
      res.status(400).json({ error: 'appId is required', errorCode: 'APP_ID_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    const dir = resolveAppDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(404).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    const checkpoints = executors.listCheckpoints(dir);
    res.json({ checkpoints });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'CHECKPOINT_LIST_FAILED' });
  }
});

// Delete checkpoints newer than keepId (keep from keepId and older)
app.post('/api/checkpoints/delete-after', (req, res) => {
  try {
    const { appId, keepId } = req.body || {};
    if (!appId || !keepId) {
      res.status(400).json({ error: 'appId and keepId are required', errorCode: 'PARAMS_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    if (!validateCheckpointId(keepId)) {
      res.status(400).json({ error: 'Invalid keepId', errorCode: 'INVALID_CHECKPOINT_ID' });
      return;
    }
    const dir = resolveAppDir(appId);
    executors.deleteCheckpointsAfter(dir, keepId);
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'CHECKPOINT_DELETE_AFTER_FAILED' });
  }
});

// Delete ALL checkpoints for an app (app deletion)
app.delete('/api/checkpoints', (req, res) => {
  try {
    const appId = String(req.query.appId || '');
    if (!appId) {
      res.status(400).json({ error: 'appId is required', errorCode: 'APP_ID_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    const checkpointsDir = path.join(resolveAppDir(appId), '.deskspawn', 'checkpoints');
    if (fs.existsSync(checkpointsDir)) {
      fs.rmSync(checkpointsDir, { recursive: true, force: true });
    }
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'CHECKPOINT_DELETE_ALL_FAILED' });
  }
});

const BACKUP_FILE_NAME_RE = /^[A-Za-z0-9._-]+\.db$/;

app.get('/api/db/backups', (req, res) => {
  try {
    const appId = String(req.query.appId || '');
    if (!appId) {
      res.status(400).json({ error: 'appId is required', errorCode: 'APP_ID_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    const dir = resolveAppDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(404).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    const backupsDir = path.join(dir, '.deskspawn', 'db-backups');
    if (!fs.existsSync(backupsDir)) {
      res.json({ backups: [] });
      return;
    }
    const backups = fs.readdirSync(backupsDir)
      .map((fileName) => ({ fileName, stats: fs.lstatSync(path.join(backupsDir, fileName)) }))
      .filter(({ fileName, stats }) => stats.isFile() && fileName.endsWith('.db'))
      .map(({ fileName, stats }) => ({
        fileName,
        sizeBytes: stats.size,
        modifiedAt: stats.mtime.toISOString(),
      }))
      .sort((a, b) => (a.fileName < b.fileName ? 1 : a.fileName > b.fileName ? -1 : 0));
    res.json({ backups });
  } catch {
    res.status(500).json({ error: 'Failed to list DB backups', errorCode: 'DB_BACKUPS_LIST_FAILED' });
  }
});

app.post('/api/db/backups/restore', async (req, res) => {
  try {
    const { appId, fileName } = req.body || {};
    if (!appId || !fileName) {
      res.status(400).json({ error: 'appId and fileName are required', errorCode: 'PARAMS_REQUIRED' });
      return;
    }
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    if (
      typeof fileName !== 'string' ||
      fileName.includes('..') ||
      !BACKUP_FILE_NAME_RE.test(fileName)
    ) {
      res.status(400).json({ error: 'Invalid backup fileName', errorCode: 'INVALID_BACKUP_FILE_NAME' });
      return;
    }
    const dir = resolveAppDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(404).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    const backupsDir = path.join(dir, '.deskspawn', 'db-backups');
    const resolvedBackupsDir = path.resolve(backupsDir);
    const sourcePath = path.resolve(path.join(backupsDir, fileName));
    if (path.dirname(sourcePath) !== resolvedBackupsDir) {
      res.status(400).json({ error: 'Invalid backup fileName', errorCode: 'INVALID_BACKUP_FILE_NAME' });
      return;
    }
    let sourceStats: fs.Stats;
    try {
      sourceStats = fs.lstatSync(sourcePath);
    } catch {
      res.status(404).json({ error: 'Backup file not found', errorCode: 'BACKUP_NOT_FOUND' });
      return;
    }
    if (!sourceStats.isFile()) {
      res.status(400).json({ error: 'Invalid backup fileName', errorCode: 'INVALID_BACKUP_FILE_NAME' });
      return;
    }

    await enqueueApiOp(async () => {
      await stopApiServerAndWait();
      const dataDir = path.join(dir, 'data');
      const dbPath = path.join(dataDir, 'app.db');
      fs.mkdirSync(dataDir, { recursive: true });
      const tempPath = path.join(dataDir, `app.db.restore-${crypto.randomBytes(6).toString('hex')}.tmp`);
      try {
        if (fs.existsSync(dbPath)) {
          fs.mkdirSync(backupsDir, { recursive: true });
          let stampMs = Date.now();
          let backupName = `${new Date(stampMs).toISOString().replace(/[:.]/g, '-')}-pre-restore.db`;
          let backupPath = path.join(backupsDir, backupName);
          while (fs.existsSync(backupPath)) {
            stampMs += 1;
            backupName = `${new Date(stampMs).toISOString().replace(/[:.]/g, '-')}-pre-restore.db`;
            backupPath = path.join(backupsDir, backupName);
          }
          await executors.createPreRestoreBackup(dbPath, backupsDir, backupName);
          executors.pruneBackupsWithSiblings(backupsDir, 5, fileName);
        }
        fs.copyFileSync(sourcePath, tempPath);
        fs.copyFileSync(tempPath, dbPath);
        for (const suffix of ['-wal', '-shm']) {
          const sidecarPath = dbPath + suffix;
          if (fs.existsSync(sidecarPath)) fs.rmSync(sidecarPath, { force: true });
        }
      } finally {
        fs.rmSync(tempPath, { force: true });
      }
      clearDirApproval(dir);
    });

    res.json({ restored: true, fileName });
  } catch {
    res.status(500).json({ error: 'Failed to restore DB backup', errorCode: 'DB_BACKUP_RESTORE_FAILED' });
  }
});

// Delete a project
app.delete('/projects/:id', (req, res) => {
  try {
    const { id } = req.params;

    if (!validateAppIdLike(id)) {
      res.status(400).json({ error: 'Invalid project id', errorCode: 'INVALID_PROJECT_ID' });
      return;
    }

    const projects = readProjectsJson();
    const projectIndex = projects.findIndex((p) => p.id === id);

    if (projectIndex === -1) {
      res.status(404).json({ error: 'Project not found', errorCode: 'PROJECT_NOT_FOUND' });
      return;
    }

    // Don't allow deleting the currently active project
    const workspaceDir = executors.getWorkspaceDir();
    if (path.basename(workspaceDir) === id) {
      res.status(400).json({ error: 'Cannot delete the currently active project. Switch to a different project first.', errorCode: 'PROJECT_DELETE_ACTIVE' });
      return;
    }

    // Remove from registry
    projects.splice(projectIndex, 1);
    saveProjectsJson(projects);

    // Delete project directory
    const projectDir = previewDir(id);
    if (fs.existsSync(projectDir)) {
      fs.rmSync(projectDir, { recursive: true, force: true });
      console.log(`[projects] Deleted project directory: ${projectDir}`);
    }

    res.json({ success: true, projects });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// Get current project info
app.get('/projects/current', (_req, res) => {
  const workspaceDir = executors.getWorkspaceDir();
  const projectJsonPath = path.join(workspaceDir, 'project.json');
  let project: ProjectMeta | null = null;

  if (fs.existsSync(projectJsonPath)) {
    try {
      const raw = fs.readFileSync(projectJsonPath, 'utf-8');
      const meta = JSON.parse(raw);
      const projects = readProjectsJson();
      project = projects.find((p) => p.id === path.basename(workspaceDir)) || null;
      if (project && meta.name) project.name = meta.name;
    } catch {}
  }

  res.json({
    project,
    workspaceDir,
    devServerReady: workspaceDevReady,
  });
});

// Check if workspace dev server is ready
// ── File listing and reading ────────────────────────────────────────────────

app.get('/projects/files', async (_req, res) => {
  try {
    const files = await executors.listFiles();
    res.json({ files });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

app.get('/projects/file', async (req, res) => {
  try {
    const filePath = req.query.path as string;
    if (!filePath) {
      res.status(400).json({ error: 'path query parameter is required', errorCode: 'PATH_REQUIRED' });
      return;
    }
    const content = await executors.readFile(filePath);
    res.json({ path: filePath, content });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// ── Project readiness ─────────────────────────────────────────────────────

app.get('/projects/ready', (_req, res) => {
  res.json({
    ready: workspaceDevReady,
    workspaceDir: executors.getWorkspaceDir(),
    port: workspaceDevActualPort,
  });
});

// ── Checkpoint endpoints ───────────────────────────────────────────────────────

app.post('/projects/checkpoint', async (_req, res) => {
  try {
    const workspaceDir = executors.getWorkspaceDir();
    const id = await executors.createCheckpoint(workspaceDir);
    res.json({ id });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

app.post('/projects/restore', async (req, res) => {
  try {
    const { checkpointId, restoreDb } = req.body || {};
    if (!checkpointId) {
      res.status(400).json({ error: 'checkpointId is required', errorCode: 'CHECKPOINT_ID_REQUIRED' });
      return;
    }
    if (restoreDb !== undefined && typeof restoreDb !== 'boolean') {
      res.status(400).json({ error: 'Invalid restoreDb', errorCode: 'INVALID_RESTORE_DB' });
      return;
    }
    if (!validateCheckpointId(checkpointId)) {
      res.status(400).json({ error: 'Invalid checkpointId', errorCode: 'INVALID_CHECKPOINT_ID' });
      return;
    }
    const workspaceDir = executors.getWorkspaceDir();
    const result = await executors.restoreCheckpoint(workspaceDir, checkpointId);
    if (result.dbState === 'diverged' && restoreDb !== true) {
      res.json({ success: false, needsDataChoice: true, ...result });
      return;
    }
    if (result.dbState === 'diverged' && restoreDb === true) {
      if (!result.snapshotAvailable) {
        res.status(409).json({
          error: 'Checkpoint DB snapshot not found',
          errorCode: 'CHECKPOINT_DB_SNAPSHOT_MISSING',
        });
        return;
      }
      await enqueueApiOp(async () => {
        await stopApiServerAndWait();
        await executors.applyCheckpointDbRestore(workspaceDir, checkpointId);
        clearDirApproval(workspaceDir);
      });
      stopWorkspaceDevServer();
      startWorkspaceDevServer(workspaceDir);
      res.json({ success: true, ...result, dbRestored: true });
      return;
    }
    stopWorkspaceDevServer();
    startWorkspaceDevServer(workspaceDir);
    res.json({ success: true, ...result });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

app.get('/projects/checkpoints', (_req, res) => {
  try {
    const workspaceDir = executors.getWorkspaceDir();
    const checkpoints = executors.listCheckpoints(workspaceDir);
    // Return chronologically (oldest first) for frontend navigation
    checkpoints.reverse();
    res.json({ checkpoints });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

app.post('/projects/checkpoints/cleanup', (req, res) => {
  try {
    const { keepCheckpointId } = req.body;
    if (!keepCheckpointId) {
      res.status(400).json({ error: 'keepCheckpointId is required', errorCode: 'KEEP_CHECKPOINT_ID_REQUIRED' });
      return;
    }
    const workspaceDir = executors.getWorkspaceDir();
    executors.deleteCheckpointsAfter(workspaceDir, keepCheckpointId);
    const remaining = executors.listCheckpoints(workspaceDir).reverse();
    res.json({ checkpoints: remaining });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// ── Chat history persistence (survives page reload) ──────────────────────────

const CHAT_HISTORY_FILENAME = 'chat-history.json';

/** Read chat history from the current project's .deskspawn directory. */
app.get('/chat/history', (_req, res) => {
  try {
    const workspaceDir = executors.getWorkspaceDir();
    const historyPath = path.join(workspaceDir, '.deskspawn', CHAT_HISTORY_FILENAME);
    if (fs.existsSync(historyPath)) {
      const raw = fs.readFileSync(historyPath, 'utf-8');
      const messages = JSON.parse(raw);
      res.json({ messages });
    } else {
      res.json({ messages: [] });
    }
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

/** Persist chat history to the current project's .deskspawn directory. */
app.post('/chat/history', (req, res) => {
  try {
    const { messages } = req.body;
    if (!Array.isArray(messages)) {
      res.status(400).json({ error: 'messages array is required', errorCode: 'MESSAGES_REQUIRED' });
      return;
    }
    const workspaceDir = executors.getWorkspaceDir();
    const deskspawnDir = path.join(workspaceDir, '.deskspawn');
    fs.mkdirSync(deskspawnDir, { recursive: true });
    const historyPath = path.join(deskspawnDir, CHAT_HISTORY_FILENAME);
    fs.writeFileSync(historyPath, JSON.stringify(messages), 'utf-8');
    res.json({ success: true, count: messages.length });
  } catch (e: any) {
    res.status(500).json({ error: e.message, errorCode: 'INTERNAL_ERROR' });
  }
});

// ── API key management (from Rust backend + frontend config sync) ─────────────

/** API key held in process memory (set via POST /api/config). */
let storedApiKey: string | undefined;

/** Custom endpoint held in process memory (set via POST /api/config). */
let storedCustomEndpoint: string | undefined;

/**
 * Receive API key / custom endpoint from the Rust backend (after keychain save
 * or on startup) and from the frontend config sync (useAppStore
 * pushAiConfigToSidecar — H1: デスクトップの AI 設定をサイドカーへ push して
 * NO_UPSTREAM / 401 を防ぐ)。
 * The key is stored only in process memory — never written to disk.
 * This endpoint is protected by the X-DeskSpawn-Token auth middleware above,
 * so only the WebView (via Rust IPC token) can reach it.
 */
app.post('/api/config', (req, res) => {
  const { apiKey, customEndpoint } = req.body || {};
  if (typeof apiKey === 'string') {
    storedApiKey = apiKey;
    console.log('[api/config] API key updated in sidecar memory');
  }
  if (typeof customEndpoint === 'string') {
    // Critical-2: SSRF 対策。https かつ非ローカル/非プライベートの URL のみ設定可能。
    // 空文字は「カスタムエンドポイント解除」として扱う（従来の NO_UPSTREAM 遷移を維持）。
    if (customEndpoint.trim() === '') {
      storedCustomEndpoint = undefined;
      console.log('[api/config] custom endpoint cleared');
    } else if (customEndpoint.trim() !== storedCustomEndpoint) {
      const check = validateUpstreamUrl(customEndpoint);
      if (!check.ok) {
        res.status(400).json({ error: check.error || 'Invalid custom endpoint', errorCode: 'INVALID_ENDPOINT' });
        return;
      }
      // 検証済みかつ正規化された URL のみを保持する（SSRF 対策・CodeQL taint 対応）
      storedCustomEndpoint = check.url ?? customEndpoint;
      console.log('[api/config] custom endpoint updated in sidecar memory');
    }
  }
  if (typeof apiKey === 'string' || typeof customEndpoint === 'string') {
    res.json({ success: true });
  } else {
    res.status(400).json({ error: 'apiKey or customEndpoint string required', errorCode: 'CONFIG_REQUIRED' });
  }
});

// ── ローカルモデル一覧（Ollama / LM Studio）─────────────────────────────────
// WebView からの CORS 制約を避けるため、サイドカーがローカルサーバーへ中継する。
app.post('/api/local-models', async (req, res) => {
  const provider = req.body?.provider;
  if (provider !== 'ollama' && provider !== 'lm-studio') {
    res.status(400).json({
      error: 'provider must be "ollama" or "lm-studio"',
      errorCode: 'INVALID_LOCAL_ENDPOINT',
    });
    return;
  }
  const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : undefined;
  const result = await fetchLocalModels(provider, endpoint);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error, errorCode: result.errorCode });
    return;
  }
  res.json({ models: result.models });
});

// ── OpenAI互換プロキシ (/v1/*) ──────────────────────────────────────────────
// デスクトップ(WebView2)からはCORSで直接呼べないカスタムエンドポイントを中継する。
// フロントエンドは baseURL=http://localhost:<sidecar待受ポート>/v1 を指定する
// （実際のポートはフォールバックで変わりうるため、起動後に sidecar-ready:<port> を参照）。
// 上流エンドポイントは Rust が POST /api/config で設定した storedCustomEndpoint
// のみを使用する（H1: x-upstream ヘッダによる任意転送は SSRF リスクのため廃止）。
// キーは保存済みキー（storedApiKey）を優先し、無ければリクエストの Authorization を使用。
// クエリ文字列（例: ?model=xxx）も上流へそのまま転送する。
//
// SSRF対策（Critical-2・2026-08-28）:
//  - 転送先は validateUpstreamUrl（https必須・localhost/private/metadata拒否）を通過した
//    storedCustomEndpoint のみ（設定時+転送直前の2重検証）
//  - 転送パスは OpenAI 互換 API の既知パスのみ許可（任意パス転送を遮断）
//  - fetch 直前にも URL をパースし直して https + ホスト検証 + パス許可リストを再確認
// 実機再攻撃（2026-08-28）で localhost / プライベートIP / 不正パスが 400 で
// ブロックされることを確認済み。
// 上流に転送してよい OpenAI 互換 API パス（/v1 マウント内・クエリ/フラグメント除く）。
const ALLOWED_UPSTREAM_PATHS = new Set([
  '/chat/completions',
  '/completions',
  '/embeddings',
  '/models',
  '/responses',
  '/moderations',
  '/audio/transcriptions',
  '/audio/speech',
  '/images/generations',
  '/images/edits',
]);
/**
 * 検証済み上流URLへのfetch専用ラッパー（SSRF対策の最終ゲート）。
 * - 呼び出し元は validateUpstreamUrl + パス許可リスト + ホスト一致検証を通過した
 *   URL オブジェクトのみを渡す（Critical-2・2026-08-28）
 * - ここでも https + 非ローカルホストを最終確認してから接続する
 * - これは意図的なデザイン: カスタムエンドポイントへのプロキシは製品機能であり、
 *   接続先が安全であることをレイヤーごとに保証する
 */
/** 上流のレスポンスヘッダ受信までの上限（ボディ読み取りには適用しない）。 */
const UPSTREAM_HEADER_TIMEOUT_MS = 30_000;
/** SSE ストリームでチャンク間に許容する無通信時間。 */
const SSE_IDLE_TIMEOUT_MS = 120_000;

/**
 * fetch を「ヘッダ受信まで」のタイムアウト付きで実行する共通ヘルパー。
 * AbortSignal.timeout() はボディ読了までタイマーが生き続け SSE を途中で切ってしまうため、
 * fetch が解決した時点でタイマーを解除する（ボディ読取には適用しない）。
 *
 * /v1（公開 https 上流）と /local/v1（ローカル上流）の両プロキシで共有する。
 */
async function fetchWithHeaderTimeout(
  url: URL,
  init: RequestInit,
  controller: AbortController = new AbortController(),
  headerTimeoutMs: number = UPSTREAM_HEADER_TIMEOUT_MS,
): Promise<Response> {
  const headerTimer = setTimeout(
    () => controller.abort(new Error('upstream headers timeout')),
    headerTimeoutMs,
  );
  try {
    // codeql[js/request-forgery]
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(headerTimer);
  }
}

export async function fetchUpstreamVerified(
  url: URL,
  init: RequestInit,
  controller: AbortController = new AbortController(),
  headerTimeoutMs: number = UPSTREAM_HEADER_TIMEOUT_MS,
): Promise<Response> {
  // 最終ゲート: この関数には検証済み URL しか渡らない設計だが、万一の経路追加に備えて
  // ここでも https / 非ローカルホストを再確認する（allow-list: 定数ホスト集合は無く、
  // 検証関数で絞り込まれた値のみを受け付ける）。
  if (url.protocol !== 'https:') {
    throw new Error('blocked: https only');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    isPrivateIPv4(host)
  ) {
    throw new Error('blocked: local/private address');
  }
  return fetchWithHeaderTimeout(url, init, controller, headerTimeoutMs);
}

/**
 * SSE ストリームをチャンク間のアイドルタイムアウト付きで転送する。
 * 無通信が idleTimeoutMs を超えたら reader.cancel() して終了する。
 */
export async function pumpStreamWithIdleTimeout(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onChunk: (value: Uint8Array) => void,
  idleTimeoutMs: number = SSE_IDLE_TIMEOUT_MS,
): Promise<void> {
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    for (;;) {
      const idle = new Promise<'idle'>((resolve) => {
        idleTimer = setTimeout(() => resolve('idle'), idleTimeoutMs);
      });
      const result = await Promise.race([reader.read(), idle]);
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
      if (result === 'idle') {
        await reader.cancel().catch(() => {});
        return;
      }
      if (result.done) return;
      onChunk(result.value);
    }
  } finally {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
  }
}

/**
 * 上流レスポンスをクライアントへ中継する共通ヘルパー。
 * SSE（text/event-stream）は pumpStreamWithIdleTimeout で逐次転送し、
 * それ以外はボディをそのまま送る。/(local)v1 の両プロキシで共有する。
 */
async function relayUpstreamResponse(
  req: express.Request,
  res: express.Response,
  upstreamRes: Response,
): Promise<void> {
  res.status(upstreamRes.status);
  const contentType = upstreamRes.headers.get('content-type') || '';
  const isStream =
    contentType.includes('text/event-stream') ||
    String(req.headers.accept || '').includes('text/event-stream');

  if (isStream && upstreamRes.body) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    const reader = upstreamRes.body.getReader();
    try {
      await pumpStreamWithIdleTimeout(reader, (value) => res.write(value));
    } finally {
      res.end();
    }
  } else {
    const text = await upstreamRes.text();
    if (contentType) res.setHeader('Content-Type', contentType);
    res.send(text);
  }
}

app.use('/v1', async (req, res) => {
  try {
    const upstream = storedCustomEndpoint;
    if (!upstream) {
      res.status(400).json({
        error: 'No upstream endpoint configured (POST /api/config with customEndpoint)',
        errorCode: 'NO_UPSTREAM',
      });
      return;
    }
    // Critical-2: 設定時検証をすり抜けた値がメモリに残っている場合の保険。再検証して NG なら転送しない。
    const upstreamCheck = validateUpstreamUrl(upstream);
    if (!upstreamCheck.ok) {
      res.status(400).json({
        error: upstreamCheck.error || 'Invalid upstream endpoint',
        errorCode: 'INVALID_UPSTREAM',
      });
      return;
    }
    // 検証済み・正規化済みの URL のみを上流転送に使う
    const safeUpstream = upstreamCheck.url ?? upstream;
    const apiKey =
      storedApiKey ||
      (typeof req.headers.authorization === 'string'
        ? req.headers.authorization.replace(/^Bearer\s+/i, '')
        : '');
    const path = req.path; // /v1 マウント内ではプレフィックス除去済み (e.g. /chat/completions)
    // Critical-2: 上流転送パスは OpenAI 互換 API の既知パスのみ許可（任意パス転送を遮断）。
    // req.path はクエリを含まないため、許可リストはパス単体で判定できる。
    if (!ALLOWED_UPSTREAM_PATHS.has(path)) {
      res.status(400).json({ error: 'Invalid upstream path', errorCode: 'INVALID_UPSTREAM' });
      return;
    }
    // req.path はクエリを含まないため、req.originalUrl からクエリ部を復元して付与する
    // （監査指摘 2026-08-27: クエリ未転送で ?model= 等が上流に届かなかった）。
    const queryIndex = req.originalUrl.indexOf('?');
    const query = queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex);
    // 末尾スラッシュ除去は正規表現を使わない（CodeQL slow-regex 回避・URLは検証済み origin+pathname）
    const base = safeUpstream.endsWith('/') ? safeUpstream.slice(0, -1) : safeUpstream;
    const target = `${base}${path}${query}`;

    const headers: Record<string, string> = {};
    if (typeof req.headers['content-type'] === 'string') headers['Content-Type'] = req.headers['content-type'];
    if (typeof req.headers.accept === 'string') headers['Accept'] = req.headers.accept;
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

    const init: RequestInit = { method: req.method, headers };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = JSON.stringify(req.body ?? {});
    }

    // リソース枯渇対策: 上流のヘッダ受信は 30 秒で打ち切る（ボディ読取は対象外）。
    // ストリーミングの無通信は pumpStreamWithIdleTimeout のアイドルタイムアウトで監視する。
    // CodeQL taint 対応: fetch 直前にも URL をパースし直して https + 公開ホストを再確認する
    // （validateUpstreamUrl 経由の検証済み URL でも、転送先が最終的に安全であることを保証）。
    let finalUrl: URL;
    try {
      finalUrl = new URL(target);
    } catch {
      res.status(400).json({ error: 'Invalid upstream endpoint', errorCode: 'INVALID_UPSTREAM' });
      return;
    }
    if (finalUrl.protocol !== 'https:') {
      res.status(400).json({ error: 'Invalid upstream endpoint', errorCode: 'INVALID_UPSTREAM' });
      return;
    }
    // SSRF 最終防御: ホストもインラインで再検証する（localhost / プライベート / リンクローカル拒否）
    let finalHost = finalUrl.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (finalHost.endsWith('.')) finalHost = finalHost.slice(0, -1);
    const finalV6 = parseIPv6Groups(finalHost);
    const finalIsBlocked =
      finalHost === 'localhost' ||
      finalHost === '127.0.0.1' ||
      finalHost === '::1' ||
      finalHost === '0.0.0.0' ||
      finalHost.endsWith('.localhost') ||
      finalHost.endsWith('.local') ||
      (finalV6 !== null &&
        (((finalV6[0] & 0xffc0) === 0xfe80) || ((finalV6[0] & 0xffc0) === 0xfec0) || ((finalV6[0] & 0xfe00) === 0xfc00))) ||
      isPrivateIPv4(finalHost);
    if (finalIsBlocked) {
      res.status(400).json({ error: 'Invalid upstream endpoint', errorCode: 'INVALID_UPSTREAM' });
      return;
    }
    // fetch には、検証済みホストから明示的に再構築した URL のみを渡す。
    // SSRF 防御は 4 重に存在し、ここに到達する URL は https + 公開ホスト + 許可パスのみ:
    //   1) /api/config 保存時 validateUpstreamUrl（https必須・localhost/private 拒否）
    //   2) /v1 転送直前 upstreamCheck 再検証
    //   3) パス許可リスト ALLOWED_UPSTREAM_PATHS（任意パス転送を遮断）
    //   4) 直上の finalUrl パース + protocol/host インライン再検証
    // 実機再攻撃（2026-08-28）で INVALID_ENDPOINT / INVALID_UPSTREAM が返り、
    // ローカル・プライベート宛の転送がブロックされることを確認済み。
    // パスは許可リスト通過済みの定数値のみ（先頭 "//" のホスト乗っ取りは許可リストにないため不可）。
    const rebuiltUrl = new URL(`https://${finalHost}`);
    rebuiltUrl.pathname = path;
    rebuiltUrl.search = query;
    // 許可リスト方式: パース後のホストが検証済み finalHost と完全一致する場合のみ転送。
    if (rebuiltUrl.hostname !== finalHost) {
      res.status(400).json({ error: 'Invalid upstream endpoint', errorCode: 'INVALID_UPSTREAM' });
      return;
    }
    // クライアント切断時は上流への通信も止める。正常終了時も res 'close' は
    // 発火するため writableEnded で判定し、完了済みレスポンスは中断しない。
    const upstreamController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) upstreamController.abort();
    });
    // codeql[js/request-forgery]
    const upstreamRes = await fetchUpstreamVerified(rebuiltUrl, init, upstreamController);
    await relayUpstreamResponse(req, res, upstreamRes);
  } catch (error: any) {
    console.error('[proxy] error:', error?.message || error);
    if (!res.headersSent) {
      res.status(502).json({ error: `Proxy error: ${error?.message || error}`, errorCode: 'PROXY_ERROR' });
    } else {
      res.end();
    }
  }
});

// ── ローカル専用プロキシ (/local/v1/*) ──────────────────────────────────────
// デスクトップ(WebView2 / tauri.localhost)から Ollama / LM Studio を直接 fetch
// すると CORS でブロックされるため、サイドカーが中継する。
// 上流は毎回リクエストヘッダ x-local-endpoint で受け取り、validateLocalEndpoint
// （ループバック / プライベートIPのみ・メタデータ拒否・http(s)限定）で検証する。
// 転送パスは OpenAI 互換の最小許可リストのみ。
const ALLOWED_LOCAL_UPSTREAM_PATHS = new Set([
  '/models',
  '/chat/completions',
  '/completions',
]);

app.use('/local/v1', async (req, res) => {
  try {
    const rawEndpoint = getHeader(req, 'x-local-endpoint');
    if (!rawEndpoint) {
      res.status(400).json({
        error: 'x-local-endpoint header is required',
        errorCode: 'INVALID_LOCAL_ENDPOINT',
      });
      return;
    }
    // ローカル用の検証を毎回通す（ヘッダはクライアント制御下のため）。
    const endpointCheck = validateLocalEndpoint(rawEndpoint);
    if (!endpointCheck.ok || !endpointCheck.url) {
      res.status(400).json({
        error: endpointCheck.error || 'Invalid local endpoint',
        errorCode: 'INVALID_LOCAL_ENDPOINT',
      });
      return;
    }
    const path = req.path; // /local/v1 マウント内ではプレフィックス除去済み
    if (!ALLOWED_LOCAL_UPSTREAM_PATHS.has(path)) {
      res.status(400).json({
        error: 'Invalid upstream path',
        errorCode: 'INVALID_UPSTREAM_PATH',
      });
      return;
    }
    // クエリ文字列はそのまま上流へ転送する。
    const queryIndex = req.originalUrl.indexOf('?');
    const query = queryIndex === -1 ? '' : req.originalUrl.slice(queryIndex);

    // 検証済み URL から転送先を組み立てる（ホストは validateLocalEndpoint 通過済み）。
    const targetUrl = new URL(endpointCheck.url);
    const basePath = targetUrl.pathname.replace(/\/+$/, '');
    targetUrl.pathname = `${basePath}${path}`;
    targetUrl.search = query;

    const headers: Record<string, string> = {};
    if (typeof req.headers['content-type'] === 'string') {
      headers['Content-Type'] = req.headers['content-type'];
    }
    if (typeof req.headers.accept === 'string') headers['Accept'] = req.headers.accept;
    const authorization = getHeader(req, 'authorization');
    if (authorization) headers['Authorization'] = authorization;

    const init: RequestInit = { method: req.method, headers };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      init.body = JSON.stringify(req.body ?? {});
    }

    const upstreamController = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) upstreamController.abort();
    });
    const upstreamRes = await fetchWithHeaderTimeout(targetUrl, init, upstreamController);
    await relayUpstreamResponse(req, res, upstreamRes);
  } catch (error: any) {
    console.error('[local-proxy] error:', error?.message || error);
    if (!res.headersSent) {
      res.status(502).json({
        error: `Local proxy error: ${error?.message || error}`,
        errorCode: 'LOCAL_UPSTREAM_FAILED',
      });
    } else {
      res.end();
    }
  }
});

// ── Health check ─────────────────────────────────────────────────────────────

app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    workspace: executors.getWorkspaceDir(),
    apiServer: { ready: apiReady, port: apiActualPort },
  });
});

// ── Desktop Preview Endpoints (local Vite dev server) ──────────────────────
// The desktop app runs the generated app's dev server locally (via Bun) and
// shows it in an iframe — no WebContainer/StackBlitz dependency.
//
// ADR-008/ADR-010: the project's real files live at
// `~/deskspawn/projects/<id>/` and the dev server runs directly on that
// directory (no preview/ copy). The frontend reads/writes files through Rust
// IPC; preview endpoints only manage the dev server lifecycle.

/** Reject traversal segments outright (defence in depth; ids are also format-checked first). */
function assertNoPathTraversal(id: string, label: string): string {
  if (id.includes('..') || id.includes('/') || id.includes('\\')) {
    throw new Error(`[sidecar] Invalid ${label}`);
  }
  return id;
}

function previewDir(projectId: string): string {
  // High-1: パストラバーサル防御。path.join に渡す前に ID 形式を検証する。
  if (!validateAppIdLike(projectId)) {
    throw new Error('[sidecar] Invalid projectId');
  }
  return path.join(PROJECTS_DIR, assertNoPathTraversal(projectId, 'projectId'));
}

/** Write project files into the project dir (path-traversal safe).
 *  node_modules は保持する — 実行中の vite がディレクトリをロックしていても
 *  ソースを上書きでき、再インストールも不要になる。 */
function writePreviewFiles(dir: string, files: Record<string, string>) {
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir)) {
      if (entry !== 'node_modules') {
        fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
      }
    }
  } else {
    fs.mkdirSync(dir, { recursive: true });
  }
  const rootResolved = path.resolve(dir);
  for (const [rel, content] of Object.entries(files)) {
    const target = path.resolve(dir, rel);
    if (!target.startsWith(rootResolved + path.sep) && target !== rootResolved) {
      throw new Error(`Invalid file path in preview payload: ${rel}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomic(dir, rel, content);
  }
}

/** vite が実際に開いたポートをHTTPポーリングで確認する
 *  （vite は ::1 でバインドするため localhost / 127.0.0.1 / [::1] を全て試す） */
async function checkDevServerPort(port: number): Promise<boolean> {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    try {
      const res = await fetch(`http://${host}:${port}/`, {
        signal: AbortSignal.timeout(800),
      });
      if (res && res.status < 500) return true;
    } catch {
      // try next host
    }
  }
  return false;
}

/** 起動前に応答していたポート（旧残骸等）を記録し、ポーリングで除外する。 */
let baselineDevPorts: Set<number> = new Set();

async function recordBaselineDevPorts() {
  baselineDevPorts = new Set();
  for (let port = WORKSPACE_DEV_PORT; port <= WORKSPACE_DEV_PORT + 5; port++) {
    if (await checkDevServerPort(port)) baselineDevPorts.add(port);
  }
  if (baselineDevPorts.size > 0) {
    console.log(`[devserver] Baseline ports already in use (excluded): ${[...baselineDevPorts].join(', ')}`);
  }
}

/** Wait until workspaceDevReady or timeout (ms). */
function waitForDevServer(timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(async () => {
      // stdout の Local: パース成功を最優先（実際に起動した新プロセスのポート）
      if (workspaceDevReady) {
        clearInterval(timer);
        resolve(true);
        return;
      }
      // 保険: 出力パースに依存せず、実際にポートが開いたかHTTPポーリングで確認
      // （vite の stdout は Windows パイプでチャンク分割され「Local:」行の
      //   正規表現パースが失敗することがあるため。ポートもフォールバックでずれる）
      // 起動前から応答していたポート（旧残骸）は除外し、新プロセスのポートだけ採用する
      for (let port = WORKSPACE_DEV_PORT; port <= WORKSPACE_DEV_PORT + 5; port++) {
        if (baselineDevPorts.has(port)) continue;
        if (await checkDevServerPort(port)) {
          workspaceDevActualPort = port;
          workspaceDevReady = true;
          console.log(`[devserver] Detected actual port via polling: ${port}`);
          clearInterval(timer);
          resolve(true);
          return;
        }
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 500);
  });
}

// Start local preview for a project (runs directly on the real project dir).
// `files` is optional: when provided (legacy web-style flow) they are written
// into the project dir first; in the desktop flow the frontend has already
// written files through Rust IPC, so the dev server runs on the real files.
app.post('/api/preview/start', async (req, res) => {
  const previousActivePreviewDir = activePreviewDir;
  try {
    const { projectId: projectIdRaw, appId, files } = req.body || {};
    // #98 project→app rename 後、フロントは appId を送る。旧クライアント互換のため projectId も受け付ける。
    const projectId = appId || projectIdRaw;
    if (!projectId || typeof projectId !== 'string') {
      res.status(400).json({ error: 'projectId (or appId) is required' });
      return;
    }
    // High-1: パストラバーサル防御（../ 等は 400 で拒否）
    if (!validateAppIdLike(projectId)) {
      res.status(400).json({ error: 'Invalid projectId', errorCode: 'INVALID_PROJECT_ID' });
      return;
    }
    const dir = previewDir(projectId);
    if (files && typeof files === 'object') {
      writePreviewFiles(dir, files);
      // Critical-1: files に package.json が含まれる場合、書き込んだ内容の
      // scripts.dev が "vite" 以外なら起動させない（任意コード実行の防止）。
      if (Object.prototype.hasOwnProperty.call(files, 'package.json')) {
        const devCheck = validateDevScript(dir);
        if (!devCheck.ok) {
          res.status(400).json({
            error: `dev script modified: ${devCheck.error || 'invalid dev script'}`,
            errorCode: 'DEV_SCRIPT_MODIFIED',
          });
          return;
        }
      }
    } else if (!fs.existsSync(path.join(dir, 'package.json'))) {
      res.status(400).json({ error: 'Project has no package.json — create the project first' });
      return;
    }

    activePreviewDir = path.resolve(dir);
    // bun install はキャッシュが効き2回目以降は高速。常に実行して
    // node_modules の破損（中断・部分削除など）も修復する。
    console.log(`[preview] Installing deps for ${projectId}...`);
    await installDeps(dir);
    const gate = await evaluateMigrationGate(dir);
    if (gate) {
      await enqueueApiOp(async () => {
        await stopApiServerAndWait();
      });
    } else {
      // フルスタック生成アプリ（ADR-010）: Hono API を先に起動し、
      // 実ポートを vite.config.ts の /api proxy にパッチしてから vite を起動。
      await enqueueApiOp(async () => {
        apiEpoch++;
        await startApiServer(dir, undefined, { sweepBand: true });
      });
    }
    await startWorkspaceDevServer(dir);

    const ready = await waitForDevServer(30_000);
    if (!ready) {
      activePreviewDir = previousActivePreviewDir;
      res.status(500).json({ error: 'Dev server did not start within 30s' });
      return;
    }
    const url = `http://localhost:${workspaceDevActualPort}`;
    console.log(`[preview] Ready at ${url}`);
    res.json({
      url,
      port: workspaceDevActualPort,
      apiPort: apiActualPort,
      ...(gate ? { needsApproval: true, pendingMigrations: gate } : {}),
    });
  } catch (e: any) {
    console.error('[preview] start failed:', e);
    activePreviewDir = previousActivePreviewDir;
    const error =
      e instanceof Error && e.message === BUN_NOT_FOUND_MESSAGE
        ? BUN_NOT_FOUND_MESSAGE
        : 'Preview start failed';
    res.status(500).json({ error });
  }
});

// Sync files to the running preview (Vite HMR applies changes automatically)
// デスクトップ版では実体ディレクトリを直接編集するため同期は不要（ADR-008）。
// files は任意: 送られてきた場合のみ実体に書き込む（Web互換フロー用）。
app.post('/api/preview/sync', async (req, res) => {
  try {
    const { projectId: projectIdRaw, appId, files } = req.body || {};
    const projectId = appId || projectIdRaw;
    if (!projectId || typeof projectId !== 'string') {
      res.status(400).json({ error: 'projectId (or appId) is required' });
      return;
    }
    if (!validateAppIdLike(projectId)) {
      res.status(400).json({ error: 'Invalid projectId', errorCode: 'INVALID_PROJECT_ID' });
      return;
    }
    const dir = previewDir(projectId);
    const reapplyFlowHarness = () => {
      if (fs.existsSync(dir)) patchViteConfigForFlowHarness(dir);
    };
    if (!files || typeof files !== 'object') {
      // デスクトップフロー: 実体を直接参照しているため同期不要。
      reapplyFlowHarness();
      const api = await ensureApiServerFresh(dir);
      res.json({
        synced: 0,
        desktopDirect: true,
        apiChanged: api.apiChanged,
        apiRestarted: api.restarted,
        apiStopped: api.stopped,
        apiPort: api.apiPort,
        ...(api.apiError ? { apiError: api.apiError } : {}),
        ...(api.ignored ? { apiIgnored: true } : {}),
        ...(api.needsApproval ? { needsApproval: true } : {}),
        ...(api.pendingMigrations ? { pendingMigrations: api.pendingMigrations } : {}),
      });
      return;
    }
    const rootResolved = path.resolve(dir);
    for (const [rel, content] of Object.entries(files)) {
      const target = path.resolve(dir, rel);
      if (!target.startsWith(rootResolved + path.sep) && target !== rootResolved) {
        res.status(400).json({ error: `Invalid file path: ${rel}` });
        return;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (typeof content !== 'string') {
        res.status(400).json({ error: `Invalid content for ${rel}` });
        return;
      }
      writeFileAtomic(rootResolved, rel, content);
    }
    // Critical-1: package.json が書き込まれた場合、scripts.dev が "vite" 以外なら
    // 取り込まない（次回起動時の任意コード実行を防止）。
    if (Object.prototype.hasOwnProperty.call(files, 'package.json')) {
      const devCheck = validateDevScript(dir);
      if (!devCheck.ok) {
        res.status(400).json({
          error: `dev script modified: ${devCheck.error || 'invalid dev script'}`,
          errorCode: 'DEV_SCRIPT_MODIFIED',
        });
        return;
      }
    }
    reapplyFlowHarness();
    const api = await ensureApiServerFresh(dir);
    res.json({
      synced: Object.keys(files).length,
      apiChanged: api.apiChanged,
      apiRestarted: api.restarted,
      apiStopped: api.stopped,
      apiPort: api.apiPort,
      ...(api.apiError ? { apiError: api.apiError } : {}),
      ...(api.ignored ? { apiIgnored: true } : {}),
      ...(api.needsApproval ? { needsApproval: true } : {}),
      ...(api.pendingMigrations ? { pendingMigrations: api.pendingMigrations } : {}),
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || String(e) });
  }
});

app.get('/api/preview/migrations/pending', async (req, res) => {
  try {
    const appId = String(req.query.appId || '');
    if (!validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    const dir = previewDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(400).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    const summary = await currentPendingSummary(dir);
    res.json({ pendingMigrations: summary });
  } catch {
    res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
  }
});

app.post('/api/preview/migrations/approve', async (req, res) => {
  try {
    const { appId, migrations } = req.body || {};
    if (typeof appId !== 'string' || !validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    if (
      !Array.isArray(migrations) ||
      !migrations.every(
        (item) =>
          item &&
          typeof item === 'object' &&
          typeof item.id === 'string' &&
          typeof item.sql === 'string',
      )
    ) {
      res.status(400).json({
        error: 'migrations must be an array of { id, sql }',
        errorCode: 'INVALID_MIGRATIONS',
      });
      return;
    }
    const dir = previewDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(400).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    const resolvedDir = path.resolve(dir);
    const summary = await currentPendingSummary(dir);
    if (summary.pending.some((item) => item.id === '__inspect_failed__')) {
      res.status(409).json({
        error: 'Migration inspection failed',
        errorCode: 'MIGRATION_INSPECT_FAILED',
        pendingMigrations: summary,
      });
      return;
    }
    const submitted = new Map<string, string>();
    for (const item of migrations as Array<{ id: string; sql: string }>) {
      submitted.set(item.id, migrationSqlHash(item.sql));
    }
    const current = new Map<string, string>(
      summary.pending.map((item) => [item.id, migrationSqlHash(item.sql)]),
    );
    if (
      submitted.size !== migrations.length ||
      submitted.size !== current.size ||
      Array.from(submitted).some(([id, hash]) => current.get(id) !== hash)
    ) {
      res.status(409).json({
        error: 'pending migrations changed',
        errorCode: 'PENDING_MIGRATIONS_CHANGED',
        pendingMigrations: summary,
      });
      return;
    }
    if (submitted.size === 0) {
      res.json({ approved: true, apiPort: apiActualPort, started: false, stillPending: [] });
      return;
    }
    const approved = new Map<string, string>(submitted);
    approvedMigrationIds.set(resolvedDir, approved);
    const port = await enqueueApiOp(() => startApiServer(dir));
    const after = await currentPendingSummary(dir);
    const afterHashes = new Map<string, string>(
      after.pending.map((item) => [item.id, migrationSqlHash(item.sql)]),
    );
    for (const [id, hash] of approved) {
      if (afterHashes.get(id) !== hash) approved.delete(id);
    }
    if (after.pending.length === 0) clearDirApproval(dir);
    res.json({
      approved: true,
      apiPort: apiActualPort,
      started: port !== 0,
      stillPending: after.pending.map((item) => item.id),
    });
  } catch {
    res.status(500).json({ error: 'Migration approval failed', errorCode: 'MIGRATION_APPROVAL_FAILED' });
  }
});

app.post('/api/preview/migrations/reject', async (req, res) => {
  try {
    const { appId } = req.body || {};
    if (typeof appId !== 'string' || !validateAppIdLike(appId)) {
      res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
      return;
    }
    const dir = previewDir(appId);
    if (!fs.existsSync(dir)) {
      res.status(400).json({ error: 'App directory not found', errorCode: 'APP_DIR_NOT_FOUND' });
      return;
    }
    res.json({ rejected: true });
  } catch {
    res.status(400).json({ error: 'Invalid appId', errorCode: 'INVALID_APP_ID' });
  }
});

// Stop the running preview
app.post('/api/preview/stop', async (_req, res) => {
  await enqueueApiOp(async () => {
    stopWorkspaceDevServer();
    stopApiServer();
    activePreviewDir = null;
  });
  res.json({ stopped: true });
});

// Type-check the preview workspace (tsc --noEmit) + Vite error detection
app.post('/api/preview/check', async (req, res) => {
  try {
    const { projectId: projectIdRaw, appId } = req.body || {};
    const projectId = appId || projectIdRaw;
    if (!projectId || typeof projectId !== 'string') {
      res.status(400).json({ error: 'projectId (or appId) is required' });
      return;
    }
    if (!validateAppIdLike(projectId)) {
      res.status(400).json({ error: 'Invalid projectId', errorCode: 'INVALID_PROJECT_ID' });
      return;
    }
    const dir = previewDir(projectId);
    const errors: Array<{
      type: 'typescript' | 'vite' | 'missing-package';
      message: string;
      filePath?: string;
      line?: number;
      column?: number;
    }> = [];

    // 1. tsc --noEmit (via bunx)
    if (fs.existsSync(dir)) {
      const bun = resolveBunPath();
      if (!bun) throw bunNotFoundError();
      try {
        execFileSync(bun, ['x', 'tsc', '--noEmit', '--pretty', 'false'], {
          cwd: dir,
          encoding: 'utf-8',
          timeout: 60_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e: any) {
        const out = `${e.stdout || ''}${e.stderr || ''}`;
        const tscRe = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.+)$/gm;
        let m: RegExpExecArray | null;
        let parsed = 0;
        while ((m = tscRe.exec(out)) !== null) {
          errors.push({
            type: 'typescript',
            filePath: m[1],
            line: parseInt(m[2], 10),
            column: parseInt(m[3], 10),
            message: m[5],
          });
          parsed++;
        }
        if (parsed === 0 && out.trim()) {
          errors.push({ type: 'typescript', message: out.trim().slice(0, 500) });
        }
      }
    }

    // 2. Vite dev server エラー（直近出力からパターン検出）
    for (const line of workspaceDevLog) {
      if (VITE_ERROR_PATTERNS.some((re) => re.test(line))) {
        errors.push({ type: 'vite', message: line.slice(0, 300) });
      }
    }

    res.json({ errors });
  } catch (e: any) {
    res.status(500).json({ error: e.message || String(e) });
  }
});

/**
 * Kill any process holding a given port (macOS/Linux).
 * Uses lsof + kill -9. Best-effort; errors are silently swallowed.
 */
function killPortProcess(port: number) {
  try {
    const pid = execSync(`lsof -ti:${port} 2>/dev/null`, { encoding: 'utf-8', timeout: 3000 }).trim();
    if (pid) {
      console.log(`[sidecar] Killing process on port ${port} (PID: ${pid})...`);
      execSync(`kill -9 ${pid} 2>/dev/null`, { timeout: 3000 });
      execSync(`sleep 0.3`, { timeout: 3000 });
    }
  } catch {
    // No process holding the port — good
  }
}

/**
 * Start the HTTP server with port fallback.
 * First tries to free DESIRED_PORT, then binds; if still busy, tries fallback ports.
 * Emits "sidecar-ready:PORT" on stdout so the Rust backend can detect the actual port.
 */
function startServer(port: number): Promise<void> {
  // Try to free the first port before binding
  if (port === DESIRED_PORT) {
    killPortProcess(port);
  }

  return new Promise((resolve, reject) => {
    // host: '127.0.0.1' — WSL2 の localhostForwarding が「::」/「0.0.0.0」に
    // ゾンビ共有ソケットを残すため、IPv4ループバック限定でバインドして共存する。
    // (WebView2 は localhost → 127.0.0.1 で到達可能。WSL からの直接アクセスは不要)
    const server = app.listen({ port, host: '127.0.0.1', reusePort: true }, () => {
      ACTUAL_PORT = port;
      // Signal readiness to Rust backend (parses this from stdout)
      console.log(`sidecar-ready:${ACTUAL_PORT}`);
      console.log(`DeskSpawn sidecar HTTP server on port ${ACTUAL_PORT}`);
      console.log(`Workspace: ${executors.getWorkspaceDir()}`);
      resolve();
    });
    server.on('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        const nextPort = nextFallbackPort(port, DESIRED_PORT, 9);
        if (nextPort !== null) {
          console.warn(`[sidecar] Port ${port} in use, trying ${nextPort}...`);
          server.close(() => startServer(nextPort).then(resolve, reject));
        } else {
          reject(new Error(`All ports ${DESIRED_PORT}-${DESIRED_PORT + 9} in use`));
        }
      } else {
        reject(err);
      }
    });
  });
}

// vitest からタイムアウト処理を単体テストできるよう、テスト実行時は自動起動しない。
if (!process.env.VITEST) {
  startServer(DESIRED_PORT).then(() => {
    serverStarted = true;
    // Initialise MCP clients (non-fatal if grep.app is unreachable)
    initMCPClients();
  }).catch((err) => {
    console.error('[sidecar] Failed to start HTTP server:', err);
    process.exit(1);
  });
}

// ── Graceful shutdown ─────────────────────────────────────────────────────────
// Tauri がアプリ終了時に sidecar を終了する際、プレビューの vite（detached で
// 起動した bun/node）は orphan 化してポートを掴んだまま残る（実績 2026-08-12）。
// ここでツリーごと掃除してから終了する。Windows で TerminateProcess される場合は
// このハンドラは発火しないため、Rust 側（sidecar.rs graceful_kill）で
// taskkill /T /F を使うこと（下記 Rust 修正と対で機能する）。
function cleanupPreviewServers() {
  try {
    if (workspaceDevProcess?.pid) killProcessTree(workspaceDevProcess.pid);
    if (apiProcess?.pid) killProcessTree(apiProcess.pid);
    killPortOwnersInBand(WORKSPACE_DEV_PORT, 6, 'shutdown');
    killPortOwnersInBand(API_DESIRED_PORT, API_MAX_FALLBACK + 1, 'shutdown');
  } catch (e) {
    console.warn('[shutdown] preview cleanup failed:', e);
  }
}

// vitest ではサーバーを起動しないため、テストプロセスの終了時に
// 実プロセスを kill しないようシャットダウンハンドラも登録しない。
if (!process.env.VITEST) {
  process.on('SIGTERM', () => {
    console.log('[shutdown] SIGTERM received, cleaning up previews...');
    cleanupPreviewServers();
    closeMCPClients();
    process.exit(0);
  });
  process.on('SIGINT', () => {
    console.log('[shutdown] SIGINT received, cleaning up previews...');
    cleanupPreviewServers();
    closeMCPClients();
    process.exit(0);
  });
  process.on('exit', () => {
    cleanupPreviewServers();
  });
}
