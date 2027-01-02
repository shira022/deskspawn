import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawnSync } from "child_process";
import type { Server } from "http";
import { setCheckpointDbDepsForTests } from "../src/checkpoint-db.js";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "deskspawn-db-backups-"));
const appsDir = path.join(tmpRoot, "apps");
const fakeBunFile = path.join(tmpRoot, "fake-bun");

let prevRoot: string | undefined;
let prevProjects: string | undefined;
let prevBunPath: string | undefined;
let prevAuthToken: string | undefined;
let server: Server | undefined;
let port = 0;
let mod: typeof import("../src/server.js");
const createdDirs: string[] = [];

function defaultSnapshotDeps() {
  return {
    snapshotDb: async (src: string, dest: string) => {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    },
  };
}

function makeApp(): string {
  const appId = `app-${crypto.randomUUID().replace(/-/g, "")}`;
  const dir = path.join(appsDir, appId);
  fs.mkdirSync(dir, { recursive: true });
  createdDirs.push(dir);
  return appId;
}

function appDir(appId: string): string {
  return path.join(appsDir, appId);
}

function backupDir(appId: string): string {
  return path.join(appDir(appId), ".deskspawn", "db-backups");
}

function writeBackup(appId: string, fileName: string, content: string, mtime?: Date): string {
  const dir = backupDir(appId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, fileName);
  fs.writeFileSync(filePath, content, "utf-8");
  if (mtime) fs.utimesSync(filePath, mtime, mtime);
  return filePath;
}

function writeCurrentDb(appId: string, content: string): string {
  const dir = path.join(appDir(appId), "data");
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "app.db");
  fs.writeFileSync(filePath, content, "utf-8");
  return filePath;
}

function list(appId?: string): Promise<Response> {
  const query = appId === undefined ? "" : `?appId=${encodeURIComponent(appId)}`;
  return fetch(`http://127.0.0.1:${port}/api/db/backups${query}`);
}

function restore(appId: string, fileName: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/db/backups/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, fileName }),
  });
}

function backupNames(appId: string): string[] {
  return fs.readdirSync(backupDir(appId)).sort();
}

function resolveRealBun(): string | null {
  const candidates = [
    path.join(os.homedir(), '.bun', 'bin', process.platform === 'win32' ? 'bun.exe' : 'bun'),
    'bun',
  ];
  for (const candidate of candidates) {
    const res = spawnSync(candidate, ['--version'], { encoding: 'utf-8', timeout: 5000 });
    if (res.status === 0 && /^1\.\d+/.test((res.stdout || '').trim())) return candidate;
  }
  return null;
}

function runBunScript(bun: string, script: string, args: string[]): string {
  const res = spawnSync(bun, ['-e', script, ...args], { encoding: 'utf-8', timeout: 15000 });
  if (res.status !== 0) throw new Error(`bun script failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

const CREATE_WAL_BACKUP_SCRIPT = `import { Database } from "bun:sqlite";
import { copyFileSync } from "fs";
const db = new Database(process.argv[1]);
db.exec("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;");
db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, marker TEXT); INSERT INTO t VALUES (1, 'base');");
db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
db.exec("INSERT INTO t VALUES (2, 'wal-only');");
copyFileSync(process.argv[1], process.argv[2]);
copyFileSync(process.argv[1] + "-wal", process.argv[2] + "-wal");
`;

const READ_MARKERS_SCRIPT = `import { Database } from "bun:sqlite";
const db = new Database(process.argv[1], { readonly: true });
console.log(JSON.stringify(db.query("SELECT marker FROM t ORDER BY id").all().map((r) => r.marker)));
db.close();
`;

describe("DB backups endpoints", () => {
  beforeAll(async () => {
    fs.mkdirSync(appsDir, { recursive: true });
    fs.writeFileSync(fakeBunFile, "#!/bin/sh\nexit 0\n", "utf-8");
    fs.chmodSync(fakeBunFile, 0o755);

    prevRoot = process.env.DESKSPAWN_ROOT;
    prevProjects = process.env.DESKSPAWN_PROJECTS_DIR;
    prevBunPath = process.env.BUN_PATH;
    prevAuthToken = process.env.DESKSPAWN_AUTH_TOKEN;
    process.env.DESKSPAWN_ROOT = tmpRoot;
    process.env.DESKSPAWN_PROJECTS_DIR = appsDir;
    process.env.BUN_PATH = fakeBunFile;
    delete process.env.DESKSPAWN_AUTH_TOKEN;
    setCheckpointDbDepsForTests(defaultSnapshotDeps());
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
  });

  afterAll(async () => {
    setCheckpointDbDepsForTests(null);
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

  it("lists regular .db backups newest first with size and ISO modifiedAt", async () => {
    const appId = makeApp();
    writeBackup(appId, "2026-01-01T00-00-00-000Z-pre-migration.db", "old", new Date("2026-01-01T00:00:00.000Z"));
    writeBackup(appId, "2026-03-01T00-00-00-000Z-pre-migration.db", "newest-content", new Date("2026-03-01T00:00:00.000Z"));
    writeBackup(appId, "2026-02-01T00-00-00-000Z-pre-migration.db", "middle", new Date("2026-02-01T00:00:00.000Z"));
    writeBackup(appId, "notes.txt", "ignored");
    fs.mkdirSync(path.join(backupDir(appId), "folder.db"), { recursive: true });
    if (process.platform !== "win32") {
      fs.symlinkSync(
        path.join(backupDir(appId), "2026-01-01T00-00-00-000Z-pre-migration.db"),
        path.join(backupDir(appId), "2026-04-01T00-00-00-000Z-link.db"),
      );
    }

    const res = await list(appId);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      backups: [
        {
          fileName: "2026-03-01T00-00-00-000Z-pre-migration.db",
          sizeBytes: "newest-content".length,
          modifiedAt: "2026-03-01T00:00:00.000Z",
        },
        {
          fileName: "2026-02-01T00-00-00-000Z-pre-migration.db",
          sizeBytes: "middle".length,
          modifiedAt: "2026-02-01T00:00:00.000Z",
        },
        {
          fileName: "2026-01-01T00-00-00-000Z-pre-migration.db",
          sizeBytes: "old".length,
          modifiedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
  });

  it("returns an empty list when the backups directory is missing and 404 when the app is missing", async () => {
    const appId = makeApp();
    const empty = await list(appId);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ backups: [] });

    const missing = await list("app-00000000000000000000000000000000");
    expect(missing.status).toBe(404);
    const missingBody = await missing.json();
    if (typeof missingBody.error === "string") expect(missingBody.error).not.toContain(tmpRoot);
  });

  it("rejects missing and invalid appId with 400", async () => {
    expect((await list()).status).toBe(400);
    expect((await list("../escape")).status).toBe(400);
    expect((await list("not-an-app-id")).status).toBe(400);
  });

  it("restores a backup, removes WAL/SHM, saves a pre-restore copy, and prunes to 5 backups", async () => {
    const appId = makeApp();
    writeCurrentDb(appId, "CURRENT-DB");
    fs.writeFileSync(path.join(appDir(appId), "data", "app.db-wal"), "wal", "utf-8");
    fs.writeFileSync(path.join(appDir(appId), "data", "app.db-shm"), "shm", "utf-8");
    for (let i = 1; i <= 5; i++) {
      writeBackup(appId, `2026-01-0${i}T00-00-00-000Z-pre-migration.db`, `backup-${i}`);
    }

    const fileName = "2026-01-03T00-00-00-000Z-pre-migration.db";
    const res = await restore(appId, fileName);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ restored: true, fileName });

    expect(fs.readFileSync(path.join(appDir(appId), "data", "app.db"), "utf-8")).toBe("backup-3");
    expect(fs.existsSync(path.join(appDir(appId), "data", "app.db-wal"))).toBe(false);
    expect(fs.existsSync(path.join(appDir(appId), "data", "app.db-shm"))).toBe(false);

    const names = backupNames(appId);
    expect(names).toHaveLength(5);
    const preRestore = names.find((name) => name.endsWith("-pre-restore.db"));
    expect(preRestore).toBeDefined();
    expect(fs.readFileSync(path.join(backupDir(appId), preRestore!), "utf-8")).toBe("CURRENT-DB");
    expect(names).toContain(fileName);
    expect(names).not.toContain("2026-01-01T00-00-00-000Z-pre-migration.db");
  });

  it("falls back to a raw file safety backup when snapshotDb throws and prunes siblings", async () => {
    const appId = makeApp();
    writeCurrentDb(appId, "CORRUPT-DB");
    fs.writeFileSync(path.join(appDir(appId), "data", "app.db-wal"), "wal", "utf-8");
    fs.writeFileSync(path.join(appDir(appId), "data", "app.db-shm"), "shm", "utf-8");
    for (let i = 1; i <= 5; i++) {
      const name = `2026-01-0${i}T00-00-00-000Z-pre-migration.db`;
      writeBackup(appId, name, `backup-${i}`);
    }
    const oldest = "2026-01-01T00-00-00-000Z-pre-migration.db";
    fs.writeFileSync(path.join(backupDir(appId), `${oldest}-wal`), "old-wal", "utf-8");
    fs.writeFileSync(path.join(backupDir(appId), `${oldest}-shm`), "old-shm", "utf-8");
    const fileName = "2026-01-03T00-00-00-000Z-pre-migration.db";
    fs.writeFileSync(path.join(backupDir(appId), `${fileName}-wal`), "keep-wal", "utf-8");

    setCheckpointDbDepsForTests({
      snapshotDb: async () => {
        throw new Error("corrupt db");
      },
    });
    try {
      const res = await restore(appId, fileName);
      expect(res.status).toBe(200);
      expect(fs.readFileSync(path.join(appDir(appId), "data", "app.db"), "utf-8")).toBe("backup-3");

      const preRestore = backupNames(appId).find((name) => name.endsWith("-pre-restore.db"));
      expect(preRestore).toBeDefined();
      expect(fs.readFileSync(path.join(backupDir(appId), preRestore!), "utf-8")).toBe("CORRUPT-DB");
      expect(fs.readFileSync(path.join(backupDir(appId), `${preRestore!}-wal`), "utf-8")).toBe("wal");
      expect(fs.readFileSync(path.join(backupDir(appId), `${preRestore!}-shm`), "utf-8")).toBe("shm");

      expect(fs.existsSync(path.join(backupDir(appId), oldest))).toBe(false);
      expect(fs.existsSync(path.join(backupDir(appId), `${oldest}-wal`))).toBe(false);
      expect(fs.existsSync(path.join(backupDir(appId), `${oldest}-shm`))).toBe(false);
      expect(fs.readFileSync(path.join(backupDir(appId), `${fileName}-wal`), "utf-8")).toBe("keep-wal");
    } finally {
      setCheckpointDbDepsForTests(defaultSnapshotDeps());
    }
  });

  it("rejects traversal and invalid file names without changing the current DB", async () => {
    const appId = makeApp();
    const currentDb = writeCurrentDb(appId, "UNTOUCHED");
    writeBackup(appId, "2026-01-01T00-00-00-000Z-pre-migration.db", "backup-1");

    for (const fileName of ["../x.db", "a/b.db", "x.txt", "..db", "missing.db", "a\\b.db"]) {
      const res = await restore(appId, fileName);
      expect([400, 404]).toContain(res.status);
      const body = await res.json();
      if (typeof body.error === "string") expect(body.error).not.toContain(tmpRoot);
      expect(fs.readFileSync(currentDb, "utf-8")).toBe("UNTOUCHED");
      expect(fs.readdirSync(backupDir(appId))).toEqual(["2026-01-01T00-00-00-000Z-pre-migration.db"]);
    }
  });

  it("returns 404 for a missing app and 400 for a missing appId on restore", async () => {
    const missing = await restore("app-00000000000000000000000000000000", "2026-01-01.db");
    expect(missing.status).toBe(404);
    const noAppId = await restore("", "2026-01-01.db");
    expect(noAppId.status).toBe(400);
  });

  it("restores a raw WAL backup pair so uncheckpointed rows are present", async () => {
    const bun = resolveRealBun();
    if (!bun) { console.warn("bun not available; skipping WAL restore test"); return; }
    const appId = makeApp();
    const fileName = "2026-05-01T00-00-00-000Z-pre-migration.db";
    const backupPath = path.join(backupDir(appId), fileName);
    fs.mkdirSync(backupDir(appId), { recursive: true });
    runBunScript(bun, CREATE_WAL_BACKUP_SCRIPT, [
      path.join(appDir(appId), 'wal-source.db'),
      backupPath,
    ]);
    expect(fs.existsSync(`${backupPath}-wal`)).toBe(true);

    const baseOnly = path.join(appDir(appId), 'base-only.db');
    fs.copyFileSync(backupPath, baseOnly);
    expect(JSON.parse(runBunScript(bun, READ_MARKERS_SCRIPT, [baseOnly]))).toEqual(['base']);
    expect(JSON.parse(runBunScript(bun, READ_MARKERS_SCRIPT, [backupPath]))).toEqual(['base', 'wal-only']);
    const expectedWal = fs.readFileSync(`${backupPath}-wal`);

    writeCurrentDb(appId, "OLD-DB");
    fs.writeFileSync(path.join(appDir(appId), 'data', 'app.db-wal'), 'stale-wal', 'utf-8');
    fs.writeFileSync(path.join(appDir(appId), 'data', 'app.db-shm'), 'stale-shm', 'utf-8');

    const res = await restore(appId, fileName);
    expect(res.status).toBe(200);
    expect(fs.readFileSync(path.join(appDir(appId), 'data', 'app.db-wal'))).toEqual(expectedWal);
    expect(JSON.parse(
      runBunScript(bun, READ_MARKERS_SCRIPT, [path.join(appDir(appId), 'data', 'app.db')]),
    )).toEqual(['base', 'wal-only']);
  });

  it("removes stale data/app.db-wal when restoring a backup without sidecars", async () => {
    const bun = resolveRealBun();
    if (!bun) { console.warn("bun not available; skipping WAL restore test"); return; }
    const appId = makeApp();
    writeCurrentDb(appId, "OLD-DB");
    fs.writeFileSync(path.join(appDir(appId), 'data', 'app.db-wal'), 'stale-wal', 'utf-8');
    const baseSource = path.join(appDir(appId), 'base-source.db');
    runBunScript(bun, CREATE_WAL_BACKUP_SCRIPT, [
      path.join(appDir(appId), 'wal-source.db'),
      baseSource,
    ]);
    const fileName = "2026-06-01T00-00-00-000Z-pre-migration.db";
    fs.mkdirSync(backupDir(appId), { recursive: true });
    fs.writeFileSync(path.join(backupDir(appId), fileName), fs.readFileSync(baseSource));

    const res = await restore(appId, fileName);
    expect(res.status).toBe(200);
    expect(fs.existsSync(path.join(appDir(appId), 'data', 'app.db-wal'))).toBe(false);
    expect(fs.existsSync(path.join(appDir(appId), 'data', 'app.db-shm'))).toBe(false);
    expect(JSON.parse(
      runBunScript(bun, READ_MARKERS_SCRIPT, [path.join(appDir(appId), 'data', 'app.db')]),
    )).toEqual(['base']);
  });
});
