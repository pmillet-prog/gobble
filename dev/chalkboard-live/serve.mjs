import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { registerChalkboardRoutes } from "../../server/chalkboard/registerChalkboardRoutes.js";
import { createMirror } from "./mirror.mjs";

const express = createRequire(new URL("../../server/package.json", import.meta.url))("express");
const host = "127.0.0.1";
const port = 8773;
const origin = `http://${host}:${port}`;
const workshop = "/dev/chalkboard-live/";
const service = createMirror();
const api = express();
api.disable("x-powered-by");
api.use((req, res, next) => {
  if (req.headers.host !== new URL(origin).host ||
      (req.method !== "GET" && (req.headers.origin !== origin || !req.is("application/json")))) {
    return res.sendStatus(403);
  }
  res.set("Cache-Control", "no-store");
  if (req.path === "/") return res.redirect(workshop);
  if (req.path.startsWith("/api/") && req.method !== "GET" &&
      !(req.method === "POST" && req.path === "/api/chalkboard/free/interventions")) return res.sendStatus(405);
  next();
});
api.use(express.json({ limit: "1mb" }));
api.get("/atelier/status", (_, res) => res.json(service.status()));
api.post("/atelier/reset", (_, res) => res.sendStatus(service.reset() ? 204 : 409));

// Archive images and their index are public. Only these two GET routes are
// relayed; the active board, fonts, views and edits use the local code below.
api.get(/^\/api\/chalkboard\/archives(?:\/\d{4}-\d{2}-\d{2}\/image\.png)?$/, async (req, res) => {
  try {
    const url = new URL("https://gobble.fr");
    url.pathname = req.path;
    if (/^\d{4}-\d{2}-\d{2}$/.test(req.query.before)) url.searchParams.set("before", req.query.before);
    const response = await fetch(url, { method: "GET", redirect: "error", signal: AbortSignal.timeout(20000) });
    if (!response.ok) return res.sendStatus(response.status);
    if (req.path.endsWith(".png")) return res.type("png").send(Buffer.from(await response.arrayBuffer()));
    return res.json(await response.json());
  } catch { return res.sendStatus(503); }
});
registerChalkboardRoutes({
  app: api, service, getRequestIdentity: () => null,
  requireRequestIdentity: () => ({ userId: "atelier" }), isModerator: () => false,
});
api.use("/api", (_, res) => res.sendStatus(404));

const server = await createServer({
  configFile: false, root: fileURLToPath(new URL("../../", import.meta.url)),
  appType: "mpa", resolve: { preserveSymlinks: true },
  plugins: [react(), {
    name: "atelier-tableau",
    configureServer(vite) {
      vite.middlewares.use(api);
      vite.httpServer.once("close", () => service.views.close());
    },
  }],
  define: { __CHALKBOARD_WORKSHOP__: "true" },
  optimizeDeps: { entries: ["dev/chalkboard-live/index.html"] },
  cacheDir: "node_modules/.vite-chalkboard-live",
  css: { postcss: { plugins: [] } },
  server: { host, port, strictPort: true, cors: false, watch: null, hmr: false },
});
await server.listen();
console.log(`Atelier Grand Tableau · ${origin}/ · essais locaux uniquement`);
