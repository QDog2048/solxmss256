/** Cloudflare Worker: routes `<domain>/api/scan`, `<domain>/api/rpc` (devnet) and `<domain>/api/rpc-mainnet`. The rest of the site is static files. */
import { handleScan } from "./src/handler.ts";
import { handleRpc } from "./src/rpc.ts";
import type { Env } from "./src/env.ts";

export default {
  fetch(req: Request, env: Env): Promise<Response> | Response {
    const url = new URL(req.url);
    if (url.pathname === "/api/scan") return handleScan(req, env);
    if (url.pathname === "/api/rpc") return handleRpc(req, env, "devnet");
    if (url.pathname === "/api/rpc-mainnet") return handleRpc(req, env, "mainnet");
    return new Response("Not found", { status: 404 });
  },
};
