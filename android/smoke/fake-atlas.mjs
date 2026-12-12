// Minimal Atlas server for the emulator smoke test: answers the API with the recorded
// contract fixtures (contracts/api) and serves a tiny web page for the Trusted Web Activity.
// Usage: node android/smoke/fake-atlas.mjs [port]
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const port = Number(process.argv[2] ?? 8787);
const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../../contracts/api");
const routes = {
  "POST /api/devices/pair": "pair.json",
  "GET /api/devices/me": "devices-me.json",
  "PATCH /api/devices/me": "devices-me.json",
  "GET /api/auth/me": "auth-me.json",
  "GET /api/settings": "settings.json",
  "GET /api/widget/summary": "widget-summary.json",
  "GET /api/assistant": "assistant.json",
  "GET /api/home": "home.json",
  "GET /api/notifications": "notifications.json",
  "GET /api/notifications/count": "notification-count.json",
};

createServer((req, res) => {
  const path = req.url.split("?")[0];
  const file = routes[`${req.method} ${path}`];
  console.log(`${req.method} ${req.url} -> ${file ?? (path.startsWith("/api/") ? 404 : "page")}`);
  req.resume();
  if (file && existsSync(join(fixtures, file))) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(readFileSync(join(fixtures, file)));
  }
  if (path.startsWith("/api/") || path.startsWith("/.well-known/")) {
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "Not found", code: "not_found" }));
  }
  res.writeHead(200, { "content-type": "text/html" });
  res.end(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Atlas smoke</title></head><body><h1 id="ok">Atlas smoke page ${path}</h1></body></html>`,
  );
}).listen(port, "0.0.0.0", () => console.log(`fake Atlas on :${port}`));
