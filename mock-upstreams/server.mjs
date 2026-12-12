#!/usr/bin/env node
// Mock upstreams for Atlas: one HTTP server, one path prefix per service.
//   /hermes/*   Hermes API Server
//   /ha/*       Home Assistant          /skylight/*    Skylight
//   /google/*   Google OAuth + Tasks    /compass/*     Daily Compass HTTP
//   /fcm/*      Firebase OAuth + FCM v1 (phone push)
//   /monarch/*  Monarch Money GraphQL (finance balances)
//   /anthropic/* Anthropic Messages API (Claude-direct conversations)
//   /github/*   GitHub REST (read-only subset for the Work hub; JARVIS_GITHUB_API_URL)
//   /__mock/*   control plane (reset, fail, speed, google/tasks)
import http from "node:http";
import { pathToFileURL } from "node:url";
import { createHermes } from "./hermes.mjs";
import { createHomeAssistant } from "./home-assistant.mjs";
import { createSkylight } from "./skylight.mjs";
import { createGoogleTasks } from "./google-tasks.mjs";
import { createFcm } from "./fcm.mjs";
import { createMonarch } from "./monarch.mjs";
import { createAnthropic } from "./anthropic.mjs";
import { createGithub } from "./github.mjs";
import { createGoogleDrive } from "./google-drive.mjs";
import { json, readBody, bearerOk, isoDate } from "./util.mjs";

export const MOCK_CREDENTIALS = {
  hermesKey: "mock-hermes-key-0123456789",
  haToken: "mock-ha-long-lived-token",
  skylightRefresh: "sk_rt_initial_mock",
  googleClientId: "mock-client.apps.googleusercontent.com",
  googleClientSecret: "mock-client-secret",
  googleRefresh: "1//mock-refresh-token",
  compassToken: "mock-compass-token",
  monarchToken: "mock-monarch-session-token",
  anthropicKey: "mock-anthropic-key",
};

export function startMockServer({ port = Number(process.env.MOCK_PORT ?? 4010), host = process.env.MOCK_HOST ?? "127.0.0.1" } = {}) {
  const c = MOCK_CREDENTIALS;
  const control = { fail: new Set(), speed: Number(process.env.MOCK_SPEED ?? 120), physicalDelayMs: 300 };
  const services = {
    hermes: createHermes({ apiKey: c.hermesKey }),
    ha: createHomeAssistant({ token: c.haToken }),
    skylight: createSkylight({ refreshToken: c.skylightRefresh }),
    google: createGoogleTasks({ clientId: c.googleClientId, clientSecret: c.googleClientSecret, refreshToken: c.googleRefresh }),
    fcm: createFcm(),
    monarch: createMonarch({ token: c.monarchToken }),
    anthropic: createAnthropic({ apiKey: c.anthropicKey }),
    github: createGithub(),
    drive: createGoogleDrive({ clientId: "mock-drive-client.apps.googleusercontent.com", clientSecret: "mock-drive-secret" }),
  };
  const compass = { completed: new Map() };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const [, prefix, ...rest] = url.pathname.split("/");
    const path = "/" + rest.join("/");
    try {
      if (prefix === "__mock") {
        if (path === "/reset") {
          for (const s of Object.values(services)) s.reset();
          compass.completed.clear();
          control.fail.clear();
          control.hermesBusy = null;
          return json(res, 200, { ok: true });
        }
        if (path === "/fail") {
          const body = await readBody(req);
          for (const s of [].concat(body.services ?? [])) control.fail.add(s);
          for (const s of [].concat(body.restore ?? [])) control.fail.delete(s);
          return json(res, 200, { failing: [...control.fail] });
        }
        if (path === "/google/tasks") {
          const body = await readBody(req);
          return json(res, 200, { added: services.google.addTasks([].concat(body.tasks ?? [])) });
        }
        if (path === "/hermes-busy") {
          // Next `count` matching Hermes requests answer 429 like Traefik's inFlightReq ("max connections reached: 10").
          const body = await readBody(req);
          control.hermesBusy = { count: Number(body.count ?? 0), method: body.method ?? null, path: body.path ?? null, hits: 0 };
          return json(res, 200, control.hermesBusy);
        }
        if (path === "/speed") {
          const body = await readBody(req);
          control.speed = Number(body.ms ?? control.speed);
          return json(res, 200, { speed: control.speed });
        }
        if (path === "/state")
          return json(res, 200, {
            haCalls: services.ha.state.calls,
            hermesStructuredRequests: services.hermes.state.structuredCount,
            hermesProfileRequests: services.hermes.state.profileRequests,
            hermesBusy: control.hermesBusy ?? null,
            fcmMessages: services.fcm.state.messages,
            monarchRefreshes: services.monarch.state.refreshes,
            anthropicRequests: services.anthropic.state.requests,
            failing: [...control.fail],
          });
        if (path === "/health") return json(res, 200, { ok: true });
        if (path === "/skylight/writes" && req.method === "GET") return json(res, 200, { writes: services.skylight.state.writes });
        if (path === "/skylight/write-times" && req.method === "GET") return json(res, 200, { times: services.skylight.writeTimes, now: Date.now() });
        if (path === "/skylight/chores" && req.method === "POST") {
          const ok = services.skylight.addChore(await readBody(req));
          return json(res, ok ? 200 : 400, { ok });
        }
        // One Google event that both Skylight (synced family calendar) and Home Assistant (Google integration) report.
        if (path === "/calendar/shared" && req.method === "POST") {
          const b = await readBody(req);
          const ok =
            services.skylight.addEvent({ id: b.skylightId, summary: b.summary, starts_at: b.start, ends_at: b.end, uid: b.skylightUid }) &&
            services.ha.addCalendarEvent({ summary: b.summary, start: b.start, end: b.end, uid: b.haUid });
          return json(res, ok ? 200 : 400, { ok });
        }
        if (path === "/drive")
          return json(res, 200, {
            files: services.drive.state.files.map(({ id, name, mimeType, parents, content }) => ({ id, name, mimeType, parents, bytes: content?.length ?? 0 })),
            revoked: services.drive.state.revoked,
            consents: services.drive.state.consents,
          });
      }
      if (prefix === "hermes") return await services.hermes.handle(req, res, path, url, control);
      if (prefix === "ha") {
        if (path.startsWith("/__mock")) return await services.ha.handle(req, res, path, url, control);
        return await services.ha.handle(req, res, path, url, control);
      }
      if (prefix === "skylight") return await services.skylight.handle(req, res, path, url, control);
      if (prefix === "google") return await services.google.handle(req, res, path, url, control);
      if (prefix === "fcm") return await services.fcm.handle(req, res, path, url, control);
      if (prefix === "monarch") return await services.monarch.handle(req, res, path, url, control);
      if (prefix === "anthropic") return await services.anthropic.handle(req, res, path, url, control);
      if (prefix === "gdrive") return await services.drive.handle(req, res, path, url, control);
      if (prefix === "bible" && path === "/engwebp_vpl.zip") return services.drive.bible(req, res);
      if (prefix === "github") return await services.github.handle(req, res, path, url, control);
      if (prefix === "compass") {
        if (control.fail.has("daily_compass")) return json(res, 503, { error: "unavailable" });
        if (!bearerOk(req, c.compassToken)) return json(res, 401, { error: "unauthorized" });
        const date = isoDate(new Date());
        if (path === "/today" && req.method === "GET") {
          return json(res, 200, {
            date,
            completed: compass.completed.has(date),
            completedAt: compass.completed.get(date) ?? null,
            url: "https://compass.example.com/today",
          });
        }
        if (path === "/today/complete" && req.method === "POST") {
          compass.completed.set(date, new Date().toISOString());
          return json(res, 200, { date, completed: true, completedAt: compass.completed.get(date) });
        }
      }
      json(res, 404, { error: `mock route not found: ${url.pathname}` });
    } catch (err) {
      console.error("[mock] error", err);
      if (!res.headersSent) json(res, 500, { error: String(err) });
    }
  });
  server.listen(port, host, () => console.log(`[mock-upstreams] listening on http://${host}:${port}`));
  return server;
}

// pathToFileURL: a plain `file://${argv[1]}` never matches on Windows (drive letter, backslashes).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) startMockServer();
