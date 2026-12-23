import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import type { Server } from "http";

const rootDir = fs.mkdtempSync(path.join(process.cwd(), ".api-server-freshness-"));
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
    process.env.DESKSPAWN_ROOT = rootDir;
    process.env.DESKSPAWN_PROJECTS_DIR = appsDir;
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
      await fetch(`http://127.0.0.1:${port}/api/preview/stop`, { method: "POST" }).catch(() => {});
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    if (prevRoot === undefined) delete process.env.DESKSPAWN_ROOT;
    else process.env.DESKSPAWN_ROOT = prevRoot;
    if (prevProjects === undefined) delete process.env.DESKSPAWN_PROJECTS_DIR;
    else process.env.DESKSPAWN_PROJECTS_DIR = prevProjects;
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  describe("serverEntryHash", () => {
    it("returns null when src/server.ts is missing", () => {
      const { projectDir } = makeApp();
      expect(mod.serverEntryHash(projectDir)).toBeNull();
    });

    it("returns a 64-char hex hash when src/server.ts exists and changes with content", () => {
      const { projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);
      const first = mod.serverEntryHash(projectDir);
      expect(first).toMatch(/^[0-9a-f]{64}$/);
      expect(mod.serverEntryHash(projectDir)).toBe(first);

      writeServerEntry(projectDir, `${SAMPLE_SERVER_TS}// changed\n`);
      const second = mod.serverEntryHash(projectDir);
      expect(second).toMatch(/^[0-9a-f]{64}$/);
      expect(second).not.toBe(first);
    });
  });

  describe("shouldRestartApiServer", () => {
    it("returns false for a missing file and a null started hash", () => {
      const { projectDir } = makeApp();
      expect(mod.shouldRestartApiServer(projectDir, null)).toBe(false);
    });

    it("returns true for a new file with a null started hash", () => {
      const { projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);
      expect(mod.shouldRestartApiServer(projectDir, null)).toBe(true);
    });

    it("returns false when content matches the started hash", () => {
      const { projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);
      expect(mod.shouldRestartApiServer(projectDir, mod.serverEntryHash(projectDir))).toBe(false);
    });

    it("returns true when content differs from the started hash", () => {
      const { projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);
      const startedHash = mod.serverEntryHash(projectDir);
      writeServerEntry(projectDir, `${SAMPLE_SERVER_TS}// changed\n`);
      expect(mod.shouldRestartApiServer(projectDir, startedHash)).toBe(true);
    });
  });

  describe("POST /api/preview/sync", () => {
    it("reports the API change on a freshly written src/server.ts and no change on a second sync", async () => {
      const { appId, projectDir } = makeApp();
      writeServerEntry(projectDir, SAMPLE_SERVER_TS);

      const first = await fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId }),
      });
      expect(first.status).toBe(200);
      const firstBody = await first.json();
      expect(firstBody).toMatchObject({ synced: 0, desktopDirect: true, apiChanged: true });
      expect(typeof firstBody.apiRestarted).toBe("boolean");

      const second = await fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ appId }),
      });
      expect(second.status).toBe(200);
      const secondBody = await second.json();
      // The started hash is only recorded when the first sync actually restarted the API
      // server; on CI bun may be unavailable, so the change is still reported on the next sync.
      expect(secondBody.apiChanged).toBe(!firstBody.apiRestarted);
      expect(secondBody.apiRestarted).toBe(false);
    });
  });
});
