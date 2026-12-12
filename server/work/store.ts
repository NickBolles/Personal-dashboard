import "server-only";
import { noteRunProgress } from "@/server/notifications/live-progress";
import { and, asc, desc, eq, getTableColumns, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { newId } from "@/server/crypto";
import { audit } from "@/server/audit";
import { currentVia } from "@/server/work/actor";
import { config } from "@/server/config";
import { HttpError } from "@/server/http/errors";
import type { CurrentUser } from "@/server/auth";
import { getSessionDetail, sessionAccess } from "@/server/assistant";
import { localDate } from "@/lib/time";
import { parseDecision, serialiseDecision, type DecisionAction } from "@/lib/decisions";
import type { RiskFlag } from "@/lib/cw-decisions";
import { answerItemHead, legacyDecisionWrite, undoDecisionOp, type DecisionOp } from "./decision-store";
import {
  applyTemplate,
  areaValidationDefault,
  isClosed,
  isValidationOverdue,
  parseAreaSettings,
  parseGithubUrl,
  safeHref,
  type createItemSchema,
  type createPathSchema,
  defaultChildKind,
  type ExternalState,
  type GithubRefreshResult,
  type linkSchema,
  type packetSchema,
  type placeSchema,
  type splitSchema,
  type TimelineResponse,
  type TimelineRow,
  type updateItemSchema,
  type validationSchema,
  type ValidationTemplate,
  type validationTemplateSchema,
  type validationUpdateSchema,
  type DependencyRef,
  type TimelineDependency,
  type WorkDetail,
  type WorkEvent,
  type WorkItem,
  type WorkKind,
  type WorkLineage,
  type WorkLink,
  type WorkPacket,
  type WorkStatus,
  type WorkValidation,
  type AreaSettings,
  type LinkedConversationRow,
  type areaSettingsSchema,
} from "@/lib/work";
import type { z } from "zod";
import {
  evaluateValidation,
  LifecycleError,
  nextPacketVersion,
  onImplementationMerged,
  planTransition,
  settleGate,
  wouldCreateCycle,
  wouldCreateDependencyCycle,
} from "./lifecycle";
import { fetchIssueState, fetchPullState, githubRefreshEnabled } from "./github";
import { claimCutoff, dueForRefresh, REFRESH_PARALLELISM } from "./refresh-rules";
import { planPlacement } from "./tree-rules";
import { assigneeChangeText, normaliseTags, parseTags, serialiseTags, tagsChangeText, validateAssignee } from "@/lib/item-tags";
import { ensureTags, knownAgents, knownPeople, undoTagRename, type TagRenamePayload } from "./tags";
import { undoPortfolioImport, type PortfolioImportPayload } from "./portfolio-undo";
import { parsePipeline, parseSteps, runRef, type RunSteps } from "@/lib/cw-runs";
import { taskProgress, type ItemProgress } from "@/lib/item-progress";
import { noteItemProgress } from "@/server/notifications/live-progress";
import { EDIT_UNDO_FIELDS, isUntouched, latestOp, TAG_OPS_ITEM, UNDO_LABELS, undoCheck, undoWindowFor, type UndoKind } from "./undo-rules";
import { AUTO_SETTLE_UNDO_MS, settleDecision, settleSignals } from "./settle-rules";
import { boundedAll } from "@/server/http/fetch";
// Mirrors server/feedback/store FeedbackUndo; kept local so the AI import graph never reaches references → HA devices (test/ai-rules).
type FeedbackUndo = { prev: typeof schema.messageFeedback.$inferSelect | null; next: typeof schema.messageFeedback.$inferSelect | null };

/**
 * Work hub store (docs/work.md). Every read and write is scoped to the owner:
 * rows of other people are "not found". Status changes always write a
 * work_events row and an audit entry.
 */

const T = schema.workItems;
type ItemRow = typeof T.$inferSelect;
type Tx = Parameters<Parameters<ReturnType<typeof getDb>["transaction"]>[0]>[0];
type Db = ReturnType<typeof getDb> | Tx;

const nowIso = () => new Date().toISOString();
/** work_ops insertion order (rowid): the tie-break when two ops share a millisecond. */
const opSeq = sql<number>`"work_ops"."rowid"`;
const today = () => localDate(Date.now(), config.timezone);

function lifecycle<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof LifecycleError) throw new HttpError(409, e.code, e.message);
    throw e;
  }
}

/** The work-event line for a new step plan: "Steps: 3 of 7 done" or "Cleared the steps". */
export function stepsChangeText(steps: RunSteps): string {
  if (!steps.length) return "Cleared the steps";
  const done = steps.filter((s) => s.state === "done" || s.state === "skipped").length;
  return `Steps: ${done} of ${steps.length} done`;
}

export function toItem(r: ItemRow): WorkItem {
  return {
    id: r.id,
    parentId: r.parentId,
    kind: r.kind as WorkKind,
    title: r.title,
    summary: r.summary,
    nextAction: r.nextAction,
    status: r.status as WorkStatus,
    sortOrder: r.sortOrder,
    startDate: r.startDate,
    targetDate: r.targetDate,
    completedAt: r.completedAt,
    settledKind: (r.settledKind as WorkItem["settledKind"]) ?? null,
    settledReason: r.settledReason,
    archived: r.archived,
    builtIn: !!r.systemKey,
    validationDefault: r.validationDefault === "required" || r.validationDefault === "optional" ? r.validationDefault : null,
    sessionId: r.sessionId ?? null,
    primarySessionId: r.primarySessionId ?? null,
    settings: (r.parentId === null && r.kind === "area") || r.settings ? parseAreaSettings(r.settings) : null,
    tags: parseTags(r.tags),
    assignee: r.assignee ?? null,
    decision: parseDecision(r.decision),
    steps: parseSteps(r.stepsJson),
    createdVia: r.createdVia ?? null,
    updatedVia: r.updatedVia ?? null,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}
export const toLink = (r: typeof schema.workLinks.$inferSelect): WorkLink => ({
  ...r,
  kind: r.kind as WorkLink["kind"],
  role: r.role as WorkLink["role"],
  externalState: r.externalState as ExternalState | null,
  checksState: r.checksState === "success" || r.checksState === "failure" || r.checksState === "pending" ? r.checksState : null,
  lineage: r.lineage === "handoff_from" ? "handoff_from" : null,
});
const toPacket = (r: typeof schema.workPackets.$inferSelect): WorkPacket => ({ ...r });
const toValidation = (r: typeof schema.workValidations.$inferSelect): WorkValidation => ({
  id: r.id,
  itemId: r.itemId,
  metric: r.metric,
  comparator: r.comparator as WorkValidation["comparator"],
  threshold: r.threshold,
  unit: r.unit,
  baseline: r.baseline,
  observed: r.observed,
  evidenceUrl: r.evidenceUrl,
  notes: r.notes,
  status: r.status as WorkValidation["status"],
  waiverReason: r.waiverReason,
  dueDate: r.dueDate,
  recordedAt: r.recordedAt,
  overdue: isValidationOverdue(r, today()),
});

/**
 * #152: one timestamp per transaction, so a mutation's work_event and its work_op never straddle a
 * millisecond (listActivity pairs them by closest time; a split stamp gave Undo to the wrong edit).
 * Transactions are synchronous (better-sqlite3), so the tx object identifies one mutation.
 */
const txStamps = new WeakMap<object, string>();
function stampOf(db: Db): string {
  if (db === getDb()) return nowIso();
  let at = txStamps.get(db);
  if (!at) txStamps.set(db, (at = nowIso()));
  return at;
}

export function event(
  db: Db,
  itemId: string,
  actor: string,
  e: { kind: string; from?: string | null; to?: string | null; reason?: string | null; source?: "manual" | "github" | null },
) {
  db.insert(schema.workEvents)
    .values({
      id: newId(),
      itemId,
      actor,
      kind: e.kind,
      fromStatus: e.from ?? null,
      toStatus: e.to ?? null,
      reason: e.reason ?? null,
      source: e.source ?? null,
      via: currentVia(),
      at: stampOf(db),
    })
    .run();
}

function lineage(db: Db, userId: string, l: Omit<typeof schema.workLineage.$inferInsert, "id" | "userId">) {
  db.insert(schema.workLineage)
    .values({ id: newId(), userId, ...l })
    .run();
}

/** Filled in by structural mutations so routes can offer Undo (server/work/undo-rules.ts). */
export type OpOut = { op?: { id: string; kind: UndoKind; label: string } };

export function recordOp(db: Db, userId: string, itemId: string, kind: UndoKind, payload: Record<string, unknown>, out?: OpOut) {
  const id = newId("op");
  db.insert(schema.workOps)
    .values({ id, userId, itemId, kind, payload: JSON.stringify(payload), via: currentVia(), createdAt: stampOf(db) })
    .run();
  if (out) out.op = { id, kind, label: UNDO_LABELS[kind] };
  return id;
}

/** Unarchived children of `parentId` in tree order (what reorder and undo work on). */
function siblingOrder(rows: ItemRow[], parentId: string | null) {
  return rows
    .filter((r) => r.parentId === parentId && !r.archived)
    .sort(byOrder)
    .map((r) => r.id);
}

/** Dependencies touching an item (either side). */
function dependencyCount(db: Db, itemId: string) {
  const D = schema.workDependencies;
  return db
    .select({ id: D.id })
    .from(D)
    .where(or(eq(D.itemId, itemId), eq(D.dependsOnId, itemId)))
    .all().length;
}

function dependencyRefs(userId: string, itemId: string, db: Db, byId: Map<string, ItemRow>) {
  const D = schema.workDependencies;
  const rows = db.select().from(D).where(eq(D.userId, userId)).all();
  const ref = (depId: string, otherId: string): DependencyRef | null => {
    const o = byId.get(otherId);
    return o ? { dependencyId: depId, id: o.id, title: o.title, status: o.status as WorkStatus, open: !isClosed(o.status) } : null;
  };
  return {
    blockedBy: rows
      .filter((r) => r.itemId === itemId)
      .map((r) => ref(r.id, r.dependsOnId))
      .filter((x): x is DependencyRef => !!x),
    blocking: rows
      .filter((r) => r.dependsOnId === itemId)
      .map((r) => ref(r.id, r.itemId))
      .filter((x): x is DependencyRef => !!x),
  };
}

/** The built-in Miscellaneous area, created on first use. */
export function ensureMiscellaneous(userId: string, db: Db = getDb()): ItemRow {
  const found = db
    .select()
    .from(T)
    .where(and(eq(T.userId, userId), eq(T.systemKey, "misc")))
    .get();
  if (found) return found;
  db.insert(T)
    .values({
      id: newId("wk"),
      userId,
      kind: "area",
      title: "Miscellaneous",
      summary: "Work that doesn't belong anywhere yet.",
      systemKey: "misc",
      sortOrder: 1_000_000,
    })
    .onConflictDoNothing()
    .run();
  return db
    .select()
    .from(T)
    .where(and(eq(T.userId, userId), eq(T.systemKey, "misc")))
    .get()!;
}

export function ownedItem(userId: string, id: string, db: Db = getDb()): ItemRow {
  const r = db
    .select()
    .from(T)
    .where(and(eq(T.id, id), eq(T.userId, userId)))
    .get();
  if (!r) throw new HttpError(404, "not_found", "Work item not found");
  return r;
}

function ownedLink(userId: string, linkId: string, db: Db = getDb()) {
  const r = db
    .select({ link: schema.workLinks, item: T })
    .from(schema.workLinks)
    .innerJoin(T, eq(T.id, schema.workLinks.itemId))
    .where(and(eq(schema.workLinks.id, linkId), eq(T.userId, userId)))
    .get();
  if (!r) throw new HttpError(404, "not_found", "Link not found");
  return r;
}

function ownedValidation(userId: string, vid: string, db: Db = getDb()) {
  const r = db
    .select({ v: schema.workValidations, item: T })
    .from(schema.workValidations)
    .innerJoin(T, eq(T.id, schema.workValidations.itemId))
    .where(and(eq(schema.workValidations.id, vid), eq(T.userId, userId)))
    .get();
  if (!r) throw new HttpError(404, "not_found", "Validation not found");
  return r;
}

function allRows(userId: string, db: Db = getDb()) {
  return db.select().from(T).where(eq(T.userId, userId)).all();
}

const byOrder = (a: ItemRow | WorkItem, b: ItemRow | WorkItem) =>
  a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

export function listItems(userId: string, opts: { includeArchived?: boolean } = {}): WorkItem[] {
  ensureMiscellaneous(userId);
  const rows = allRows(userId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  // Archiving hides the whole branch unless archived items are requested.
  const hidden = (r: ItemRow) => {
    for (let c: ItemRow | undefined = r, n = 0; c && n < 100; c = c.parentId ? byId.get(c.parentId) : undefined, n++) if (c.archived) return true;
    return false;
  };
  return rows
    .filter((r) => opts.includeArchived || !hidden(r))
    .sort(byOrder)
    .map(toItem);
}

export function latestPacket(itemId: string, db: Db = getDb()) {
  return db.select().from(schema.workPackets).where(eq(schema.workPackets.itemId, itemId)).orderBy(desc(schema.workPackets.version)).get() ?? null;
}
function validationsOf(itemId: string, db: Db = getDb()) {
  return db.select().from(schema.workValidations).where(eq(schema.workValidations.itemId, itemId)).orderBy(asc(schema.workValidations.createdAt)).all();
}

/** The top-level area an item lives under (itself for an area). */
function areaOf(row: ItemRow, byId: Map<string, ItemRow>): ItemRow | null {
  let cur: ItemRow | undefined = row;
  for (let n = 0; cur && cur.parentId && n < 100; n++) cur = byId.get(cur.parentId);
  return cur && !cur.parentId ? cur : null;
}

function validationDefaultFor(row: ItemRow, byId: Map<string, ItemRow>): WorkDetail["validationDefault"] {
  const area = areaOf(row, byId);
  return {
    value: areaValidationDefault(area),
    explicit: area?.validationDefault === "required" || area?.validationDefault === "optional",
    areaId: area?.id ?? null,
    areaTitle: area?.title ?? null,
  };
}

/** A task's step progress: its own plan, else the run that decides it. Projects show theirs from their tasks. */
function progressOfItem(row: ItemRow, db: Db): ItemProgress | null {
  if (row.kind === "area" || row.kind === "conversation") return null;
  const runs = row.stepsJson
    ? []
    : db
        .select({
          seq: schema.agentRuns.seq,
          state: schema.agentRuns.state,
          parentRunId: schema.agentRuns.parentRunId,
          updatedAt: schema.agentRuns.updatedAt,
          stepsJson: schema.agentRuns.stepsJson,
          pipelineJson: schema.agentRuns.pipelineJson,
        })
        .from(schema.agentRuns)
        .where(eq(schema.agentRuns.itemId, row.id))
        .all()
        .map((r) => ({
          ref: runRef(r.seq),
          state: r.state,
          parentRunId: r.parentRunId,
          updatedAt: r.updatedAt,
          steps: parseSteps(r.stepsJson),
          pipeline: parsePipeline(r.pipelineJson),
        }));
  return taskProgress({ status: row.status, steps: parseSteps(row.stepsJson) }, runs);
}

export function getDetail(userId: string, id: string): WorkDetail {
  const db = getDb();
  const row = ownedItem(userId, id, db);
  const rows = allRows(userId, db);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const breadcrumb: { id: string; title: string }[] = [];
  for (let p = row.parentId ? byId.get(row.parentId) : undefined; p && breadcrumb.length < 50; p = p.parentId ? byId.get(p.parentId) : undefined)
    breadcrumb.unshift({ id: p.id, title: p.title });
  const packets = db.select().from(schema.workPackets).where(eq(schema.workPackets.itemId, id)).orderBy(desc(schema.workPackets.version)).all();
  const validations = validationsOf(id, db);
  const lin = db
    .select()
    .from(schema.workLineage)
    .where(eq(schema.workLineage.userId, userId))
    .all()
    .filter((l) => l.childId === id || l.parentId === id)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    item: toItem(row),
    breadcrumb,
    children: rows
      .filter((r) => r.parentId === id)
      .sort(byOrder)
      .map(toItem),
    links: db.select().from(schema.workLinks).where(eq(schema.workLinks.itemId, id)).orderBy(asc(schema.workLinks.createdAt)).all().map(toLink),
    packets: packets.map(toPacket),
    validations: validations.map(toValidation),
    events: db.select().from(schema.workEvents).where(eq(schema.workEvents.itemId, id)).orderBy(desc(schema.workEvents.at)).limit(200).all() as WorkEvent[],
    lineage: lin.map((l) => ({
      ...(l as WorkLineage),
      childTitle: byId.get(l.childId)?.title ?? null,
      parentTitle: l.parentId ? (byId.get(l.parentId)?.title ?? null) : null,
    })),
    settle: settleGate(packets[0] ?? null, validations as { status: WorkValidation["status"] }[]),
    validationDefault: validationDefaultFor(row, byId),
    area: (() => {
      const a = areaOf(row, byId);
      return a ? { id: a.id, title: a.title, builtIn: !!a.systemKey, settings: parseAreaSettings(a.settings) } : null;
    })(),
    githubRefresh: githubRefreshEnabled(),
    progress: progressOfItem(row, db),
    ...dependencyRefs(userId, id, db, byId),
  };
}

function nextSort(userId: string, parentId: string | null, db: Db) {
  return (
    db
      .select()
      .from(T)
      .where(eq(T.userId, userId))
      .all()
      .filter((r) => r.parentId === parentId && !r.systemKey)
      .reduce((m, r) => Math.max(m, r.sortOrder), -1) + 1
  );
}

export function insertItem(
  db: Db,
  userId: string,
  v: {
    parentId: string | null;
    kind: WorkKind;
    title: string;
    summary?: string;
    nextAction?: string;
    startDate?: string | null;
    targetDate?: string | null;
    sessionId?: string | null;
    status?: WorkStatus;
  },
) {
  const id = newId("wk");
  const at = nowIso();
  db.insert(T)
    .values({
      id,
      userId,
      parentId: v.parentId,
      kind: v.kind,
      title: v.title,
      sessionId: v.sessionId ?? null,
      createdVia: currentVia(),
      ...(v.status ? { status: v.status } : {}),
      summary: v.summary ?? "",
      nextAction: v.nextAction ?? "",
      startDate: v.startDate ?? null,
      targetDate: v.targetDate ?? null,
      sortOrder: nextSort(userId, v.parentId, db),
      createdAt: at,
      updatedAt: at,
    })
    .run();
  return id;
}

function checkDates(start: string | null | undefined, target: string | null | undefined) {
  if (start && target && target < start) throw new HttpError(400, "dates", "Target date is before the start date");
}

export function createItem(user: CurrentUser, body: z.infer<typeof createItemSchema>, correlationId: string, out?: OpOut): WorkItem {
  checkDates(body.startDate, body.targetDate);
  const id = getDb().transaction((tx) => {
    let parentId = body.parentId ?? null;
    if (parentId) ownedItem(user.id, parentId, tx);
    // Only areas live at the top; anything else without a home goes to Miscellaneous.
    else if (body.kind !== "area") parentId = ensureMiscellaneous(user.id, tx).id;
    const id = insertItem(tx, user.id, { ...body, parentId });
    event(tx, id, user.id, { kind: "created", to: "captured" });
    // Agent-made items can be undone from Activity (removed if untouched, else archived).
    if (currentVia()) recordOp(tx, user.id, id, "create", {}, out);
    return id;
  });
  audit({ actor: user.id, action: "work.create", source: "work", sourceRecord: id, result: "ok", correlationId, detail: { kind: body.kind } });
  return toItem(ownedItem(user.id, id));
}

/**
 * Quick add with a path (createPathSchema). Reuses an existing, unarchived
 * child with the same title (case-insensitive) at each level; creates missing
 * levels as projects (a missing first level without a parent as an area). The
 * last segment is always new. All in one transaction.
 */
export function createPath(user: CurrentUser, body: z.infer<typeof createPathSchema>, correlationId: string): { item: WorkItem; created: number } {
  const segs = body.path.map((s) => s.trim()).filter(Boolean);
  if (!segs.length) throw new HttpError(400, "path", "Type a title");
  const created: string[] = [];
  const id = getDb().transaction((tx) => {
    let parentId = body.parentId ?? null;
    if (parentId && ownedItem(user.id, parentId, tx).kind === "note") throw new HttpError(400, "note_parent", "Notes can't hold other items");
    const rows = allRows(user.id, tx).filter((r) => !r.archived && r.kind !== "conversation");
    const find = (p: string | null, t: string) => rows.find((r) => r.parentId === p && r.title.trim().toLowerCase() === t.toLowerCase());
    const make = (p: string | null, kind: WorkKind, t: string) => {
      const nid = insertItem(tx, user.id, { parentId: p, kind, title: t });
      event(tx, nid, user.id, { kind: "created", to: "captured" });
      created.push(nid);
      return nid;
    };
    let i = 0;
    if (!parentId && segs.length > 1) {
      parentId = find(null, segs[0]!)?.id ?? make(null, "area", segs[0]!);
      i = 1;
    }
    for (; i < segs.length - 1; i++) {
      const hit = find(parentId, segs[i]!);
      if (hit?.kind === "note") throw new HttpError(400, "note_parent", `${hit.title} is a note; notes can't hold other items`);
      parentId = hit?.id ?? make(parentId, "project", segs[i]!);
    }
    const parent = parentId ? (rows.find((r) => r.id === parentId) ?? ownedItem(user.id, parentId, tx)) : null;
    const kind: WorkKind = body.kind ?? defaultChildKind(parent ? { kind: parent.kind as WorkKind, parentId: parent.parentId } : null);
    if (kind === "area" && parentId) throw new HttpError(400, "area_top", "Only top-level items can be areas");
    // Only areas live at the top; anything else without a home goes to Miscellaneous.
    if (!parentId && kind !== "area") parentId = ensureMiscellaneous(user.id, tx).id;
    return make(parentId, kind, segs.at(-1)!);
  });
  audit({
    actor: user.id,
    action: "work.create",
    source: "work",
    sourceRecord: id,
    result: "ok",
    correlationId,
    detail: { path: segs.length, created: created.length },
  });
  return { item: toItem(ownedItem(user.id, id)), created: created.length };
}

export function updateItem(
  user: CurrentUser,
  id: string,
  body: z.infer<typeof updateItemSchema>,
  correlationId: string,
  out?: OpOut,
  /** server-built decision action and risk flags (never from a request body) */
  internal?: { decisionAction?: DecisionAction; decisionRisk?: RiskFlag[] },
): WorkItem {
  const { status, reason, settings, tags: rawTags, assignee: rawAssignee, decision: rawDecision, steps: rawSteps, ...rest } = body;
  const fields: typeof rest & { tags?: string; assignee?: string | null; decision?: string | null; stepsJson?: string | null } = { ...rest };
  if (rawSteps !== undefined) fields.stepsJson = rawSteps.length ? JSON.stringify(rawSteps) : null;
  if (rawDecision !== undefined)
    fields.decision = rawDecision === null ? null : serialiseDecision({ ...rawDecision, action: internal?.decisionAction }, nowIso());
  if (rawTags !== undefined) {
    const t = normaliseTags(rawTags);
    if (!t.ok) throw new HttpError(400, "tags", t.error);
    fields.tags = serialiseTags(t.value);
  }
  const result = getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    if (rawAssignee !== undefined) {
      const people = knownPeople(tx);
      const a = validateAssignee(rawAssignee, { agents: knownAgents(), people: people.map((p) => p.id) });
      if (!a.ok) throw new HttpError(400, "assignee", a.error);
      fields.assignee = a.value;
      if (a.value !== (row.assignee ?? null)) event(tx, id, user.id, { kind: "edit", reason: assigneeChangeText(row.assignee ?? null, a.value, people) });
    }
    let decisionOp: DecisionOp | undefined;
    if (fields.decision !== undefined && (fields.decision ?? null) !== (row.decision ?? null)) {
      const d = parseDecision(fields.decision);
      if (d && row.kind === "conversation") throw new HttpError(400, "decision_kind", "Ask the decision on the work item, not the conversation");
      event(tx, id, user.id, { kind: "edit", reason: d ? `Needs your decision: ${d.question}` : "Cleared the decision request" });
      // CW-2: mirror into the decisions table; the stored JSON gains its "ref" (and a clear promotes the next open one).
      const w = legacyDecisionWrite(tx, user.id, row, fields.decision ?? null, internal?.decisionRisk);
      fields.decision = w.json;
      decisionOp = w.decisionOp;
    }
    if (fields.tags !== undefined && fields.tags !== row.tags) {
      const next = parseTags(fields.tags);
      ensureTags(tx, user.id, next);
      event(tx, id, user.id, { kind: "edit", reason: tagsChangeText(parseTags(row.tags), next) });
    }
    if (fields.stepsJson !== undefined && (fields.stepsJson ?? null) !== (row.stepsJson ?? null)) {
      if (row.kind === "area" || row.kind === "conversation")
        throw new HttpError(400, "steps_kind", "Steps belong to a task or project, not an area or a conversation");
      event(tx, id, user.id, { kind: "edit", reason: stepsChangeText(parseSteps(fields.stepsJson)) });
    }
    if (row.systemKey && (fields.archived || (fields.kind && fields.kind !== "area"))) throw new HttpError(409, "built_in", "Miscellaneous is built in");
    if (fields.validationDefault !== undefined && row.parentId !== null)
      throw new HttpError(400, "not_area", "The validation default is an area setting; change it on the area");
    if (settings !== undefined && (row.parentId !== null || row.kind !== "area"))
      throw new HttpError(400, "not_area", "Agent and settle settings belong to an area; change them on the area");
    if (fields.kind && row.kind === "conversation")
      throw new HttpError(409, "conversation_kind", "A conversation stays a conversation; split it into a thread instead");
    if (fields.kind === "area" && row.parentId !== null) throw new HttpError(400, "area_top", "Only top-level items can be areas");
    checkDates(fields.startDate === undefined ? row.startDate : fields.startDate, fields.targetDate === undefined ? row.targetDate : fields.targetDate);
    const nextAction = fields.nextAction ?? row.nextAction;
    if ((row.status === "ready" || row.status === "in_progress") && !status && !nextAction.trim())
      throw new HttpError(409, "next_action_required", "Ready and in-progress work needs a next action");
    // #180: the latest update's actor (an owner edit clears an agent's chip).
    const patch: Partial<typeof T.$inferInsert> = { ...fields, updatedAt: nowIso(), updatedVia: currentVia() };
    let transition: { from: string; to: string } | null = null;
    if (status && status !== row.status) {
      const plan = lifecycle(() =>
        planTransition({
          from: row.status as WorkStatus,
          to: status,
          nextAction,
          latestPacket: latestPacket(id, tx),
          validations: validationsOf(id, tx) as { status: WorkValidation["status"] }[],
          reason,
          at: nowIso(),
        }),
      );
      Object.assign(patch, plan);
      transition = { from: row.status, to: status };
      event(tx, id, user.id, { kind: "status", from: row.status, to: status, reason });
    }
    const start = fields.startDate === undefined ? row.startDate : fields.startDate;
    const target = fields.targetDate === undefined ? row.targetDate : fields.targetDate;
    if (start !== row.startDate || target !== row.targetDate)
      event(tx, id, user.id, {
        kind: "dates",
        reason: `Dates: start ${row.startDate ?? "—"} → ${start ?? "—"}, target ${row.targetDate ?? "—"} → ${target ?? "—"}`,
      });
    if (fields.validationDefault !== undefined && fields.validationDefault !== row.validationDefault)
      event(tx, id, user.id, {
        kind: "edit",
        reason: `Validation default: ${fields.validationDefault ?? `by rule (${areaValidationDefault({ ...row, validationDefault: null })})`}`,
      });
    if (fields.archived !== undefined && fields.archived !== row.archived) {
      event(tx, id, user.id, { kind: fields.archived ? "archived" : "unarchived" });
      recordOp(tx, user.id, id, fields.archived ? "archive" : "unarchive", { archived: row.archived }, out);
    } else {
      // Field edits are audited in work_events and undoable once (the "Saved · Undo" toast).
      const prev: Record<string, unknown> = {};
      const next: Record<string, unknown> = {};
      const after = { ...fields, ...(status ? { status } : {}) } as Record<string, unknown>;
      for (const f of EDIT_UNDO_FIELDS) {
        if (after[f] === undefined || after[f] === (row as Record<string, unknown>)[f]) continue;
        prev[f] = (row as Record<string, unknown>)[f];
        next[f] = after[f];
      }
      const text = Object.keys(next).filter(
        (f) => f !== "status" && f !== "targetDate" && f !== "tags" && f !== "assignee" && f !== "decision" && f !== "stepsJson",
      );
      if (text.length) event(tx, id, user.id, { kind: "edit", reason: `Edited ${text.map((f) => (f === "nextAction" ? "next action" : f)).join(", ")}` });
      // A status edit also moves the lifecycle fields (planTransition); keep them so undo restores
      // the settlement reason/kind and completedAt, not just the status.
      const life = "status" in next ? { completedAt: row.completedAt, settledKind: row.settledKind, settledReason: row.settledReason } : undefined;
      if (Object.keys(next).length) recordOp(tx, user.id, id, "edit", { prev, next, ...(life ? { life } : {}), ...(decisionOp ? { decisionOp } : {}) }, out);
    }
    if (settings !== undefined) {
      const merged = mergeAreaSettings(parseAreaSettings(row.settings), settings);
      patch.settings = JSON.stringify(merged);
      event(tx, id, user.id, { kind: "edit", reason: `Area settings: ${Object.keys(settings).join(", ") || "unchanged"}` });
    }
    tx.update(T).set(patch).where(eq(T.id, id)).run();
    return transition;
  });
  if (result)
    audit({
      actor: user.id,
      action: "work.status",
      source: "work",
      sourceRecord: id,
      result: "ok",
      correlationId,
      detail: { ...result, reason: reason ?? null },
    });
  else if (fields.archived !== undefined)
    audit({ actor: user.id, action: fields.archived ? "work.archive" : "work.unarchive", source: "work", sourceRecord: id, result: "ok", correlationId });
  if (rawSteps !== undefined) noteItemProgress(id);
  if (settings !== undefined)
    audit({
      actor: user.id,
      action: "work.area_settings",
      source: "work",
      sourceRecord: id,
      result: "ok",
      correlationId,
      detail: { fields: Object.keys(settings) },
    });
  return toItem(ownedItem(user.id, id));
}

/**
 * Answer an item's owner decision (Decisions inbox): clears the request, appends
 * "Decision: Q → A" to the summary, logs a `decision` event and records one
 * undoable edit op (undo restores the question and the old summary). Never
 * changes status or settles; posting to a conversation is the client's
 * separate, confirmed step.
 */
export function answerDecision(user: CurrentUser, id: string, answer: string, correlationId: string, out?: OpOut, expectedRef?: string): WorkItem {
  // CW-2: answers the item's head decision row (server/work/decision-store.ts); same summary line, event and undo.
  answerItemHead(user.id, id, answer, correlationId, out, expectedRef);
  return toItem(ownedItem(user.id, id));
}

/** Stored settings + a partial update (validated by areaSettingsSchema). */
export function mergeAreaSettings(current: AreaSettings, patch: z.infer<typeof areaSettingsSchema>): AreaSettings {
  const next = { ...current };
  for (const [k, v] of Object.entries(patch)) if (v !== undefined) (next as Record<string, unknown>)[k] = v;
  return next;
}

export function moveItem(user: CurrentUser, id: string, parentId: string | null, correlationId: string, out?: OpOut): WorkItem {
  getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    if (row.systemKey) throw new HttpError(409, "built_in", "Miscellaneous is built in");
    if (parentId === row.parentId) return;
    if (parentId === null && row.kind !== "area") throw new HttpError(400, "top_level", "Only areas can sit at the top level");
    if (parentId) ownedItem(user.id, parentId, tx);
    const rows = allRows(user.id, tx);
    const parents = new Map(rows.map((r) => [r.id, r.parentId]));
    if (wouldCreateCycle(parents, id, parentId)) throw new HttpError(409, "cycle", "Can't move an item inside itself");
    recordOp(tx, user.id, id, "move", { fromParentId: row.parentId, toParentId: parentId, prevOrder: siblingOrder(rows, row.parentId) }, out);
    tx.update(T)
      .set({ parentId, sortOrder: nextSort(user.id, parentId, tx), updatedAt: nowIso() })
      .where(eq(T.id, id))
      .run();
    lineage(tx, user.id, { childId: id, parentId: row.parentId, relation: "moved_from", fromParentId: row.parentId, toParentId: parentId, actor: user.id });
    event(tx, id, user.id, { kind: "moved" });
  });
  audit({ actor: user.id, action: "work.move", source: "work", sourceRecord: id, result: "ok", correlationId, detail: { to: parentId } });
  return toItem(ownedItem(user.id, id));
}

/**
 * Drag-and-drop: put an item at `index` among the (unarchived) children of
 * `parentId`. Re-parenting is cycle-safe and records `moved_from` like Move.
 */
export function placeItem(user: CurrentUser, id: string, body: z.infer<typeof placeSchema>, correlationId: string, out?: OpOut): WorkItem {
  const { parentId, index } = body;
  const moved = getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    if (row.systemKey) throw new HttpError(409, "built_in", "Miscellaneous is built in");
    if (parentId === null && row.kind !== "area") throw new HttpError(400, "top_level", "Only areas can sit at the top level");
    if (parentId) ownedItem(user.id, parentId, tx);
    const rows = allRows(user.id, tx);
    const parents = new Map(rows.map((r) => [r.id, r.parentId]));
    if (wouldCreateCycle(parents, id, parentId)) throw new HttpError(409, "cycle", "Can't move an item inside itself");
    const siblings = rows.filter((r) => r.parentId === parentId && !r.archived && r.id !== id).sort(byOrder);
    const order = planPlacement(
      siblings.map((r) => ({ id: r.id, builtIn: !!r.systemKey })),
      id,
      index,
    );
    const moved = parentId !== row.parentId;
    recordOp(
      tx,
      user.id,
      id,
      moved ? "move" : "reorder",
      { fromParentId: row.parentId, toParentId: parentId, prevOrder: siblingOrder(rows, row.parentId) },
      out,
    );
    if (moved) {
      tx.update(T).set({ parentId, updatedAt: nowIso() }).where(eq(T.id, id)).run();
      lineage(tx, user.id, { childId: id, parentId: row.parentId, relation: "moved_from", fromParentId: row.parentId, toParentId: parentId, actor: user.id });
      event(tx, id, user.id, { kind: "moved" });
    }
    order.forEach((sid, n) => {
      const r = sid === id ? row : siblings.find((x) => x.id === sid);
      if (r?.systemKey) return; // Miscellaneous stays last among areas
      tx.update(T).set({ sortOrder: n }).where(eq(T.id, sid)).run();
    });
    if (!moved) event(tx, id, user.id, { kind: "reordered" });
    return moved;
  });
  audit({
    actor: user.id,
    action: moved ? "work.move" : "work.reorder",
    source: "work",
    sourceRecord: id,
    result: "ok",
    correlationId,
    detail: { to: parentId, index },
  });
  return toItem(ownedItem(user.id, id));
}

export function reorderItem(user: CurrentUser, id: string, direction: "up" | "down", out?: OpOut): WorkItem[] {
  getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    const siblings = allRows(user.id, tx)
      .filter((r) => r.parentId === row.parentId && !r.archived)
      .sort(byOrder);
    const i = siblings.findIndex((s) => s.id === id);
    const j = direction === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= siblings.length) return;
    if (siblings[j]!.systemKey) return; // nothing moves past Miscellaneous
    recordOp(tx, user.id, id, "reorder", { fromParentId: row.parentId, toParentId: row.parentId, prevOrder: siblings.map((x) => x.id) }, out);
    event(tx, id, user.id, { kind: "reordered" });
    [siblings[i], siblings[j]] = [siblings[j]!, siblings[i]!];
    siblings.forEach((s, n) => {
      if (s.systemKey) return; // Miscellaneous stays last among areas
      tx.update(T).set({ sortOrder: n }).where(eq(T.id, s.id)).run();
    });
  });
  return listItems(user.id);
}

export function forkItem(user: CurrentUser, id: string, title: string | undefined, correlationId: string, out?: OpOut): WorkItem {
  const forkId = getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    if (row.systemKey || row.parentId === null) throw new HttpError(409, "fork_area", "Areas can't be forked");
    if (row.kind === "conversation")
      throw new HttpError(409, "fork_conversation", "Fork the conversation itself (Fork latest state): the fork lands next to it in the tree");
    const forkId = insertItem(tx, user.id, {
      parentId: row.parentId,
      kind: row.kind as WorkKind,
      title: title?.trim() || `${row.title} (fork)`,
      summary: row.summary,
      nextAction: row.nextAction,
    });
    // A fork is a new task: it starts without a chat. The source's chats stay the source's (a chat is one task's).
    const sources = tx
      .select()
      .from(schema.workLinks)
      .where(and(eq(schema.workLinks.itemId, id), eq(schema.workLinks.role, "source")))
      .all()
      .filter((l) => l.kind !== "chat_session");
    for (const l of sources)
      tx.insert(schema.workLinks)
        .values({ ...l, id: newId(), itemId: forkId, lineage: null, packetId: null, createdAt: nowIso() })
        .run();
    lineage(tx, user.id, { childId: forkId, parentId: id, relation: "forked_from", actor: user.id });
    event(tx, forkId, user.id, { kind: "created", to: "captured", reason: `Forked from “${row.title}”` });
    recordOp(tx, user.id, forkId, "fork", { sourceId: id, copiedLinks: sources.length }, out);
    return forkId;
  });
  audit({ actor: user.id, action: "work.fork", source: "work", sourceRecord: forkId, result: "ok", correlationId, detail: { from: id } });
  return toItem(ownedItem(user.id, forkId));
}

export function splitItem(user: CurrentUser, id: string, body: z.infer<typeof splitSchema>, correlationId: string, out?: OpOut): WorkItem {
  const childId = getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    const childId = insertItem(tx, user.id, {
      parentId: id,
      kind: body.kind ?? (row.kind === "area" ? "project" : "thread"),
      title: body.title,
      summary: body.summary ?? "",
    });
    lineage(tx, user.id, { childId, parentId: id, relation: "split_from", note: body.summary ? body.summary.slice(0, 500) : null, actor: user.id });
    event(tx, childId, user.id, { kind: "created", to: "captured", reason: `Split from “${row.title}”` });
    recordOp(tx, user.id, childId, "split", { sourceId: id, copiedLinks: 0 }, out);
    return childId;
  });
  audit({ actor: user.id, action: "work.split", source: "work", sourceRecord: childId, result: "ok", correlationId, detail: { from: id } });
  return toItem(ownedItem(user.id, childId));
}

function restoreOrder(tx: Db, rows: ItemRow[], parentId: string | null, prevOrder: string[], movingId: string) {
  const current = siblingOrder(rows, parentId).filter((x) => x !== movingId);
  const wanted = prevOrder.filter((x) => x === movingId || current.includes(x));
  const order = [...wanted, ...current.filter((x) => !wanted.includes(x))];
  const byId = new Map(rows.map((r) => [r.id, r]));
  order.forEach((sid, n) => {
    if (byId.get(sid)?.systemKey) return;
    tx.update(T).set({ sortOrder: n }).where(eq(T.id, sid)).run();
  });
}

/**
 * Undo a structural operation. Allowed once, only while it is still the latest
 * structural operation on its item, within the undo window (undo-rules.ts).
 * Split/fork undo deletes the new item only if untouched; otherwise archives it.
 */
export function undoOp(user: CurrentUser, opId: string, correlationId: string, now = new Date()) {
  const result = getDb().transaction((tx) => {
    const op = tx
      .select()
      .from(schema.workOps)
      .where(and(eq(schema.workOps.id, opId), eq(schema.workOps.userId, user.id)))
      .get();
    if (!op) throw new HttpError(404, "not_found", "Nothing to undo");
    const latest = latestOp(
      tx
        .select({ ...getTableColumns(schema.workOps), seq: opSeq })
        .from(schema.workOps)
        .where(and(eq(schema.workOps.userId, user.id), eq(schema.workOps.itemId, op.itemId)))
        .all()
        // Field edits and structural ops are separate undo stacks: an edit after a fork/move doesn't
        // block undoing that (the split/fork rules still see the edit), and a move doesn't block an edit's undo.
        .filter((o) => (o.kind === "edit") === (op.kind === "edit")),
    );
    const check = undoCheck(op, latest?.id ?? null, now, undoWindowFor(op, AUTO_SETTLE_UNDO_MS));
    if (!check.ok) throw new HttpError(409, check.code, check.message);
    const feedbackPayload = JSON.parse(op.payload) as { feedback?: FeedbackUndo; feedbackCreate?: FeedbackUndo };
    const feedbackUndo = feedbackPayload.feedback ?? feedbackPayload.feedbackCreate;
    if (feedbackUndo) {
      const { prev, next } = feedbackUndo;
      const F = schema.messageFeedback;
      const id = next?.id ?? prev?.id;
      if (!id || (prev && prev.userId !== user.id) || (next && next.userId !== user.id))
        throw new HttpError(409, "superseded", "Feedback snapshot isn't owned by you");
      const current = tx
        .select()
        .from(F)
        .where(and(eq(F.id, id), eq(F.userId, user.id)))
        .get();
      if (next ? !current || Object.entries(next).some(([key, value]) => current[key as keyof typeof current] !== value) : !!current)
        throw new HttpError(409, "superseded", "This feedback changed since, so undo isn't safe");
      if (prev) tx.insert(F).values(prev).onConflictDoUpdate({ target: F.id, set: prev }).run();
      else
        tx.delete(F)
          .where(and(eq(F.id, id), eq(F.userId, user.id)))
          .run();
      if (feedbackPayload.feedback) {
        tx.update(schema.workOps).set({ undoneAt: now.toISOString() }).where(eq(schema.workOps.id, op.id)).run();
        return { itemId: op.itemId, kind: "edit" as UndoKind, outcome: "restored" as "restored" | "deleted" | "archived", feedback: true };
      }
    }
    if (op.kind === "quick_action") {
      // A non-item undo stack, like tags. All writes record a snapshot in this transaction.
      const payload = JSON.parse(op.payload) as { rows: (typeof schema.quickActions.$inferSelect)[] };
      for (const row of payload.rows) {
        tx.update(schema.quickActions)
          .set({ ...row, updatedAt: now.toISOString() })
          .where(and(eq(schema.quickActions.id, row.id), eq(schema.quickActions.userId, user.id)))
          .run();
      }
      tx.update(schema.workOps).set({ undoneAt: now.toISOString() }).where(eq(schema.workOps.id, op.id)).run();
      return { itemId: op.itemId, kind: "quick_action" as UndoKind, outcome: "restored" as "restored" | "deleted" | "archived" };
    }
    if (op.kind === "import") {
      // Portfolio map import: a non-item stack (item_id = IMPORT_OPS_ITEM); only the latest import can be undone.
      const payload = JSON.parse(op.payload) as PortfolioImportPayload;
      const imported = new Set(payload.items);
      // Mark externally referenced imports as touched before the normal archive/delete
      // pass. Check both endpoints: incoming edges do not write events on the target.
      const referenced = new Set<string>();
      for (const edge of tx.select().from(schema.workDependencies).where(eq(schema.workDependencies.userId, user.id)).all()) {
        if (!imported.has(edge.itemId)) referenced.add(edge.dependsOnId);
        if (!imported.has(edge.dependsOnId)) referenced.add(edge.itemId);
      }
      for (const edge of tx.select().from(schema.workLineage).where(eq(schema.workLineage.userId, user.id)).all()) {
        if (edge.parentId && !imported.has(edge.childId)) referenced.add(edge.parentId);
        if (edge.parentId && !imported.has(edge.parentId)) referenced.add(edge.childId);
      }
      for (const id of payload.items) {
        if (referenced.has(id)) event(tx, id, user.id, { kind: "undo", reason: "Retained imported item: another item references it" });
      }
      const outcome = undoPortfolioImport(tx, user.id, payload);
      tx.update(schema.workOps).set({ undoneAt: now.toISOString() }).where(eq(schema.workOps.id, op.id)).run();
      return { itemId: op.itemId, kind: "import" as UndoKind, outcome: (outcome.archived ? "archived" : "deleted") as "restored" | "deleted" | "archived" };
    }
    if (op.kind === "edit" && (JSON.parse(op.payload) as { scheduledCapture?: unknown }).scheduledCapture) {
      const p = (JSON.parse(op.payload) as { scheduledCapture: { id: string; updatedAt: string } }).scheduledCapture;
      const capture = tx
        .select()
        .from(schema.workInbox)
        .where(and(eq(schema.workInbox.id, p.id), eq(schema.workInbox.userId, user.id)))
        .get();
      if (!capture || capture.updatedAt !== p.updatedAt || capture.acceptedAt || capture.dismissedAt)
        throw new HttpError(409, "superseded", "This capture changed since it was created");
      tx.update(schema.workInbox).set({ dismissedAt: now.toISOString(), updatedAt: now.toISOString() }).where(eq(schema.workInbox.id, p.id)).run();
      tx.update(schema.workOps).set({ undoneAt: now.toISOString() }).where(eq(schema.workOps.id, op.id)).run();
      event(tx, op.itemId, user.id, { kind: "undo", reason: "Undid scheduled Inbox capture" });
      return { itemId: op.itemId, kind: "edit" as UndoKind, outcome: "restored" as "restored" | "deleted" | "archived" };
    }
    if (op.kind === "tag_rename") {
      // #154 Settings → Tags rename/merge: not an item op (item_id = TAG_OPS_ITEM).
      undoTagRename(tx, user.id, JSON.parse(op.payload) as TagRenamePayload);
      tx.update(schema.workOps).set({ undoneAt: now.toISOString() }).where(eq(schema.workOps.id, op.id)).run();
      return { itemId: op.itemId, kind: "tag_rename" as UndoKind, outcome: "restored" as "restored" | "deleted" | "archived" };
    }
    const payload = JSON.parse(op.payload) as {
      fromParentId?: string | null;
      toParentId?: string | null;
      prevOrder?: string[];
      archived?: boolean;
      copiedLinks?: number;
      fromStatus?: string;
    };
    const row = ownedItem(user.id, op.itemId, tx);
    tx.update(schema.workOps).set({ undoneAt: now.toISOString() }).where(eq(schema.workOps.id, op.id)).run();
    const kind = op.kind as UndoKind;
    let outcome: "restored" | "deleted" | "archived" = "restored";
    /** A bot's start that was undone: the assistant's own run, for the route to stop. */
    let stopRunId: string | null = null;
    if (kind === "move" || kind === "reorder") {
      const from = payload.fromParentId ?? null;
      if (row.parentId !== (payload.toParentId ?? null)) throw new HttpError(409, "superseded", "Something else changed this item since, so undo isn't safe");
      if (from !== row.parentId) {
        if (from) ownedItem(user.id, from, tx);
        const parents = new Map(allRows(user.id, tx).map((r) => [r.id, r.parentId]));
        if (wouldCreateCycle(parents, row.id, from)) throw new HttpError(409, "cycle", "Can't move an item inside itself");
        tx.update(T).set({ parentId: from, updatedAt: nowIso() }).where(eq(T.id, row.id)).run();
        lineage(tx, user.id, {
          childId: row.id,
          parentId: row.parentId,
          relation: "moved_from",
          note: "Undo",
          fromParentId: row.parentId,
          toParentId: from,
          actor: user.id,
        });
      }
      restoreOrder(tx, allRows(user.id, tx), from, payload.prevOrder ?? [], row.id);
      event(tx, row.id, user.id, { kind: "undo", reason: kind === "move" ? "Undid move" : "Undid reorder" });
    } else if (kind === "task_start" || kind === "task_handoff") {
      const p = payload as {
        runId?: string;
        hermesRunId?: string | null;
        sessionId?: string;
        replacedChat?: boolean;
        prevPrimary?: string | null;
        prevAssignee?: string | null;
        toProfile?: string | null;
      };
      const at = nowIso();
      // The run stops being "working" at once; the route asks the assistant to stop the turn itself.
      if (p.runId)
        tx.update(schema.agentRuns)
          .set({ state: "done", summary: "Stopped: you undid this start", finishedAt: at, updatedAt: at, interruptedAt: null })
          .where(
            and(eq(schema.agentRuns.id, p.runId), eq(schema.agentRuns.userId, user.id), inArray(schema.agentRuns.state, ["running", "waiting", "interrupted"])),
          )
          .run();
      // The phone's live card for it closes (read and sent after this transaction).
      if (p.runId) noteRunProgress(p.runId);
      const back: Partial<typeof T.$inferInsert> = {};
      // A hand-off: the assignee and the chat go back, unless they were changed again since.
      if (kind === "task_handoff" && row.assignee === `agent:${p.toProfile}`) back.assignee = p.prevAssignee ?? null;
      if (p.replacedChat && row.primarySessionId === p.sessionId && !(p.prevPrimary && primaryChatTask(user.id, p.prevPrimary, tx)))
        back.primarySessionId = p.prevPrimary ?? null;
      if (Object.keys(back).length)
        tx.update(T)
          .set({ ...back, updatedAt: at })
          .where(eq(T.id, row.id))
          .run();
      event(tx, row.id, user.id, { kind: "undo", reason: kind === "task_handoff" ? "Undid hand-off" : "Undid start" });
      stopRunId = p.hermesRunId ?? null;
    } else if (kind === "primary_chat") {
      const p = payload as { prev?: string | null; next?: string | null };
      if ((row.primarySessionId ?? null) !== (p.next ?? null))
        throw new HttpError(409, "superseded", "Something else changed this item since, so undo isn't safe");
      const prev = p.prev ?? null;
      if (prev && primaryChatTask(user.id, prev, tx)) throw new HttpError(409, "superseded", "That chat is another task's primary chat now");
      tx.update(T).set({ primarySessionId: prev, updatedAt: nowIso() }).where(eq(T.id, row.id)).run();
      event(tx, row.id, user.id, { kind: "undo", reason: "Undid primary chat change" });
    } else if (kind === "settle") {
      if (row.status !== "settled") throw new HttpError(409, "superseded", "Something else changed this item since, so undo isn't safe");
      const back = (payload.fromStatus ?? "ready_to_settle") as WorkStatus;
      tx.update(T).set({ status: back, settledKind: null, settledReason: null, completedAt: null, updatedAt: nowIso() }).where(eq(T.id, row.id)).run();
      event(tx, row.id, user.id, { kind: "status", from: "settled", to: back, reason: "Undid automatic settle" });
    } else if (kind === "ai_plan_create") {
      const ids = ((payload as { childIds?: string[] }).childIds ?? []).filter((x) => typeof x === "string");
      // Dependencies among the new children were created by the same op.
      if (ids.length)
        tx.delete(schema.workDependencies)
          .where(and(inArray(schema.workDependencies.itemId, ids), inArray(schema.workDependencies.dependsOnId, ids)))
          .run();
      let deleted = 0;
      for (const cid of ids) {
        const c = tx
          .select()
          .from(T)
          .where(and(eq(T.id, cid), eq(T.userId, user.id)))
          .get();
        if (!c) continue;
        const cnt = (table: typeof schema.workPackets | typeof schema.workValidations | typeof schema.workLinks) =>
          tx.select({ id: table.id }).from(table).where(eq(table.itemId, c.id)).all().length;
        const untouched = isUntouched({
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
          eventKinds: tx
            .select({ kind: schema.workEvents.kind })
            .from(schema.workEvents)
            .where(eq(schema.workEvents.itemId, c.id))
            .all()
            .map((e) => e.kind),
          children: allRows(user.id, tx).filter((r) => r.parentId === c.id).length,
          packets: cnt(schema.workPackets),
          validations: cnt(schema.workValidations),
          links: cnt(schema.workLinks),
          copiedLinks: 0,
          dependencies: dependencyCount(tx, c.id),
          derived: 0,
        });
        if (untouched) {
          tx.delete(schema.workLineage)
            .where(and(eq(schema.workLineage.userId, user.id), eq(schema.workLineage.childId, c.id)))
            .run();
          tx.delete(T).where(eq(T.id, c.id)).run();
          deleted++;
        } else tx.update(T).set({ archived: true, updatedAt: nowIso() }).where(eq(T.id, c.id)).run();
      }
      event(tx, row.id, user.id, { kind: "undo", reason: `Undid plan: removed ${deleted}, archived ${ids.length - deleted}` });
    } else if (kind === "edit") {
      const { prev = {}, next = {}, life } = payload as { prev?: Record<string, unknown>; next?: Record<string, unknown>; life?: Record<string, unknown> };
      const cur = row as Record<string, unknown>;
      if (Object.keys(next).some((f) => cur[f] !== next[f]))
        throw new HttpError(409, "superseded", "Something else changed this item since, so undo isn't safe");
      const restore: Record<string, unknown> = {};
      for (const f of EDIT_UNDO_FIELDS) if (f in prev) restore[f] = prev[f];
      if ("status" in restore && life) for (const f of ["completedAt", "settledKind", "settledReason"] as const) if (f in life) restore[f] = life[f];
      // Same rule as updateItem/planTransition: ready and in-progress work keeps a next action. E.g. a
      // next-action edit followed by Start focused work (→ in_progress, no edit op) can't be undone.
      const status = String(restore.status ?? row.status);
      const nextAction = String(restore.nextAction ?? row.nextAction ?? "");
      if ((status === "ready" || status === "in_progress") && !nextAction.trim())
        throw new HttpError(
          409,
          "next_action_required",
          `Can't undo: ${status === "ready" ? "ready" : "in-progress"} work needs a next action. Edit the next action instead.`,
        );
      tx.update(T)
        .set({ ...restore, updatedAt: nowIso() })
        .where(eq(T.id, row.id))
        .run();
      const decisionOp = (payload as { decisionOp?: DecisionOp }).decisionOp;
      if (decisionOp) undoDecisionOp(tx, user.id, decisionOp);
      if ("status" in restore) event(tx, row.id, user.id, { kind: "status", from: row.status, to: String(restore.status), reason: "Undid edit" });
      event(tx, row.id, user.id, { kind: "undo", reason: "Undid edit" });
    } else if (kind === "archive" || kind === "unarchive") {
      tx.update(T).set({ archived: !!payload.archived, updatedAt: nowIso() }).where(eq(T.id, row.id)).run();
      event(tx, row.id, user.id, { kind: "undo", reason: kind === "archive" ? "Undid archive" : "Undid unarchive" });
    } else {
      const count = (table: typeof schema.workPackets | typeof schema.workValidations | typeof schema.workLinks) =>
        tx.select({ id: table.id }).from(table).where(eq(table.itemId, row.id)).all().length;
      const untouched = isUntouched({
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        eventKinds: tx
          .select({ kind: schema.workEvents.kind })
          .from(schema.workEvents)
          .where(eq(schema.workEvents.itemId, row.id))
          .all()
          .map((e) => e.kind),
        children: allRows(user.id, tx).filter((r) => r.parentId === row.id).length,
        packets: count(schema.workPackets),
        validations: count(schema.workValidations),
        links: count(schema.workLinks),
        copiedLinks: payload.copiedLinks ?? 0,
        dependencies: dependencyCount(tx, row.id),
        derived: tx
          .select({ id: schema.workLineage.id })
          .from(schema.workLineage)
          .where(and(eq(schema.workLineage.userId, user.id), eq(schema.workLineage.parentId, row.id)))
          .all().length,
      });
      const source = (payload as { sourceId?: string }).sourceId;
      if (untouched) {
        // Nothing happened to it yet: remove it and the lineage edge its creation wrote.
        tx.delete(schema.workLineage)
          .where(and(eq(schema.workLineage.userId, user.id), eq(schema.workLineage.childId, row.id)))
          .run();
        tx.delete(T).where(eq(T.id, row.id)).run();
        if (source) event(tx, source, user.id, { kind: "undo", reason: `Undid ${kind}: removed “${row.title}”` });
        outcome = "deleted";
      } else {
        tx.update(T).set({ archived: true, updatedAt: nowIso() }).where(eq(T.id, row.id)).run();
        event(tx, row.id, user.id, { kind: "undo", reason: `Undid ${kind}: archived because it had changed since` });
        outcome = "archived";
      }
    }
    return { itemId: row.id, kind, outcome, ...(stopRunId ? { stopRunId } : {}) };
  });
  audit({
    actor: user.id,
    action: "work.undo",
    source: "work",
    sourceRecord: result.itemId,
    result: "ok",
    correlationId,
    detail: { op: opId, kind: result.kind, outcome: result.outcome },
  });
  return {
    ...result,
    item:
      result.outcome === "deleted" ||
      result.itemId === TAG_OPS_ITEM ||
      result.kind === "quick_action" ||
      result.kind === "import" ||
      ("feedback" in result && result.feedback)
        ? null
        : toItem(ownedItem(user.id, result.itemId)),
  };
}

/** "item depends on dependsOn" (blocked-by). Cycle-safe; both items must be yours. */
export function addDependency(user: CurrentUser, itemId: string, dependsOnId: string, correlationId: string): DependencyRef {
  const D = schema.workDependencies;
  const out = getDb().transaction((tx) => {
    ownedItem(user.id, itemId, tx);
    const other = ownedItem(user.id, dependsOnId, tx);
    const edges = tx.select().from(D).where(eq(D.userId, user.id)).all();
    if (edges.some((e) => e.itemId === itemId && e.dependsOnId === dependsOnId)) throw new HttpError(409, "exists", "Already a dependency");
    if (wouldCreateDependencyCycle(edges, itemId, dependsOnId)) throw new HttpError(409, "cycle", "That would make a dependency loop");
    const id = newId();
    tx.insert(D).values({ id, userId: user.id, itemId, dependsOnId, createdAt: nowIso() }).run();
    event(tx, itemId, user.id, { kind: "dependency", reason: `Now depends on “${other.title}”` });
    return { id, other };
  });
  audit({
    actor: user.id,
    action: "work.dependency_add",
    source: "work",
    sourceRecord: itemId,
    result: "ok",
    correlationId,
    detail: { dependsOn: dependsOnId },
  });
  return { dependencyId: out.id, id: out.other.id, title: out.other.title, status: out.other.status as WorkStatus, open: !isClosed(out.other.status) };
}

export function removeDependency(user: CurrentUser, dependencyId: string, correlationId: string) {
  const D = schema.workDependencies;
  const dep = getDb()
    .select()
    .from(D)
    .where(and(eq(D.id, dependencyId), eq(D.userId, user.id)))
    .get();
  if (!dep) throw new HttpError(404, "not_found", "Dependency not found");
  const other = getDb().select({ title: T.title }).from(T).where(eq(T.id, dep.dependsOnId)).get();
  getDb().transaction((tx) => {
    tx.delete(D).where(eq(D.id, dependencyId)).run();
    event(tx, dep.itemId, user.id, { kind: "dependency", reason: `No longer depends on “${other?.title ?? "an item"}”` });
  });
  audit({ actor: user.id, action: "work.dependency_remove", source: "work", sourceRecord: dep.itemId, result: "ok", correlationId });
  return { ok: true };
}

export function createPacket(user: CurrentUser, id: string, body: z.infer<typeof packetSchema>, correlationId: string): WorkPacket {
  const out = getDb().transaction((tx) => {
    const row = ownedItem(user.id, id, tx);
    const existing = tx.select({ version: schema.workPackets.version }).from(schema.workPackets).where(eq(schema.workPackets.itemId, id)).all();
    const version = nextPacketVersion(existing);
    const pid = newId();
    // Omitted → the area's default (Miscellaneous/Home optional, others required, or the area's own setting).
    const vd = validationDefaultFor(row, new Map(allRows(user.id, tx).map((r) => [r.id, r])));
    const validationRequired = body.validationRequired ?? vd.value === "required";
    const noValidationReason = validationRequired
      ? null
      : body.noValidationReason?.trim() || `Validation is optional in ${vd.areaTitle ?? "this area"} (area default)`;
    tx.insert(schema.workPackets)
      .values({
        id: pid,
        itemId: id,
        version,
        objective: body.objective,
        inScope: body.inScope,
        outOfScope: body.outOfScope,
        acceptanceCriteria: body.acceptanceCriteria,
        decisions: body.decisions,
        openQuestions: body.openQuestions,
        context: body.context,
        validationRequired,
        noValidationReason,
        createdBy: user.id,
        createdAt: nowIso(),
      })
      .run();
    event(tx, id, user.id, { kind: "packet", reason: `Work packet v${version}` });
    const patch: Partial<typeof T.$inferInsert> = { nextAction: body.nextAction, updatedAt: nowIso() };
    let transition: { from: string; to: string } | null = null;
    if (row.status !== body.status) {
      Object.assign(
        patch,
        lifecycle(() =>
          planTransition({
            from: row.status as WorkStatus,
            to: body.status,
            nextAction: body.nextAction,
            latestPacket: null,
            validations: [],
            at: nowIso(),
          }),
        ),
      );
      if (!row.startDate && body.status === "in_progress") patch.startDate = today();
      event(tx, id, user.id, { kind: "status", from: row.status, to: body.status, reason: `Started focused work (packet v${version})` });
      transition = { from: row.status, to: body.status };
    }
    tx.update(T).set(patch).where(eq(T.id, id)).run();
    return { pid, version, transition };
  });
  audit({ actor: user.id, action: "work.packet", source: "work", sourceRecord: id, result: "ok", correlationId, detail: { version: out.version } });
  if (out.transition) audit({ actor: user.id, action: "work.status", source: "work", sourceRecord: id, result: "ok", correlationId, detail: out.transition });
  return toPacket(getDb().select().from(schema.workPackets).where(eq(schema.workPackets.id, out.pid)).get()!);
}

function parseSessionRef(input: string) {
  const s = input.trim();
  const m = s.match(/\/chat\/([^/?#]+)/);
  const id = m ? decodeURIComponent(m[1]!) : s;
  if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(id)) throw new HttpError(400, "session_id", "That isn't a conversation id or /chat link");
  return id;
}

export async function addLink(user: CurrentUser, itemId: string, body: z.infer<typeof linkSchema>, correlationId: string): Promise<WorkLink> {
  ownedItem(user.id, itemId);
  let values: Omit<typeof schema.workLinks.$inferInsert, "id" | "itemId">;
  if (body.kind === "chat_session") {
    const sessionId = parseSessionRef(body.targetId || body.url || "");
    const dup = getDb()
      .select({ id: schema.workLinks.id })
      .from(schema.workLinks)
      .where(and(eq(schema.workLinks.itemId, itemId), eq(schema.workLinks.kind, "chat_session"), eq(schema.workLinks.targetId, sessionId)))
      .get();
    if (dup) throw new HttpError(409, "already_linked", "That conversation is already linked here");
    let title = body.title || "";
    try {
      // Also the access check: you can only link conversations you can open.
      const d = await Promise.race([
        getSessionDetail(user, sessionId),
        new Promise<never>((_, r) => setTimeout(() => r(new Error("timeout")), 6000).unref?.()),
      ]);
      title = title || d.session.title || "Untitled conversation";
    } catch (e) {
      if (e instanceof HttpError && (e.status === 403 || e.status === 404 || e.status === 400)) throw new HttpError(404, "not_found", "Conversation not found");
      if (e instanceof Error && "kind" in e && (e as { kind: string }).kind === "not_found") throw new HttpError(404, "not_found", "Conversation not found");
      // Hermes is slow or down: never skip the access check. Atlas' own record
      // of who owns/shares the conversation still decides; anyone else is refused.
      if (!sessionAccess(user, sessionId)) throw new HttpError(503, "hermes_unavailable", "Can't verify that conversation right now. Try again shortly.");
      title = title || `Conversation ${sessionId}`;
    }
    values = { kind: "chat_session", targetId: sessionId, url: null, title, role: body.role ?? "source" };
  } else if (body.kind === "github_pr" || body.kind === "github_issue") {
    const ref = parseGithubUrl(body.url ?? "");
    if (!ref || (body.kind === "github_pr") !== (ref.kind === "pull"))
      throw new HttpError(400, "github_url", body.kind === "github_pr" ? "Paste a GitHub pull request URL" : "Paste a GitHub issue URL");
    values = {
      kind: body.kind,
      targetId: `${ref.owner}/${ref.repo}#${ref.number}`,
      url: ref.url,
      title: body.title || `${ref.owner}/${ref.repo}#${ref.number}`,
      role: body.role ?? (body.kind === "github_pr" ? "implementation" : "reference"),
      externalState: "open",
      stateChangedAt: nowIso(),
    };
  } else {
    const href = safeHref(body.url ?? "");
    if (!href || href.startsWith("/")) throw new HttpError(400, "url", "Paste an http(s) URL");
    values = { kind: "url", targetId: null, url: href, title: body.title || new URL(href).hostname, role: body.role ?? "reference" };
  }
  const id = newId();
  getDb().transaction((tx) => {
    tx.insert(schema.workLinks)
      .values({ id, itemId, ...values, createdAt: nowIso() })
      .run();
    event(tx, itemId, user.id, { kind: "link", reason: `Linked ${values.title}` });
  });
  audit({
    actor: user.id,
    action: "work.link",
    source: "work",
    sourceRecord: itemId,
    result: "ok",
    correlationId,
    detail: { kind: values.kind, target: values.targetId },
  });
  return toLink(getDb().select().from(schema.workLinks).where(eq(schema.workLinks.id, id)).get()!);
}

/** Apply a PR/issue state change (manual or read back from GitHub), including merge handling. */
export function setLinkState(user: CurrentUser, linkId: string, state: ExternalState, correlationId: string, via: "manual" | "github" = "manual") {
  return applyLinkState(user.id, user.id, linkId, state, correlationId, via);
}

/**
 * setLinkState for a link owned by `ownerId`, acted on by `actor` (the person,
 * or "github" for the poller and webhooks). Idempotent: an unchanged state is
 * a no-op, so a merge transition applies exactly once whoever sees it first.
 */
export function applyLinkState(
  ownerId: string,
  actor: string,
  linkId: string,
  state: ExternalState,
  correlationId: string,
  via: "manual" | "github" = "manual",
) {
  const user = { id: ownerId };
  const outcome = getDb().transaction((tx) => {
    const { link, item } = ownedLink(user.id, linkId, tx);
    if (link.kind !== "github_pr" && link.kind !== "github_issue") throw new HttpError(400, "not_github", "Only GitHub links have a state");
    if (link.externalState === state) return null;
    // A merged PR is final on GitHub: a (possibly stale) readback never un-merges it.
    if (via === "github" && link.kind === "github_pr" && link.externalState === "merged") return null;
    tx.update(schema.workLinks).set({ externalState: state, stateChangedAt: nowIso() }).where(eq(schema.workLinks.id, linkId)).run();
    const number = Number(link.targetId?.split("#")[1]) || null;
    const label = `${link.kind === "github_pr" ? "PR" : "Issue"} #${number ?? "?"}`;
    event(tx, item.id, actor, {
      kind: state === "merged" ? "merged" : state === "closed" ? "closed" : "link",
      reason: `${label} ${state}${via === "github" ? " (read from GitHub)" : ""}`,
      source: via,
    });
    if (!(state === "merged" && link.kind === "github_pr" && link.role === "implementation")) return { itemId: item.id, transition: null };
    const plan = onImplementationMerged({
      status: item.status as WorkStatus,
      latestPacket: latestPacket(item.id, tx),
      validations: validationsOf(item.id, tx) as { status: WorkValidation["status"] }[],
      prNumber: number,
      at: nowIso(),
    });
    if (!plan) return { itemId: item.id, transition: null };
    const { reason, ...patch } = plan;
    tx.update(T)
      .set({ ...patch, updatedAt: nowIso() })
      .where(eq(T.id, item.id))
      .run();
    event(tx, item.id, actor, { kind: "status", from: item.status, to: plan.status, reason, source: via });
    return { itemId: item.id, transition: { from: item.status, to: plan.status, reason } };
  });
  if (outcome) audit({ actor, action: "work.link_state", source: "work", sourceRecord: linkId, result: "ok", correlationId, detail: { state, via } });
  if (outcome?.transition)
    audit({ actor, action: "work.status", source: "work", sourceRecord: outcome.itemId, result: "ok", correlationId, detail: outcome.transition });
  return toLink(ownedLink(user.id, linkId).link);
}

export function removeLink(user: CurrentUser, linkId: string, correlationId: string) {
  const { link, item } = ownedLink(user.id, linkId);
  getDb().transaction((tx) => {
    tx.delete(schema.workLinks).where(eq(schema.workLinks.id, linkId)).run();
    event(tx, item.id, user.id, { kind: "link", reason: `Removed link ${link.title}` });
  });
  audit({ actor: user.id, action: "work.unlink", source: "work", sourceRecord: item.id, result: "ok", correlationId, detail: { kind: link.kind } });
  return { ok: true };
}

/** Read one PR/issue from GitHub (read-only) and apply it through the merge rules. */
export async function readBack(owner: { id: string }, link: typeof schema.workLinks.$inferSelect, correlationId: string, actor = owner.id) {
  const ref = parseGithubUrl(link.url ?? "");
  if (!ref) throw new HttpError(400, "github_url", "Not a GitHub link");
  try {
    const remote = link.kind === "github_pr" ? await fetchPullState(ref) : await fetchIssueState(ref);
    const db = getDb();
    const patch: Partial<typeof schema.workLinks.$inferInsert> = { checkedAt: nowIso(), checkError: null };
    if (remote.title && link.title === `${ref.owner}/${ref.repo}#${ref.number}`) patch.title = `${remote.title} (#${ref.number})`;
    // The current head's result (possibly none yet) always replaces an earlier commit's badge.
    if ("checks" in remote) Object.assign(patch, { checksState: remote.checks ?? null, checksAt: nowIso() });
    db.update(schema.workLinks).set(patch).where(eq(schema.workLinks.id, link.id)).run();
    // Changed meanwhile (a webhook or a manual mark landed while we were reading)? Keep the newer state.
    const now = db.select({ s: schema.workLinks.externalState }).from(schema.workLinks).where(eq(schema.workLinks.id, link.id)).get();
    if (now && now.s !== link.externalState) return toLink(db.select().from(schema.workLinks).where(eq(schema.workLinks.id, link.id)).get()!);
    return applyLinkState(owner.id, actor, link.id, remote.state, correlationId, "github");
  } catch (e) {
    getDb()
      .update(schema.workLinks)
      .set({ checkedAt: nowIso(), checkError: (e as Error).message.slice(0, 300) })
      .where(eq(schema.workLinks.id, link.id))
      .run();
    throw e;
  }
}

/** Read-only GitHub readback of one link (the Refresh button); the token never leaves the server. */
export async function refreshLink(user: CurrentUser, linkId: string, correlationId: string) {
  const { link } = ownedLink(user.id, linkId);
  if ((link.kind !== "github_pr" && link.kind !== "github_issue") || !link.url)
    throw new HttpError(400, "not_github", "Only GitHub pull requests and issues can be refreshed");
  if (!githubRefreshEnabled()) throw new HttpError(409, "github_not_configured", "Add a GitHub connection (Settings → Connections) to refresh from GitHub");
  return readBack(user, link, correlationId);
}

/**
 * Automatic refresh on item view and dashboard load (only with JARVIS_GITHUB_TOKEN).
 * Throttled per link (server/work/refresh-rules.ts): each due link is claimed
 * with a conditional update first, so concurrent requests never read the same
 * link twice; then at most 4 GitHub reads run at once. Results go through
 * setLinkState, which ignores unchanged states, so a merge applies exactly once.
 */
export async function autoRefreshLinks(user: CurrentUser, scope: { itemId?: string }, correlationId: string, now = new Date()): Promise<GithubRefreshResult> {
  if (!githubRefreshEnabled()) return { enabled: false, checked: 0, changed: 0, errors: 0 };
  if (scope.itemId) ownedItem(user.id, scope.itemId);
  const db = getDb();
  const L = schema.workLinks;
  const links = db
    .select({ link: L })
    .from(L)
    .innerJoin(T, eq(T.id, L.itemId))
    .where(and(eq(T.userId, user.id), inArray(L.kind, ["github_pr", "github_issue"]), ...(scope.itemId ? [eq(L.itemId, scope.itemId)] : [])))
    .all()
    .map((r) => r.link);
  const due = dueForRefresh(links, now);
  const cutoff = claimCutoff(now);
  const claimed = due.filter(
    (id) =>
      db
        .update(L)
        .set({ checkedAt: now.toISOString() })
        .where(and(eq(L.id, id), or(isNull(L.checkedAt), lt(L.checkedAt, cutoff))))
        .run().changes === 1,
  );
  const byId = new Map(links.map((l) => [l.id, l]));
  const results = await boundedAll(
    claimed.map((id) => async () => {
      const before = byId.get(id)!;
      const after = await readBack(user, before, correlationId);
      return after.externalState !== before.externalState;
    }),
    REFRESH_PARALLELISM,
  );
  return {
    enabled: true,
    checked: claimed.length,
    changed: results.filter((r) => r.status === "fulfilled" && r.value).length,
    errors: results.filter((r) => r.status === "rejected").length,
  };
}

export function addValidation(user: CurrentUser, itemId: string, body: z.infer<typeof validationSchema>, correlationId: string): WorkValidation {
  ownedItem(user.id, itemId);
  const id = newId();
  getDb().transaction((tx) => {
    tx.insert(schema.workValidations)
      .values({
        id,
        itemId,
        metric: body.metric,
        comparator: body.comparator,
        threshold: body.threshold,
        unit: body.unit,
        baseline: body.baseline ?? null,
        dueDate: body.dueDate ?? null,
      })
      .run();
    event(tx, itemId, user.id, {
      kind: "validation",
      reason: `Validation added: ${body.metric} ${body.comparator} ${body.threshold}${body.unit ? ` ${body.unit}` : ""}`,
    });
  });
  audit({ actor: user.id, action: "work.validation_add", source: "work", sourceRecord: itemId, result: "ok", correlationId });
  return toValidation(getDb().select().from(schema.workValidations).where(eq(schema.workValidations.id, id)).get()!);
}

// --- validation templates (per person; nothing is seeded) ---

const VT = schema.workValidationTemplates;
const toTemplate = (r: typeof VT.$inferSelect): ValidationTemplate => ({
  id: r.id,
  name: r.name,
  metric: r.metric,
  comparator: r.comparator as ValidationTemplate["comparator"],
  threshold: r.threshold,
  unit: r.unit,
  dueOffsetDays: r.dueOffsetDays,
  createdAt: r.createdAt,
});

export function listTemplates(userId: string): ValidationTemplate[] {
  return getDb().select().from(VT).where(eq(VT.userId, userId)).orderBy(asc(VT.name), asc(VT.createdAt)).all().map(toTemplate);
}

export function createTemplate(user: CurrentUser, body: z.infer<typeof validationTemplateSchema>, correlationId: string): ValidationTemplate {
  const count = getDb().select({ id: VT.id }).from(VT).where(eq(VT.userId, user.id)).all().length;
  if (count >= 100) throw new HttpError(409, "too_many", "Up to 100 validation templates");
  const id = newId();
  getDb()
    .insert(VT)
    .values({
      id,
      userId: user.id,
      name: body.name?.trim() || body.metric,
      metric: body.metric,
      comparator: body.comparator,
      threshold: body.threshold,
      unit: body.unit,
      dueOffsetDays: body.dueOffsetDays ?? null,
      createdAt: nowIso(),
    })
    .run();
  audit({ actor: user.id, action: "work.template_add", source: "work", sourceRecord: id, result: "ok", correlationId });
  return toTemplate(getDb().select().from(VT).where(eq(VT.id, id)).get()!);
}

export function deleteTemplate(user: CurrentUser, templateId: string, correlationId: string) {
  const r = getDb()
    .delete(VT)
    .where(and(eq(VT.id, templateId), eq(VT.userId, user.id)))
    .run();
  if (!r.changes) throw new HttpError(404, "not_found", "Template not found");
  audit({ actor: user.id, action: "work.template_remove", source: "work", sourceRecord: templateId, result: "ok", correlationId });
  return { ok: true };
}

/** "Add from template": a new pending validation with the template's contract and due offset. */
export function addValidationFromTemplate(user: CurrentUser, itemId: string, templateId: string, correlationId: string): WorkValidation {
  const t = getDb()
    .select()
    .from(VT)
    .where(and(eq(VT.id, templateId), eq(VT.userId, user.id)))
    .get();
  if (!t) throw new HttpError(404, "not_found", "Template not found");
  return addValidation(user, itemId, applyTemplate(toTemplate(t), today()), correlationId);
}

export function updateValidation(user: CurrentUser, vid: string, body: z.infer<typeof validationUpdateSchema>, correlationId: string): WorkValidation {
  const out = getDb().transaction((tx) => {
    const { v, item } = ownedValidation(user.id, vid, tx);
    const merged = {
      metric: body.metric ?? v.metric,
      comparator: (body.comparator ?? v.comparator) as WorkValidation["comparator"],
      threshold: body.threshold ?? v.threshold,
      unit: body.unit ?? v.unit,
      baseline: body.baseline === undefined ? v.baseline : body.baseline,
      dueDate: body.dueDate === undefined ? v.dueDate : body.dueDate,
      observed: body.observed === undefined ? v.observed : body.observed,
      evidenceUrl: body.evidenceUrl === undefined ? v.evidenceUrl : body.evidenceUrl ? safeHref(body.evidenceUrl) : null,
      notes: body.notes === undefined ? v.notes : body.notes,
    };
    if (body.evidenceUrl && !merged.evidenceUrl) throw new HttpError(400, "url", "Evidence links must be http(s)");
    const result = lifecycle(() =>
      evaluateValidation({
        comparator: merged.comparator,
        threshold: merged.threshold,
        observed: merged.observed,
        waive: body.waive,
        waiverReason: body.waiverReason,
      }),
    );
    const recorded = body.observed !== undefined || body.waive;
    tx.update(schema.workValidations)
      .set({ ...merged, ...result, recordedAt: recorded ? nowIso() : v.recordedAt })
      .where(eq(schema.workValidations.id, vid))
      .run();
    if (recorded || result.status !== v.status)
      event(tx, item.id, user.id, {
        kind: "validation",
        reason:
          result.status === "waived"
            ? `${merged.metric} waived: ${result.waiverReason}`
            : `${merged.metric}: observed ${merged.observed ?? "—"}${merged.unit ? ` ${merged.unit}` : ""} → ${result.status}`,
      });
    return { itemId: item.id, status: result.status };
  });
  audit({
    actor: user.id,
    action: "work.validation_record",
    source: "work",
    sourceRecord: out.itemId,
    result: "ok",
    correlationId,
    detail: { validation: vid, status: out.status },
  });
  return toValidation(ownedValidation(user.id, vid).v);
}

export function deleteValidation(user: CurrentUser, vid: string, correlationId: string) {
  const { v, item } = ownedValidation(user.id, vid);
  getDb().transaction((tx) => {
    tx.delete(schema.workValidations).where(eq(schema.workValidations.id, vid)).run();
    event(tx, item.id, user.id, { kind: "validation", reason: `Validation removed: ${v.metric}` });
  });
  audit({ actor: user.id, action: "work.validation_remove", source: "work", sourceRecord: item.id, result: "ok", correlationId });
  return { ok: true };
}

export function settleItem(user: CurrentUser, id: string, reason: string | undefined, correlationId: string) {
  return updateItem(user, id, { status: "settled", reason }, correlationId);
}

/** Reopen (always allowed on settled work); optionally create a linked follow-up child. */
export function reopenItem(user: CurrentUser, id: string, body: { reason: string; followUpTitle?: string }, correlationId: string) {
  const row = ownedItem(user.id, id);
  if (row.status === "reopened") throw new HttpError(409, "already_reopened", "Already reopened");
  const item = updateItem(user, id, { status: "reopened", reason: body.reason }, correlationId);
  let followUp: WorkItem | null = null;
  if (body.followUpTitle?.trim()) {
    const childId = getDb().transaction((tx) => {
      const childId = insertItem(tx, user.id, { parentId: id, kind: "thread", title: body.followUpTitle!.trim(), summary: `Follow-up: ${body.reason}` });
      lineage(tx, user.id, { childId, parentId: id, relation: "handoff_from", note: body.reason, actor: user.id });
      event(tx, childId, user.id, { kind: "created", to: "captured", reason: `Follow-up after reopening “${row.title}”` });
      return childId;
    });
    audit({ actor: user.id, action: "work.create", source: "work", sourceRecord: childId, result: "ok", correlationId, detail: { followUpOf: id } });
    followUp = toItem(ownedItem(user.id, childId));
  }
  return { item, followUp };
}

// --- read models: timeline, dashboard, search ---

/** Depth-first subtree of `rootId` (or every area), skipping archived items. */
export function subtree(userId: string, rootId: string | null) {
  const rows = allRows(userId).filter((r) => !r.archived);
  const kids = new Map<string | null, ItemRow[]>();
  for (const r of rows) kids.set(r.parentId, [...(kids.get(r.parentId) ?? []), r]);
  for (const list of kids.values()) list.sort(byOrder);
  const out: { row: ItemRow; depth: number }[] = [];
  const walk = (r: ItemRow, depth: number) => {
    if (out.length > 2000 || depth > 40) return;
    out.push({ row: r, depth });
    for (const c of kids.get(r.id) ?? []) walk(c, depth + 1);
  };
  if (rootId) {
    const root = rows.find((r) => r.id === rootId);
    if (!root) throw new HttpError(404, "not_found", "Work item not found");
    walk(root, 0);
  } else for (const r of kids.get(null) ?? []) walk(r, 0);
  return out;
}

export function timeline(userId: string, rootId: string | null): TimelineResponse {
  ensureMiscellaneous(userId);
  // Conversations live in the tree but only show on the timeline once they have dates.
  const tree = subtree(userId, rootId).filter((t) => t.row.kind !== "conversation" || t.row.startDate || t.row.targetDate || t.row.id === rootId);
  const ids = tree.map((t) => t.row.id);
  const db = getDb();
  const events = ids.length ? db.select().from(schema.workEvents).where(inArray(schema.workEvents.itemId, ids)).orderBy(asc(schema.workEvents.at)).all() : [];
  const vals = ids.length ? db.select().from(schema.workValidations).where(inArray(schema.workValidations.itemId, ids)).all() : [];
  const t = today();
  const all = new Map(allRows(userId, db).map((r) => [r.id, r]));
  const deps = db.select().from(schema.workDependencies).where(eq(schema.workDependencies.userId, userId)).all();
  const inView = new Set(ids);
  const blocked = new Set(deps.filter((d) => all.has(d.dependsOnId) && !isClosed(all.get(d.dependsOnId)!.status)).map((d) => d.itemId));
  const dependencies: TimelineDependency[] = deps
    .filter((d) => inView.has(d.itemId) && inView.has(d.dependsOnId))
    .map((d) => ({ id: d.id, from: d.dependsOnId, to: d.itemId }));
  const rows: TimelineRow[] = tree.map(({ row, depth }) => {
    const ev = events.filter((e) => e.itemId === row.id);
    const started = ev.find((e) => e.toStatus === "in_progress");
    const merged = ev.filter((e) => e.kind === "merged");
    const settled = [...ev].reverse().find((e) => e.toStatus === "settled");
    const actuals: TimelineRow["actuals"] = [];
    if (started) actuals.push({ kind: "started", at: started.at });
    for (const m of merged) actuals.push({ kind: "merged", at: m.at });
    if (settled && row.status === "settled") actuals.push({ kind: "settled", at: settled.at });
    return {
      id: row.id,
      title: row.title,
      kind: row.kind as WorkKind,
      status: row.status as WorkStatus,
      depth,
      startDate: row.startDate,
      targetDate: row.targetDate,
      overdue: !!row.targetDate && row.targetDate < t && !isClosed(row.status),
      validationOverdue: vals.some((v) => v.itemId === row.id && isValidationOverdue(v, t)),
      blocked: blocked.has(row.id),
      actuals,
    };
  });
  const roots = subtree(userId, null)
    .map((t) => t.row)
    .filter((r) => r.kind === "area" || r.kind === "project")
    .map((r) => ({ id: r.id, title: r.title, kind: r.kind as WorkKind }));
  const root = rootId ? tree[0]?.row : null;
  return { root: root ? { id: root.id, title: root.title } : null, roots, rows, dependencies, today: t };
}

/** Visible (not archived, not under an archived branch) items in tree order, with their validations. */
export function itemsWithValidations(userId: string) {
  const rows = subtree(userId, null).map((t) => t.row);
  const ids = rows.map((r) => r.id);
  const vals = ids.length ? getDb().select().from(schema.workValidations).where(inArray(schema.workValidations.itemId, ids)).all() : [];
  return { rows, vals, today: today() };
}

// --- Areas (phase 4): conversations in the tree, settle policy ---

/** The task this session is the primary chat of (lib/task-chat.ts), or null. A session is primary for one task at most. */
export function primaryChatTask(userId: string, sessionId: string, db: Db = getDb()): ItemRow | null {
  return (
    db
      .select()
      .from(T)
      .where(and(eq(T.userId, userId), eq(T.primarySessionId, sessionId)))
      .get() ?? null
  );
}

/** session id → the person's conversation node for it. */
export function conversationNodes(userId: string, db: Db = getDb()) {
  const rows = db
    .select()
    .from(T)
    .where(and(eq(T.userId, userId), eq(T.kind, "conversation")))
    .all();
  return new Map(rows.filter((r) => r.sessionId).map((r) => [r.sessionId!, r]));
}

/**
 * Conversations linked to visible work items (work_links), as child rows of
 * those items in the tree. A link whose conversation already has its node
 * under the same item isn't repeated.
 */
export function linkedConversationRows(userId: string, items: WorkItem[]): LinkedConversationRow[] {
  const ids = items.map((i) => i.id);
  if (!ids.length) return [];
  const nodes = new Set(items.filter((i) => i.kind === "conversation" && i.sessionId).map((i) => `${i.parentId}|${i.sessionId}`));
  return getDb()
    .select({ itemId: schema.workLinks.itemId, sessionId: schema.workLinks.targetId, title: schema.workLinks.title })
    .from(schema.workLinks)
    .where(and(inArray(schema.workLinks.itemId, ids), eq(schema.workLinks.kind, "chat_session")))
    .orderBy(asc(schema.workLinks.createdAt))
    .all()
    .filter((l): l is LinkedConversationRow => !!l.sessionId && !nodes.has(`${l.itemId}|${l.sessionId}`));
}

/**
 * Put a conversation in the Areas tree: create its node under `parentId`
 * (null = Miscellaneous) or move its existing node there (a normal Move:
 * lineage + undo). Callers check first that the person can open the
 * conversation (createSession, getSessionDetail). Hermes keeps the content;
 * Atlas keeps placement, lineage and lifecycle.
 */
export function placeConversation(
  user: CurrentUser,
  v: { sessionId: string; parentId: string | null; title: string; forkedFromSessionId?: string | null },
  correlationId: string,
  out?: OpOut,
): WorkItem {
  const existing = conversationNodes(user.id).get(v.sessionId);
  const db = getDb();
  if (existing) {
    const target = v.parentId ?? ensureMiscellaneous(user.id).id;
    if (target === existing.parentId) return toItem(existing);
    const parent = ownedItem(user.id, target);
    if (parent.kind === "note") throw new HttpError(400, "note_parent", "Notes can't hold conversations");
    return moveItem(user, existing.id, target, correlationId, out);
  }
  const id = db.transaction((tx) => {
    let parentId = v.parentId;
    if (parentId) {
      const parent = ownedItem(user.id, parentId, tx);
      if (parent.kind === "note") throw new HttpError(400, "note_parent", "Notes can't hold conversations");
    } else parentId = ensureMiscellaneous(user.id, tx).id;
    const id = insertItem(tx, user.id, {
      parentId,
      kind: "conversation",
      title: v.title.trim().slice(0, 200) || "New conversation",
      sessionId: v.sessionId,
      status: "exploring",
    });
    event(tx, id, user.id, { kind: "created", to: "exploring", reason: "Conversation" });
    if (v.forkedFromSessionId) {
      const from = conversationNodes(user.id, tx).get(v.forkedFromSessionId);
      if (from) lineage(tx, user.id, { childId: id, parentId: from.id, relation: "forked_from", actor: user.id });
    }
    return id;
  });
  audit({ actor: user.id, action: "work.conversation_place", source: "work", sourceRecord: id, result: "ok", correlationId, detail: { session: v.sessionId } });
  return toItem(ownedItem(user.id, id));
}

/** Keep conversation node titles in step with the assistant's titles (Hermes renames sessions after the first turn). */
export function syncConversationTitles(userId: string, sessions: { id: string; title?: string | null }[]) {
  const nodes = conversationNodes(userId);
  if (!nodes.size) return 0;
  let n = 0;
  getDb().transaction((tx) => {
    for (const s of sessions) {
      const node = nodes.get(s.id);
      const title = s.title?.trim().slice(0, 200);
      if (node && title && title !== node.title) {
        tx.update(T).set({ title }).where(eq(T.id, node.id)).run();
        n++;
      }
    }
  });
  return n;
}

/**
 * Apply each area's settle policy (settle-rules.ts) to the person's open work:
 * returns the ids to suggest, and settles (with an undo op) the ones whose
 * area opted into `auto_after_quiet`. Deterministic; called when Today loads.
 */
export function settleReview(userId: string, now = new Date()) {
  const db = getDb();
  const rows = allRows(userId, db);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const hidden = (r: ItemRow) => {
    for (let c: ItemRow | undefined = r, n = 0; c && n < 100; c = c.parentId ? byId.get(c.parentId) : undefined, n++) if (c.archived) return true;
    return false;
  };
  const open = rows.filter((r) => r.parentId !== null && !isClosed(r.status) && !hidden(r));
  if (!open.length) return { suggest: [] as string[], settled: [] as string[] };
  const merged = new Set(
    db
      .select({ itemId: schema.workLinks.itemId })
      .from(schema.workLinks)
      .where(
        and(
          inArray(
            schema.workLinks.itemId,
            open.map((r) => r.id),
          ),
          eq(schema.workLinks.kind, "github_pr"),
          eq(schema.workLinks.role, "implementation"),
          eq(schema.workLinks.externalState, "merged"),
        ),
      )
      .all()
      .map((l) => l.itemId),
  );
  const suggest: string[] = [];
  const settled: string[] = [];
  for (const r of open) {
    if (!merged.has(r.id)) continue;
    const area = areaOf(r, byId);
    const settings = parseAreaSettings(area?.settings);
    const lastEvent = db
      .select({ at: schema.workEvents.at })
      .from(schema.workEvents)
      .where(eq(schema.workEvents.itemId, r.id))
      .orderBy(desc(schema.workEvents.at))
      .get();
    const facts = {
      status: r.status as WorkStatus,
      kind: r.kind,
      archived: r.archived,
      merged: true,
      gateAllowed: settleGate(latestPacket(r.id, db), validationsOf(r.id, db) as { status: WorkValidation["status"] }[]).allowed,
      lastActivityAt: [r.updatedAt, lastEvent?.at ?? ""].sort().at(-1)!,
    };
    const signals = settleSignals(facts, settings.quietDays, now);
    const decision = settleDecision(settings.settlePolicy, signals, facts);
    if (decision === "suggest") suggest.push(r.id);
    else if (decision === "auto") {
      const reason = `Settled automatically: ${signals.reasons.join(", ")} (${area?.title ?? "area"} policy)`;
      db.transaction((tx) => {
        const at = now.toISOString();
        tx.update(T).set({ status: "settled", settledKind: "auto", settledReason: reason, completedAt: at, updatedAt: at }).where(eq(T.id, r.id)).run();
        event(tx, r.id, "jarvis", { kind: "status", from: r.status, to: "settled", reason });
        recordOp(tx, userId, r.id, "settle", { fromStatus: r.status });
      });
      audit({
        actor: "jarvis",
        action: "work.status",
        source: "work",
        sourceRecord: r.id,
        result: "ok",
        correlationId: `settle-policy:${r.id}`,
        detail: { from: r.status, to: "settled", auto: true },
      });
      settled.push(r.id);
    }
  }
  return { suggest, settled };
}

/** Auto-settled items of the last 7 days with the undo op that can still reopen them. */
export function recentAutoSettled(userId: string, now = new Date()) {
  const since = new Date(now.getTime() - AUTO_SETTLE_UNDO_MS).toISOString();
  const rows = allRows(userId).filter((r) => r.status === "settled" && r.settledKind === "auto" && (r.completedAt ?? "") >= since);
  return rows.map((r) => {
    const latest = latestOp(
      getDb()
        .select({ ...getTableColumns(schema.workOps), seq: opSeq })
        .from(schema.workOps)
        .where(and(eq(schema.workOps.userId, userId), eq(schema.workOps.itemId, r.id)))
        .all(),
    );
    return { row: r, opId: latest && latest.kind === "settle" && !latest.undoneAt ? latest.id : null };
  });
}
