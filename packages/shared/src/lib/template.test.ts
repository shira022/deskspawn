import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { getTemplateFiles, DEFAULT_TEMPLATE_FILES } from "./template";
import type { FileEntry } from "./storage-opfs";

describe("getTemplateFiles", () => {
  it("returns 16 file entries", () => {
    const files = getTemplateFiles("ja");
    expect(files.length).toBe(16);
  });

  it("returns 16 file entries for English too", () => {
    const files = getTemplateFiles("en");
    expect(files.length).toBe(16);
  });

  it("each entry has a path and content", () => {
    const files = getTemplateFiles("ja");
    for (const entry of files) {
      expect(entry).toHaveProperty("path");
      expect(entry).toHaveProperty("content");
      expect(typeof entry.path).toBe("string");
      expect(typeof entry.content).toBe("string");
    }
  });

  it("each entry has a non-empty path", () => {
    const files = getTemplateFiles("ja");
    for (const entry of files) {
      expect(entry.path.length).toBeGreaterThan(0);
    }
  });

  it("includes all expected file paths", () => {
    const files = getTemplateFiles("ja");
    const paths = files.map((f) => f.path).sort();

    expect(paths).toEqual([
      "index.html",
      "package.json",
      "public/favicon.svg",
      "src/App.tsx",
      "src/hooks/index.ts",
      "src/index.css",
      "src/lib/app-data.ts",
      "src/lib/app-id.ts",
      "src/lib/storage-idb.ts",
      "src/lib/storage.ts",
      "src/main.tsx",
      "src/store/index.ts",
      "src/types/index.ts",
      "src/vite-env.d.ts",
      "tsconfig.json",
      "vite.config.ts",
    ].sort());
  });

  describe("Japanese locale files", () => {
    const jaFiles = getTemplateFiles("ja");

    function findFile(path: string): FileEntry {
      const file = jaFiles.find((f) => f.path === path);
      if (!file) throw new Error(`File not found: ${path}`);
      return file;
    }

    it("App.tsx contains Japanese text", () => {
      const app = findFile("src/App.tsx");
      expect(app.content).toContain("アプリの生成を待機しています");
    });

    it("store/index.ts contains Japanese text", () => {
      const store = findFile("src/store/index.ts");
      expect(store.content).toContain("ストア定義のルール");
      expect(store.content).toContain("ここに各機能のストアを re-export:");
    });

    it("hooks/index.ts contains Japanese text", () => {
      const hooks = findFile("src/hooks/index.ts");
      expect(hooks.content).toContain("カスタムフックのルール");
      expect(hooks.content).toContain("ここに各機能のフックを re-export:");
    });

    it("types/index.ts contains Japanese text", () => {
      const types = findFile("src/types/index.ts");
      expect(types.content).toContain("型定義のルール");
      expect(types.content).toContain("ここに各機能の型を re-export:");
    });
  });

  describe("English locale files", () => {
    const enFiles = getTemplateFiles("en");

    function findFile(path: string): FileEntry {
      const file = enFiles.find((f) => f.path === path);
      if (!file) throw new Error(`File not found: ${path}`);
      return file;
    }

    it("App.tsx contains English text", () => {
      const app = findFile("src/App.tsx");
      expect(app.content).toContain("Waiting for app generation");
    });

    it("store/index.ts contains English text", () => {
      const store = findFile("src/store/index.ts");
      expect(store.content).toContain("Store Definition Rules");
      expect(store.content).toContain("Re-export feature stores here:");
    });

    it("hooks/index.ts contains English text", () => {
      const hooks = findFile("src/hooks/index.ts");
      expect(hooks.content).toContain("Custom Hook Rules");
      expect(hooks.content).toContain("Re-export feature hooks here:");
    });

    it("types/index.ts contains English text", () => {
      const types = findFile("src/types/index.ts");
      expect(types.content).toContain("Type Definition Rules");
      expect(types.content).toContain("Re-export feature types here:");
    });
  });

  describe("package.json", () => {
    const jaFiles = getTemplateFiles("ja");
    const pkg = jaFiles.find((f) => f.path === "package.json");

    it("is valid JSON", () => {
      expect(pkg).toBeDefined();
      expect(() => JSON.parse(pkg!.content)).not.toThrow();
    });

    it("has expected structure", () => {
      const parsed = JSON.parse(pkg!.content);
      expect(parsed).toHaveProperty("name", "generated-app");
      expect(parsed).toHaveProperty("private", true);
      expect(parsed).toHaveProperty("type", "module");
      expect(parsed).toHaveProperty("scripts");
      expect(parsed).toHaveProperty("dependencies");
      expect(parsed).toHaveProperty("devDependencies");
      expect(parsed.scripts).toHaveProperty("dev", "vite");
      expect(parsed.dependencies).toHaveProperty("react");
      expect(parsed.devDependencies).toHaveProperty("typescript");
    });
  });

  describe("tsconfig.json", () => {
    const jaFiles = getTemplateFiles("ja");
    const tsconfig = jaFiles.find((f) => f.path === "tsconfig.json");

    it("is valid JSON", () => {
      expect(tsconfig).toBeDefined();
      expect(() => JSON.parse(tsconfig!.content)).not.toThrow();
    });

    it("has expected compiler options", () => {
      const parsed = JSON.parse(tsconfig!.content);
      expect(parsed).toHaveProperty("compilerOptions");
      expect(parsed.compilerOptions).toHaveProperty("target", "ES2020");
      expect(parsed.compilerOptions).toHaveProperty("jsx", "react-jsx");
      expect(parsed.compilerOptions).toHaveProperty("strict", true);
      expect(parsed.compilerOptions).toHaveProperty("paths");
      expect(parsed.compilerOptions.paths).toEqual({ "@/*": ["./src/*"] });
      expect(parsed).toHaveProperty("include", ["src"]);
    });
  });

  describe("index.css", () => {
    const jaFiles = getTemplateFiles("ja");
    const css = jaFiles.find((f) => f.path === "src/index.css");

    it("contains Tailwind directives", () => {
      expect(css).toBeDefined();
      expect(css!.content).toContain("@import \"tailwindcss\"");
    });

    it("contains CSS custom properties", () => {
      expect(css!.content).toContain("--color-background");
      expect(css!.content).toContain("--color-foreground");
    });

    it("contains dark mode styles", () => {
      expect(css!.content).toContain(".dark");
    });

    it("contains @layer base with Tailwind utilities", () => {
      expect(css!.content).toContain("@layer base");
      expect(css!.content).toContain("@apply border-border");
    });
  });

  describe("index.html", () => {
    const jaFiles = getTemplateFiles("ja");
    const html = jaFiles.find((f) => f.path === "index.html");

    it("has correct lang attribute for Japanese", () => {
      expect(html).toBeDefined();
      expect(html!.content).toContain('lang="ja"');
    });

    it("has correct lang attribute for English", () => {
      const enFiles = getTemplateFiles("en");
      const enHtml = enFiles.find((f) => f.path === "index.html");
      expect(enHtml!.content).toContain('lang="en"');
    });
  });
});

describe("DEFAULT_TEMPLATE_FILES", () => {
  it("equals getTemplateFiles('ja')", () => {
    const jaFiles = getTemplateFiles("ja");
    expect(DEFAULT_TEMPLATE_FILES.length).toBe(jaFiles.length);

    for (let i = 0; i < DEFAULT_TEMPLATE_FILES.length; i++) {
      expect(DEFAULT_TEMPLATE_FILES[i].path).toBe(jaFiles[i].path);
      expect(DEFAULT_TEMPLATE_FILES[i].content).toBe(jaFiles[i].content);
    }
  });

  it("has 16 entries", () => {
    expect(DEFAULT_TEMPLATE_FILES.length).toBe(16);
  });

  it("contains Japanese locale content", () => {
    const app = DEFAULT_TEMPLATE_FILES.find((f) => f.path === "src/App.tsx");
    expect(app).toBeDefined();
    expect(app!.content).toContain("アプリの生成を待機しています");
  });
});

describe("getTemplateFiles isDesktop (full-stack, ADR-010)", () => {
  function desktopFiles() {
    return getTemplateFiles("ja", true);
  }

  function fileContent(path: string): string {
    const file = desktopFiles().find((f) => f.path === path);
    if (!file) throw new Error(`File not found: ${path}`);
    return file.content;
  }

  it("adds the full-stack files for desktop", () => {
    const files = desktopFiles();
    const paths = files.map((f) => f.path);
    expect(paths).toContain("src/server.ts");
    expect(paths).toContain("src/lib/db.ts");
    expect(paths).toContain("src/lib/api.ts");
    expect(paths).toContain("src/lib/app-data.ts");
    expect(paths).toContain("src/server.test.ts");
    expect(files.length).toBe(18); // 14 shared + 4 full-stack
  });

  it("keeps the web template behaviourally identical (no server or API files)", () => {
    const web = getTemplateFiles("ja", false);
    const paths = web.map((f) => f.path);
    expect(web.length).toBe(16);
    expect(paths).not.toContain("src/server.ts");
    expect(paths).not.toContain("src/lib/api.ts");
    expect(paths).toContain("src/lib/storage.ts");
    expect(paths).toContain("src/lib/storage-idb.ts");
  });

  it("does not ship any storage-adapter file or IndexedDB wording in the desktop template", () => {
    const paths = desktopFiles().map((f) => f.path);
    expect(paths).not.toContain("src/lib/storage.ts");
    expect(paths).not.toContain("src/lib/storage-api.ts");
    expect(paths).not.toContain("src/lib/storage-idb.ts");
    for (const file of desktopFiles()) {
      expect(file.content, `${file.path} must not mention IndexedDB`).not.toContain("IndexedDB");
    }
  });

  it("desktop package.json includes hono and bun-based scripts", () => {
    const parsed = JSON.parse(fileContent("package.json"));
    expect(parsed.dependencies.hono).toBeDefined();
    expect(parsed.scripts["dev:api"]).toContain("bun");
    expect(parsed.scripts.test).toBe("bun test");
  });

  it("desktop vite.config.ts proxies /api to the backend port", () => {
    const vite = fileContent("vite.config.ts");
    expect(vite).toContain('"/api"');
    expect(vite).toContain("http://localhost:4174");
    expect(vite).toContain("changeOrigin");
  });

  it("desktop server.ts is testable without a server (Hono app.request)", () => {
    const server = fileContent("src/server.ts");
    expect(server).toContain("export function createApp(db: Database)");
    expect(server).toContain("export const app = createApp(db)");
    expect(server).toContain("export default {");
    expect(server).toContain("hostname: \"127.0.0.1\"");
    // Auto-start via default export; an explicit call would double-bind.
    expect(server).not.toContain("Bun.serve(");
    // The test file uses app.request() — no server needed.
    const testFile = fileContent("src/server.test.ts");
    expect(testFile).toContain(".request(");
  });

  it("desktop db.ts uses real tables and migrations, not a generic store", () => {
    const db = fileContent("src/lib/db.ts");
    expect(db).toContain("export const MIGRATIONS");
    expect(db).toContain('id: "001_init"');
    expect(db).toContain("id TEXT PRIMARY KEY");
    expect(db).toContain("title TEXT NOT NULL");
    expect(db).toContain("CREATE INDEX IF NOT EXISTS idx_notes_created_at ON notes(created_at)");
    expect(db).toContain("PRAGMA foreign_keys = ON");
    expect(db).toContain("db.transaction(");
    expect(db).toContain("export function query<");
    expect(db).toContain("export function get<");
    expect(db).toContain("export function run(");
  });

  it("desktop db.ts snapshots the database before pending migrations (ADR-029)", () => {
    const db = fileContent("src/lib/db.ts");
    expect(db).toContain("export function migrate(");
    expect(db).toContain("dbPath?: string");
    expect(db).toContain("migrate(db, MIGRATIONS, path.resolve(dbPath))");
    expect(db).toContain("VACUUM INTO");
    expect(db).toContain(".deskspawn");
    expect(db).toContain("db-backups");
    expect(db).toContain("const maxBackups = 5;");
    expect(db).toContain("applied.size > 0");
    expect(db).toContain('replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40)');
    expect(db).toContain('new Error("database backup failed; migration aborted")');
    expect(db).toContain('console.warn("database backup failed")');
    expect(db).toContain("console.warn(\"database backup prune failed\")");
    expect(db).toContain("function splitSqlStatements(");
    expect(db).toContain("splitSqlStatements(migration.sql)");
    expect(db).not.toContain('.split(";")');
    expect(db).toContain("migrate(db)");
    expect(fileContent("src/server.test.ts")).toContain("migrate(db)");
  });

  it("splitSqlStatements keeps CASE...END inside a trigger as one statement", () => {
    const db = fileContent("src/lib/db.ts");
    expect(db).toContain("let caseDepth = 0;");
    expect(db).toContain('if (upper === "CASE") caseDepth++');
    expect(db).toContain("if (caseDepth > 0) caseDepth--");

    const start = db.indexOf("function splitSqlStatements(");
    const end = db.indexOf("export function migrate(", start);
    const splitterSource = db
      .slice(start, end)
      .replace("(sql: string): string[]", "(sql)")
      .replace(/: string\[\]/g, "");
    const splitSqlStatements = new Function(
      `${splitterSource}; return splitSqlStatements;`,
    )() as (sql: string) => string[];

    const triggerSql = [
      "CREATE TABLE IF NOT EXISTS t (a INTEGER);",
      "INSERT INTO t VALUES (1);",
      "CREATE TRIGGER trg_t AFTER UPDATE ON t BEGIN UPDATE t SET a = CASE WHEN a = 1 THEN 2 ELSE 3 END; END;",
      "UPDATE t SET a = 1;",
    ].join("\n");
    expect(splitSqlStatements(triggerSql)).toEqual([
      "CREATE TABLE IF NOT EXISTS t (a INTEGER)",
      "INSERT INTO t VALUES (1)",
      "CREATE TRIGGER trg_t AFTER UPDATE ON t BEGIN UPDATE t SET a = CASE WHEN a = 1 THEN 2 ELSE 3 END; END",
      "UPDATE t SET a = 1",
    ]);
  });

  it("generated db.ts executes a trigger whose body contains CASE...END", () => {
    const bunCandidates = [
      path.join(os.homedir(), ".bun", "bin", process.platform === "win32" ? "bun.exe" : "bun"),
      "bun",
    ];
    let bun: string | null = null;
    for (const candidate of bunCandidates) {
      const version = spawnSync(candidate, ["--version"], { encoding: "utf-8", timeout: 5000 });
      if (version.status === 0 && /^1\.\d+/.test((version.stdout || "").trim())) {
        bun = candidate;
        break;
      }
    }
    if (!bun) return;

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deskspawn-template-case-"));
    try {
      fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
      fs.writeFileSync(path.join(dir, "src", "lib", "db.ts"), fileContent("src/lib/db.ts"));
      const runner = path.join(dir, "runner.ts");
      fs.writeFileSync(
        runner,
        [
          'import { migrate } from "./src/lib/db.ts";',
          'import { Database } from "bun:sqlite";',
          'const db = new Database(":memory:");',
          "migrate(db, [",
          '  { id: "001_case_trigger", sql: [',
          '    "CREATE TABLE t (a INTEGER);",',
          '    "INSERT INTO t VALUES (1);",',
          '    "CREATE TRIGGER trg_t AFTER UPDATE ON t BEGIN UPDATE t SET a = CASE WHEN a = 1 THEN 2 ELSE 3 END; END;",',
          '    "UPDATE t SET a = 1;",',
          '  ].join("\\n") },',
          "]);",
          'console.log(JSON.stringify(db.query("SELECT a FROM t").all()));',
          "db.close();",
        ].join("\n"),
      );
      const res = spawnSync(bun, [runner], { encoding: "utf-8", timeout: 15000 });
      expect(res.status, res.stderr || res.stdout).toBe(0);
      expect(JSON.parse(res.stdout.trim())).toEqual([{ a: 2 }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("desktop template contains no generic-collection SQL, routes or adapter", () => {
    for (const file of desktopFiles()) {
      expect(file.content, `${file.path} must not contain an entries table`).not.toContain("entries");
      expect(file.content, `${file.path} must not contain /api/data/`).not.toContain("/api/data/");
      expect(file.content, `${file.path} must not contain ApiAdapter`).not.toContain("ApiAdapter");
    }
  });

  it("desktop server.ts exposes the notes resource routes", () => {
    const server = fileContent("src/server.ts");
    expect(server).toContain("/api/health");
    expect(server).toContain('app.get("/api/notes"');
    expect(server).toContain('app.post("/api/notes"');
    expect(server).toContain('app.patch("/api/notes/:id"');
    expect(server).toContain('app.delete("/api/notes/:id"');
    expect(server).toContain('{ error: "title is required" }, 400');
    expect(server).toContain('{ error: "Not found" }, 404');
  });

  it("desktop server.test.ts uses :memory: and never targets ./data/app.db", () => {
    const testFile = fileContent("src/server.test.ts");
    expect(testFile).toContain('process.env.DATABASE_URL = ":memory:"');
    expect(testFile).toContain('await import("./server")');
    expect(testFile).toContain("migrate(db)");
    expect(testFile).not.toContain("./data/app.db");
  });

  it("desktop app-data.ts calls /api/notes through the fixed api helper", () => {
    const appData = fileContent("src/lib/app-data.ts");
    expect(appData).toContain("'/api/notes'");
    expect(appData).toContain("from './api'");
    expect(appData).toContain("export async function listNotes");
    expect(appData).toContain("export async function createNote");
    expect(appData).toContain("export async function updateNote");
    expect(appData).toContain("export async function deleteNote");
    expect(fileContent("src/lib/api.ts")).toContain("api<T>");
  });

  it("desktop main.tsx renders directly while the web main.tsx initialises storage", () => {
    expect(fileContent("src/main.tsx")).not.toContain("initStorage");
    const web = getTemplateFiles("ja", false);
    expect(web.find((f) => f.path === "src/main.tsx")!.content).toContain("initStorage");
    const webData = web.find((f) => f.path === "src/lib/app-data.ts")!.content;
    expect(webData).toContain("from './storage'");
    expect(webData).toContain("getStorage()");
  });
});

// ── 回帰テスト（監査 2026-08-27 で実測検出した P1-P10 の再発防止） ──────────
describe("generated template regression guards (audit 2026-08-27)", () => {
  // Rust 側（apps/desktop/src-tauri/src/engine/security.rs の
  // FORBIDDEN_TS_PATTERNS）と同期させること。
  const FORBIDDEN_TS_PATTERNS = [
    "eval(",
    "new Function(",
    "document.write(",
    ".innerHTML",
    "child_process",
    "exec(",
    "execSync(",
    "spawn(",
    "spawnSync(",
  ];

  it("generated files contain no forbidden TS patterns (P10-1)", () => {
    for (const isDesktop of [false, true]) {
      const files = getTemplateFiles("ja", isDesktop);
      for (const file of files) {
        for (const pattern of FORBIDDEN_TS_PATTERNS) {
          expect(
            file.content,
            `${file.path} must not contain forbidden pattern: ${pattern}`,
          ).not.toContain(pattern);
        }
      }
    }
  });

  it("desktop package.json devDependencies include @types/bun and @types/node (P10-2)", () => {
    const files = getTemplateFiles("ja", true);
    const pkg = JSON.parse(
      files.find((f) => f.path === "package.json")!.content,
    ) as { devDependencies: Record<string, string> };
    expect(pkg.devDependencies["@types/bun"]).toBeDefined();
    expect(pkg.devDependencies["@types/node"]).toBeDefined();
  });

  it("generated db.ts isolates tests via lazy DATABASE_URL + :memory: branch (P10-3)", () => {
    const files = getTemplateFiles("ja", true);
    const db = files.find((f) => f.path === "src/lib/db.ts")!.content;
    // DATABASE_URL must be read lazily inside openDb() — not at module top level,
    // otherwise tests cannot switch to ":memory:" without touching the live DB.
    expect(db).toContain("function getDbUrl()");
    expect(db).toContain('":memory:"');
    expect(db).toContain('new Database(":memory:")');
  });

  it("desktop vite.config.ts preview proxies /api to the backend port (P9)", () => {
    const files = getTemplateFiles("ja", true);
    const vite = files.find((f) => f.path === "vite.config.ts")!.content;
    expect(vite).toContain("preview:");
    expect(vite).toContain('"/api"');
    expect(vite).toContain("http://localhost:4174");
  });
});
