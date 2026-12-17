import path from "path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "inject-theme-script",
      transformIndexHtml() {
        return [
          {
            tag: "script",
            attrs: { src: "/theme-init.js" },
            injectTo: "head",
          },
        ];
      },
    },
    // The dev server injects inline Fast Refresh scripts, which the strict
    // 'self'-only CSP in index.html would otherwise block.
    {
      name: "dev-csp-script-inline",
      apply: "serve",
      transformIndexHtml(html) {
        return html.replace(
          "script-src 'self'",
          "script-src 'self' 'unsafe-inline'",
        );
      },
    },
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@deskspawn/shared": path.resolve(__dirname, "../../packages/shared/src"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: "es2020",
    minify: "esbuild",
  },
});
