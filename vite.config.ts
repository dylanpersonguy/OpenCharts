import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import fs from "fs";
import path from "path";
import { buildCsp, buildHeadersFile, extraConnectFromEnv } from "./src/hyperliquid/compliance/csp.ts";

/**
 * Production-only security headers. The strict CSP is injected as a <meta> tag
 * (so it also applies on hosts that cannot set headers) and a matching
 * dist/_headers is written. Dev is untouched: the dev server needs inline
 * scripts and a websocket for HMR, which a strict CSP would break.
 */
function securityHeaders(): Plugin {
  let csp = "";
  let headersFile = "";
  let outDir = "";
  return {
    name: "openbroker-security-headers",
    apply: "build",
    configResolved(config) {
      const env = loadEnv(config.mode, config.root, ["VITE_"]);
      const opts = {
        extraConnect: extraConnectFromEnv(env),
        allowTradingView: env.VITE_CSP_ALLOW_TRADINGVIEW === "1",
      };
      csp = buildCsp(opts);
      headersFile = buildHeadersFile(opts);
      outDir = path.resolve(config.root, config.build.outDir);
    },
    transformIndexHtml() {
      return [
        { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: csp }, injectTo: "head-prepend" },
      ];
    },
    closeBundle() {
      // Same policy plus header-only directives; replaces the static public/_headers copy.
      if (fs.existsSync(outDir)) fs.writeFileSync(path.join(outDir, "_headers"), headersFile);
    },
  };
}

/**
 * Lets the OKX example (examples/okx-adapter, `VITE_ADAPTER=okx`) bundle for
 * the browser. `okx-api` imports Node's `https` module for an optional
 * keep-alive agent that browsers never use, so that one import is swapped for
 * a stub when it comes from `okx-api`. Nothing else is affected, and the demo
 * bundle never includes the package.
 */
function okxBrowserTransport(): Plugin {
  const stubId = "\0okx-browser-agent";
  const sdkRoot = path.resolve(__dirname, "node_modules/okx-api") + path.sep;
  return {
    name: "okx-browser-transport",
    enforce: "pre",
    resolveId(source, importer) {
      // Vite passes importers with forward slashes; normalize so this also matches on Windows.
      if (source === "https" && importer && path.normalize(importer).startsWith(sdkRoot)) return stubId;
      return null;
    },
    load(id) {
      if (id !== stubId) return null;
      return `export class Agent {
  constructor() {
    throw new Error("HTTPS agents are Node.js-only; omit keepAlive in the browser.");
  }
}`;
    },
  };
}

export default defineConfig({
  // GitHub Pages serves a project site from /<repo>/, so the demo workflow sets
  // BASE_PATH. Local builds and self-hosting stay at the domain root.
  base: process.env.BASE_PATH ?? "/",
  plugins: [react(), securityHeaders(), okxBrowserTransport()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@propsim/types": path.resolve(__dirname, "./src/vendor/types.ts"),
      // okx-api's WebSocket client extends Node's EventEmitter; this is the
      // browser build of the same API.
      events: path.resolve(__dirname, "node_modules/events/events.js"),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (
              id.includes("/react/") ||
              id.includes("/react-dom/") ||
              id.includes("/react-router") ||
              id.includes("/@radix-ui/") ||
              id.includes("/@tanstack/") ||
              id.includes("/zustand/") ||
              id.includes("/scheduler/")
            ) {
              return "vendor-react";
            }
            if (id.includes("/lucide-react/")) {
              return "vendor-icons";
            }
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
      },
      "/ws": {
        target: "ws://localhost:3000",
        ws: true,
      },
    },
  },
});
