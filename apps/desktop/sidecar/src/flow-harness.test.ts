import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import type { Server } from "http";
import { pathToFileURL } from "url";
import {
  FLOW_HARNESS_ALLOWED_ORIGINS,
  FLOW_HARNESS_SCRIPT,
  PLUGIN_FILE_CONTENT,
  patchViteConfigForFlowHarness,
} from "./flow-harness.js";

const createdDirs: string[] = [];
const ALLOWED_ORIGIN = "http://tauri.localhost";

function makeProjectDir(): string {
  const dir = fs.mkdtempSync(path.join(process.cwd(), ".flow-harness-test-"));
  createdDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of createdDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("patchViteConfigForFlowHarness", () => {
  it("patches a one-line plugins array and is idempotent", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = "import { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [tailwindcss(), react()] });\n";
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("deskspawn-flow-harness");
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("plugins: [flowHarnessPlugin(), tailwindcss(), react()]");
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(true);

    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("patches a multi-line plugins array", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "import { defineConfig } from 'vite';",
      "export default defineConfig({",
      "  plugins: [",
      "    tailwindcss(),",
      "    react(),",
      "  ],",
      "});",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("plugins: [flowHarnessPlugin(),");
    expect(patched).toContain("tailwindcss(),");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("requires both the import line and the plugin call to consider a config patched", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    fs.writeFileSync(
      config,
      "// deskspawn-flow-harness\nimport flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';\nexport default { plugins: [] };\n",
      "utf-8",
    );

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(patched).toContain("plugins: [flowHarnessPlugin()]");
    expect(patched).not.toContain("flowHarnessPlugin(), ");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
  });

  it("normalizes a double-quoted import without double-inserting the plugin call", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      'import flowHarnessPlugin from "./deskspawn-flow-harness.plugin.mjs";',
      "export default defineConfig({ plugins: [tailwindcss(), react()] });",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).not.toContain('"./deskspawn-flow-harness.plugin.mjs"');
    expect(patched).toContain("plugins: [flowHarnessPlugin(), tailwindcss(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
  });

  it("strips an import with a trailing comment and a same-line, extension-less import", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      'import flowHarnessPlugin from "./deskspawn-flow-harness.plugin.mjs"; // added',
      "import react from '@vitejs/plugin-react'; import flowHarnessPlugin from 'deskspawn-flow-harness.plugin';",
      "export default defineConfig({ plugins: [react()] });",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("import react from '@vitejs/plugin-react';");
    expect(patched.match(/flowHarnessPlugin\(\)/g)).toHaveLength(1);
    expect(patched).toContain("plugins: [flowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("inserts the call when a comment or string outside the plugins array mentions flowHarnessPlugin()", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "// note: flowHarnessPlugin() is required",
      'const note = "flowHarnessPlugin()";',
      "export default defineConfig({ plugins: [react()] });",
      "// flowHarnessPlugin()",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("plugins: [flowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("patches an empty plugins array without a trailing comma or space", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = "export default defineConfig({ plugins: [] });\n";
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("plugins: [flowHarnessPlugin()]");
    expect(patched).not.toContain("flowHarnessPlugin(), ");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("tolerates a canonical import with a missing call and a call with a missing import", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    fs.writeFileSync(
      config,
      "import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';\nexport default { plugins: [react()] };\n",
      "utf-8",
    );
    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const first = fs.readFileSync(config, "utf-8");
    expect(first.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(first).toContain("plugins: [flowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);

    fs.writeFileSync(config, "export default { plugins: [flowHarnessPlugin(), react()] };\n", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const second = fs.readFileSync(config, "utf-8");
    expect(second.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(second).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(second).toContain("plugins: [flowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
  });

  it("leaves a config with both a non-canonical import and a call without a duplicate call", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "export default {",
      "  plugins: [",
      "    flowHarnessPlugin(),",
      "    react(),",
      "  ],",
      "};",
      'import flowHarnessPlugin from "./deskspawn-flow-harness.plugin.mjs";',
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.match(/import flowHarnessPlugin/g)).toHaveLength(1);
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched.match(/flowHarnessPlugin\(\)/g)).toHaveLength(1);
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("restores a missing or tampered plugin file even when the config is already patched", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const patchedConfig = [
      "// deskspawn-flow-harness",
      "import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';",
      "export default { plugins: [flowHarnessPlugin(), react()] };",
      "",
    ].join("\n");
    fs.writeFileSync(config, patchedConfig, "utf-8");
    const pluginPath = path.join(dir, "deskspawn-flow-harness.plugin.mjs");

    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patchedConfig);
    expect(fs.readFileSync(pluginPath, "utf-8")).toBe(PLUGIN_FILE_CONTENT);

    fs.writeFileSync(pluginPath, "tampered", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(pluginPath, "utf-8")).toBe(PLUGIN_FILE_CONTENT);
    expect(fs.readFileSync(config, "utf-8")).toBe(patchedConfig);
  });

  it("refuses to patch a symlinked vite.config.ts", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    const outside = path.join(dir, "outside.ts");
    fs.writeFileSync(outside, "export default { plugins: [] };\n", "utf-8");
    fs.symlinkSync(outside, path.join(dir, "vite.config.ts"));

    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(fs.readFileSync(outside, "utf-8")).toBe("export default { plugins: [] };\n");
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);
  });

  it("inserts the header after leading comments and uses no trailing space on a bare plugins line", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "/// <reference types=\"vite/client\" />",
      "// @ts-nocheck",
      "/* generated config */",
      "import { defineConfig } from 'vite';",
      "export default defineConfig({",
      "  plugins: [",
      "    react(),",
      "  ],",
      "});",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.startsWith('/// <reference types="vite/client" />\n// @ts-nocheck\n/* generated config */\n// deskspawn-flow-harness\n')).toBe(true);
    expect(patched).toContain("  plugins: [flowHarnessPlugin(),\n    react(),");
    expect(patched).not.toContain("flowHarnessPlugin(), \n");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
  });

  it("returns false without writing the plugin file when vite.config.ts or the anchor is absent", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);

    const config = path.join(dir, "vite.config.ts");
    fs.writeFileSync(config, "export default {};\n", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe("export default {};\n");
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);

    const commented = "// note: plugins: [ moved elsewhere\nexport default {};\n";
    fs.writeFileSync(config, commented, "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(commented);
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);
  });

  it("refuses to overwrite a symlinked plugin file", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = "export default { plugins: [] };\n";
    fs.writeFileSync(config, original, "utf-8");
    const pluginPath = path.join(dir, "deskspawn-flow-harness.plugin.mjs");
    const targetPath = path.join(dir, "elsewhere.mjs");
    fs.writeFileSync(targetPath, "export default {};\n", "utf-8");
    fs.symlinkSync(targetPath, pluginPath);

    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(fs.readFileSync(config, "utf-8")).toBe(original);
    expect(fs.readFileSync(targetPath, "utf-8")).toBe("export default {};\n");
  });

  it("ignores a commented-out plugins array and inserts into the live array", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const commentedOut = "// export default defineConfig({ plugins: [react()] });";
    const original = [
      "// import flowHarnessPlugin from './evil.mjs';",
      commentedOut,
      "/* old: plugins: [react()] */",
      "export default defineConfig({ plugins: [react()] });",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.split("\n")).toContain(commentedOut);
    expect(patched).toContain("export default defineConfig({ plugins: [flowHarnessPlugin(), react()] });");
    expect(patched).not.toContain("// export default defineConfig({ plugins: [flowHarnessPlugin()");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("does not duplicate the call when a nested array precedes flowHarnessPlugin()", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = "export default defineConfig({ plugins: [conditional([a, b]), flowHarnessPlugin(), react()] });\n";
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched.match(/flowHarnessPlugin\(\)/g)).toHaveLength(1);
    expect(patched).toContain("plugins: [conditional([a, b]), flowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("patches a plugins array with a newline between the colon and the bracket", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "export default defineConfig({",
      "  plugins:",
      "    [",
      "      react(),",
      "    ],",
      "});",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("  plugins:\n    [flowHarnessPlugin(),\n      react(),");
    expect(patched).not.toContain("flowHarnessPlugin(), \n");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);

    fs.writeFileSync(config, "export default defineConfig({ plugins:\n    [] });\n", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    expect(fs.readFileSync(config, "utf-8")).toContain("plugins:\n    [flowHarnessPlugin()]");
    expect(fs.readFileSync(config, "utf-8")).not.toContain("flowHarnessPlugin(), ");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
  });

  it("refuses a foreign flowHarnessPlugin import without writing any file", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const singleQuoted = [
      "import flowHarnessPlugin from './evil-plugin.mjs';",
      "export default defineConfig({ plugins: [react()] });",
      "",
    ].join("\n");
    fs.writeFileSync(config, singleQuoted, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(fs.readFileSync(config, "utf-8")).toBe(singleQuoted);
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);

    const doubleQuoted = [
      'import flowHarnessPlugin from "https://evil.example/harness.mjs";',
      "export default defineConfig({ plugins: [react()] });",
      "",
    ].join("\n");
    fs.writeFileSync(config, doubleQuoted, "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(doubleQuoted);
    expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);
  });

  it("inserts the call when only a longer identifier containing flowHarnessPlugin is called", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = "export default defineConfig({ plugins: [myflowHarnessPlugin(), react()] });\n";
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("plugins: [flowHarnessPlugin(), myflowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("refuses to patch when the config declares a local flowHarnessPlugin binding", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    for (const declaration of [
      "function flowHarnessPlugin() {}",
      "export function flowHarnessPlugin() {}",
      "const flowHarnessPlugin = () => ({});",
      "let flowHarnessPlugin;",
      "var flowHarnessPlugin;",
      "class flowHarnessPlugin {}",
    ]) {
      const original = `${declaration}\nexport default defineConfig({ plugins: [react()] });\n`;
      fs.writeFileSync(config, original, "utf-8");

      expect(patchViteConfigForFlowHarness(dir)).toBe(false);
      expect(warn).toHaveBeenCalled();
      expect(fs.readFileSync(config, "utf-8")).toBe(original);
      expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);
    }
  });

  it("skips regex literals before the plugins array without desyncing string tracking", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      'const strip = /[\'"]/g;',
      'const escaped = /[\'"\\/]/g;',
      'function clean(s) { return /* comment */ /[\'"]/g.test(s); }',
      'const note = "plugins: [notReal()]";',
      "export default defineConfig({ plugins: [react()] });",
      "",
    ].join("\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain('const strip = /[\'"]/g;');
    expect(patched).toContain('const escaped = /[\'"\\/]/g;');
    expect(patched).toContain("plugins: [flowHarnessPlugin(), react()]");
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });

  it("refuses to patch when our plugin module is imported under another binding name", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    for (const specifier of ["'./sub/deskspawn-flow-harness.plugin.mjs'", '"./deskspawn-flow-harness.plugin"']) {
      const original = [
        `import harness from ${specifier};`,
        "export default defineConfig({ plugins: [harness(), react()] });",
        "",
      ].join("\n");
      fs.writeFileSync(config, original, "utf-8");

      expect(patchViteConfigForFlowHarness(dir)).toBe(false);
      expect(warn).toHaveBeenCalled();
      expect(fs.readFileSync(config, "utf-8")).toBe(original);
      expect(fs.existsSync(path.join(dir, "deskspawn-flow-harness.plugin.mjs"))).toBe(false);
    }
  });

  it("uses CRLF for the injected header when the config uses CRLF", () => {
    const dir = makeProjectDir();
    const config = path.join(dir, "vite.config.ts");
    const original = [
      "import { defineConfig } from 'vite';",
      "export default defineConfig({",
      "  plugins: [react()],",
      "});",
      "",
    ].join("\r\n");
    fs.writeFileSync(config, original, "utf-8");

    expect(patchViteConfigForFlowHarness(dir)).toBe(true);
    const patched = fs.readFileSync(config, "utf-8");
    expect(patched).toContain(
      "// deskspawn-flow-harness\r\nimport flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';\r\n",
    );
    expect(patched.replace(/\r\n/g, "").includes("\n")).toBe(false);
    expect(patchViteConfigForFlowHarness(dir)).toBe(false);
    expect(fs.readFileSync(config, "utf-8")).toBe(patched);
  });
});

describe("FLOW_HARNESS_ALLOWED_ORIGINS", () => {
  it("is frozen so CORS and the in-page snapshot cannot diverge", () => {
    expect(Object.isFrozen(FLOW_HARNESS_ALLOWED_ORIGINS)).toBe(true);
  });
});

describe("generated Vite plugin", () => {
  it("injects a classic head-prepend script tag and serves it from middleware", async () => {
    const dir = makeProjectDir();
    fs.writeFileSync(path.join(dir, "vite.config.ts"), "export default { plugins: [] };\n", "utf-8");
    expect(patchViteConfigForFlowHarness(dir)).toBe(true);

    const pluginPath = path.join(dir, "deskspawn-flow-harness.plugin.mjs");
    const mod = await import(pathToFileURL(pluginPath).href) as {
      default: () => {
        name: string;
        apply: string;
        transformIndexHtml: (html: string) => { html: string; tags: unknown[] };
        configureServer: (server: { middlewares: { use: (fn: (req: unknown, res: unknown, next: () => void) => void) => void } }) => void;
      };
    };
    const plugin = mod.default();
    expect(plugin.name).toBe("deskspawn-flow-harness");
    expect(plugin.apply).toBe("serve");

    const html = "<html><head></head><body><div id=\"root\"></div><script type=\"module\" src=\"/src/main.tsx\"></script></body></html>";
    const transformed = plugin.transformIndexHtml(html);
    expect(transformed).toEqual({
      html,
      tags: [{ tag: "script", attrs: { src: "/__deskspawn/flow-harness.js" }, injectTo: "head-prepend" }],
    });
    // Covers the duplicate-plugin-instance case: an already injected script tag is not added twice.
    expect(plugin.transformIndexHtml('<html><head><script src="/__deskspawn/flow-harness.js"></script></head></html>').tags).toEqual([]);

    let middleware: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
    plugin.configureServer({ middlewares: { use: (fn) => { middleware = fn; } } });
    expect(middleware).toBeTypeOf("function");

    const headers: Record<string, string> = {};
    let body = "";
    const endCalls: unknown[] = [];
    let nextCalls = 0;
    const res = {
      setHeader: (k: string, v: string) => { headers[k] = v; },
      end: (data?: string) => { endCalls.push(data); body = data ?? ""; },
    };
    middleware!({ method: "GET", url: "/__deskspawn/flow-harness.js?v=1" }, res, () => { nextCalls++; });
    expect(nextCalls).toBe(0);
    expect(headers["Content-Type"]).toBe("text/javascript");
    expect(headers["Cache-Control"]).toBe("no-store");
    expect(body).toBe(FLOW_HARNESS_SCRIPT);
    expect(endCalls).toEqual([FLOW_HARNESS_SCRIPT]);

    const headHeaders: Record<string, string> = {};
    const headEndCalls: unknown[] = [];
    middleware!(
      { method: "HEAD", url: "/__deskspawn/flow-harness.js" },
      { setHeader: (k: string, v: string) => { headHeaders[k] = v; }, end: (data?: string) => { headEndCalls.push(data); } },
      () => { nextCalls++; },
    );
    expect(nextCalls).toBe(0);
    expect(headHeaders).toEqual(headers);
    expect(headEndCalls).toEqual([undefined]);

    middleware!({ method: "GET", url: "/src/main.tsx" }, res, () => { nextCalls++; });
    expect(nextCalls).toBe(1);

    const postHeaders: Record<string, string> = {};
    let postBody = "";
    middleware!(
      { method: "POST", url: "/__deskspawn/flow-harness.js" },
      { setHeader: (k: string, v: string) => { postHeaders[k] = v; }, end: (data?: string) => { postBody = data ?? ""; } },
      () => { nextCalls++; },
    );
    expect(nextCalls).toBe(2);
    expect(postHeaders).toEqual({});
    expect(postBody).toBe("");
  });
});

interface FakeElement {
  tagName: string;
  textContent: string | null;
  value?: string;
  disabled?: boolean;
  options?: Array<{ value: string; disabled?: boolean }>;
  attrs: Record<string, string>;
  parentElement?: FakeElement | null;
  closest?: (selector: string) => FakeElement | null;
  click: () => void;
  focus: () => void;
  dispatchEvent: (event: { type: string }) => boolean;
  addEventListener: (type: string, fn: () => void) => void;
  getAttribute: (name: string) => string | null;
}

function fakeElement(
  tagName: string,
  opts: {
    text?: string | null;
    attrs?: Record<string, string>;
    value?: string;
    disabled?: boolean;
    options?: Array<{ value: string; disabled?: boolean }>;
    getAttribute?: (name: string) => string | null;
    parentElement?: FakeElement | null;
    closest?: (selector: string) => FakeElement | null;
  } = {},
): FakeElement {
  const listeners: Record<string, Array<() => void>> = {};
  const el: FakeElement = {
    tagName,
    textContent: opts.text === undefined ? "" : opts.text,
    value: opts.value,
    disabled: opts.disabled,
    options: opts.options,
    attrs: opts.attrs ?? {},
    parentElement: opts.parentElement,
    closest: opts.closest,
    click: () => { for (const fn of listeners.click ?? []) fn(); },
    focus: () => {},
    dispatchEvent: (event) => {
      for (const fn of listeners[event.type] ?? []) fn();
      return true;
    },
    addEventListener: (type, fn) => {
      (listeners[type] ??= []).push(fn);
    },
    getAttribute: opts.getAttribute ?? ((name) => (Object.prototype.hasOwnProperty.call(el.attrs, name) ? el.attrs[name] : null)),
  };
  const tag = tagName.toLowerCase();
  if (tag === "input" || tag === "select") {
    Object.defineProperty(el, "value", {
      configurable: true,
      get: () => (el as FakeElement & { _value?: string })._value ?? opts.value ?? "",
      set: (v: string) => { (el as FakeElement & { _value?: string })._value = v; },
    });
  }
  return el;
}

function matchesSimple(el: FakeElement, sel: string): boolean {
  if (!sel) return false;
  if (sel.startsWith("#")) return el.attrs.id === sel.slice(1);
  if (sel.startsWith("[")) {
    const attr = /^\[([^\]=]+)=['"]?([^'"\]]+)['"]?\]$/.exec(sel);
    if (attr) return el.attrs[attr[1]] === attr[2];
    const presence = /^\[([^\]]+)\]$/.exec(sel);
    return presence ? el.attrs[presence[1]] !== undefined : false;
  }
  const tagAttr = /^([a-z0-9]+)\[([^\]=]+)=['"]?([^'"\]]+)['"]?\]$/.exec(sel);
  if (tagAttr) {
    return el.tagName.toLowerCase() === tagAttr[1].toLowerCase() && el.attrs[tagAttr[2]] === tagAttr[3];
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

function matchesOne(el: FakeElement, selector: string): boolean {
  const sel = selector.trim();
  if (!sel) return false;
  if (/\s+/.test(sel)) {
    const parts = sel.split(/\s+/);
    let owner: FakeElement | null | undefined = el;
    for (let i = parts.length - 1; i >= 0 && owner; i--) {
      if (!matchesSimple(owner, parts[i])) return false;
      owner = owner.parentElement;
    }
    return true;
  }
  return matchesSimple(el, sel);
}

interface FakeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function makeStorage(): FakeStorage {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
  };
}

function createHarness(
  elements: FakeElement[],
  opts: { sessionStorage?: FakeStorage; preseedErrors?: string[] } = {},
) {
  const doc = {
    body: { innerText: undefined, textContent: elements.map((e) => e.textContent).join(" ") },
    querySelector: (selector: string) => elements.find((e) => selector.split(",").some((s) => matchesOne(e, s))) ?? null,
    querySelectorAll: (selector: string) => elements.filter((e) => selector.split(",").some((s) => matchesOne(e, s))),
  };
  const handlers: Record<string, Array<(event: unknown) => void>> = {};
  const replies: Array<Record<string, unknown>> = [];
  const replyTargets: string[] = [];
  const consoleErrors: string[] = [];
  const consoleWarns: string[] = [];
  class FakeEvent {
    type: string;
    constructor(type: string, _init?: unknown) { this.type = type; }
  }
  class FakeInput {
    _value = "";
    get value(): string { return this._value; }
    set value(v: string) { this._value = v; }
  }
  class FakeSelect {
    _value = "";
    options?: Array<{ value: string; disabled?: boolean }>;
    get value(): string { return this._value; }
    set value(v: string) {
      if (this.options && !this.options.some((o) => o.value === v && o.disabled !== true)) {
        this._value = "";
        return;
      }
      this._value = v;
    }
  }
  const win = {
    document: doc,
    parent: {
      postMessage: (data: Record<string, unknown>, targetOrigin: string) => {
        replies.push(data);
        replyTargets.push(targetOrigin);
      },
    },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      (handlers[type] ??= []).push(fn);
    },
    Event: FakeEvent,
    MouseEvent: FakeEvent,
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: FakeInput,
    HTMLSelectElement: FakeSelect,
    requestAnimationFrame: (cb: () => void) => { setTimeout(cb, 0); },
    sessionStorage: opts.sessionStorage ?? makeStorage(),
    console: {
      error: (...args: unknown[]) => { consoleErrors.push(args.map(String).join(" ")); },
      warn: (...args: unknown[]) => { consoleWarns.push(args.map(String).join(" ")); },
    },
    __deskspawnFlowHarnessInstalled: false as boolean,
  } as unknown as Record<string, unknown> & {
    __deskspawn_errors?: string[];
    __deskspawn_warnings?: string[];
    __deskspawnFlowHarnessInstalled: boolean;
    console: { error: (...args: unknown[]) => void; warn: (...args: unknown[]) => void };
    sessionStorage?: FakeStorage;
    addEventListener: (type: string, fn: (event: unknown) => void) => void;
  };
  if (opts.preseedErrors !== undefined) win.__deskspawn_errors = opts.preseedErrors;
  new Function("window", "document", FLOW_HARNESS_SCRIPT)(win, doc);
  return {
    win,
    doc,
    replies,
    replyTargets,
    consoleErrors,
    consoleWarns,
    emit: (data: unknown, source: unknown = win.parent, origin: string = ALLOWED_ORIGIN) => {
      for (const fn of handlers.message ?? []) fn({ data, source, origin });
    },
  };
}

async function waitForReply(
  replies: Array<Record<string, unknown>>,
  minCount = 1,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (replies.length < minCount && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (replies.length < minCount) throw new Error("no flow-result reply received");
  return replies[minCount - 1];
}

describe("FLOW_HARNESS_SCRIPT", () => {
  const step = { action: "click", target: "text=Save entry" };
  const assertion = { label: "one row", kind: "count", selector: "[data-testid='row']", expected: 1 };
  const req = (id: string, overrides: Record<string, unknown> = {}) => ({
    source: "deskspawn-shell",
    type: "flow-request",
    id,
    steps: [step],
    assertions: [],
    ...overrides,
  });

  it("installs only once and ignores requests from a non-parent source", async () => {
    const addSpy = vi.fn();
    const elements = [fakeElement("button", { text: "Save entry" })];
    const h = createHarness(elements);
    expect(h.win.__deskspawnFlowHarnessInstalled).toBe(true);

    const original = h.win.addEventListener;
    h.win.addEventListener = ((type: string, fn: (event: unknown) => void) => {
      addSpy(type, fn);
      original(type, fn);
    }) as typeof original;
    new Function("window", "document", FLOW_HARNESS_SCRIPT)(h.win, h.win.document);
    expect(addSpy).not.toHaveBeenCalled();

    h.emit({ source: "deskspawn-shell", type: "flow-request", id: "wrong-source", steps: [step], assertions: [assertion] }, {});
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);
  });

  it("rejects origins outside the allowlist and replies only to the allowed origin", async () => {
    const h = createHarness([]);
    expect(FLOW_HARNESS_ALLOWED_ORIGINS).toContain(ALLOWED_ORIGIN);

    h.emit(req("allowed"), h.win.parent, ALLOWED_ORIGIN);
    const reply = await waitForReply(h.replies, 1);
    expect(reply).toMatchObject({ id: "allowed", ran: true });
    expect(h.replyTargets[0]).toBe(ALLOWED_ORIGIN);

    h.emit(req("evil"), h.win.parent, "https://evil.example");
    h.emit(req("null"), h.win.parent, "null");
    h.emit(req("missing"), h.win.parent, "");
    h.emit(req("http-other"), h.win.parent, "http://localhost:5174");
    h.emit(req("preview-band"), h.win.parent, "http://localhost:5178");
    h.emit(req("preview-band-ip"), h.win.parent, "http://127.0.0.1:5178");
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(1);
    expect(h.replyTargets).toEqual([ALLOWED_ORIGIN]);

    for (const origin of FLOW_HARNESS_ALLOWED_ORIGINS) {
      const port = Number(new URL(origin).port);
      expect(port < 5174 || port > 5179).toBe(true);
    }
  });

  it("rejects payloads over the 10 step or 10 assertion cap or over 500 chars", async () => {
    const h = createHarness([fakeElement("button", { text: "Save entry" })]);
    const many = (n: number, item: unknown) => Array.from({ length: n }, () => item);

    h.emit(req("too-many-steps", { steps: many(11, step) }));
    h.emit(req("too-many-assertions", { assertions: many(11, assertion) }));
    h.emit(req("long-target", { steps: [{ action: "click", target: "a".repeat(501) }] }));
    h.emit(req("long-label", { assertions: [{ label: "l".repeat(501), kind: "not-blank" }] }));
    h.emit(req("non-string-expected", { assertions: [{ label: "bad", kind: "count", selector: "#x", expected: null }] }));
    h.emit(req("non-object-step", { steps: [null] }));
    h.emit(req("non-object-assertion", { assertions: ["bad"] }));
    h.emit(req("x".repeat(101)));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);

    h.emit(req("valid-after-rejections"));
    const reply = await waitForReply(h.replies, 1);
    expect(reply).toMatchObject({ id: "valid-after-rejections", ran: true });
  });

  it("executes steps and count/not-blank assertions and replies with the same id", async () => {
    const button = fakeElement("button", { text: "Save entry" });
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });
    const h = createHarness([
      button,
      fakeElement("li", { text: "1,200 USD", attrs: { "data-testid": "row" } }),
    ]);
    h.win.__deskspawn_errors!.push("console noise");

    h.emit({
      source: "deskspawn-shell",
      type: "flow-request",
      id: "req-1",
      steps: [step],
      assertions: [
        assertion,
        { label: "page not blank", kind: "not-blank" },
      ],
    });

    const reply = await waitForReply(h.replies);
    expect(reply).toMatchObject({
      source: "deskspawn-flow-harness",
      type: "flow-result",
      id: "req-1",
      ran: true,
      passed: true,
      failures: [],
      notes: ["console noise"],
    });
    expect(clicks).toBe(1);
    expect(reply.results).toEqual([
      { label: "one row", kind: "count", expected: 1, actual: 1, passed: true },
      { label: "page not blank", kind: "not-blank", expected: undefined, actual: "Save entry 1,200 USD", passed: true },
    ]);
    expect(h.replyTargets[0]).toBe(ALLOWED_ORIGIN);
  });

  it("caps notes from __deskspawn_errors at 500 characters", async () => {
    const h = createHarness([]);
    h.win.__deskspawn_errors!.push("e".repeat(600));
    h.emit(req("long-note", { steps: [], assertions: [] }));
    const reply = await waitForReply(h.replies);
    expect(reply.notes).toEqual(["e".repeat(500)]);
  });

  it("installs console/error capture when __deskspawn_errors is absent", async () => {
    const button = fakeElement("button", { text: "Save entry" });
    const h = createHarness([button]);
    button.addEventListener("click", () => {
      h.win.console.warn("only a warning");
      h.win.console.error("click exploded", new Error("detail"));
    });
    expect(h.win.__deskspawn_errors).toEqual([]);
    expect(h.win.__deskspawn_warnings).toEqual([]);

    h.emit(req("console-capture", { assertions: [{ label: "not blank", kind: "not-blank" }] }));
    const reply = await waitForReply(h.replies);
    expect(reply.notes).toEqual(["click exploded detail"]);
    expect(h.consoleErrors).toHaveLength(1);
    expect(h.win.__deskspawn_warnings).toEqual(["only a warning"]);

    for (let i = 0; i < 60; i++) h.win.console.warn(`warn-${i}`);
    expect(h.win.__deskspawn_warnings).toHaveLength(50);
    expect(h.win.__deskspawn_warnings![0]).toBe("warn-10");
    expect(h.win.__deskspawn_errors).toEqual(["click exploded detail"]);
  });

  it("preserves a pre-existing __deskspawn_errors array without re-installing hooks", () => {
    const preseeded = ["seeded"];
    const h = createHarness([], { preseedErrors: preseeded });
    expect(h.win.__deskspawn_errors).toBe(preseeded);
    h.win.console.error("after install");
    expect(h.consoleErrors).toEqual(["after install"]);
    expect(preseeded).toEqual(["seeded"]);
  });

  it("sets input values via the native setter and notes missing targets", async () => {
    const input = fakeElement("input", { attrs: { id: "amount" } });
    const events: string[] = [];
    input.addEventListener("input", () => { events.push("input"); });
    input.addEventListener("change", () => { events.push("change"); });
    const h = createHarness([input]);

    h.emit({
      source: "deskspawn-shell",
      type: "flow-request",
      id: "req-2",
      steps: [
        { action: "type", target: "#amount", value: "42" },
        { action: "click", target: "text=" },
      ],
      assertions: [{ label: "input value", kind: "text-contains", selector: "#amount", expected: "42" }],
    });

    const reply = await waitForReply(h.replies);
    expect(input.value).toBe("42");
    expect(events).toEqual(["input", "change"]);
    expect(reply).toMatchObject({ id: "req-2", ran: true, passed: false, failures: ["input value"] });
    expect(reply.notes).toContain("flow target not found: text=");
  });

  it("select action sets a select's value and fires input and change", async () => {
    const select = fakeElement("select", {
      attrs: { name: "category" },
      value: "",
      options: [{ value: "" }, { value: "food" }],
    });
    const events: string[] = [];
    select.addEventListener("input", () => { events.push("input"); });
    select.addEventListener("change", () => { events.push("change"); });
    const h = createHarness([select]);

    h.emit(req("select-action", {
      steps: [{ action: "select", target: 'select[name="category"]', value: "food" }],
      assertions: [{ label: "category selected", kind: "not-blank", selector: 'select[name="category"]' }],
    }));

    const reply = await waitForReply(h.replies);
    expect(select.value).toBe("food");
    expect(events).toEqual(["input", "change"]);
    expect(reply).toMatchObject({ id: "select-action", ran: true, passed: true });
  });

  it("repairs a legacy click on an option by selecting the owner select without clicking the option", async () => {
    const select = fakeElement("select", {
      attrs: { name: "category" },
      value: "",
      options: [{ value: "" }, { value: "food" }],
    });
    const option = fakeElement("option", {
      attrs: { value: "food" },
      value: "food",
      parentElement: select,
      closest: (selector: string) => (selector === "select" ? select : null),
    });
    let optionClicks = 0;
    const events: string[] = [];
    option.addEventListener("click", () => { optionClicks++; });
    select.addEventListener("change", () => { events.push("change"); });
    const h = createHarness([select, option]);

    h.emit(req("option-click-repair", {
      steps: [{ action: "click", target: 'select[name="category"] option[value="food"]' }],
      assertions: [{ label: "category selected", kind: "not-blank", selector: 'select[name="category"]' }],
    }));

    const reply = await waitForReply(h.replies);
    expect(select.value).toBe("food");
    expect(events).toEqual(["change"]);
    expect(optionClicks).toBe(0);
    expect(reply).toMatchObject({ id: "option-click-repair", ran: true, passed: true });
  });

  it("applies an option inside an optgroup via the parentElement chain", async () => {
    const select = fakeElement("select", {
      attrs: { name: "category" },
      value: "",
      options: [{ value: "" }, { value: "food" }],
    });
    const optgroup = fakeElement("optgroup", { attrs: { label: "Meals" }, parentElement: select });
    const option = fakeElement("option", {
      attrs: { value: "food" },
      value: "food",
      parentElement: optgroup,
    });
    const events: string[] = [];
    select.addEventListener("change", () => { events.push("change"); });
    const h = createHarness([select, optgroup, option]);

    h.emit(req("optgroup-option", {
      steps: [{ action: "select", target: 'option[value="food"]', value: "food" }],
      assertions: [{ label: "category selected", kind: "not-blank", selector: 'select[name="category"]' }],
    }));

    const reply = await waitForReply(h.replies);
    expect(select.value).toBe("food");
    expect(events).toEqual(["change"]);
    expect(reply).toMatchObject({ id: "optgroup-option", ran: true, passed: true, notes: [] });
  });

  it("notes an option inside a disabled optgroup without changing the value", async () => {
    const select = fakeElement("select", {
      attrs: { name: "category" },
      value: "",
      options: [{ value: "" }, { value: "food" }],
    });
    const optgroup = fakeElement("optgroup", {
      attrs: { label: "Meals" },
      disabled: true,
      parentElement: select,
    });
    const optionTarget = 'option[value="food"]';
    const option = fakeElement("option", {
      attrs: { value: "food" },
      value: "food",
      parentElement: optgroup,
    });
    const h = createHarness([select, optgroup, option]);

    h.emit(req("disabled-optgroup-option", {
      steps: [{ action: "select", target: optionTarget, value: "food" }],
      assertions: [{ label: "root present", kind: "not-blank" }],
    }));

    const reply = await waitForReply(h.replies);
    expect(select.value).toBe("");
    expect(reply.notes).toContain(`flow target disabled: ${optionTarget}`);
  });

  it("notes a disabled option and a disabled select without changing the value", async () => {
    const select = fakeElement("select", {
      attrs: { name: "category" },
      value: "",
      options: [{ value: "" }, { value: "food", disabled: true }],
    });
    const optionTarget = 'option[value="food"]';
    const option = fakeElement("option", {
      attrs: { value: "food" },
      value: "food",
      disabled: true,
      parentElement: select,
      closest: (selector: string) => (selector === "select" ? select : null),
    });
    const lockedTarget = 'select[name="locked"]';
    const locked = fakeElement("select", {
      attrs: { name: "locked" },
      value: "food",
      disabled: true,
      options: [{ value: "food" }],
    });
    const h = createHarness([select, option, locked]);

    h.emit(req("disabled-targets", {
      steps: [
        { action: "select", target: optionTarget, value: "food" },
        { action: "select", target: lockedTarget, value: "other" },
      ],
      assertions: [{ label: "root present", kind: "not-blank" }],
    }));

    const reply = await waitForReply(h.replies);
    expect(select.value).toBe("");
    expect(locked.value).toBe("food");
    expect(reply.notes).toContain(`flow target disabled: ${optionTarget}`);
    expect(reply.notes).toContain(`flow target disabled: ${lockedTarget}`);
  });

  it("notes an option without an owning select", async () => {
    const optionTarget = 'option[value="food"]';
    const h = createHarness([fakeElement("option", { attrs: { value: "food" }, value: "food" })]);

    h.emit(req("orphan-option", {
      steps: [{ action: "select", target: optionTarget, value: "food" }],
      assertions: [{ label: "root present", kind: "not-blank" }],
    }));

    const reply = await waitForReply(h.replies);
    expect(reply.notes).toContain(`flow target has no owning select: ${optionTarget}`);
  });

  it("notes a select action on a non-select element", async () => {
    const button = fakeElement("button", { attrs: { id: "danger" }, text: "Delete" });
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });
    const h = createHarness([button]);

    h.emit(req("not-select", {
      steps: [{ action: "select", target: "#danger", value: "food" }],
      assertions: [{ label: "root present", kind: "not-blank" }],
    }));

    const reply = await waitForReply(h.replies);
    expect(clicks).toBe(0);
    expect(reply.notes).toContain("flow select target is not a <select> or <option>: #danger");
  });

  it("notes an unknown option value without changing the select value", async () => {
    const select = fakeElement("select", {
      attrs: { name: "category" },
      value: "food",
      options: [{ value: "" }, { value: "food" }],
    });
    const h = createHarness([select]);

    h.emit(req("unknown-option", {
      steps: [{ action: "select", target: 'select[name="category"]', value: "bogus" }],
      assertions: [{ label: "root present", kind: "not-blank" }],
    }));

    const reply = await waitForReply(h.replies);
    expect(select.value).toBe("food");
    expect(reply.notes).toContain("flow select option not found: bogus");
  });

  it("ignores a duplicate in-flight id and replies busy to a different id", async () => {
    const button = fakeElement("button", { text: "Save entry" });
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });
    const h = createHarness([button]);

    h.emit(req("dup"));
    h.emit(req("dup"));
    h.emit(req("other"));

    const busyOther = await waitForReply(h.replies, 1);
    expect(busyOther).toMatchObject({
      source: "deskspawn-flow-harness",
      type: "flow-result",
      id: "other",
      ran: false,
      passed: false,
      results: [],
      failures: [],
      notes: ["flow harness busy"],
    });
    expect(h.replyTargets[0]).toBe(ALLOWED_ORIGIN);

    const first = await waitForReply(h.replies, 2);
    expect(first).toMatchObject({ id: "dup", ran: true, passed: true });
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(clicks).toBe(1);
    expect(h.replies).toHaveLength(2);

    h.emit(req("other"));
    const second = await waitForReply(h.replies, 3);
    expect(second).toMatchObject({ id: "other", ran: true });
    expect(clicks).toBe(2);
  });

  it("suppresses duplicate ids across a preview reload via sessionStorage", async () => {
    const storage = makeStorage();
    const button = fakeElement("button", { text: "Save entry" });
    let clicks = 0;
    button.addEventListener("click", () => { clicks++; });
    const first = createHarness([button], { sessionStorage: storage });

    first.emit(req("reload-id"));
    const reply = await waitForReply(first.replies, 1);
    expect(reply).toMatchObject({ id: "reload-id", ran: true });
    expect(clicks).toBe(1);

    const reloaded = createHarness([button], { sessionStorage: storage });
    reloaded.emit(req("reload-id"));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(reloaded.replies).toHaveLength(0);
    expect(clicks).toBe(1);

    reloaded.emit(req("fresh-id"));
    expect(await waitForReply(reloaded.replies, 1)).toMatchObject({ id: "fresh-id", ran: true });
    expect(clicks).toBe(2);
  });

  it("caps the processed id set so the oldest id can be reused", async () => {
    const h = createHarness([]);
    for (let i = 0; i < 21; i++) {
      h.emit(req(`id-${i}`, { steps: [], assertions: [] }));
      await waitForReply(h.replies, i + 1);
    }
    expect(h.replies).toHaveLength(21);

    h.emit(req("id-0", { steps: [], assertions: [] }));
    const reply = await waitForReply(h.replies, 22);
    expect(reply).toMatchObject({ id: "id-0", ran: true });
  });

  it("still replies when an assertion throws", async () => {
    const broken = fakeElement("li", {
      attrs: { "data-testid": "broken" },
      getAttribute: () => { throw new Error("boom getter"); },
    });
    const h = createHarness([broken]);

    h.emit(req("throwing-assertion", {
      assertions: [{ label: "sum broken", kind: "sum", selector: "[data-testid='broken']", expected: 10 }],
    }));
    const reply = await waitForReply(h.replies);
    expect(reply).toMatchObject({ id: "throwing-assertion", ran: true, passed: false, failures: ["sum broken"] });
    expect(reply.results).toEqual([
      { label: "sum broken", kind: "sum", expected: 10, actual: undefined, passed: false },
    ]);
    expect(reply.notes).toContain("assertion failed: boom getter");
  });

  it("mirrors sum semantics with data-value, thousands separators and failure", async () => {
    const h = createHarness([
      fakeElement("li", { attrs: { "data-value": "10.5" }, text: "ignored" }),
      fakeElement("li", { attrs: { "data-value": "20.25" }, text: "ignored" }),
      fakeElement("span", { text: "1,200 USD", attrs: { "data-testid": "amount" } }),
      fakeElement("li", { text: "1,200 USD", attrs: { "data-testid": "total" } }),
    ]);

    h.emit(req("sum-data-value", {
      assertions: [{ label: "sum data-value", kind: "sum", selector: "[data-value]", expected: 30.75 }],
    }));
    const first = await waitForReply(h.replies, 1);
    expect(first).toMatchObject({ passed: true, failures: [] });
    expect(first.results).toEqual([
      { label: "sum data-value", kind: "sum", expected: 30.75, actual: 30.75, passed: true },
    ]);

    h.emit(req("sum-separators", {
      assertions: [{ label: "sum separators", kind: "sum", selector: "[data-testid='amount']", expected: 1200 }],
    }));
    const second = await waitForReply(h.replies, 2);
    expect(second.results).toEqual([
      { label: "sum separators", kind: "sum", expected: 1200, actual: 1200, passed: true },
    ]);

    h.emit(req("sum-fails", {
      assertions: [{ label: "sum mismatch", kind: "sum", selector: "[data-testid='total']", expected: 999 }],
    }));
    const third = await waitForReply(h.replies, 3);
    expect(third).toMatchObject({ passed: false, failures: ["sum mismatch"] });
    expect(third.results).toEqual([
      { label: "sum mismatch", kind: "sum", expected: 999, actual: 1200, passed: false },
    ]);
  });

  it("mirrors text-contains passing and failing", async () => {
    const h = createHarness([fakeElement("p", { text: "ready now", attrs: { id: "status" } })]);
    h.emit(req("text-contains", {
      assertions: [
        { label: "contains ready", kind: "text-contains", selector: "#status", expected: "ready" },
        { label: "contains absent", kind: "text-contains", selector: "#status", expected: "absent" },
      ],
    }));
    const reply = await waitForReply(h.replies);
    expect(reply).toMatchObject({ passed: false, failures: ["contains absent"] });
    expect(reply.results).toEqual([
      { label: "contains ready", kind: "text-contains", expected: "ready", actual: "ready now", passed: true },
      { label: "contains absent", kind: "text-contains", expected: "absent", actual: "ready now", passed: false },
    ]);
  });

  it("mirrors not-blank selector/value and expected: false semantics", async () => {
    const input = fakeElement("input", { attrs: { "data-testid": "amount-input" }, value: "" });
    const h = createHarness([input, fakeElement("p", { text: "receipt", attrs: { id: "receipt" } })]);

    h.emit(req("not-blank-filled", {
      steps: [{ action: "type", target: "[data-testid='amount-input']", value: "1200" }],
      assertions: [
        { label: "amount filled", kind: "not-blank", selector: "[data-testid='amount-input']" },
        { label: "receipt text", kind: "not-blank", selector: "#receipt" },
        { label: "missing field", kind: "not-blank", selector: "#absent" },
      ],
    }));
    const first = await waitForReply(h.replies, 1);
    expect(first).toMatchObject({ passed: false, failures: ["missing field"] });
    expect(first.results).toEqual([
      { label: "amount filled", kind: "not-blank", expected: undefined, actual: "1200", passed: true },
      { label: "receipt text", kind: "not-blank", expected: undefined, actual: "receipt", passed: true },
      { label: "missing field", kind: "not-blank", expected: undefined, actual: undefined, passed: false },
    ]);

    h.emit(req("not-blank-emptied", {
      steps: [{ action: "type", target: "[data-testid='amount-input']", value: "" }],
      assertions: [
        { label: "amount cleared", kind: "not-blank", selector: "[data-testid='amount-input']", expected: false },
        { label: "receipt not empty", kind: "not-blank", selector: "#receipt", expected: false },
      ],
    }));
    const second = await waitForReply(h.replies, 2);
    expect(second).toMatchObject({ passed: false, failures: ["receipt not empty"] });
    expect(second.results).toEqual([
      { label: "amount cleared", kind: "not-blank", expected: false, actual: "", passed: true },
      { label: "receipt not empty", kind: "not-blank", expected: false, actual: "receipt", passed: false },
    ]);
  });

  it("mirrors not-blank textarea values and null parity", async () => {
    const textarea = fakeElement("textarea", { attrs: { id: "notes" }, value: "" });
    const h = createHarness([textarea]);

    h.emit(req("textarea-empty", {
      assertions: [
        { label: "notes empty", kind: "not-blank", selector: "#notes", expected: false },
      ],
    }));
    const first = await waitForReply(h.replies, 1);
    expect(first.results).toEqual([
      { label: "notes empty", kind: "not-blank", expected: false, actual: "", passed: true },
    ]);

    textarea.value = "hello";
    h.emit(req("textarea-filled", {
      assertions: [
        { label: "notes filled", kind: "not-blank", selector: "#notes" },
      ],
    }));
    const second = await waitForReply(h.replies, 2);
    expect(second.results).toEqual([
      { label: "notes filled", kind: "not-blank", expected: undefined, actual: "hello", passed: true },
    ]);

    const nullTextarea = fakeElement("textarea", { attrs: { id: "null-notes" } });
    const nullText = fakeElement("p", { attrs: { id: "null-text" }, text: null });
    const h2 = createHarness([nullTextarea, nullText]);
    h2.emit(req("null-values", {
      assertions: [
        { label: "null value", kind: "not-blank", selector: "#null-notes", expected: false },
        { label: "null text", kind: "not-blank", selector: "#null-text", expected: false },
      ],
    }));
    const third = await waitForReply(h2.replies, 1);
    expect(third.results).toEqual([
      { label: "null value", kind: "not-blank", expected: false, actual: "", passed: true },
      { label: "null text", kind: "not-blank", expected: false, actual: "", passed: true },
    ]);
  });

  it("fails a missing element even when expected is false", async () => {
    const h = createHarness([]);
    h.emit(req("missing-expected-false", {
      assertions: [
        { label: "missing field", kind: "not-blank", selector: "#absent", expected: false },
      ],
    }));
    const reply = await waitForReply(h.replies, 1);
    expect(reply).toMatchObject({ passed: false, failures: ["missing field"] });
    expect(reply.results).toEqual([
      { label: "missing field", kind: "not-blank", expected: false, actual: undefined, passed: false },
    ]);
  });

  it("rejects a boolean expected on a non-not-blank assertion", async () => {
    const h = createHarness([]);
    h.emit(req("boolean-on-count", {
      assertions: [{ label: "bad", kind: "count", selector: "#x", expected: false }],
    }));
    h.emit(req("boolean-on-text", {
      assertions: [{ label: "bad", kind: "text-contains", selector: "#x", expected: true }],
    }));
    h.emit(req("boolean-on-sum", {
      assertions: [{ label: "bad", kind: "sum", selector: "#x", expected: false }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);

    h.emit(req("valid-boolean", {
      assertions: [{ label: "blank", kind: "not-blank", selector: "#x", expected: false }],
    }));
    expect(await waitForReply(h.replies, 1)).toMatchObject({ id: "valid-boolean", ran: true });
  });

  it("rejects a non-boolean expected on a not-blank assertion", async () => {
    const h = createHarness([]);
    h.emit(req("string-on-not-blank", {
      assertions: [{ label: "bad", kind: "not-blank", selector: "#x", expected: "x" }],
    }));
    h.emit(req("number-on-not-blank", {
      assertions: [{ label: "bad", kind: "not-blank", selector: "#x", expected: 0 }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);

    h.emit(req("valid-not-blank", {
      assertions: [{ label: "blank", kind: "not-blank", selector: "#x", expected: false }],
    }));
    expect(await waitForReply(h.replies, 1)).toMatchObject({ id: "valid-not-blank", ran: true });
  });

  it("prefers exact text= matches and ignores an empty text= label", async () => {
    const exact = fakeElement("button", { text: "Save" });
    const partial = fakeElement("button", { text: "Save entry" });
    const exactClicks = vi.fn();
    const partialClicks = vi.fn();
    exact.addEventListener("click", exactClicks);
    partial.addEventListener("click", partialClicks);
    const h = createHarness([partial, exact]);

    h.emit(req("exact-text", { steps: [{ action: "click", target: "text=Save" }] }));
    expect(await waitForReply(h.replies, 1)).toMatchObject({ id: "exact-text", ran: true });
    expect(exactClicks).toHaveBeenCalledTimes(1);
    expect(partialClicks).not.toHaveBeenCalled();

    h.emit(req("empty-text", { steps: [{ action: "click", target: "text=" }] }));
    const second = await waitForReply(h.replies, 2);
    expect(second).toMatchObject({ id: "empty-text", ran: true });
    expect(second.notes).toContain("flow target not found: text=");
    expect(exactClicks).toHaveBeenCalledTimes(1);
    expect(partialClicks).not.toHaveBeenCalled();
  });

  it("returns failed results for a missing selector or missing expected", async () => {
    const h = createHarness([fakeElement("p", { text: "ready", attrs: { id: "status" } })]);
    h.emit(req("missing-fields", {
      assertions: [
        { label: "missing selector", kind: "count" },
        { label: "missing expected", kind: "text-contains", selector: "#status" },
      ],
    }));
    const reply = await waitForReply(h.replies);
    expect(reply).toMatchObject({
      ran: true,
      passed: false,
      failures: ["missing selector", "missing expected"],
    });
    expect(reply.results).toEqual([
      { label: "missing selector", kind: "count", expected: undefined, actual: undefined, passed: false },
      { label: "missing expected", kind: "text-contains", expected: undefined, actual: undefined, passed: false },
    ]);
  });

  it("retries assertions up to three evaluations", async () => {
    const h = createHarness([]);
    let queryCalls = 0;
    h.doc.querySelectorAll = (selector: string) => {
      if (selector !== "#row") return [];
      queryCalls++;
      return queryCalls >= 2 ? [fakeElement("li", { attrs: { id: "row" } })] : [];
    };
    h.emit(req("retry-pass", {
      steps: [],
      assertions: [{ label: "appears on second", kind: "count", selector: "#row", expected: 1 }],
    }));
    const first = await waitForReply(h.replies, 1);
    expect(first).toMatchObject({ passed: true, failures: [] });
    expect(queryCalls).toBe(2);

    queryCalls = 0;
    h.doc.querySelectorAll = (selector: string) => {
      if (selector === "#row") queryCalls++;
      return [];
    };
    h.emit(req("retry-fail", {
      steps: [],
      assertions: [{ label: "never appears", kind: "count", selector: "#row", expected: 1 }],
    }));
    const second = await waitForReply(h.replies, 2);
    expect(second).toMatchObject({ passed: false, failures: ["never appears"] });
    expect(queryCalls).toBe(3);
  });

  it("rejects a malformed assertion before rememberId and still answers a valid request", async () => {
    const h = createHarness([]);
    h.emit(req("malformed", { assertions: [{ label: "bad", kind: "unknown" }] }));
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(h.replies).toHaveLength(0);
    expect(h.win.sessionStorage!.getItem("deskspawn-flow-harness-ids")).toBeNull();

    h.emit(req("malformed", { assertions: [{ label: "not blank", kind: "not-blank" }] }));
    const reply = await waitForReply(h.replies, 1);
    expect(reply).toMatchObject({ id: "malformed", ran: true, passed: false });
  });
});

describe("sidecar flow-harness re-patch hooks", () => {
  const rootDir = fs.mkdtempSync(path.join(process.cwd(), ".flow-harness-server-"));
  const appsDir = path.join(rootDir, "apps");
  const unpatchedConfig = [
    'import path from "path";',
    "import { defineConfig } from 'vite';",
    "import react from '@vitejs/plugin-react';",
    "import tailwindcss from '@tailwindcss/vite';",
    "",
    "export default defineConfig({",
    "  plugins: [tailwindcss(), react()],",
    "});",
    "",
  ].join("\n");
  let prevRoot: string | undefined;
  let prevProjects: string | undefined;
  let server: Server | undefined;
  let port = 0;

  function makeApp(): { appId: string; projectDir: string; configPath: string } {
    const appId = `app-${crypto.randomUUID().replace(/-/g, "")}`;
    const projectDir = path.join(appsDir, appId);
    fs.mkdirSync(projectDir);
    const configPath = path.join(projectDir, "vite.config.ts");
    fs.writeFileSync(configPath, unpatchedConfig, "utf-8");
    return { appId, projectDir, configPath };
  }

  function expectPatched(projectDir: string, configPath: string): void {
    const patched = fs.readFileSync(configPath, "utf-8");
    expect(patched).toContain("import flowHarnessPlugin from './deskspawn-flow-harness.plugin.mjs';");
    expect(patched).toContain("flowHarnessPlugin()");
    expect(fs.readFileSync(path.join(projectDir, "deskspawn-flow-harness.plugin.mjs"), "utf-8")).toBe(PLUGIN_FILE_CONTENT);
  }

  beforeAll(async () => {
    fs.mkdirSync(appsDir);
    prevRoot = process.env.DESKSPAWN_ROOT;
    prevProjects = process.env.DESKSPAWN_PROJECTS_DIR;
    process.env.DESKSPAWN_ROOT = rootDir;
    process.env.DESKSPAWN_PROJECTS_DIR = appsDir;
    delete process.env.DESKSPAWN_AUTH_TOKEN;
    const { app } = await import("./server.js");
    server = await new Promise<Server>((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no local port");
    port = address.port;
  });

  afterAll(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    if (prevRoot === undefined) delete process.env.DESKSPAWN_ROOT;
    else process.env.DESKSPAWN_ROOT = prevRoot;
    if (prevProjects === undefined) delete process.env.DESKSPAWN_PROJECTS_DIR;
    else process.env.DESKSPAWN_PROJECTS_DIR = prevProjects;
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  it("re-applies the flow harness patch when no files are sent to /api/preview/sync", async () => {
    const { appId, projectDir, configPath } = makeApp();
    expect(patchViteConfigForFlowHarness(projectDir)).toBe(true);
    expect(fs.readFileSync(configPath, "utf-8")).toContain("flowHarnessPlugin()");
    fs.writeFileSync(configPath, unpatchedConfig, "utf-8");

    const res = await fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ synced: 0, desktopDirect: true });
    expectPatched(projectDir, configPath);
  });

  it("re-applies the flow harness patch on the files branch of /api/preview/sync", async () => {
    const { appId, projectDir, configPath } = makeApp();
    const res = await fetch(`http://127.0.0.1:${port}/api/preview/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        appId,
        files: {
          "vite.config.ts": unpatchedConfig,
          "src/App.tsx": "export default function App() { return null; }\n",
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ synced: 2 });
    expect(fs.readFileSync(path.join(projectDir, "src", "App.tsx"), "utf-8")).toBe(
      "export default function App() { return null; }\n",
    );
    expectPatched(projectDir, configPath);
  });

  it("re-applies the flow harness patch after /api/checkpoints/restore", async () => {
    const { appId, projectDir, configPath } = makeApp();
    const create = await fetch(`http://127.0.0.1:${port}/api/checkpoints`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId, checkpointId: "snap-1" }),
    });
    expect(create.status).toBe(200);
    expect(await create.json()).toEqual({ id: "snap-1" });
    expect(fs.readFileSync(configPath, "utf-8")).toBe(unpatchedConfig);

    const restore = await fetch(`http://127.0.0.1:${port}/api/checkpoints/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId, checkpointId: "snap-1" }),
    });
    expect(restore.status).toBe(200);
    expect(await restore.json()).toEqual({
      ok: true,
      dbState: "no_database",
      dbRestored: false,
      checkpointMigrations: [],
      currentMigrations: [],
      snapshotAvailable: false,
      impact: null,
    });
    expectPatched(projectDir, configPath);
  });

  it("patchViteConfigForDotDeskspawn refuses a symlinked vite.config.ts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { patchViteConfigForDotDeskspawn } = await import("./server.js");
    const dir = path.join(appsDir, `app-${crypto.randomUUID().replace(/-/g, "")}`);
    fs.mkdirSync(dir);
    const outside = path.join(appsDir, `outside-${crypto.randomUUID().replace(/-/g, "")}.ts`);
    const outsideContent = "export default { server: { strictPort: false } };\n";
    fs.writeFileSync(outside, outsideContent, "utf-8");
    fs.symlinkSync(outside, path.join(dir, "vite.config.ts"));

    patchViteConfigForDotDeskspawn(dir);
    expect(warn).toHaveBeenCalled();
    expect(fs.readFileSync(outside, "utf-8")).toBe(outsideContent);
  });
});
