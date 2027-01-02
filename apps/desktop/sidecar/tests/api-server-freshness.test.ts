import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import type { Server } from "http";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "deskspawn-api-fresh-"));
const appsDir = path.join(tmpRoot, "apps");
const fakeApiFile = path.join(tmpRoot, "fake-api.mjs");
const fakeBunFile = path.join(tmpRoot, "fake-bun");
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

let prevRoot: string | undefined;
let prevProjects: string | undefined;
let prevBunPath: string | undefined;
let prevAuthToken: string | undefined;
let server: Server | undefined;
let port = 0;
let mod: typeof import("../src/server.js");

function makeApp(): { appId: string; projectDir: string } {
  const appId = `app-${crypto.randomUUID().replace(/-/g, "")}`;
  const projectDir = path.join(appsDir, appId);
  fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
  return { appId, projectDir };
}

function writeServerEntry(projectDir: string, content: string): void {
  fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
  fs.writeFileSync(path.join(projectDir, "src", "server.ts"), content, "utf-8");
}

function spawnCount(): number {
  try {
    return fs.readFileSync(spawnCounterFile, "utf-8").trim().split("\n").filter(Boolean).length;
  } catch {
    return 0;
  }
}

async function sync(appId: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId }),
  });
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

describe("generated API server freshness", () => {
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
        "http.createServer((_req, res) => {",
        '  res.writeHead(200, { "Content-Type": "application/json" });',
        "  res.end('{\"ok\":true}');",
        '}).listen(port, "127.0.0.1");',
        "",
      ].join("\n"),
      "utf-8",
    );
    fs.writeFileSync(
      fakeBunFile,
      `#!/bin/sh\nexec node ${JSON.stringify(fakeApiFile)} "$@"\n`,
      "utf-8",
    );
    fs.chmodSync(fakeBunFile, 0o755);

    prevRoot = process.env.DESKSPAWN_ROOT;
    prevProjects = process.env.DESKSPAWN_PROJECTS_DIR;
    prevBunPath = process.env.BUN_PATH;
    prevAuthToken = process.env.DESKSPAWN_AUTH_TOKEN;
    process.env.DESKSPAWN_ROOT = tmpRoot;
    process.env.DESKSPAWN_PROJECTS_DIR = appsDir;
    process.env.BUN_PATH = fakeBunFile;
    delete process.env.DESKSPAWN_AUTH_TOKEN;
    mod = await import("../src/server.js");
    server = await new Promise<Server>((resolve) => {
      const s = mod.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no local port");
    port = address.port;
  });

  afterAll(async () => {
    try {
      await fetch(`http://127.0.0.1:${port}/api/preview/stop`, { method: "POST" });
    } catch { /* best effort */ }
    mod?.setActivePreviewDirForTests(null);
    mod?.setMigrationInspectorForTests(null);
    mod?.resetMigrationGateStateForTests();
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

  describe("serverEntryHash", () => {
    it("returns missing when src/server.ts is absent", () => {
      const { projectDir } = makeApp();
      expect(mod.serverEntryHash(projectDir)).toEqual({ state: "missing" });
    });

    it("returns a 64-char hex hash that changes with content", () => {
      const { projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);
      const first = mod.serverEntryHash(projectDir);
      expect(first).toMatchObject({ state: "ok" });
      if (first.state !== "ok") throw new Error("expected ok");
      expect(first.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(mod.serverEntryHash(projectDir)).toEqual(first);

      writeServerEntry(projectDir, `${SAMPLE_SERVER_TS}// changed\n`);
      const second = mod.serverEntryHash(projectDir);
      expect(second).toMatchObject({ state: "ok" });
      if (second.state !== "ok") throw new Error("expected ok");
      expect(second.hash).toMatch(/^[0-9a-f]{64}$/);
      expect(second.hash).not.toBe(first.hash);
    });

    it.skipIf(process.platform === "win32")("returns an error for a symlinked src/server.ts", () => {
      const { projectDir } = makeApp();
      const target = path.join(projectDir, "src", "target.ts");
      fs.writeFileSync(target, SAMPLE_SERVER_TS, "utf-8");
      fs.symlinkSync(target, path.join(projectDir, "src", "server.ts"));
      expect(mod.serverEntryHash(projectDir)).toEqual({
        state: "error",
        message: "src/server.ts is a symlink",
      });
    });

    it("returns an error for a non-regular src/server.ts", () => {
      const { projectDir } = makeApp();
      fs.mkdirSync(path.join(projectDir, "src", "server.ts"));
      expect(mod.serverEntryHash(projectDir)).toEqual({
        state: "error",
        message: "src/server.ts is not a regular file",
      });
    });
  });

  describe("planApiServerAction", () => {
    const dir = "/apps/app-1";
    const entryOk: mod.ServerEntryHash = { state: "ok", hash: "a".repeat(64) };
    const entryMissing: mod.ServerEntryHash = { state: "missing" };
    const entryError: mod.ServerEntryHash = { state: "error", message: "bad entry" };

    it("returns error on an error entry regardless of running state", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryError, runningDir: dir, runningHash: entryOk.hash, alive: true,
      })).toBe("error");
      expect(mod.planApiServerAction({
        dir, entry: entryError, runningDir: null, runningHash: null, alive: false,
      })).toBe("error");
    });

    it("returns stop for a missing entry when it is the running dir", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryMissing, runningDir: dir, runningHash: entryOk.hash, alive: true,
      })).toBe("stop");
      expect(mod.planApiServerAction({
        dir, entry: entryMissing, runningDir: dir, runningHash: entryOk.hash, alive: false,
      })).toBe("stop");
    });

    it("returns none for a missing entry when another dir is running or nothing is tracked", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryMissing, runningDir: "/apps/app-2", runningHash: entryOk.hash, alive: true,
      })).toBe("none");
      expect(mod.planApiServerAction({
        dir, entry: entryMissing, runningDir: null, runningHash: null, alive: false,
      })).toBe("none");
    });

    it("returns start for an ok entry when nothing is alive", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryOk, runningDir: dir, runningHash: entryOk.hash, alive: false,
      })).toBe("start");
    });

    it("returns start for an ok entry when the runningDir differs", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryOk, runningDir: "/apps/app-2", runningHash: entryOk.hash, alive: true,
      })).toBe("start");
    });

    it("returns start for an ok entry when the runningHash differs", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryOk, runningDir: dir, runningHash: "b".repeat(64), alive: true,
      })).toBe("start");
    });

    it("returns none when an ok entry matches the running dir, hash and alive state", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryOk, runningDir: dir, runningHash: entryOk.hash, alive: true,
      })).toBe("none");
    });
  });

  describe("enqueueApiOp", () => {
    it("serializes lifecycle operations without overlap", async () => {
      const events: string[] = [];
      const first = mod.enqueueApiOp(async () => {
        events.push("first:start");
        await new Promise((r) => setTimeout(r, 30));
        events.push("first:end");
        return 1;
      });
      const second = mod.enqueueApiOp(async () => {
        events.push("second:start");
        await new Promise((r) => setTimeout(r, 10));
        events.push("second:end");
        return 2;
      });
      expect(await Promise.all([first, second])).toEqual([1, 2]);
      expect(events).toEqual(["first:start", "first:end", "second:start", "second:end"]);
    });

    it("keeps the chain alive after a rejection", async () => {
      const failed = mod.enqueueApiOp(async () => {
        throw new Error("boom");
      });
      await expect(failed).rejects.toThrow("boom");
      await expect(mod.enqueueApiOp(async () => "ok")).resolves.toBe("ok");
    });
  });

  describe("POST /api/preview/sync with fake bun", () => {
    let activeApp: { appId: string; projectDir: string };
    let activeContent = SAMPLE_SERVER_TS;
    let initialPort = 0;

    it("restarts on first sync, stays stable on second sync, and restarts after an edit", async () => {
      activeApp = makeApp();
      writeServerEntry(activeApp.projectDir, activeContent);
      mod.setActivePreviewDirForTests(activeApp.projectDir);
      const before = spawnCount();

      const firstRes = await sync(activeApp.appId);
      expect(firstRes.status).toBe(200);
      const first = await firstRes.json();
      expect(first).toMatchObject({
        synced: 0,
        desktopDirect: true,
        apiChanged: true,
        apiRestarted: true,
        apiStopped: false,
      });
      expect(first.apiPort).toBeGreaterThan(0);
      expect(spawnCount()).toBe(before + 1);
      initialPort = first.apiPort;

      const secondRes = await sync(activeApp.appId);
      expect(secondRes.status).toBe(200);
      const second = await secondRes.json();
      expect(second).toMatchObject({
        apiChanged: false,
        apiRestarted: false,
        apiStopped: false,
        apiPort: initialPort,
      });
      expect(spawnCount()).toBe(before + 1);

      activeContent = `${SAMPLE_SERVER_TS}// v2\n`;
      writeServerEntry(activeApp.projectDir, activeContent);
      const thirdRes = await sync(activeApp.appId);
      expect(thirdRes.status).toBe(200);
      const third = await thirdRes.json();
      expect(third).toMatchObject({ apiChanged: true, apiRestarted: true });
      expect(third.apiPort).toBeGreaterThan(0);
      expect(spawnCount()).toBe(before + 2);
      initialPort = third.apiPort;
    });

    it("serializes two concurrent syncs after a change into one spawn", async () => {
      const before = spawnCount();
      activeContent = `${SAMPLE_SERVER_TS}// concurrent\n`;
      writeServerEntry(activeApp.projectDir, activeContent);
      const [resA, resB] = await Promise.all([
        sync(activeApp.appId),
        sync(activeApp.appId),
      ]);
      expect(resA.status).toBe(200);
      expect(resB.status).toBe(200);
      const bodyA = await resA.json();
      const bodyB = await resB.json();
      expect(spawnCount()).toBe(before + 1);
      expect(bodyA.apiPort).toBeGreaterThan(0);
      expect(bodyB.apiPort).toBe(bodyA.apiPort);
      expect(bodyA.apiRestarted).toBe(true);
      expect(bodyB.apiRestarted).toBe(false);
      initialPort = bodyA.apiPort;
    });

    it("ignores syncs for another dir or when no preview is active", async () => {
      const other = makeApp();
      writeServerEntry(other.projectDir, SAMPLE_SERVER_TS);
      const otherRes = await sync(other.appId);
      expect(otherRes.status).toBe(200);
      const otherBody = await otherRes.json();
      expect(otherBody).toMatchObject({
        apiIgnored: true,
        apiChanged: false,
        apiRestarted: false,
        apiPort: initialPort,
      });

      mod.setActivePreviewDirForTests(null);
      try {
        const nullRes = await sync(activeApp.appId);
        expect(nullRes.status).toBe(200);
        const nullBody = await nullRes.json();
        expect(nullBody).toMatchObject({
          apiIgnored: true,
          apiChanged: false,
          apiRestarted: false,
        });
      } finally {
        mod.setActivePreviewDirForTests(activeApp.projectDir);
      }
    });

    it.skipIf(process.platform === "win32")(
      "reports apiError for a symlinked entry without taking down the backend",
      async () => {
        const entryPath = path.join(activeApp.projectDir, "src", "server.ts");
        const targetPath = path.join(activeApp.projectDir, "src", "target.ts");
        fs.writeFileSync(targetPath, activeContent, "utf-8");
        fs.rmSync(entryPath);
        fs.symlinkSync(targetPath, entryPath);
        try {
          const res = await sync(activeApp.appId);
          expect(res.status).toBe(200);
          const body = await res.json();
          expect(body.apiChanged).toBe(false);
          expect(body.apiRestarted).toBe(false);
          expect(body.apiError).toContain("symlink");
          expect(body.apiPort).toBe(initialPort);
        } finally {
          fs.rmSync(entryPath, { force: true });
          writeServerEntry(activeApp.projectDir, activeContent);
        }

        const followUpRes = await sync(activeApp.appId);
        expect(followUpRes.status).toBe(200);
        const followUp = await followUpRes.json();
        expect(followUp).toMatchObject({
          apiChanged: false,
          apiRestarted: false,
          apiPort: initialPort,
        });
      },
    );

    it("requires BUN_PATH to be an executable file", async () => {
      const nonExecutable = path.join(tmpRoot, "non-executable-bun");
      fs.writeFileSync(nonExecutable, "#!/bin/sh\n", { mode: 0o644 });
      const previousBunPath = process.env.BUN_PATH;
      process.env.BUN_PATH = nonExecutable;
      writeServerEntry(activeApp.projectDir, `${activeContent}// non-exec bun\n`);
      try {
        const res = await sync(activeApp.appId);
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.apiChanged).toBe(true);
        expect(body.apiError).toContain("Bun");
      } finally {
        process.env.BUN_PATH = previousBunPath;
      }
    });
  });

  describe("migration approval gate", () => {
    const fakeSummary = {
      databaseExists: true,
      destructive: true,
      pending: [
        {
          id: "002_drop_column",
          sql: "ALTER TABLE notes DROP COLUMN body;",
          changes: [
            {
              kind: "drop_column" as const,
              table: "notes",
              columns: ["body"],
              destructive: true,
              summaryKey: "db.migrationApproval.change.dropColumn",
              params: { table: "notes", column: "body" },
              sql: "ALTER TABLE notes DROP COLUMN body",
            },
          ],
          destructive: true,
        },
      ],
    };
    let gatedApp: { appId: string; projectDir: string };

    beforeEach(() => {
      gatedApp = makeApp();
      writeServerEntry(gatedApp.projectDir, SAMPLE_SERVER_TS);
      fs.mkdirSync(path.join(gatedApp.projectDir, "data"), { recursive: true });
      fs.writeFileSync(path.join(gatedApp.projectDir, "data", "app.db"), "");
      mod.setMigrationInspectorForTests(async () => fakeSummary);
    });

    afterEach(async () => {
      mod.setMigrationInspectorForTests(null);
      mod.resetMigrationGateStateForTests();
      mod.setActivePreviewDirForTests(null);
      try {
        await fetch(`http://127.0.0.1:${port}/api/preview/stop`, { method: "POST" });
      } catch { /* best effort */ }
    });

    it("blocks preview sync with needsApproval and does not spawn the API server", async () => {
      mod.setActivePreviewDirForTests(gatedApp.projectDir);
      const before = spawnCount();
      const res = await sync(gatedApp.appId);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        needsApproval: true,
        apiChanged: true,
        apiRestarted: false,
        pendingMigrations: fakeSummary,
      });
      expect(spawnCount()).toBe(before);
    });

    it("returns the full pending summary from GET /api/preview/migrations/pending", async () => {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/preview/migrations/pending?appId=${gatedApp.appId}`,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ pendingMigrations: fakeSummary });

      const missing = await fetch(`http://127.0.0.1:${port}/api/preview/migrations/pending`);
      expect(missing.status).toBe(400);
      const invalid = await fetch(
        `http://127.0.0.1:${port}/api/preview/migrations/pending?appId=../escape`,
      );
      expect(invalid.status).toBe(400);
    });

    it("rejects mismatched approval migrations with 409 and starts the API server on matching sql", async () => {
      const approve = (migrations: Array<{ id: string; sql: string }>) =>
        fetch(`http://127.0.0.1:${port}/api/preview/migrations/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ appId: gatedApp.appId, migrations }),
        });

      const before = spawnCount();
      const wrong = await approve([{ id: "002_wrong", sql: fakeSummary.pending[0].sql }]);
      expect(wrong.status).toBe(409);
      expect(await wrong.json()).toMatchObject({
        error: "pending migrations changed",
        errorCode: "PENDING_MIGRATIONS_CHANGED",
        pendingMigrations: fakeSummary,
      });
      expect(spawnCount()).toBe(before);

      const alteredSql = await approve([
        { id: "002_drop_column", sql: "ALTER TABLE notes DROP COLUMN other;" },
      ]);
      expect(alteredSql.status).toBe(409);
      expect((await alteredSql.json()).errorCode).toBe("PENDING_MIGRATIONS_CHANGED");
      expect(spawnCount()).toBe(before);

      const malformed = await fetch(
        `http://127.0.0.1:${port}/api/preview/migrations/approve`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ appId: gatedApp.appId, ids: ["002_drop_column"] }),
        },
      );
      expect(malformed.status).toBe(400);
      expect((await malformed.json()).errorCode).toBe("INVALID_MIGRATIONS");
      expect(spawnCount()).toBe(before);

      const right = await approve([
        { id: "002_drop_column", sql: fakeSummary.pending[0].sql },
      ]);
      expect(right.status).toBe(200);
      expect(await right.json()).toMatchObject({ approved: true, started: true });
      expect(spawnCount()).toBe(before + 1);

      mod.setActivePreviewDirForTests(gatedApp.projectDir);
      const followUp = await sync(gatedApp.appId);
      expect(followUp.status).toBe(200);
      const body = await followUp.json();
      expect(body.needsApproval).toBeUndefined();
      expect(body.apiRestarted).toBe(false);
      expect(spawnCount()).toBe(before + 1);
    });

    it("stops the old API server when the gate blocks a restart", async () => {
      const approve = await fetch(`http://127.0.0.1:${port}/api/preview/migrations/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appId: gatedApp.appId,
          migrations: [{ id: "002_drop_column", sql: fakeSummary.pending[0].sql }],
        }),
      });
      expect(approve.status).toBe(200);
      const { apiPort } = (await approve.json()) as { apiPort: number };
      expect(apiPort).toBeGreaterThan(0);
      expect(await isApiPortAlive(apiPort)).toBe(true);

      mod.resetMigrationGateStateForTests();
      mod.setActivePreviewDirForTests(gatedApp.projectDir);
      writeServerEntry(gatedApp.projectDir, `${SAMPLE_SERVER_TS}// changed\n`);

      const res = await sync(gatedApp.appId);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        needsApproval: true,
        apiStopped: true,
        apiPort: 0,
      });
      expect(await isApiPortAlive(apiPort)).toBe(false);
    });

    it("reject clears blocked state without spawning the API server", async () => {
      const before = spawnCount();
      const res = await fetch(`http://127.0.0.1:${port}/api/preview/migrations/reject`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId: gatedApp.appId }),
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ rejected: true });
      expect(spawnCount()).toBe(before);
    });
  });
});
