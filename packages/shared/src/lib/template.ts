import type { FileEntry } from "./storage-opfs";
import type { LanguageCode } from "./languages";
import { templateLocale, type TemplateLocale } from "./template-locale";

// ============================================================
// Default App Template (React + Vite + Tailwind CSS v4)
//
// Copied into every new app created in the browser version.
// The language parameter selects locale-aware file content.
// ============================================================

// ── Language-independent file helpers ──────────────────────────

function getIndexHtml(lang: string): string {
  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <title>Generated App</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>`;
}

const PACKAGE_JSON = JSON.stringify(
  {
    name: "generated-app",
    private: true,
    version: "0.1.0",
    type: "module",
    scripts: {
      dev: "vite",
      build: "tsc -b && vite build",
      preview: "vite preview",
    },
    dependencies: {
      clsx: "^2.1.1",
      "lucide-react": "^0.468.0",
      react: "^18.3.1",
      "react-dom": "^18.3.1",
      "tailwind-merge": "^2.6.0",
      zustand: "^5.0.2",
    },
    devDependencies: {
      "@tailwindcss/vite": "^4.3.0",
      "@types/react": "^18.3.12",
      "@types/react-dom": "^18.3.1",
      "@vitejs/plugin-react": "^4.3.4",
      tailwindcss: "^4.3.0",
      typescript: "~5.6.3",
      vite: "^6.0.0",
    },
  },
  null,
  2,
);

/**
 * Desktop package.json — full-stack generated app (ADR-010).
 * Adds a Hono backend (bun:sqlite for persistence, zero extra deps beyond
 * hono) and vitest for the quality loop (P5). The dev server runs vite for
 * the frontend and `bun src/server.ts` for the API.
 */
const PACKAGE_JSON_DESKTOP = JSON.stringify(
  {
    name: "generated-app",
    private: true,
    version: "0.1.0",
    type: "module",
    scripts: {
      dev: "vite",
      "dev:api": "bun --watch src/server.ts",
      build: "tsc -b && vite build",
      preview: "vite preview",
      test: "bun test",
    },
    dependencies: {
      clsx: "^2.1.1",
      hono: "^4.6.14",
      "lucide-react": "^0.468.0",
      react: "^18.3.1",
      "react-dom": "^18.3.1",
      "tailwind-merge": "^2.6.0",
      zustand: "^5.0.2",
    },
    devDependencies: {
      "@tailwindcss/vite": "^4.3.0",
      "@types/bun": "^1.1.0",
      "@types/node": "^22.0.0",
      "@types/react": "^18.3.12",
      "@types/react-dom": "^18.3.1",
      "@vitejs/plugin-react": "^4.3.4",
      tailwindcss: "^4.3.0",
      typescript: "~5.6.3",
      vite: "^6.0.0",
    },
  },
  null,
  2,
);

const TSCONFIG_JSON = JSON.stringify(
  {
    compilerOptions: {
      target: "ES2020",
      useDefineForClassFields: true,
      lib: ["ES2020", "DOM", "DOM.Iterable"],
      module: "ESNext",
      skipLibCheck: true,
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
      isolatedModules: true,
      moduleDetection: "force",
      noEmit: true,
      jsx: "react-jsx",
      strict: true,
      baseUrl: ".",
      paths: {
        "@/*": ["./src/*"],
      },
    },
    include: ["src"],
  },
  null,
  2,
);

const VITE_CONFIG = `import path from "path";
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 5174,
    strictPort: false,
  },
});`;

/**
 * Desktop vite.config.ts — full-stack generated app (ADR-010).
 * API proxy: /api → Hono backend (default 4174, auto-fallback +10).
 * The actual backend port is patched by DeskSpawn at app creation.
 */
function getViteConfigDesktop(apiPort: number): string {
  return `import path from "path";
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [
    tailwindcss(),
    react(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: {
    port: 4173,
    strictPort: false,
    proxy: {
      "/api": {
        target: "http://localhost:${apiPort}",
        changeOrigin: true,
      },
    },
  },
  preview: {
    proxy: {
      "/api": "http://localhost:${apiPort}",
    },
  },
});`;
}

/**
 * Desktop Hono backend — the generated app's API (ADR-010).
 * Each entity is a real SQLite table (see src/lib/db.ts) exposed as a REST
 * resource. Run with `bun src/server.ts`.
 *
 * IMPORTANT: bun auto-starts the server from the default export when the file
 * is the entry point. Do NOT call Bun.serve() manually here — it would bind
 * the port twice (EADDRINUSE). hostname is pinned to 127.0.0.1 to avoid
 * binding conflicts on Windows/WSL. When imported by tests (bun test) this
 * module is not an entry point, so no server starts — use app.request().
 */
const SERVER_TS = `import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import { openDb, query, get, run } from "./lib/db";

export interface Note {
  id: string;
  title: string;
  body: string | null;
  created_at: string;
  updated_at: string;
}

// Build the routes around an injected database so tests can pass a throwaway
// in-memory connection. CORS is intentionally omitted: the frontend reaches
// this API through Vite's same-origin /api proxy, never from a foreign origin.
export function createApp(db: Database) {
  const app = new Hono();

  app.get("/api/health", (c) => c.json({ status: "ok" }));

  app.get("/api/notes", (c) => {
    const notes = query<Note>(
      db,
      "SELECT id, title, body, created_at, updated_at FROM notes ORDER BY created_at DESC",
    );
    return c.json(notes);
  });

  app.post("/api/notes", async (c) => {
    const input = await c.req.json();
    if (!input || typeof input.title !== "string" || !input.title) {
      return c.json({ error: "title is required" }, 400);
    }
    const now = new Date().toISOString();
    const note: Note = {
      id: crypto.randomUUID(),
      title: input.title,
      body: typeof input.body === "string" ? input.body : null,
      created_at: now,
      updated_at: now,
    };
    run(
      db,
      "INSERT INTO notes (id, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [note.id, note.title, note.body, note.created_at, note.updated_at],
    );
    return c.json(note, 201);
  });

  app.patch("/api/notes/:id", async (c) => {
    const id = c.req.param("id");
    const existing = get<Note>(
      db,
      "SELECT id, title, body, created_at, updated_at FROM notes WHERE id = ?",
      [id],
    );
    if (!existing) return c.json({ error: "Not found" }, 404);

    const patch = await c.req.json();
    if (patch && patch.title !== undefined && (typeof patch.title !== "string" || !patch.title)) {
      return c.json({ error: "title must be a non-empty string" }, 400);
    }
    const title = patch && typeof patch.title === "string" ? patch.title : existing.title;
    const body =
      patch && Object.prototype.hasOwnProperty.call(patch, "body")
        ? typeof patch.body === "string" ? patch.body : null
        : existing.body;
    const updated_at = new Date().toISOString();
    run(db, "UPDATE notes SET title = ?, body = ?, updated_at = ? WHERE id = ?", [
      title,
      body,
      updated_at,
      id,
    ]);
    return c.json({ ...existing, title, body, updated_at });
  });

  app.delete("/api/notes/:id", (c) => {
    const result = run(db, "DELETE FROM notes WHERE id = ?", [c.req.param("id")]);
    if (result.changes === 0) return c.json({ error: "Not found" }, 404);
    return c.body(null, 204);
  });

  return app;
}

const db = openDb();
export const app = createApp(db);

const port = Number(process.env.PORT) || 4174;
export default {
  port,
  hostname: "127.0.0.1",
  fetch: app.fetch,
};
`;
const DB_TS = `import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, unlinkSync } from "fs";
import path from "path";

// DATABASE_URL is read lazily inside openDb() so tests can set ":memory:"
// before the first open (a module-level read would touch the live database).
function getDbUrl(): string {
  return process.env.DATABASE_URL || "file:./data/app.db";
}

// Append-only schema history. To change the schema, append a new entry with a
// NEW id; never edit an already-applied migration and never drop user data.
export const MIGRATIONS: { id: string; sql: string }[] = [
  {
    id: "001_init",
    sql:
      "CREATE TABLE IF NOT EXISTS notes (" +
      "id TEXT PRIMARY KEY," +
      " title TEXT NOT NULL," +
      " body TEXT," +
      " created_at TEXT NOT NULL," +
      " updated_at TEXT NOT NULL);" +
      "CREATE INDEX IF NOT EXISTS idx_notes_created_at ON notes(created_at);",
  },
];

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let i = 0;
  const n = sql.length;
  let triggerDepth = 0;
  let caseDepth = 0;
  while (i < n) {
    const ch = sql[i];
    if (ch === "-" && sql[i + 1] === "-") {
      i += 2;
      while (i < n && sql[i] !== "\\n") i++;
      current += " ";
      continue;
    }
    if (ch === "/" && sql[i + 1] === "*") {
      i += 2;
      while (i < n && !(sql[i] === "*" && sql[i + 1] === "/")) i++;
      i = Math.min(n, i + 2);
      current += " ";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "\`") {
      const quote = ch;
      current += ch;
      i++;
      while (i < n) {
        const c = sql[i];
        current += c;
        i++;
        if (c === quote) {
          if (i < n && sql[i] === quote) {
            current += sql[i++];
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (ch === "[") {
      current += ch;
      i++;
      while (i < n && sql[i] !== "]") {
        current += sql[i++];
      }
      if (i < n) current += sql[i++];
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let word = "";
      while (i < n && /[A-Za-z0-9_$]/.test(sql[i])) {
        word += sql[i++];
      }
      const upper = word.toUpperCase();
      if (triggerDepth > 0) {
        if (upper === "CASE") caseDepth++;
        else if (upper === "END") {
          if (caseDepth > 0) caseDepth--;
          else triggerDepth--;
        } else if (upper === "BEGIN") triggerDepth++;
      } else if (
        upper === "BEGIN" &&
        /^CREATE\\s+(?:TEMP\\s+|TEMPORARY\\s+)?TRIGGER\\b/i.test(current.trim())
      ) {
        triggerDepth = 1;
        caseDepth = 0;
      }
      current += word;
      continue;
    }
    if (ch === ";" && triggerDepth === 0) {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      i++;
      continue;
    }
    current += ch;
    i++;
  }
  const trimmed = current.trim();
  if (trimmed) statements.push(trimmed);
  return statements;
}

export function migrate(
  db: Database,
  migrations = MIGRATIONS,
  dbPath?: string,
): void {
  db.query(
    "CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)",
  ).run();
  const applied = new Set(
    (db.query("SELECT id FROM _migrations").all() as { id: string }[]).map((row) => row.id),
  );
  const pending = migrations.filter((migration) => !applied.has(migration.id));
  if (pending.length === 0) return;

  if (dbPath && applied.size > 0 && existsSync(dbPath)) {
    const backupDir = path.resolve(path.dirname(dbPath), "..", ".deskspawn", "db-backups");
    const safeId = pending[0].id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
    try {
      mkdirSync(backupDir, { recursive: true });
      let stampMs = Date.now();
      let backupPath = path.join(
        backupDir,
        \`\${new Date(stampMs).toISOString().replace(/[:.]/g, "-")}-\${safeId}.db\`,
      );
      while (existsSync(backupPath)) {
        stampMs += 1;
        backupPath = path.join(
          backupDir,
          \`\${new Date(stampMs).toISOString().replace(/[:.]/g, "-")}-\${safeId}.db\`,
        );
      }
      db.query("VACUUM INTO ?").run(backupPath);
    } catch {
      console.warn("database backup failed");
      throw new Error("database backup failed; migration aborted");
    }
    try {
      const maxBackups = 5;
      const files = readdirSync(backupDir)
        .filter((name) => name.endsWith(".db"))
        .sort();
      for (const name of files.slice(0, Math.max(0, files.length - maxBackups))) {
        unlinkSync(path.join(backupDir, name));
      }
    } catch {
      console.warn("database backup prune failed");
    }
  }

  const apply = db.transaction((batch: { id: string; sql: string }[]) => {
    for (const migration of batch) {
      const statements = splitSqlStatements(migration.sql);
      for (const statement of statements) {
        db.query(statement).run();
      }
      db.query("INSERT INTO _migrations (id, applied_at) VALUES (?, ?)").run(
        migration.id,
        new Date().toISOString(),
      );
    }
  });
  apply(pending);
}

export function openDb(): Database {
  const dbUrl = getDbUrl();
  if (dbUrl === ":memory:") {
    // In-memory DB for tests — no filesystem writes.
    const db = new Database(":memory:");
    db.query("PRAGMA foreign_keys = ON").run();
    migrate(db);
    return db;
  }
  const dbPath = dbUrl.replace(/^file:/, "");
  const dir = path.dirname(path.resolve(dbPath));
  mkdirSync(dir, { recursive: true });
  const db = new Database(path.resolve(dbPath));
  db.query("PRAGMA foreign_keys = ON").run();
  migrate(db, MIGRATIONS, path.resolve(dbPath));
  return db;
}

export function query<T>(db: Database, sql: string, params: unknown[] = []): T[] {
  return db.query(sql).all(...params) as T[];
}

export function get<T>(db: Database, sql: string, params: unknown[] = []): T | undefined {
  return db.query(sql).get(...params) as T | undefined;
}

export function run(
  db: Database,
  sql: string,
  params: unknown[] = [],
): { changes: number; lastInsertRowid: number | bigint } {
  return db.query(sql).run(...params);
}
`;
const SERVER_TEST_TS = `import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { migrate, MIGRATIONS, query } from "./lib/db";

// Set the in-memory URL BEFORE importing ./server so no file is ever written.
// openDb() reads DATABASE_URL lazily, so this connection stays in memory.
process.env.DATABASE_URL = ":memory:";
const { app } = await import("./server");

const jsonHeaders = { "Content-Type": "application/json" };

function createNote(title: string, body?: string) {
  return app.request("/api/notes", {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ title, body }),
  });
}

describe("generated desktop app — real tables (ADR-010)", () => {
  it("serves the health endpoint", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
  });

  it("migrate is idempotent and does not duplicate tables or migrations", () => {
    const db = new Database(":memory:");
    migrate(db);
    const tableNames = () =>
      query<{ name: string }>(
        db,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notes', '_migrations') ORDER BY name",
      ).map((row) => row.name);

    const before = tableNames();
    expect(before).toContain("notes");
    expect(before).toContain("_migrations");
    expect(MIGRATIONS.length).toBeGreaterThan(0);

    // A second run must apply no migration and leave the schema untouched.
    migrate(db);
    expect(tableNames()).toEqual(before);
    expect(query(db, "SELECT id FROM _migrations")).toHaveLength(MIGRATIONS.length);
  });

  it("creates, lists, patches and deletes a note", async () => {
    const created = await createNote("hello", "world");
    expect(created.status).toBe(201);
    const note = await created.json();
    expect(typeof note.id).toBe("string");
    expect(note.title).toBe("hello");
    expect(note.body).toBe("world");

    const listed = await app.request("/api/notes");
    const list = await listed.json();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(note.id);
    expect(list[0].title).toBe("hello");

    const patched = await app.request("/api/notes/" + note.id, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ title: "updated" }),
    });
    expect(patched.status).toBe(200);
    const updated = await patched.json();
    expect(updated.title).toBe("updated");
    expect(updated.body).toBe("world");

    const removed = await app.request("/api/notes/" + note.id, { method: "DELETE" });
    expect(removed.status).toBe(204);
    const after = await app.request("/api/notes");
    expect(await after.json()).toHaveLength(0);
  });

  it("returns 400 when title is missing", async () => {
    const res = await app.request("/api/notes", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ body: "no title" }),
    });
    expect(res.status).toBe(400);
    const error = await res.json();
    expect(error.error).toBeDefined();
  });

  it("returns 404 for unknown ids", async () => {
    const missing = "does-not-exist";
    const patch = await app.request("/api/notes/" + missing, {
      method: "PATCH",
      headers: jsonHeaders,
      body: JSON.stringify({ title: "nope" }),
    });
    expect(patch.status).toBe(404);
    const remove = await app.request("/api/notes/" + missing, { method: "DELETE" });
    expect(remove.status).toBe(404);
  });
});
`;
const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <rect width="100" height="100" rx="20" fill="#6366f1"/>
  <polygon points="56,12 20,54 46,54 40,88 78,40 52,40" fill="white"/>
</svg>`;

const VITE_ENV_DTS = `/// <reference types="vite/client" />
`;

/**
 * Web (SPA) storage adapter factory — IndexedDB via storage-idb.ts.
 * Desktop apps persist through their own Hono + SQLite API instead.
 */
function getStorageTs(): string {
  const adapterFactory = `      const { IndexedDBAdapter } = await import('./storage-idb');
       _instance = await IndexedDBAdapter.create(APP_ID);`;
  return `// ============================================================
// Storage Adapter Interface
// ============================================================
//
// Pre-installed storage adapter for persistent data.
// AI agents: Import via @/lib/storage - do NOT modify this file.
//
// ============================================================

import { APP_ID } from './app-id';

export interface StorageAdapter {
  getAll<T extends { id: string }>(collection: string): Promise<T[]>;
  getById<T extends { id: string }>(collection: string, id: string): Promise<T | null>;
  create<T extends { id: string }>(collection: string, item: Omit<T, 'id' | 'created_at' | 'updated_at'>): Promise<T>;
  update<T extends { id: string }>(collection: string, id: string, item: Partial<Omit<T, 'id'>>): Promise<T>;
  remove(collection: string, id: string): Promise<void>;
  clear(collection: string): Promise<void>;
}

let _instance: StorageAdapter | null = null;
let _initPromise: Promise<StorageAdapter> | null = null;

export function getStorage(): StorageAdapter {
  if (_instance) return _instance;
  // 未初期化の場合は自動で初期化を開始する
  if (!_initPromise) {
    _initPromise = (async () => {
${adapterFactory}
      return _instance!;
    })();
  }
  // 同期的に使いたい場合は initStorage() を事前に呼んでおくこと
  throw new Error('Storage not initialized yet. Call await initStorage() first, or use getStorage() after initialization completes.');
}

export async function initStorage(): Promise<StorageAdapter> {
  if (_instance) return _instance;
  if (!_initPromise) {
${adapterFactory}
  } else {
    _instance = await _initPromise;
  }
  return _instance!;
}
`;
}

const STORAGE_IDB_TS = `// ============================================================
// IndexedDB Storage Adapter (browser-only, no sidecar dependency)
// ============================================================
//
// Pre-installed IndexedDB implementation of the StorageAdapter interface.
// AI agents: Import via @/lib/storage - do NOT modify this file.
//
// ============================================================

import type { StorageAdapter } from './storage';

export class IndexedDBAdapter implements StorageAdapter {
  private db: IDBDatabase | null = null;
  private dbName: string;

  private constructor(dbName: string) {
    this.dbName = dbName;
  }

  static async create(appId: string): Promise<IndexedDBAdapter> {
    const name = \`deskspawn_app_\${appId}\`;
    const adapter = new IndexedDBAdapter(name);
    await adapter.init();
    return adapter;
  }

  private async init() {
    this.db = await openDB(this.dbName);
  }

  // ── Private helpers ──────────────────────────────────────────────

  private async ensureCollection(collection: string): Promise<void> {
    const newDb = await ensureCollectionInternal(this.db!, collection);
    if (newDb) this.db = newDb;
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
    await this.ensureCollection(collection);
    const now = new Date().toISOString();
    const doc = { ...item, id: crypto.randomUUID(), created_at: now, updated_at: now };
    return new Promise<T>((resolve, reject) => {
      const tx = this.db!.transaction(collection, 'readwrite');
      const req = tx.objectStore(collection).add(doc);
      req.onsuccess = () => resolve(doc as unknown as T);
      req.onerror = () => reject(req.error);
    });
  }

  async update<T extends { id: string }>(collection: string, id: string, item: Partial<Omit<T, 'id'>>): Promise<T> {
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
  }

  async remove(collection: string, id: string): Promise<void> {
    await this.ensureCollection(collection);
    return new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(collection, 'readwrite');
      const req = tx.objectStore(collection).delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async clear(collection: string): Promise<void> {
    await this.ensureCollection(collection);
    return new Promise<void>((resolve, reject) => {
      const tx = this.db!.transaction(collection, 'readwrite');
      const req = tx.objectStore(collection).clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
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
`;

const APP_ID_TS_PREFIX = `// ============================================================
// App ID — injected by DeskSpawn at app creation time.
// DO NOT MODIFY: Uniquely identifies this app's IndexedDB.
// ============================================================

export const APP_ID = "`;

const APP_ID_TS_PREFIX_DESKTOP = `// ============================================================
// App ID — injected by DeskSpawn at app creation time.
// DO NOT MODIFY: stable identifier for this generated app.
// ============================================================

export const APP_ID = "`;

const APP_ID_TS_SUFFIX = `";
`;

const MAIN_TSX = `import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { initStorage } from './lib/storage';
import './index.css';

// IndexedDB ストレージを初期化してからアプリを起動する
initStorage().then(() => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  );
});`;

const MAIN_TSX_DESKTOP = `import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';

// No browser storage to initialise: persistence lives in the SQLite API.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);`;

const APP_DATA_TS_WEB = `// Demo data module (web / IndexedDB). Extend it with your own entities.
import { getStorage } from './storage';

export interface Note {
  id: string;
  title: string;
  body: string | null;
  created_at: string;
  updated_at: string;
}

export async function listNotes(): Promise<Note[]> {
  return getStorage().getAll<Note>('notes');
}

export async function createNote(title: string, body = ''): Promise<Note> {
  return getStorage().create<Note>('notes', { title, body });
}

export async function updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body'>>): Promise<Note> {
  return getStorage().update<Note>('notes', id, patch);
}

export async function deleteNote(id: string): Promise<void> {
  return getStorage().remove('notes', id);
}
`;

// Fixed helper — generated apps import it but must never edit it.
const API_TS = `export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  if (!res.ok) {
    let message = 'API error ' + res.status;
    try {
      const body = await res.json();
      if (body && body.error) message = body.error;
    } catch {
      // Response had no JSON error body; keep the status-based message.
    }
    throw new Error(message);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}
`;

const APP_DATA_TS_DESKTOP = `// Demo data module (desktop / SQLite REST). Extend it with your own entities.
import { api } from './api';

export interface Note {
  id: string;
  title: string;
  body: string | null;
  created_at: string;
  updated_at: string;
}

export async function listNotes(): Promise<Note[]> {
  return api<Note[]>('/api/notes');
}

export async function createNote(title: string, body = ''): Promise<Note> {
  return api<Note>('/api/notes', {
    method: 'POST',
    body: JSON.stringify({ title, body }),
  });
}

export async function updateNote(id: string, patch: Partial<Pick<Note, 'title' | 'body'>>): Promise<Note> {
  return api<Note>('/api/notes/' + encodeURIComponent(id), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteNote(id: string): Promise<void> {
  return api<void>('/api/notes/' + encodeURIComponent(id), { method: 'DELETE' });
}
`;

const INDEX_CSS = `@import "tailwindcss";

@custom-variant dark (&:is(.dark *));

@theme inline {
  --color-background: var(--background);
  --color-foreground: var(--foreground);
  --color-card: var(--card);
  --color-card-foreground: var(--card-foreground);
  --color-popover: var(--popover);
  --color-popover-foreground: var(--popover-foreground);
  --color-primary: var(--primary);
  --color-primary-foreground: var(--primary-foreground);
  --color-secondary: var(--secondary);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-muted: var(--muted);
  --color-muted-foreground: var(--muted-foreground);
  --color-accent: var(--accent);
  --color-accent-foreground: var(--accent-foreground);
  --color-destructive: var(--destructive);
  --color-destructive-foreground: var(--destructive-foreground);
  --color-border: var(--border);
  --color-input: var(--input);
  --color-ring: var(--ring);
  --radius-sm: calc(var(--radius) * 0.6);
  --radius-md: calc(var(--radius) * 0.8);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) * 1.4);
  --radius-2xl: calc(var(--radius) * 1.8);
}

:root {
  --radius: 0.625rem;
  --background: #ffffff;
  --foreground: #242424;
  --card: #ffffff;
  --card-foreground: #242424;
  --popover: #ffffff;
  --popover-foreground: #242424;
  --primary: #343434;
  --primary-foreground: #fafafa;
  --secondary: #f5f5f5;
  --secondary-foreground: #343434;
  --muted: #f5f5f5;
  --muted-foreground: #888888;
  --accent: #f5f5f5;
  --accent-foreground: #343434;
  --destructive: #dc2626;
  --border: #e5e5e5;
  --input: #e5e5e5;
  --ring: #aaaaaa;
}

.dark {
  --background: #242424;
  --foreground: #fafafa;
  --card: #343434;
  --card-foreground: #fafafa;
  --popover: #343434;
  --popover-foreground: #fafafa;
  --primary: #eaeaea;
  --primary-foreground: #343434;
  --secondary: #444444;
  --secondary-foreground: #fafafa;
  --muted: #444444;
  --muted-foreground: #aaaaaa;
  --accent: #444444;
  --accent-foreground: #fafafa;
  --destructive: #b91c1c;
  --border: rgba(255, 255, 255, 0.1);
  --input: rgba(255, 255, 255, 0.15);
  --ring: #888888;
}

@layer base {
  * {
    @apply border-border outline-ring/50;
  }
  body {
    @apply bg-background text-foreground;
  }
}`;

// ── Locale-aware file builders ───────────────────────────────────

function getAppTsx(locale: TemplateLocale): string {
  return `// ============================================================
//  DeskSpawn Generated App — Root Component
// ============================================================
//
//  \uD83D\uDCC1 App Structure:
//
//    src/
//      types/          \u2192 TypeScript type definitions
//        index.ts      \u2192  Re-export all types here
//        todo.ts       \u2192  One file per feature domain
//
//      store/          \u2192 Zustand state management
//        index.ts      \u2192  Re-export all stores here
//        todoStore.ts  \u2192  One store file per feature
//
//      api/            \u2192 API communication layer
//        client.ts     \u2192  Base fetch / Tauri invoke wrapper
//        todoApi.ts    \u2192  One API file per feature
//
//      hooks/          \u2192 Custom React hooks
//        index.ts      \u2192  Re-export all hooks here
//        useTodos.ts   \u2192  One hook file per feature
//
//      components/     \u2192 UI components
//        features/     \u2192  Feature-specific components
//        ui/           \u2192  Reusable primitives (create as needed)
//
//      lib/            \u2192 Utility functions
//      App.tsx         \u2192 \u2605 COMPOSITION ROOT (keep minimal)
//      main.tsx        \u2192 Entry point
//
//  \u26A0\uFE0F RULES:
//    1. App.tsx is the COMPOSITION ROOT only — keep it minimal
//    2. When adding a feature, ALWAYS create separate files:
//       types/X.ts + store/XStore.ts + components/X.tsx
//    3. Import from each directory in App.tsx to compose the app
//
// ============================================================

export function App() {
  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-8">
      <div className="text-center space-y-4 max-w-md">
        <div className="flex justify-center">
          <div className="h-12 w-12 rounded-full bg-muted flex items-center justify-center">
            <svg
              className="h-6 w-6 text-muted-foreground"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09zM18.259 8.715L18 9.75l-.259-1.035a3.375 3.375 0 00-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 002.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 002.455 2.456L21.75 6l-1.036.259a3.375 3.375 0 00-2.455 2.456zM16.894 20.567L16.5 21.75l-.394-1.183a2.25 2.25 0 00-1.423-1.423L13.5 18.75l1.183-.394a2.25 2.25 0 001.423-1.423l.394-1.183.394 1.183a2.25 2.25 0 001.423 1.423l1.183.394-1.183.394a2.25 2.25 0 00-1.423 1.423z"
              />
            </svg>
          </div>
        </div>
        <h1 className="text-xl font-semibold">${locale.appWaitingTitle}</h1>
        <p className="text-sm text-muted-foreground">
          ${locale.appWaitingDescLine1}
          <br />
          ${locale.appWaitingDescLine2}
        </p>
      </div>
    </div>
  );
}`;
}

function getStoreIndex(locale: TemplateLocale): string {
  return [
    '// ============================================================',
    '//  State Management (Zustand)',
    '// ============================================================',
    '//',
    locale.storeGuideComment,
    '//    import { create } from "zustand";',
    '//',
    '//    interface TodoStore {',
    '//      todos: Todo[];',
    '//      addTodo: (title: string) => void;',
    '//      toggleTodo: (id: string) => void;',
    '//    }',
    '//',
    '//    export const useTodoStore = create<TodoStore>((set) => ({',
    '//      todos: [],',
    '//      addTodo: (title) =>',
    '//        set((state) => ({',
    '//          todos: [...state.todos, { id: crypto.randomUUID(), title, completed: false }],',
    '//        })),',
    '//      toggleTodo: (id) =>',
    '//        set((state) => ({',
    '//          todos: state.todos.map((t) =>',
    '//            t.id === id ? { ...t, completed: !t.completed } : t',
    '//          ),',
    '//        })),',
    '//    }));',
    '//',
    '// ============================================================',
    '',
    `// ${locale.storeReexportLabel}`,
    '// export { useTodoStore } from "./todoStore";',
  ].join('\n');
}

function getHooksIndex(locale: TemplateLocale): string {
  return [
    '// ============================================================',
    '//  Custom React Hooks',
    '// ============================================================',
    '//',
    locale.hooksGuideComment,
    '//    import { useTodoStore } from "../store";',
    '//    import { useCallback } from "react";',
    '//',
    '//    export function useTodos() {',
    '//      const todos = useTodoStore((s) => s.todos);',
    '//      const addTodo = useTodoStore((s) => s.addTodo);',
    '//',
    '//      const handleAdd = useCallback(',
    '//        (title: string) => addTodo(title),',
    '//        [addTodo],',
    '//      );',
    '//',
    '//      return { todos, addTodo: handleAdd };',
    '//    }',
    '//',
    '// ============================================================',
    '',
    `// ${locale.hooksReexportLabel}`,
    '// export { useTodos } from "./useTodos";',
  ].join('\n');
}

function getTypesIndex(locale: TemplateLocale): string {
  return [
    '// ============================================================',
    '//  Type Definitions',
    '// ============================================================',
    '//',
    locale.typesGuideComment,
    '//    export interface Todo {',
    '//      id: string;',
    '//      title: string;',
    '//      completed: boolean;',
    '//    }',
    '//    export type TodoFilter = "all" | "active" | "completed";',
    '//',
    '// ============================================================',
    '',
    `// ${locale.typesReexportLabel}`,
    '// export type { Todo, TodoFilter } from "./todo";',
  ].join('\n');
}

// ── Public API ──────────────────────────────────────────────────

/** Default backend API port for desktop generated apps (ADR-010). */
export const DESKTOP_API_PORT = 4174;

/**
 * Returns the default app template files with content localized
 * for the given language.
 *
 * @param language - Language code (e.g. "ja", "en"). Falls back to "ja".
 * @param isDesktop - When true, emits the full-stack template (ADR-010):
 *   Hono backend (src/server.ts), real bun:sqlite tables (src/lib/db.ts),
 *   bun test, and a vite config that proxies /api to the backend port.
 */
export function getTemplateFiles(
  language: LanguageCode,
  isDesktop: boolean = false,
): FileEntry[] {
  const locale = templateLocale[language] ?? templateLocale.ja;

  const files: FileEntry[] = [
    { path: "index.html", content: getIndexHtml(language) },
    {
      path: "package.json",
      content: isDesktop ? PACKAGE_JSON_DESKTOP : PACKAGE_JSON,
    },
    { path: "tsconfig.json", content: TSCONFIG_JSON },
    {
      path: "vite.config.ts",
      content: isDesktop ? getViteConfigDesktop(DESKTOP_API_PORT) : VITE_CONFIG,
    },
    { path: "public/favicon.svg", content: FAVICON_SVG },
    { path: "src/vite-env.d.ts", content: VITE_ENV_DTS },
    // IndexedDB storage is web/SPA only. Desktop persists through SQLite.
    ...(isDesktop
      ? []
      : [
          { path: "src/lib/storage.ts", content: getStorageTs() },
          { path: "src/lib/storage-idb.ts", content: STORAGE_IDB_TS },
        ]),
    {
      path: "src/lib/app-id.ts",
      content:
        (isDesktop ? APP_ID_TS_PREFIX_DESKTOP : APP_ID_TS_PREFIX) +
        "__DESKSPAWN_APP_ID__" +
        APP_ID_TS_SUFFIX,
    },
    {
      path: "src/main.tsx",
      content: isDesktop ? MAIN_TSX_DESKTOP : MAIN_TSX,
    },
    { path: "src/index.css", content: INDEX_CSS },
    { path: "src/App.tsx", content: getAppTsx(locale) },
    { path: "src/store/index.ts", content: getStoreIndex(locale) },
    { path: "src/hooks/index.ts", content: getHooksIndex(locale) },
    { path: "src/types/index.ts", content: getTypesIndex(locale) },
    {
      path: "src/lib/app-data.ts",
      content: isDesktop ? APP_DATA_TS_DESKTOP : APP_DATA_TS_WEB,
    },
  ];

  if (isDesktop) {
    // Full-stack additions (ADR-010): Hono API + real bun:sqlite tables.
    files.push(
      { path: "src/lib/api.ts", content: API_TS },
      { path: "src/server.ts", content: SERVER_TS },
      { path: "src/lib/db.ts", content: DB_TS },
      { path: "src/server.test.ts", content: SERVER_TEST_TS },
    );
  }

  return files;
}

/**
 * @deprecated Use `getTemplateFiles(language)` for locale-aware templates.
 *             This constant is kept for backward compatibility and uses Japanese.
 */
export const DEFAULT_TEMPLATE_FILES: FileEntry[] = getTemplateFiles("ja");
