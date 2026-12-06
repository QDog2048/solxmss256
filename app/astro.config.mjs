// @ts-check
import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { readdir, rm } from "node:fs/promises";
import { loadEnv } from "vite";

// Build network: `astro build --mode devnet` reads .env.devnet; by default, .env (localnet).
const modeArg = process.argv.indexOf("--mode");
const mode = modeArg > 0 ? process.argv[modeArg + 1] : process.env.NODE_ENV === "production" ? "production" : "development";
const env = loadEnv(mode, process.cwd(), "PUBLIC_");
const rpc = env.PUBLIC_QV_RPC ?? "http://127.0.0.1:8899";
// Websocket: local only (the app uses no subscriptions; the /api/rpc relay is HTTP).
const ws = env.PUBLIC_QV_WS ?? (rpc.startsWith("http://127.0.0.1") ? "ws://127.0.0.1:8900" : "");

// Internal pages (render bench, core check): served in dev, removed from the production build.
const DEV_ONLY = ["d5/render", "dev-core-check"];
const DEV_ISLANDS = ["CoreCheck", "RenderStage"];
const stripDevPages = {
  name: "qv-strip-dev-pages",
  hooks: {
    "astro:build:done": async (/** @type {{ dir: URL }} */ { dir }) => {
      for (const p of DEV_ONLY) {
        await rm(new URL(`${p}/`, dir), { recursive: true, force: true });
        await rm(new URL(`${p}.html`, dir), { force: true });
      }
      // otherwise their islands stay published as orphan files (render bench, core check with a test wallet)
      const assets = new URL("_astro/", dir);
      for (const f of await readdir(assets).catch(() => [])) {
        if (DEV_ISLANDS.some((n) => f.startsWith(`${n}.`))) await rm(new URL(f, assets), { force: true });
      }
    },
  },
};

// Scan API: in production, a Cloudflare Worker on /api/scan (app/scan/worker.ts). In dev and preview,
// the same handler is mounted here, with the SCAN_* variables from .env (none is exposed to the browser).
const scanEnv = loadEnv(mode, process.cwd(), "SCAN_");
const scanVars = Object.fromEntries(Object.entries(scanEnv).map(([k, v]) => [k.slice(5), v]));
/** @param {import("vite").ViteDevServer} server */
async function loadHandler(server) {
  const mod = await server.ssrLoadModule(fileURLToPath(new URL("./scan/src/handler.ts", import.meta.url)));
  return mod.handleScan;
}
/** @param {import("vite").ViteDevServer} server */
function mountScan(server) {
  server.middlewares.use("/api/scan", async (req, res) => {
    try {
      const handleScan = await loadHandler(server);
      /** @type {Buffer[]} */
      const chunks = [];
      for await (const c of req) chunks.push(c);
      /** @type {Record<string, string>} */
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers[k] = v;
      const body = req.method === "POST" ? Buffer.concat(chunks) : undefined;
      const r = await handleScan(new Request("http://127.0.0.1/api/scan", { method: req.method, headers, body }), scanVars);
      res.statusCode = r.status;
      r.headers.forEach((/** @type {string} */ v, /** @type {string} */ k) => res.setHeader(k, v));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      res.statusCode = 500;
      res.end(String(e));
    }
  });
}
const scanDev = {
  name: "qv-scan-dev",
  hooks: { "astro:server:setup": (/** @type {{ server: import("vite").ViteDevServer }} */ { server }) => mountScan(server) },
};

// Fully static site: no server, strict CSP, IPFS mirror possible.
export default defineConfig({
  site: "https://safevaultq.com",
  output: "static",
  integrations: [react(), stripDevPages, scanDev],
  devToolbar: { enabled: false },
  markdown: { syntaxHighlight: false }, // no Markdown; Shiki is incompatible with the CSP
  // Production CSP: Astro hashes every inline script and style, so no 'unsafe-inline' on scripts.
  // Only style="" attributes (animation offsets, React styles) keep 'unsafe-inline': a style attribute
  // cannot execute code. 'wasm-unsafe-eval': the XMSS library compiles WebAssembly.
  // In dev, Vite injects its own scripts: the relaxed CSP is in Layout.astro.
  security: {
    csp: {
      algorithm: "SHA-256",
      directives: [
        "default-src 'self'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        `connect-src 'self' ${rpc}${ws ? ` ${ws}` : ""}`,
        "worker-src 'self' blob:",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
      scriptDirective: { resources: ["'self'", "'wasm-unsafe-eval'"] },
      styleDirective: { resources: ["'self'", { resource: "'unsafe-inline'", kind: "attribute" }] },
    },
  },
  server: { port: 4401, host: "127.0.0.1" },
  vite: {
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        "@qv/sdk": fileURLToPath(new URL("../sdk/src/index.ts", import.meta.url)),
        "@/core": fileURLToPath(new URL("./src/core/index.ts", import.meta.url)),
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: { fs: { allow: [".."] } },
  },
});
