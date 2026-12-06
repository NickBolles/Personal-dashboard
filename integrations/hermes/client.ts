import "server-only";
import { buildRunInput } from "@/lib/chat-files";
import { z } from "zod";
import { UpstreamError } from "@/server/http/errors";
import { upstream, type UpstreamRequest } from "@/server/http/fetch";
import { acquireHermesSlot, busyBackoffMs, busyRetries, currentHermesLane, isBusyStatus, type HermesLane } from "@/server/http/hermes-budget";
import { resolveIntegration } from "@/integrations/store";
import {
  capabilitiesSchema,
  healthSchema,
  jobSchema,
  listSchema,
  messageListSchema,
  modelSchema,
  runCreatedSchema,
  runStatusSchema,
  sessionEnvelopeSchema,
  sessionListSchema,
  skillSchema,
  toolsetSchema,
} from "./types";

export type HermesConn = { baseUrl: string; apiKey?: string };

/**
 * POST /v1/runs/{id}/approval body. Session-authority Hermes rejects anything but EXACTLY
 * `{ choice, request_id, execution_generation }` with 400 `invalid_params`; the legacy run store
 * takes `{ choice, request_id? }`. Built only by `approvalBody` in service.ts.
 */
export type HermesApprovalBody = { choice: string; request_id: string; execution_generation: number } | { choice: string; request_id?: string };

/**
 * POST /v1/runs/{id}/clarify body. Session-authority Hermes (api_server_authority_runs.py respond_run +
 * session_pending_controls.py respond) rejects anything but EXACTLY `{ answer, request_id,
 * execution_generation }` (400 `invalid_params`); `answer` is a string ≤ 16384 chars and `request_id`
 * is the pending clarify prompt's `prompt_id`. Built only by `clarifyBody` in service.ts.
 */
export type HermesClarifyBody = { answer: string; request_id: string; execution_generation: number };

/** Ordinary use requires enabled; only this integration's admin connection test may opt out. */
export function hermesConn(purpose?: "admin-connection-test"): HermesConn {
  const r = resolveIntegration("hermes");
  if (!r.enabled && purpose !== "admin-connection-test") throw new UpstreamError("Hermes", "unsupported", "Hermes is disabled");
  if (!r.config.baseUrl) throw new UpstreamError("Hermes", "unsupported", "Hermes is not configured yet");
  return { baseUrl: r.config.baseUrl, apiKey: r.secrets.apiKey };
}

type CallRequest = Omit<UpstreamRequest, "source" | "baseUrl"> & {
  /** Budget lane; defaults to the surrounding `withHermesLane` (else interactive). */
  lane?: HermesLane;
  /** The caller already holds a budget slot for this request (SSE relays). */
  holdsSlot?: boolean;
};

export const HERMES_BUSY_MESSAGE = "Hermes is busy right now (too many requests at once). Atlas kept trying for a few seconds; try again in a moment.";

function sleepFor(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Every Hermes request: take a connection-budget slot (server/http/hermes-budget.ts), then retry a
 * 429 (proxy "max connections reached" / Hermes "too many concurrent runs" = not admitted, nothing
 * ran) with backoff. Out of retries it fails as `busy` (HTTP 503 with a plain message), never as a
 * raw "Hermes returned 429".
 */
async function call<T>(conn: HermesConn, req: CallRequest, schema?: z.ZodType<T>): Promise<T> {
  const { lane: askedLane, holdsSlot, ...rest } = req;
  const lane = askedLane ?? currentHermesLane();
  const retries = busyRetries(lane);
  for (let attempt = 0; ; attempt++) {
    const slot = holdsSlot ? null : await acquireHermesSlot(lane === "stream" ? "interactive" : lane, { signal: req.signal });
    try {
      return await callOnce<T>(conn, rest, schema);
    } catch (err) {
      if (!(err instanceof UpstreamError) || !isBusyStatus(err.status)) throw err;
      if (attempt >= retries || req.signal?.aborted) throw new UpstreamError("Hermes", "busy", HERMES_BUSY_MESSAGE, 429);
    } finally {
      slot?.release();
    }
    await sleepFor(busyBackoffMs(attempt), req.signal);
  }
}

function callOnce<T>(conn: HermesConn, req: Omit<UpstreamRequest, "source" | "baseUrl">, schema?: z.ZodType<T>) {
  return upstream<unknown>({
    source: "Hermes",
    baseUrl: conn.baseUrl,
    ...req,
    headers: { ...(conn.apiKey ? { authorization: `Bearer ${conn.apiKey}` } : {}), ...req.headers },
  }).then((data) => {
    if (!schema || req.raw) return data as T;
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw new UpstreamError("Hermes", "bad_response", `Unexpected Hermes response for ${req.path}: ${parsed.error.issues[0]?.message}`);
    }
    return parsed.data;
  });
}

/** Capabilities, health, models, skills, toolsets. */
export const HermesDiscoveryClient = {
  health: (c: HermesConn) => call(c, { path: "/health", timeoutMs: 4000 }, healthSchema),
  capabilities: (c: HermesConn) => call(c, { path: "/v1/capabilities", timeoutMs: 5000 }, capabilitiesSchema),
  models: (c: HermesConn) => call(c, { path: "/v1/models" }, listSchema(modelSchema)),
  modelOptions: (c: HermesConn) =>
    call(
      c,
      { path: "/api/model/options" },
      z.object({ providers: z.array(z.unknown()).default([]), model: z.string().nullish(), provider: z.string().nullish() }).passthrough(),
    ),
  skills: (c: HermesConn) => call(c, { path: "/v1/skills" }, listSchema(skillSchema)),
  toolsets: (c: HermesConn) => call(c, { path: "/v1/toolsets" }, listSchema(toolsetSchema)),
};

/** Sessions, messages, fork, metadata. */
export const HermesSessionClient = {
  list: (c: HermesConn, q: { limit?: number; offset?: number; includeChildren?: boolean; signal?: AbortSignal } = {}) =>
    // List-only budget: measured HTTPS list latency was 13.9s; other calls keep
    // their existing budgets. Smaller windows reduce shaping, not the global sort.
    call(
      c,
      {
        path: "/api/sessions",
        timeoutMs: 20_000,
        signal: q.signal,
        query: { limit: q.limit ?? 50, offset: q.offset ?? 0, include_children: q.includeChildren ?? true },
      },
      sessionListSchema,
    ),
  get: (c: HermesConn, id: string) => call(c, { path: `/api/sessions/${encodeURIComponent(id)}` }, sessionEnvelopeSchema),
  create: (c: HermesConn, body: { title?: string; source?: string; model?: string; provider?: string }, signal?: AbortSignal) =>
    call(c, { path: "/api/sessions", method: "POST", body, signal }, sessionEnvelopeSchema),
  update: (
    c: HermesConn,
    id: string,
    body: { title?: string | null; archived?: boolean; pinned?: boolean; hidden?: boolean; unread?: boolean },
    signal?: AbortSignal,
  ) => call(c, { path: `/api/sessions/${encodeURIComponent(id)}`, method: "PATCH", body, signal }, sessionEnvelopeSchema),
  remove: (c: HermesConn, id: string, signal?: AbortSignal) =>
    call(c, { path: `/api/sessions/${encodeURIComponent(id)}`, method: "DELETE", signal }, z.object({ deleted: z.boolean().optional() }).passthrough()),
  messages: (c: HermesConn, id: string, q: { limit?: number; offset?: number; order?: "oldest" | "latest"; includeCompacted?: boolean } = {}) =>
    call(
      c,
      {
        path: `/api/sessions/${encodeURIComponent(id)}/messages`,
        query: {
          limit: q.limit ?? 500,
          offset: q.offset ?? 0,
          order: q.order ?? "latest",
          ...(q.includeCompacted !== undefined ? { include_compacted: q.includeCompacted } : {}),
        },
      },
      messageListSchema,
    ),
  fork: (c: HermesConn, id: string, body: { title?: string }) =>
    call(c, { path: `/api/sessions/${encodeURIComponent(id)}/fork`, method: "POST", body }, sessionEnvelopeSchema),
};

export type StartRunInput = {
  sessionId: string;
  input: string;
  /** data:/https image URLs sent as `image_url` parts (input becomes a one-message list) */
  images?: string[];
  idempotencyKey: string;
  model?: string;
  provider?: string;
  /** Hermes `model_options`, e.g. { reasoning: { effort: "high" } } */
  modelOptions?: Record<string, unknown>;
  instructions?: string;
  conversationHistory?: { role: string; content: string }[];
};

/** Runs, SSE, approvals, steering, stop. */
export const HermesExecutionClient = {
  start: (c: HermesConn, r: StartRunInput, signal?: AbortSignal) =>
    call(
      c,
      {
        path: "/v1/runs",
        method: "POST",
        headers: { "idempotency-key": r.idempotencyKey },
        body: {
          input: buildRunInput(r.input, r.images ?? []),
          session_id: r.sessionId,
          ...(r.model ? { model: r.model } : {}),
          ...(r.provider ? { provider: r.provider } : {}),
          ...(r.modelOptions ? { model_options: r.modelOptions } : {}),
          ...(r.instructions ? { instructions: r.instructions } : {}),
          ...(r.conversationHistory ? { conversation_history: r.conversationHistory } : {}),
        },
        timeoutMs: 15_000,
        signal,
      },
      runCreatedSchema,
    ),
  status: (c: HermesConn, runId: string, signal?: AbortSignal) =>
    call(c, { path: `/v1/runs/${encodeURIComponent(runId)}`, timeoutMs: 6000, signal }, runStatusSchema),
  /** Opens the upstream SSE stream. Caller owns the response body. */
  events: (c: HermesConn, runId: string, lastSeq: string | undefined, signal: AbortSignal) =>
    call<Response>(c, {
      path: `/v1/runs/${encodeURIComponent(runId)}/events`,
      headers: lastSeq !== undefined ? { "last-event-id": lastSeq } : {},
      raw: true,
      signal,
      timeoutMs: 24 * 60 * 60 * 1000,
      // relayRunEvents holds a `stream` slot for the life of the stream.
      holdsSlot: true,
    }),
  stop: (c: HermesConn, runId: string, signal?: AbortSignal) =>
    call(
      c,
      { path: `/v1/runs/${encodeURIComponent(runId)}/stop`, method: "POST", signal },
      z.object({ run_id: z.string().optional(), status: z.string() }).passthrough(),
    ),
  /** Delegated responses are single-attempt, authority-only. Never use the busy retry wrapper. */
  approveBound: async (
    c: HermesConn,
    runId: string,
    body: { choice: "once" | "deny"; request_id: string; execution_generation: number },
    // Required synchronous guard: no await or further queue between authorization/claim and fetch.
    beforeDispatch: () => undefined,
  ) => {
    const slot = await acquireHermesSlot("interactive");
    try {
      beforeDispatch();
      return await callOnce(
        c,
        { path: `/v1/runs/${encodeURIComponent(runId)}/approval`, method: "POST", body },
        z.object({ status: z.enum(["resolved", "already_resolved"]), prompt_id: z.string() }),
      );
    } finally {
      slot.release();
    }
  },
  approve: (c: HermesConn, runId: string, body: HermesApprovalBody) =>
    call(
      c,
      { path: `/v1/runs/${encodeURIComponent(runId)}/approval`, method: "POST", body },
      z.object({ choice: z.string().optional(), resolved: z.number().optional() }).passthrough(),
    ),
  clarify: (c: HermesConn, runId: string, body: HermesClarifyBody) =>
    call(
      c,
      { path: `/v1/runs/${encodeURIComponent(runId)}/clarify`, method: "POST", body },
      z.object({ status: z.string().optional(), prompt_id: z.string().optional() }).passthrough(),
    ),
  steer: (c: HermesConn, runId: string, input: string) =>
    call(
      c,
      { path: `/v1/runs/${encodeURIComponent(runId)}/steer`, method: "POST", body: { input } },
      z.object({ accepted: z.boolean().optional() }).passthrough(),
    ),
};

/** Cron jobs. `jobs_admin` capability reads false even when routes exist, so probe. */
export const HermesAutomationClient = {
  list: (c: HermesConn) => call(c, { path: "/api/jobs", query: { include_disabled: true } }, z.object({ jobs: z.array(jobSchema) }).passthrough()),
  pause: (c: HermesConn, id: string) => call(c, { path: `/api/jobs/${id}/pause`, method: "POST" }, z.object({ job: jobSchema }).passthrough()),
  resume: (c: HermesConn, id: string) => call(c, { path: `/api/jobs/${id}/resume`, method: "POST" }, z.object({ job: jobSchema }).passthrough()),
  run: (c: HermesConn, id: string) => call(c, { path: `/api/jobs/${id}/run`, method: "POST", body: {} }, z.object({ job: jobSchema }).passthrough()),
};
