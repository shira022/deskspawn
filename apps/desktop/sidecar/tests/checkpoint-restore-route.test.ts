import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import type { Server } from "http";
import { setCheckpointDbDepsForTests, type DbRestoreImpact } from "../src/checkpoint-db.js";
import { inspectFailedSummary, type PendingMigrationSummary } from "../src/migration-guard.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "deskspawn-checkpoint-route-"));
const appsDir = path.join(tmpRoot, "apps");
const fakeBunFile = path.join(tmpRoot, "fake-bun");
const fakeApiFile = path.join(tmpRoot, "fake-api.mjs");
const spawnCounterFile = path.join(tmpRoot, "spawn-count.txt");

const SAMPLE_SERVER_TS = [
  "const port = Number(process.env.PORT || 4174);",
  "Bun.serve({",
  "  port,",
  "  fetch(req) {",
  '    if (new URL(req.url).pathname === "/api/health") return new Response("ok");',
  '    return new Response("not found", { status: 404 });',
  "  },",
  "});",
  "",
].join("\n");

const FIXED_IMPACT: DbRestoreImpact = {
  tables: [{ table: 'notes', rowsLost: 2, rowsRestored: 1, rowsChanged: 3, countOnly: false }],
  droppedTables: [{ table: 'old_logs', rows: 4 }],
  totalLost: 2,
  totalRestored: 1,
  totalChanged: 3,
};

let prevRoot: string | undefined;
let prevProjects: string | undefined;
let prevBunPath: string | undefined;
let prevAuthToken: string | undefined;
let server: Server | undefined;
let port = 0;
let mod: typeof import("../src/server.js");
const createdDirs: string[] = [];

function makeApp(): { appId: string; dir: string } {
  const appId = `app-${crypto.randomUUID().replace(/-/g, "")}`;
  const dir = path.join(appsDir, appId);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  createdDirs.push(dir);
  return { appId, dir };
}

function writeMigrationsMeta(filePath: string, ids: string[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(ids), "utf-8");
}

function writeCheckpoint(
  dir: string,
  checkpointId: string,
  opts: { withSnapshot: boolean; snapshotBytes?: string },
): void {
  const cpDir = path.join(dir, ".deskspawn", "checkpoints", checkpointId);
  fs.mkdirSync(path.join(cpDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(cpDir, "src", "App.tsx"), "CHECKPOINT-SOURCE", "utf-8");
  if (opts.withSnapshot) {
    fs.writeFileSync(
      path.join(cpDir, ".db-meta.json"),
      JSON.stringify({ appliedMigrations: ["001_init"] }),
      "utf-8",
    );
    const snapshotPath = path.join(cpDir, ".db-snapshot", "app.db");
    fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    fs.writeFileSync(snapshotPath, opts.snapshotBytes ?? "SNAPSHOT-DB", "utf-8");
    writeMigrationsMeta(`${snapshotPath}.migrations.json`, ["001_init"]);
  }
}

function restoreCheckpointRoute(
  body: Record<string, unknown>,
): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/checkpoints/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function spawnCount(): number {
  try {
    return fs.readFileSync(spawnCounterFile, "utf-8").trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

async function isApiPortAlive(candidatePort: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${candidatePort}/api/health`, {
      signal: AbortSignal.timeout(200),
    });
    return res.ok;
  } catch {
    return false;
  }
}

describe("checkpoint restore route and approval invalidation", () => {
  beforeAll(async () => {
    fs.mkdirSync(appsDir, { recursive: true });
    fs.writeFileSync(
      fakeApiFile,
      [
        'import http from "node:http";',
        'import fs from "node:fs";',
        "",
        "const port = Number(process.env.PORT);",
        `const counter = ${JSON.stringify(spawnCounterFile)};`,
        "try { fs.appendFileSync(counter, `spawn ${port}\\n`); } catch {}",
        "",
        "const server = http.createServer((_req, res) => {",
        '  res.writeHead(200, { "Content-Type": "application/json" });',
        "  res.end('{\"ok\":true}');",
        "});",
        "server.on('error', (err) => {",
        "  if (err.code === 'EADDRINUSE') server.listen(port + 100, '127.0.0.1');",
        "});",
        'server.listen(port, "127.0.0.1");',
        "",
      ].join("\n"),
      "utf-8",
    );
    fs.writeFileSync(fakeBunFile, `#!/bin/sh\nexec node ${JSON.stringify(fakeApiFile)} "$@"\n`, "utf-8");
    fs.chmodSync(fakeBunFile, 0o755);

    prevRoot = process.env.DESKSPAWN_ROOT;
    prevProjects = process.env.DESKSPAWN_PROJECTS_DIR;
    prevBunPath = process.env.BUN_PATH;
    prevAuthToken = process.env.DESKSPAWN_AUTH_TOKEN;
    process.env.DESKSPAWN_ROOT = tmpRoot;
    process.env.DESKSPAWN_PROJECTS_DIR = appsDir;
    process.env.BUN_PATH = fakeBunFile;
    delete process.env.DESKSPAWN_AUTH_TOKEN;

    setCheckpointDbDepsForTests({
      snapshotDb: async (src, dest) => {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
      },
      readAppliedIds: async (dbPath) => {
        const meta = `${dbPath}.migrations.json`;
        if (!fs.existsSync(meta)) return [];
        try {
          const parsed = JSON.parse(fs.readFileSync(meta, "utf-8")) as unknown;
          return Array.isArray(parsed)
            ? parsed.filter((id): id is string => typeof id === "string")
            : [];
        } catch {
          return [];
        }
      },
      diffDb: async () => FIXED_IMPACT,
    });
    mod = await import("../src/server.js");
    server = await new Promise<Server>((resolve) => {
      const s = mod.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no local port");
    port = address.port;
  });

  afterEach(() => {
    while (createdDirs.length > 0) {
      fs.rmSync(createdDirs.pop()!, { recursive: true, force: true });
    }
    mod?.setMigrationInspectorForTests(null);
    mod?.resetMigrationGateStateForTests();
    mod?.setActivePreviewDirForTests(null);
  });

  afterAll(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/preview/stop`, { method: "POST" });
    } catch { /* best effort */ }
    setCheckpointDbDepsForTests(null);
    for (let i = 0; i < 20; i++) {
      const alive = await Promise.all(
        Array.from({ length: 11 }, (_, k) => isApiPortAlive(4174 + k)),
      );
      if (!alive.some(Boolean)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (prevRoot === undefined) delete process.env.DESKSPAWN_ROOT;
    else process.env.DESKSPAWN_ROOT = prevRoot;
    if (prevProjects === undefined) delete process.env.DESKSPAWN_PROJECTS_DIR;
    else process.env.DESKSPAWN_PROJECTS_DIR = prevProjects;
    if (prevBunPath === undefined) delete process.env.BUN_PATH;
    else process.env.BUN_PATH = prevBunPath;
    if (prevAuthToken === undefined) delete process.env.DESKSPAWN_AUTH_TOKEN;
    else process.env.DESKSPAWN_AUTH_TOKEN = prevAuthToken;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("first diverged call returns the full result and leaves data/app.db unchanged", async () => {
    const { appId, dir } = makeApp();
    const dbPath = path.join(dir, "data", "app.db");
    fs.writeFileSync(dbPath, "CURRENT-DB", "utf-8");
    writeMigrationsMeta(`${dbPath}.migrations.json`, ["001_init", "002_later"]);
    writeCheckpoint(dir, "cp1", { withSnapshot: true });

    const res = await restoreCheckpointRoute({ appId, checkpointId: "cp1" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      dbState: "diverged",
      dbRestored: false,
      checkpointMigrations: ["001_init"],
      currentMigrations: ["001_init", "002_later"],
      snapshotAvailable: true,
      impact: FIXED_IMPACT,
    });
    expect(fs.readFileSync(dbPath, "utf-8")).toBe("CURRENT-DB");
    expect(fs.readFileSync(path.join(dir, "src", "App.tsx"), "utf-8")).toBe("CHECKPOINT-SOURCE");
  });

  it("second call with restoreCode=false swaps the DB without touching source files", async () => {
    const { appId, dir } = makeApp();
    const dbPath = path.join(dir, "data", "app.db");
    fs.writeFileSync(dbPath, "CURRENT-DB", "utf-8");
    writeMigrationsMeta(`${dbPath}.migrations.json`, ["001_init", "002_later"]);
    writeCheckpoint(dir, "cp1", { withSnapshot: true });
    fs.writeFileSync(`${dbPath}-wal`, "wal", "utf-8");
    fs.writeFileSync(`${dbPath}-shm`, "shm", "utf-8");

    const first = await restoreCheckpointRoute({ appId, checkpointId: "cp1" });
    expect(first.status).toBe(200);
    expect((await first.json()).dbState).toBe("diverged");
    fs.writeFileSync(path.join(dir, "src", "App.tsx"), "SECOND-CALL-SENTINEL", "utf-8");

    const second = await restoreCheckpointRoute({
      appId,
      checkpointId: "cp1",
      restoreDb: true,
      restoreCode: false,
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      ok: true,
      dbState: "diverged",
      dbRestored: true,
    });
    expect(fs.readFileSync(dbPath, "utf-8")).toBe("SNAPSHOT-DB");
    expect(fs.existsSync(`${dbPath}-wal`)).toBe(false);
    expect(fs.existsSync(`${dbPath}-shm`)).toBe(false);
    expect(fs.readFileSync(path.join(dir, "src", "App.tsx"), "utf-8")).toBe("SECOND-CALL-SENTINEL");
  });

  it("returns 409 CHECKPOINT_DB_SNAPSHOT_MISSING when diverged without a snapshot", async () => {
    const { appId, dir } = makeApp();
    const dbPath = path.join(dir, "data", "app.db");
    fs.writeFileSync(dbPath, "CURRENT-DB", "utf-8");
    writeMigrationsMeta(`${dbPath}.migrations.json`, ["001_init", "002_later"]);
    writeCheckpoint(dir, "cp-no-snap", { withSnapshot: false });

    const res = await restoreCheckpointRoute({
      appId,
      checkpointId: "cp-no-snap",
      restoreDb: true,
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ errorCode: "CHECKPOINT_DB_SNAPSHOT_MISSING" });
    expect(fs.readFileSync(dbPath, "utf-8")).toBe("CURRENT-DB");
  });

  it("returns full result fields with dbState no_database when no DB exists", async () => {
    const { appId, dir } = makeApp();
    writeCheckpoint(dir, "cp-empty", { withSnapshot: false });

    const res = await restoreCheckpointRoute({ appId, checkpointId: "cp-empty" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      dbState: "no_database",
      dbRestored: false,
      checkpointMigrations: [],
      currentMigrations: [],
      snapshotAvailable: false,
      impact: null,
    });
  });

  it("rejects approval of the __inspect_failed__ synthetic summary with 409 and no spawn", async () => {
    const { appId, dir } = makeApp();
    fs.writeFileSync(path.join(dir, "data", "app.db"), "", "utf-8");
    const failed = inspectFailedSummary();
    mod.setMigrationInspectorForTests(async () => failed);
    const before = spawnCount();

    const res = await fetch(`http://127.0.0.1:${port}/api/preview/migrations/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId, migrations: [{ id: "__inspect_failed__", sql: "" }] }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "Migration inspection failed",
      errorCode: "MIGRATION_INSPECT_FAILED",
      pendingMigrations: failed,
    });
    expect(spawnCount()).toBe(before);
  });

  it("invalidates a SQL-hash approval when the same migration id changes SQL", async () => {
    const { appId, dir } = makeApp();
    fs.writeFileSync(path.join(dir, "data", "app.db"), "", "utf-8");
    fs.writeFileSync(path.join(dir, "src", "server.ts"), SAMPLE_SERVER_TS, "utf-8");
    const summaryA: PendingMigrationSummary = {
      databaseExists: true,
      destructive: false,
      pending: [{ id: "002_x", sql: "CREATE TABLE a (id INT);", changes: [], destructive: false }],
    };
    const summaryB: PendingMigrationSummary = {
      databaseExists: true,
      destructive: true,
      pending: [{ id: "002_x", sql: "DROP TABLE a;", changes: [], destructive: true }],
    };
    const emptySummary: PendingMigrationSummary = {
      databaseExists: true,
      destructive: false,
      pending: [],
    };
    const responses = [summaryA, summaryA, emptySummary, emptySummary, summaryB];
    let callIndex = 0;
    mod.setMigrationInspectorForTests(async () => {
      const value = responses[Math.min(callIndex++, responses.length - 1)];
      return value;
    });
    const before = spawnCount();

    expect(await mod.evaluateMigrationGate(dir)).toEqual(summaryA);

    const res = await fetch(`http://127.0.0.1:${port}/api/preview/migrations/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appId,
        migrations: [{ id: "002_x", sql: "CREATE TABLE a (id INT);" }],
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ approved: true, started: true, stillPending: [] });
    expect(spawnCount()).toBe(before + 1);
    expect(await mod.evaluateMigrationGate(dir)).toBeNull();
    expect(await mod.evaluateMigrationGate(dir)).toEqual(summaryB);
  });

  it("returns 409 when the same migration id changes SQL before approval and records no approval", async () => {
    const { appId, dir } = makeApp();
    fs.writeFileSync(path.join(dir, "data", "app.db"), "", "utf-8");
    const summaryA: PendingMigrationSummary = {
      databaseExists: true,
      destructive: false,
      pending: [{ id: "002_x", sql: "CREATE TABLE a (id INT);", changes: [], destructive: false }],
    };
    const summaryB: PendingMigrationSummary = {
      databaseExists: true,
      destructive: true,
      pending: [{ id: "002_x", sql: "DROP TABLE a;", changes: [], destructive: true }],
    };
    const responses = [summaryA, summaryB];
    let callIndex = 0;
    mod.setMigrationInspectorForTests(async () => responses[Math.min(callIndex++, responses.length - 1)]);
    const before = spawnCount();

    const pending = await fetch(
      `http://127.0.0.1:${port}/api/preview/migrations/pending?appId=${appId}`,
    );
    expect(await pending.json()).toEqual({ pendingMigrations: summaryA });

    const res = await fetch(`http://127.0.0.1:${port}/api/preview/migrations/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appId,
        migrations: [{ id: "002_x", sql: summaryA.pending[0].sql }],
      }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: "pending migrations changed",
      errorCode: "PENDING_MIGRATIONS_CHANGED",
      pendingMigrations: summaryB,
    });
    expect(spawnCount()).toBe(before);

    mod.setMigrationInspectorForTests(async () => summaryA);
    expect(await mod.evaluateMigrationGate(dir)).toEqual(summaryA);
  });
});
