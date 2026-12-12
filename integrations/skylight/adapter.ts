import "server-only";
import crypto from "node:crypto";
import { z } from "zod";
import { joinUrl, upstream } from "@/server/http/fetch";
import { UpstreamError } from "@/server/http/errors";
import { iso, localDate, MINUTE, DAY, localTimeToInstant, addDays } from "@/lib/time";
import type { CalendarEvent, NextAction } from "@/lib/contracts";
import { resolveIntegration, saveIntegration } from "@/integrations/store";
import { processSingleton } from "@/server/singleton";
import { runChecks } from "@/integrations/testing";
import { SKYLIGHT_DEFAULT_PROMPT } from "@/integrations/registry";
import { baseAction, classifyInstant } from "@/integrations/actions";
import { cachedStructured, runStructured, saveSnapshot } from "@/integrations/hermes/structured";
import type { AdapterContext, SourceAdapter, SourceData } from "@/integrations/types";
import { autoMatchMembers, describeGroups, classifySkylightChore, groupMemberIds, keepAssigned, skylightPrefs, type SkylightMember } from "@/lib/task-source";

/**
 * Skylight has no official API. Two modes:
 * - "hermes" (default): Skylight is Hermes-owned. Atlas sends a structured,
 *   read-only request and caches the validated answer (integrations/hermes/structured.ts).
 * - "direct": community-client contracts (go-skylight, skycli, pyskylight) —
 *   see docs/research/integrations-api.md.
 * Read-only in both: chore completion exists upstream but is not verified.
 */
const STALE = 15 * MINUTE;
const CLIENT_ID = "skylight-mobile";
const REDIRECT_URI = "https://ourskylight.com/welcome";

function cfg() {
  const r = resolveIntegration("skylight");
  return {
    mode: (r.config.mode || "hermes") as "hermes" | "direct",
    prompt: r.config.prompt || SKYLIGHT_DEFAULT_PROMPT,
    syncMs: Math.max(5, Number(r.config.syncMinutes) || 30) * MINUTE,
    baseUrl: r.config.baseUrl || "https://app.ourskylight.com",
    apiVersion: r.config.apiVersion || "2026-06-01",
    frameId: r.config.frameId,
    prefs: skylightPrefs(r.config),
    fingerprint: r.config.deviceFingerprint,
    refreshToken: r.secrets.refreshToken,
  };
}

const tokenSchema = z.object({ access_token: z.string(), refresh_token: z.string().optional(), expires_in: z.number().default(3600) });

type TokenState = { access?: { token: string; expiresAt: number; forRefresh: string }; refreshing?: Promise<string> };
const tokens = processSingleton<TokenState>("skylight_tokens", () => ({}));

async function tokenRequest(form: Record<string, string>) {
  const c = cfg();
  let res: Response;
  try {
    res = await fetch(joinUrl(c.baseUrl, "oauth/token"), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new UpstreamError("Skylight", "unreachable", `Could not reach Skylight (${(err as Error).message})`);
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 400 || res.status === 401)
    throw new UpstreamError("Skylight", "unauthorized", "Skylight rejected the refresh token — sign in again", res.status);
  if (!res.ok) throw new UpstreamError("Skylight", "bad_response", `Skylight token endpoint returned ${res.status}`, res.status);
  return tokenSchema.parse(body);
}

/** Refresh tokens rotate on every use: serialize refreshes and persist the new token immediately. */
async function accessToken(): Promise<string> {
  const c = cfg();
  if (!c.refreshToken) throw new UpstreamError("Skylight", "unauthorized", "Sign in to Skylight first");
  const a = tokens.access;
  if (a && a.forRefresh === c.refreshToken && a.expiresAt > Date.now() + 60_000) return a.token;
  tokens.refreshing ??= (async () => {
    try {
      return await refreshWith(cfg().refreshToken);
    } catch (err) {
      // Another refresh may have rotated the token between our read and the request: retry once with the latest.
      const latest = cfg().refreshToken;
      if (err instanceof UpstreamError && err.kind === "unauthorized" && latest && latest !== c.refreshToken) return refreshWith(latest);
      throw err;
    } finally {
      tokens.refreshing = undefined;
    }
  })();
  return tokens.refreshing;
}

async function refreshWith(refreshToken: string) {
  const c = cfg();
  const t = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: CLIENT_ID,
    ...(c.fingerprint ? { skylight_api_client_device_fingerprint: c.fingerprint } : {}),
  });
  const nextRefresh = t.refresh_token ?? refreshToken;
  if (t.refresh_token) saveIntegration("skylight", { secrets: { refreshToken: t.refresh_token } });
  tokens.access = { token: t.access_token, expiresAt: Date.now() + t.expires_in * 1000, forRefresh: nextRefresh };
  return t.access_token;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** 429 / 5xx / network: worth one more try. Auth, 404, 409 and 4xx validation errors are not. */
function retryable(err: unknown) {
  if (!(err instanceof UpstreamError)) return false;
  if (err.kind === "unreachable" || err.kind === "timeout") return true;
  return err.kind === "bad_response" && (err.status === 429 || (err.status ?? 0) >= 500);
}

/**
 * One Skylight API call. Reads retry twice on 429/5xx/network (250 ms, 1 s backoff).
 * Writes (`method` ≠ GET) retry only on 429, which Skylight answers before applying anything.
 */
export async function skylightRequest<T>(
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  opts: { query?: Record<string, string>; body?: unknown } = {},
): Promise<T> {
  const c = cfg();
  const delays = [250, 1000];
  for (let attempt = 0; ; attempt++) {
    const token = await accessToken();
    try {
      return await upstream<T>({
        source: "Skylight",
        method,
        baseUrl: c.baseUrl,
        path: `/api${path}`,
        query: opts.query,
        body: opts.body,
        // A single version header: duplicate-cased variants get coalesced into an invalid value.
        headers: { authorization: `Bearer ${token}`, "skylight-api-version": c.apiVersion },
        timeoutMs: 10_000,
      });
    } catch (err) {
      const again = method === "GET" ? retryable(err) : err instanceof UpstreamError && err.status === 429;
      if (!again || attempt >= delays.length) throw err;
      await sleep(delays[attempt]!);
    }
  }
}

async function api<T>(path: string, query?: Record<string, string>) {
  return skylightRequest<T>("GET", path, { query });
}

const relOne = z.object({ data: z.object({ id: z.union([z.string(), z.number()]) }).nullish() }).partial();
const resource = z.object({
  id: z.string(),
  type: z.string().optional(),
  attributes: z.record(z.string(), z.unknown()),
  relationships: z.record(z.string(), z.unknown()).optional(),
});
const doc = z.object({ data: z.array(resource) });

export async function listFrames() {
  const r = doc.parse(await api("/frames"));
  return r.data.map((f) => ({
    id: f.id,
    name: String(f.attributes.name ?? f.attributes.household_name ?? f.id),
    timezone: String(f.attributes.timezone ?? ""),
  }));
}

/** Family members ("categories") on the frame: chores' assignees. */
export async function listMembers(frame?: string): Promise<SkylightMember[]> {
  const f = frame ?? (await frameId());
  const r = doc.parse(await api(`/frames/${f}/categories`));
  return r.data.map((c) => ({
    id: c.id,
    name: String(c.attributes.label ?? c.attributes.name ?? c.id),
    linkedToProfile: Boolean(c.attributes.linked_to_profile),
    isGroup: isGroupCategory(c.attributes),
  }));
}

/** Skylight's own household/group marker on a category, when the API exposes one. */
function isGroupCategory(a: Record<string, unknown>): boolean {
  if (a.is_family === true || a.family === true || a.is_group === true || a.group === true || a.household === true) return true;
  const kind = String(a.category_type ?? a.kind ?? a.type ?? "");
  return /\b(family|group|household)\b/i.test(kind);
}

function choreCategory(rel: Record<string, unknown> | undefined): string | null {
  const one = relOne.safeParse(rel?.category);
  if (one.success && one.data.data?.id != null) return String(one.data.data.id);
  const many = z.object({ data: z.array(z.object({ id: z.union([z.string(), z.number()]) })) }).safeParse(rel?.categories);
  return many.success && many.data.data[0] ? String(many.data.data[0].id) : null;
}

/** The owner's member ids: configured, else a unique name match against the Atlas owner. */
async function ownerMembers(members: SkylightMember[], configured: string[]): Promise<string[]> {
  if (configured.length) return configured;
  try {
    const { getOwner } = await import("@/server/auth");
    const owner = getOwner();
    return owner ? autoMatchMembers(members, { name: owner.name, username: owner.username }) : [];
  } catch {
    return [];
  }
}

export async function frameId() {
  const c = cfg();
  if (c.frameId) return c.frameId;
  const frames = await listFrames();
  if (!frames[0]) throw new UpstreamError("Skylight", "not_found", "No Skylight frames on this account");
  return frames[0].id;
}

/* ------------------------------------------------------------------ via Hermes */

const eventTime = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]);
const hermesAnswer = z.object({
  events: z
    .array(
      z.object({
        title: z.string().min(1).max(500),
        start: eventTime,
        end: eventTime.nullish(),
        allDay: z.boolean().nullish(),
        location: z.string().max(1000).nullish(),
      }),
    )
    .max(500),
  chores: z
    .array(
      z.object({
        id: z.union([z.string(), z.number()]).nullish(),
        title: z.string().min(1).max(500),
        time: z
          .string()
          .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
          .nullish(),
        completed: z.boolean(),
      }),
    )
    .max(200),
});
type HermesAnswer = z.infer<typeof hermesAnswer>;

const EXAMPLE: HermesAnswer = {
  events: [
    { title: "Soccer practice", start: "2026-10-01T17:30:00-05:00", end: "2026-10-01T18:30:00-05:00", allDay: false, location: "Field 3" },
    { title: "School holiday", start: "2026-10-02", allDay: true },
  ],
  chores: [{ id: "123", title: "Feed the dog", time: "07:30", completed: false }],
};

function fill(template: string, vars: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => vars[k] ?? m);
}

const shellArg = (value: string) => `'${value.replace(/'/g, `'"'"'`)}'`;

export function skylightHermesRequest(ctx: AdapterContext) {
  const c = cfg();
  // Calendar days, not elapsed hours: DST must not shift the exclusive date.
  const to = new Date(Date.parse(`${ctx.today}T00:00:00Z`) + 7 * DAY).toISOString().slice(0, 10);
  return {
    source: "skylight",
    label: "Skylight",
    task: [
      fill(c.prompt, { from: ctx.today, to, timezone: ctx.timezone }),
      "Use only the installed jarvis-skylight-read helper below. Dates are from-inclusive, to-exclusive; chores are for from only.",
      "First load skill_view(name='jarvis-skylight-read') so its declared environment is available. If setup is missing, fail without asking for credentials.",
      `Run: node "\${HERMES_HOME:-$HOME/.hermes}/skills/jarvis-skylight-read/scripts/read.mjs" ${shellArg(ctx.today)} ${shellArg(to)} ${shellArg(ctx.timezone)}`,
      "Return its JSON unchanged. Do not generate or write files, discover authentication, read credentials, or modify calendar/tasks. If missing or unsuccessful, return a short error; do not improvise a fallback.",
    ].join("\n"),
    schema: hermesAnswer,
    example: EXAMPLE,
  };
}

/** Event times without an offset are wall-clock times in the user's timezone. */
function toInstant(v: string, ctx: AdapterContext) {
  const m = v.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/);
  const d = m ? localTimeToInstant(m[1]!, m[2]!, ctx.timezone) : new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/**
 * Status fields shared by both modes. A completed chore keeps its card (status "completed", no primary
 * action) so Today, Todos and the Skylight page can show what's done; its `updatedAt` is replaced
 * with the time Atlas first saw it completed (server/skylight-completions.ts).
 */
export function choreState(completed: boolean, due: string | undefined, ctx: AdapterContext) {
  return {
    status: completed ? ("completed" as const) : ("open" as const),
    priorityReason: completed ? ("today" as const) : due ? classifyInstant(due, ctx) : ("today" as const),
    dueAt: due,
    updatedAt: iso(ctx.now),
    href: "https://app.ourskylight.com/",
    external: true,
    primaryAction: completed ? undefined : { kind: "open" as const, label: "Open Skylight" },
  };
}

/** Read window for direct mode: calendar days around today (household time zone). */
export const WINDOW_DAYS = 7;
export function readWindow(today: string) {
  return { from: addDays(today, -WINDOW_DAYS), to: addDays(today, WINDOW_DAYS) };
}

/**
 * The frame-local day a chore was completed. `completed_on` is usually a plain date, but a
 * timestamp (UTC or offset) must be converted to the household day, not sliced: 21:00 CT on
 * Nov 3 is "2026-11-04T03:00Z". Falls back to the scheduled day.
 */
export function choreDoneDay(a: Record<string, unknown>, timezone: string): string {
  const raw = String(a.completed_on ?? a.completed_at ?? a.start ?? "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? raw.slice(0, 10) : localDate(t, timezone);
}

/**
 * Direct-mode chore filter: open chores, plus chores completed inside the read window
 * (frame-local completion/skip day, else the scheduled day). Daily rows stay in the snapshot.
 */
export function keepChore(a: Record<string, unknown>, window: { from: string; to: string }, timezone = "America/Chicago"): boolean {
  if (a.status !== "skipped" && a.status !== "complete" && a.status !== "completed") return true;
  const day = choreDoneDay(a, timezone);
  return day >= window.from && day <= window.to;
}

/** Test connection's "Read calendar" window: today in the household time zone. */
export function calendarCheckQuery(ctx: Pick<AdapterContext, "today" | "timezone">) {
  return { date_min: ctx.today, date_max: ctx.today, timezone: ctx.timezone };
}

export function mapHermesAnswer(answer: HermesAnswer, ctx: AdapterContext): SourceData {
  const events: CalendarEvent[] = answer.events
    .map((e, i) => {
      const allDay = Boolean(e.allDay) || /^\d{4}-\d{2}-\d{2}$/.test(e.start);
      const startsAt = allDay ? e.start.slice(0, 10) : toInstant(e.start, ctx);
      if (!startsAt) return null;
      return {
        id: `skylight:h${crypto.createHash("sha1").update(`${e.title}|${e.start}|${i}`).digest("hex").slice(0, 12)}`,
        title: e.title || "(untitled)",
        startsAt,
        endsAt: e.end ? (allDay ? e.end.slice(0, 10) : toInstant(e.end, ctx)) : undefined,
        allDay,
        location: e.location ?? undefined,
        source: "skylight" as const,
        href: "https://app.ourskylight.com/",
      };
    })
    .filter((e): e is NonNullable<typeof e> => Boolean(e))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  // Chores are for today only, so a completed one was done today: keep it as "completed" (#skylight-completed).
  const actions: NextAction[] = answer.chores.map((c) => {
    const id = c.id != null ? String(c.id) : `h${crypto.createHash("sha1").update(c.title).digest("hex").slice(0, 12)}`;
    const due = c.time ? iso(localTimeToInstant(ctx.today, c.time, ctx.timezone)) : undefined;
    return baseAction("skylight", id, ctx, STALE, {
      title: c.title,
      detail: "Skylight chore",
      sourceLabel: "Skylight · Chores",
      ...choreState(c.completed, due, ctx),
    });
  });
  const open = actions.filter((a) => a.status === "open").length;
  return { actions, events, extra: { via: "hermes", counts: { open, completedToday: actions.length - open } } };
}

async function fetchViaHermes(ctx: AdapterContext): Promise<SourceData> {
  const c = cfg();
  const snap = await cachedStructured({
    source: "skylight",
    label: "Skylight",
    // A new day needs a new answer: chores and "today" move.
    key: ctx.today,
    maxAgeMs: c.syncMs,
    load: () => runStructured(skylightHermesRequest(ctx)),
  });
  return {
    ...mapHermesAnswer(snap.data, ctx),
    asOf: snap.asOf,
    // Tolerate one missed sync before calling it stale.
    staleAfter: iso(new Date(snap.asOf).getTime() + 2 * c.syncMs),
  };
}

const MAX_PAGES = 20;
type Resource = z.infer<typeof resource>;
const pagedDoc = z.object({
  data: z.array(resource),
  included: z.array(resource).optional(),
  links: z.object({ next: z.string().nullish() }).partial().optional(),
});

/** GET a JSON:API collection and follow `links.next` (relative or absolute) up to MAX_PAGES. */
async function collect(path: string, query: Record<string, string>) {
  const out: Resource[] = [];
  const included: Resource[] = [];
  let p: string | null = path;
  let q: Record<string, string> | undefined = query;
  for (let page = 0; p && page < MAX_PAGES; page++) {
    const d = pagedDoc.parse(await api(p, q));
    out.push(...d.data);
    included.push(...(d.included ?? []));
    const next = d.links?.next;
    if (!next) break;
    const u = new URL(next, "http://x");
    // links.next carries the full query; strip the /api prefix our request helper adds back.
    p = u.pathname.replace(/^\/api(?=\/)/, "");
    q = Object.fromEntries(u.searchParams);
  }
  return { data: out, included };
}

const listDoc = z.object({ data: z.unknown(), included: z.array(resource).optional() });
const isDone = (a: Record<string, unknown>) => a.status === "complete" || a.status === "completed";

/** Native chores expose recurrence_set (RFC 5545 lines); older clients may expose rrule. */
export function choreFrequency(a: Record<string, unknown>): string | undefined {
  const rules = Array.isArray(a.recurrence_set) ? a.recurrence_set : [];
  for (const line of [...rules, a.rrule]) {
    if (typeof line !== "string") continue;
    const match = /(?:^|[;:])FREQ=(DAILY|WEEKLY|MONTHLY|YEARLY|HOURLY|MINUTELY|SECONDLY)(?:;|$)/i.exec(line);
    if (match) return match[1]!.toUpperCase();
  }
  return undefined;
}

/** Open chore → due instant / priority from its scheduled day (date-only chores sort by day). */
function choreDue(a: Record<string, unknown>, ctx: AdapterContext) {
  const day = String(a.start ?? ctx.today).slice(0, 10);
  const time = a.start_time ? String(a.start_time).slice(0, 5) : null;
  const dueAt = time ? iso(localTimeToInstant(day, time, ctx.timezone)) : undefined;
  if (dueAt) return { dueAt, priorityReason: classifyInstant(dueAt, ctx) };
  const priorityReason = day < ctx.today ? ("overdue" as const) : day > ctx.today ? ("upcoming" as const) : ("today" as const);
  return {
    dueAt: day === ctx.today ? undefined : iso(localTimeToInstant(day, "23:59", ctx.timezone)),
    dueIsDate: day !== ctx.today,
    dueTimezone: ctx.timezone,
    priorityReason,
  };
}

/** Whether the Skylight write toggle is on for direct mode (default on; each write is still confirmed). */
export function skylightWritable() {
  const r = resolveIntegration("skylight");
  return r.enabled && (r.config.mode || "hermes") === "direct" && r.config.writes !== "false";
}

async function readLists(frame: string, ctx: AdapterContext) {
  const lists = doc.parse(await api(`/frames/${frame}/lists`)).data.map((l) => ({
    id: l.id,
    label: String(l.attributes.label ?? l.attributes.name ?? "List"),
    kind: String(l.attributes.kind ?? "to_do"),
  }));
  const items: NextAction[] = [];
  // A household has a handful of lists: read them a few at a time to stay polite.
  for (let i = 0; i < lists.length; i += 3) {
    const docs = await Promise.all(lists.slice(i, i + 3).map((l) => api(`/frames/${frame}/lists/${l.id}`).then((d) => ({ l, d: listDoc.parse(d) }))));
    for (const { l, d } of docs) {
      for (const it of d.included ?? []) {
        if (it.type && it.type !== "list_item") continue;
        const a = it.attributes;
        const done = a.status === "completed" || a.status === "complete" || a.checked === true;
        items.push(
          baseAction("skylight", `li:${l.id}:${it.id}`, ctx, STALE, {
            title: String(a.label ?? "Item"),
            detail: `Skylight list · ${l.label}`,
            sourceLabel: `Skylight · ${l.label}`,
            status: done ? "completed" : "open",
            priorityReason: "upcoming",
            updatedAt: String(a.updated_at ?? iso(ctx.now)),
            href: "https://app.ourskylight.com/",
            external: true,
            skylight: { kind: "list_item", listId: l.id, itemId: it.id, listLabel: l.label },
          }),
        );
      }
    }
  }
  return { lists, items };
}

/**
 * Direct read (Phase 0, P1 fix): chores for EVERY member over today−7…today+7 with pagination,
 * completions dated in the household time zone, events for the next 7 days and all lists.
 * A failed chores read fails the sync (the last snapshot stays, Settings shows the error and the
 * failure alert fires) instead of reporting "0 chores"; lists/events failures are partial and
 * reported in `extra.health`.
 */
async function fetchDirect(ctx: AdapterContext): Promise<SourceData> {
  const frame = await frameId();
  const window = readWindow(ctx.today);
  const prefs = cfg().prefs;
  const [eventsR, chores, membersR, listsR] = await Promise.allSettled([
    api(`/frames/${frame}/calendar_events`, { date_min: ctx.today, date_max: addDays(ctx.today, WINDOW_DAYS + 1), timezone: ctx.timezone }).then((d) =>
      doc.parse(d),
    ),
    collect(`/frames/${frame}/chores`, { after: window.from, before: window.to, timezone: ctx.timezone, include_late: "true" }),
    listMembers(frame),
    readLists(frame, ctx),
  ]);
  if (chores.status === "rejected") throw chores.reason;
  // Configured member ids classify without names; auto-matching needs the list.
  if (membersR.status === "rejected" && !prefs.members.length) throw membersR.reason;
  const members = membersR.status === "fulfilled" ? membersR.value : [];
  const failed = [...(eventsR.status === "rejected" ? ["events"] : []), ...(listsR.status === "rejected" ? ["lists"] : [])];
  for (const r of [eventsR, listsR]) if (r.status === "rejected") console.warn("[jarvis] skylight partial read failed:", (r.reason as Error)?.message);

  const mine = await ownerMembers(members, prefs.members);
  const groups = groupMemberIds(members, prefs);
  const events: CalendarEvent[] = (eventsR.status === "fulfilled" ? eventsR.value.data : [])
    .map((e): CalendarEvent | null => {
      const a = e.attributes;
      const startsAt = String(a.starts_at ?? "");
      if (!startsAt) return null;
      const allDay = Boolean(a.all_day);
      const endsAt = a.ends_at ? (allDay ? String(a.ends_at).slice(0, 10) : new Date(String(a.ends_at)).toISOString()) : undefined;
      // Synced calendars carry the provider's own event id (`uid`, with `source: "google"`/`"caldav"`); events made in
      // Skylight itself carry a `from-app-…` uid that no other source can have, so only external ones are kept for dedupe.
      const uid = typeof a.uid === "string" && a.uid.trim() ? a.uid.trim() : undefined;
      const provider = typeof a.source === "string" && a.source ? a.source : undefined;
      const externalUid = uid && provider !== "skylight" && !uid.startsWith("from-app-") ? uid : undefined;
      return {
        id: `skylight:${e.id}`,
        title: String(a.summary ?? "(untitled)"),
        startsAt: allDay ? startsAt.slice(0, 10) : new Date(startsAt).toISOString(),
        endsAt,
        allDay,
        location: a.location ? String(a.location) : undefined,
        source: "skylight" as const,
        href: "https://app.ourskylight.com/",
        ...(externalUid ? { externalUid } : {}),
        skylight: {
          eventId: e.id,
          description: a.description ? String(a.description) : undefined,
          editable: a.editable !== false && a.read_only !== true && !a.rrule && !a.recurring,
          calendarId: a.calendar_id ? String(a.calendar_id) : undefined,
          sourceCalendarId: a.source_calendar_id != null ? String(a.source_calendar_id) : undefined,
          calendarAccountId: a.calendar_account_id != null ? String(a.calendar_account_id) : undefined,
          ...(uid ? { uid } : {}),
          ...(provider ? { provider } : {}),
        },
      };
    })
    .filter((e): e is CalendarEvent => Boolean(e))
    .sort((x, y) => x.startsAt.localeCompare(y.startsAt));

  const seen = new Set<string>();
  const actions: NextAction[] = [];
  for (const c of chores.value.data) {
    if (seen.has(c.id) || !keepChore(c.attributes, window, ctx.timezone)) continue;
    seen.add(c.id);
    const a = c.attributes;
    const categoryId = choreCategory(c.relationships);
    const who = classifySkylightChore({ categoryId, upForGrabs: a.up_for_grabs === true }, members, mine, groups);
    const done = isDone(a);
    const skipped = a.status === "skipped";
    const due = done || skipped ? { dueAt: undefined, priorityReason: "today" as const } : choreDue(a, ctx);
    const frequency = choreFrequency(a);
    const recurring = a.recurring === true || frequency !== undefined || /-\d{4}-\d{2}-\d{2}/.test(c.id);
    actions.push(
      baseAction("skylight", c.id, ctx, STALE, {
        title: `${a.emoji_icon ? `${a.emoji_icon} ` : ""}${String(a.summary ?? "Chore")}`,
        detail: who.kind === "up_for_grabs" ? "Skylight chore · up for grabs" : who.name ? `Skylight chore · ${who.name}` : "Skylight chore",
        ...choreState(done, due.dueAt, ctx),
        ...(skipped ? { status: "skipped" as const, primaryAction: undefined } : {}),
        ...due,
        sourceLabel: who.kind === "up_for_grabs" ? "Skylight · Up for grabs" : "Skylight · Chores",
        assignee: who.kind === "mine" ? { kind: "mine", name: who.name } : who,
        skylight: {
          kind: "chore",
          choreId: c.id,
          categoryId,
          recurring,
          ...(frequency ? { recurrenceFrequency: frequency } : {}),
          ...(recurring && a.start ? { instanceDate: String(a.start).slice(0, 10) } : {}),
          ...(recurring && a.start_time ? { instanceTime: String(a.start_time).slice(0, 5) } : {}),
          // Skylight's own flag (not Atlas' group classification): only these completions may name who did it.
          ...(a.up_for_grabs === true ? { upForGrabs: true } : {}),
          ...(a.start ? { startDate: String(a.start).slice(0, 10) } : {}),
          ...(a.start_time ? { startTime: String(a.start_time).slice(0, 5) } : {}),
          ...(done ? { completedOn: choreDoneDay(a, ctx.timezone) } : {}),
          ...(skipped ? { skippedOn: choreDoneDay(a, ctx.timezone) } : {}),
        },
      }),
    );
  }
  // Counts stay open-only (attention, alerts, "N open chores"); done chores are counted apart.
  const open = actions.filter((x) => x.status === "open");
  const doneList = actions.filter((x) => x.status === "completed");
  const counts = {
    mine: open.filter((x) => x.assignee?.kind === "mine").length,
    upForGrabs: open.filter((x) => x.assignee?.kind === "up_for_grabs").length,
    others: open.filter((x) => x.assignee?.kind === "other").length,
    // Not shown on Home/Today by the "whose tasks" prefs (still on the Skylight page under Everyone).
    hidden: open.filter((x) => x.assignee && !keepAssigned(x.assignee, { ...prefs, members: mine })).length,
    completedToday: doneList.filter((x) => x.skylight?.kind === "chore" && x.skylight.completedOn === ctx.today).length,
    completedWindow: doneList.length,
    skippedToday: actions.filter((x) => x.status === "skipped" && x.skylight?.kind === "chore" && x.skylight.skippedOn === ctx.today).length,
    skippedWindow: actions.filter((x) => x.status === "skipped").length,
  };
  const lists = listsR.status === "fulfilled" ? listsR.value : { lists: [], items: [] };
  return {
    actions,
    events,
    extra: {
      via: "direct",
      counts,
      window,
      members: members.map((m) => ({ id: m.id, name: m.name })),
      mine,
      lists: lists.lists,
      listItems: lists.items,
      writable: skylightWritable(),
      // Home/Today keep the "whose tasks" prefs (mine + up for grabs) and today's completions only.
      homeHidden: actions
        .filter(
          (x) =>
            // Whose-tasks prefs apply to open AND completed chores; completions also only for today.
            Boolean(x.assignee && !keepAssigned(x.assignee, { ...prefs, members: mine })) ||
            (x.status === "completed" && x.skylight?.kind === "chore" && x.skylight.completedOn !== ctx.today) ||
            (x.status === "skipped" && x.skylight?.kind === "chore" && x.skylight.skippedOn !== ctx.today),
        )
        .map((x) => x.id),
      health: { ok: failed.length === 0, failed },
      // Unconfigured and no unique name match: Settings asks the owner to pick (extra.needsMember).
      needsMember: mine.length === 0 && members.length > 0,
    },
  };
}

export const skylightAdapter: SourceAdapter = {
  source: "skylight",
  staleAfterMs: STALE,
  async fetch(ctx: AdapterContext) {
    if (cfg().mode === "hermes") return fetchViaHermes(ctx);
    return fetchDirect(ctx);
  },
  async test() {
    if (cfg().mode === "hermes") {
      return runChecks([
        {
          name: "Hermes connected",
          run: async () => {
            const h = resolveIntegration("hermes");
            if (!h.enabled || !h.config.baseUrl) throw new Error("Enable and connect Hermes first: Skylight is read through Hermes");
            return "Skylight requests go through Hermes";
          },
        },
        {
          name: "Read Skylight via Hermes",
          run: async () => {
            const { adapterContext } = await import("@/server/sources");
            const ctx = adapterContext();
            let answer: HermesAnswer;
            try {
              answer = await runStructured({ ...skylightHermesRequest(ctx), interactive: true });
            } catch (err) {
              if (!(err instanceof UpstreamError) || err.kind !== "bad_response") throw err;
              // The usual cause: the Hermes profile serving Atlas lacks the reader skill or its Skylight credentials.
              throw new Error(
                `${err.message}. Check that the Hermes profile serving Atlas has the jarvis-skylight-read skill installed and SKYLIGHT_USERNAME, SKYLIGHT_PASSWORD and SKYLIGHT_FRAME_ID set (docs/operations/skylight-reliability.md), or switch to “Directly” and sign in.`,
              );
            }
            saveSnapshot("skylight", ctx.today, answer);
            const open = answer.chores.filter((c) => !c.completed).length;
            return `${answer.events.length} events this week, ${open} open chores today`;
          },
        },
      ]);
    }
    let frames: { id: string; name: string }[] = [];
    let members: SkylightMember[] = [];
    return runChecks(
      [
        {
          name: "Refresh Skylight session",
          run: async () => {
            await accessToken();
            return "Token refreshed (new refresh token stored)";
          },
        },
        {
          name: "List frames",
          run: async () => {
            frames = await listFrames();
            return frames.map((f) => f.name).join(", ") || "No frames";
          },
        },
        {
          name: "Read calendar",
          run: async () => {
            const frame = await frameId();
            // The household calendar day (Settings time zone, America/Chicago by default), not the UTC date.
            const { adapterContext } = await import("@/server/sources");
            const r = doc.parse(await api(`/frames/${frame}/calendar_events`, calendarCheckQuery(adapterContext())));
            return `${r.data.length} events today`;
          },
        },
        {
          name: "List family members",
          run: async () => {
            members = await listMembers().catch(() => []);
            if (!members.length) return "No members found (all chores shown)";
            // Groups stay a free-text list (several ids allowed), so list names + ids here instead of a single-choice picker.
            return `${members.length} members: pick yours under “Whose tasks to show”. ${describeGroups(members, cfg().prefs)}. Ids: ${members.map((m) => `${m.name}=${m.id}`).join(", ")}`;
          },
        },
      ],
      () => [
        { field: "frameId", label: "Frame", options: frames.map((f) => ({ value: f.id, label: f.name })) },
        ...(members.length ? [{ field: "members", label: "Whose tasks to show (you)", options: members.map((m) => ({ value: m.id, label: m.name })) }] : []),
      ],
    );
  },
};

/**
 * Best-effort one-time sign-in: web login form → OAuth code → tokens. Email
 * and password are used once and never stored. 2FA/device verification makes
 * this fail; then paste a refresh token from `skycli auth login` instead.
 */
export async function skylightSignIn(email: string, password: string) {
  const c = cfg();
  const fingerprint = c.fingerprint || crypto.randomUUID();
  const jar = new Map<string, string>();
  const ua = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36";
  const store = (res: Response) => {
    for (const c of res.headers.getSetCookie?.() ?? []) {
      const [pair] = c.split(";");
      const [k, ...v] = pair!.split("=");
      jar.set(k!.trim(), v.join("="));
    }
  };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const base = c.baseUrl;
  const fail = (msg: string) => new UpstreamError("Skylight", "unauthorized", msg);

  const form = await fetch(joinUrl(base, "auth/session/new"), { headers: { "user-agent": ua }, redirect: "manual", signal: AbortSignal.timeout(10_000) });
  store(form);
  const html = await form.text();
  const authenticity = html.match(/name="authenticity_token"[^>]*value="([^"]+)"/)?.[1];
  if (!authenticity) throw fail("Could not load the Skylight login form");

  const login = await fetch(joinUrl(base, "auth/session"), {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "user-agent": ua,
      cookie: cookie(),
      origin: base,
      referer: joinUrl(base, "auth/session/new").toString(),
    },
    body: new URLSearchParams({ authenticity_token: authenticity, email, password }),
    signal: AbortSignal.timeout(10_000),
  });
  store(login);
  if ((login.headers.get("location") ?? "").includes("/auth/session/new")) {
    throw fail("Skylight rejected the sign-in (wrong password, or 2FA/device verification required)");
  }

  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const authorize = joinUrl(base, "oauth/authorize");
  for (const [k, v] of Object.entries({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: REDIRECT_URI,
    scope: "everything",
    skylight_api_client_device_fingerprint: fingerprint,
    code_challenge: challenge,
    code_challenge_method: "S256",
  }))
    authorize.searchParams.set(k, v);
  const auth = await fetch(authorize, { redirect: "manual", headers: { cookie: cookie(), "user-agent": ua }, signal: AbortSignal.timeout(10_000) });
  const code = new URL(auth.headers.get("location") ?? "http://x/").searchParams.get("code");
  if (!code) throw fail("Skylight did not return an authorization code");

  const t = await tokenRequest({
    grant_type: "authorization_code",
    code,
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    scope: "everything",
    skylight_api_client_device_fingerprint: fingerprint,
    code_verifier: verifier,
  });
  if (!t.refresh_token) throw fail("Skylight did not return a refresh token");
  saveIntegration("skylight", {
    enabled: true,
    config: { deviceFingerprint: fingerprint },
    secrets: { refreshToken: t.refresh_token },
  });
  tokens.access = { token: t.access_token, expiresAt: Date.now() + t.expires_in * 1000, forRefresh: t.refresh_token };
}
