import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import type { Server } from "http";

const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "deskspawn-api-fresh-"));
const appsDir = path.join(rootDir, "apps");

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

describe("generated API server freshness", () => {
  beforeAll(async () => {
    fs.mkdirSync(appsDir, { recursive: true });
    prevRoot = process.env.DESKSPAWN_ROOT;
    prevProjects = process.env.DESKSPAWN_PROJECTS_DIR;
    prevBunPath = process.env.BUN_PATH;
    process.env.DESKSPAWN_ROOT = rootDir;
    process.env.DESKSPAWN_PROJECTS_DIR = appsDir;
    // Non-existent explicit override makes resolveBunPath() return null so no process is ever spawned.
    process.env.BUN_PATH = path.join(rootDir, "no-bun");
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
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (prevRoot === undefined) delete process.env.DESKSPAWN_ROOT;
    else process.env.DESKSPAWN_ROOT = prevRoot;
    if (prevProjects === undefined) delete process.env.DESKSPAWN_PROJECTS_DIR;
    else process.env.DESKSPAWN_PROJECTS_DIR = prevProjects;
    if (prevBunPath === undefined) delete process.env.BUN_PATH;
    else process.env.BUN_PATH = prevBunPath;
    fs.rmSync(rootDir, { recursive: true, force: true });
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

    it("returns an error for a non-regular file or an oversized entry", () => {
      const { projectDir } = makeApp();
      fs.mkdirSync(path.join(projectDir, "src", "server.ts"));
      expect(mod.serverEntryHash(projectDir)).toEqual({
        state: "error",
        message: "src/server.ts is not a regular file",
      });
      fs.rmdirSync(path.join(projectDir, "src", "server.ts"));
      writeServerEntry(projectDir, "x".repeat(2 * 1024 * 1024 + 1));
      expect(mod.serverEntryHash(projectDir)).toEqual({
        state: "error",
        message: "src/server.ts exceeds 2 MiB",
      });
    });
  });

  describe("planApiServerAction", () => {
    const dir = "/apps/app-1";
    const entryOk: mod.ServerEntryHash = { state: "ok", hash: "a".repeat(64) };
    const entryMissing: mod.ServerEntryHash = { state: "missing" };
    const entryError: mod.ServerEntryHash = { state: "error", message: "bad entry" };

    it("returns none on an error entry regardless of running state", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryError, runningDir: dir, runningHash: entryOk.hash, alive: true,
      })).toBe("none");
    });

    it("returns stop for a missing entry when the backend is alive", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryMissing, runningDir: dir, runningHash: entryOk.hash, alive: true,
      })).toBe("stop");
    });

    it("returns stop for a missing entry when a runningDir is tracked even if not alive", () => {
      expect(mod.planApiServerAction({
        dir, entry: entryMissing, runningDir: dir, runningHash: entryOk.hash, alive: false,
      })).toBe("stop");
    });

    it("returns none for a missing entry when nothing is tracked and nothing is alive", () => {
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

  describe("POST /api/preview/sync", () => {
    it("reports an API change and a stable error when src/server.ts exists but bun is unavailable", async () => {
      const { appId, projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);

      const res = await fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        synced: 0,
        desktopDirect: true,
        apiChanged: true,
        apiRestarted: false,
        apiStopped: false,
      });
      expect(typeof body.apiPort).toBe("number");
      expect(body.apiError).toContain("Bun");
    });

    it("reports no API change when src/server.ts is absent", async () => {
      const { appId } = makeApp();

      const res = await fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({
        apiChanged: false,
        apiRestarted: false,
        apiStopped: false,
      });
    });
  });
});
