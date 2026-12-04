import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { z } from "zod";
import { getDb, schema } from "@/server/db";
import { newId } from "@/server/crypto";
import { audit } from "@/server/audit";
import type { CurrentUser } from "@/server/auth";
import { HttpError } from "@/server/http/errors";
import { listItems } from "@/server/work/store";
import { ensureRunSeqs, resolveRun, runTree } from "@/server/work/run-events";
import { runRef } from "@/lib/cw-runs";
import {
  ARTIFACT_KINDS,
  ARTIFACT_STATES,
  lineageOf,
  prKey,
  type Artifact,
  type ArtifactKind,
  type ArtifactState,
  type createArtifactSchema,
  type listArtifactsSchema,
  type reviseArtifactSchema,
  type updateArtifactSchema,
} from "@/lib/artifacts";
import type { WorkItem } from "@/lib/work";

const A = schema.artifacts;
type Row = typeof A.$inferSelect;

function treeOf(userId: string) {
  const items = listItems(userId);
  const byId = new Map(items.map((i) => [i.id, i]));
  const areaOf = (id: string): WorkItem | null => {
    let cur = byId.get(id);
    for (let guard = 0; cur?.parentId && guard < 50; guard++) cur = byId.get(cur.parentId);
    return cur && cur.parentId === null ? cur : null;
  };
  return { byId, areaOf };
}
type Tree = ReturnType<typeof treeOf>;

/**
 * PRs runs recorded are artifacts from day one: one row per PR link (source_key), registered on read. Idempotent;
 * a run with no PR, or a link that is not https, registers nothing.
 */
export function registerRunPrs(user: CurrentUser, t: Tree = treeOf(user.id)) {
  const { runs } = runTree(user, [...t.byId.values()]);
  const withPr = runs.filter((r) => r.prUrl && /^https:\/\/\S+$/i.test(r.prUrl));
  if (!withPr.length) return 0;
  const db = getDb();
  let added = 0;
  for (const r of withPr) {
    const item = t.byId.get(r.itemId);
    const area = item ? t.areaOf(item.id) : null;
    const task = item && item.parentId !== null && item.kind !== "area" ? item.id : null;
    const res = db
      .insert(A)
      .values({
        id: newId("art"),
        userId: user.id,
        title: r.title.slice(0, 200),
        kind: "pr",
        state: "live",
        url: r.prUrl!.slice(0, 2000),
        areaId: area?.id ?? null,
        itemId: task,
        runId: r.id,
        createdVia: "atlas",
        sourceKey: prKey(r.prUrl!),
      })
      .onConflictDoNothing()
      .run();
    added += res.changes;
  }
  return added;
}

function wire(rows: readonly Row[], t: Tree, userId: string): Artifact[] {
  const runIds = [...new Set(rows.flatMap((r) => (r.runId ? [r.runId] : [])))];
  const runs = new Map(
    runIds.length
      ? getDb()
          .select({ id: schema.agentRuns.id, seq: schema.agentRuns.seq, title: schema.agentRuns.title })
          .from(schema.agentRuns)
          .where(and(eq(schema.agentRuns.userId, userId), inArray(schema.agentRuns.id, runIds)))
          .all()
          .map((r) => [r.id, r])
      : [],
  );
  return rows.map((r) => {
    const area = r.areaId ? t.byId.get(r.areaId) : r.itemId ? t.areaOf(r.itemId) : null;
    const task = r.itemId ? t.byId.get(r.itemId) : undefined;
    const run = r.runId ? runs.get(r.runId) : undefined;
    const ref = run ? runRef(run.seq) : null;
    return {
      id: r.id,
      title: r.title,
      kind: (ARTIFACT_KINDS as readonly string[]).includes(r.kind) ? (r.kind as ArtifactKind) : "other",
      state: (ARTIFACT_STATES as readonly string[]).includes(r.state) ? (r.state as ArtifactState) : "draft",
      url: r.url,
      path: r.path,
      area: area ? { id: area.id, title: area.title } : null,
      task: task ? { id: task.id, title: task.title } : null,
      session: run && ref ? { id: ref, ref, title: run.title } : r.sessionId ? { id: r.sessionId, ref: null, title: "Chat" } : null,
      routine: r.routine,
      version: r.version,
      supersedesId: r.supersedesId,
      createdVia: r.createdVia,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    };
  });
}

/** Rows whose task or area is archived (or gone) stay out of sight, like their task. */
const visible = (t: Tree) => (r: Row) => (!r.itemId || t.byId.has(r.itemId)) && (!r.areaId || t.byId.has(r.areaId));

export function listArtifacts(user: CurrentUser, filter: z.infer<typeof listArtifactsSchema> = {}): Artifact[] {
  ensureRunSeqs(user.id);
  const t = treeOf(user.id);
  registerRunPrs(user, t);
  const rows = getDb()
    .select()
    .from(A)
    .where(
      and(
        eq(A.userId, user.id),
        filter.kind ? eq(A.kind, filter.kind) : undefined,
        filter.state ? eq(A.state, filter.state) : undefined,
        filter.task ? eq(A.itemId, filter.task) : undefined,
      ),
    )
    .orderBy(desc(A.updatedAt))
    .limit(500)
    .all()
    .filter(visible(t));
  const list = wire(rows, t, user.id);
  return filter.area ? list.filter((a) => a.area?.id === filter.area) : list;
}

function row(userId: string, id: string): Row {
  const r = getDb()
    .select()
    .from(A)
    .where(and(eq(A.userId, userId), eq(A.id, id)))
    .get();
  if (!r) throw new HttpError(404, "not_found", "No artifact with that id");
  return r;
}

export function getArtifact(user: CurrentUser, id: string): { artifact: Artifact; versions: Artifact[] } {
  const t = treeOf(user.id);
  const r = row(user.id, id);
  if (!visible(t)(r)) throw new HttpError(404, "not_found", "No artifact with that id");
  const all = getDb().select().from(A).where(eq(A.userId, user.id)).all();
  const chain = lineageOf(all, id);
  const byId = new Map(all.map((x) => [x.id, x]));
  const versions = wire(
    chain.map((v) => byId.get(v)!),
    t,
    user.id,
  );
  return { artifact: versions.find((v) => v.id === id) ?? wire([r], t, user.id)[0]!, versions };
}

/** Where a new artifact sits: its task (and that task's area), else the area given, else nowhere (unfiled). */
function placeOf(user: CurrentUser, t: Tree, input: { itemId?: string; areaId?: string; run?: string }) {
  let itemId = input.itemId ?? null;
  let runId: string | null = null;
  if (input.run) {
    const run = resolveRun(user.id, input.run);
    runId = run.id;
    itemId ??= run.itemId;
  }
  const item = itemId ? t.byId.get(itemId) : undefined;
  if (itemId && !item) throw new HttpError(404, "not_found", "No task with that id");
  const area = item ? t.areaOf(item.id) : input.areaId ? t.byId.get(input.areaId) : undefined;
  if (input.areaId && !item && (!area || area.parentId !== null)) throw new HttpError(404, "not_found", "No area with that id");
  const task = item && item.parentId !== null && item.kind !== "area" ? item.id : null;
  return { itemId: task, areaId: area?.id ?? null, runId };
}

export function createArtifact(user: CurrentUser, body: z.infer<typeof createArtifactSchema>, correlationId: string, via = "owner"): Artifact {
  const t = treeOf(user.id);
  const place = placeOf(user, t, body);
  const id = newId("art");
  getDb()
    .insert(A)
    .values({
      id,
      userId: user.id,
      title: body.title,
      kind: body.kind,
      state: body.state ?? "draft",
      url: body.url ?? null,
      path: body.path ?? null,
      ...place,
      routine: body.routine ?? null,
      createdVia: via,
    })
    .run();
  audit({
    actor: via === "owner" ? user.id : via,
    action: "artifact.create",
    source: "artifacts",
    sourceRecord: id,
    result: "ok",
    correlationId,
    detail: { kind: body.kind },
  });
  return wire([row(user.id, id)], t, user.id)[0]!;
}

export function updateArtifact(user: CurrentUser, id: string, body: z.infer<typeof updateArtifactSchema>, correlationId: string) {
  const t = treeOf(user.id);
  const before = row(user.id, id);
  if (!visible(t)(before)) throw new HttpError(404, "not_found", "No artifact with that id");
  getDb()
    .update(A)
    .set({ ...(body.title !== undefined ? { title: body.title } : {}), ...(body.state ? { state: body.state } : {}), updatedAt: new Date().toISOString() })
    .where(and(eq(A.userId, user.id), eq(A.id, id)))
    .run();
  audit({
    actor: user.id,
    action: "artifact.update",
    source: "artifacts",
    sourceRecord: id,
    result: "ok",
    correlationId,
    detail: { state: body.state ?? null },
  });
  return {
    artifact: wire([row(user.id, id)], t, user.id)[0]!,
    /** What Undo puts back. */
    undo: { title: before.title, state: before.state as ArtifactState },
  };
}

/** A new version replaces this one: the new row is version n+1 and this one becomes Superseded. */
export function reviseArtifact(user: CurrentUser, id: string, body: z.infer<typeof reviseArtifactSchema>, correlationId: string, via = "owner"): Artifact {
  const t = treeOf(user.id);
  const prior = row(user.id, id);
  if (!visible(t)(prior)) throw new HttpError(404, "not_found", "No artifact with that id");
  if (prior.state === "superseded") throw new HttpError(409, "superseded", "Revise the newest version");
  const run = body.run ? resolveRun(user.id, body.run) : null;
  const next = newId("art");
  const at = new Date().toISOString();
  getDb().transaction((tx) => {
    tx.insert(A)
      .values({
        id: next,
        userId: user.id,
        title: body.title ?? prior.title,
        kind: prior.kind,
        state: body.state ?? "draft",
        url: body.url ?? null,
        path: body.path ?? null,
        areaId: prior.areaId,
        itemId: prior.itemId,
        runId: run?.id ?? null,
        routine: prior.routine,
        version: prior.version + 1,
        supersedesId: prior.id,
        createdVia: via,
        createdAt: at,
        updatedAt: at,
      })
      .run();
    tx.update(A).set({ state: "superseded", updatedAt: at }).where(eq(A.id, prior.id)).run();
  });
  audit({
    actor: via === "owner" ? user.id : via,
    action: "artifact.revise",
    source: "artifacts",
    sourceRecord: next,
    result: "ok",
    correlationId,
    detail: { supersedes: id },
  });
  return wire([row(user.id, next)], t, user.id)[0]!;
}
