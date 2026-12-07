import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db";
import { can } from "@/server/access";
import type { CurrentUser } from "@/server/auth";
import { getPreferences } from "@/server/settings";
import { cachedSource, homeScopedSkylight, scopeResult, sourceVisible } from "@/server/sources";
import { listItems } from "@/server/work/store";
import { waitingInsights } from "@/server/insights/store";
import { commitmentReachedAt, listCommitments } from "@/server/values/store";
import { INSIGHT_KIND_LABEL } from "@/lib/insights";
import { iso, localDate } from "@/lib/time";
import type { WorkItem } from "@/lib/work";
import { countMarks, isSkyInstant, type SkyMark, type SkyView } from "@/lib/sky";
import type { NextAction } from "@/lib/contracts";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Kinds that never finish (an area holds work, a chat is a chat, a note is a note). */
const NOT_TASKS = new Set(["area", "conversation", "note"]);

/** The top-level area of an item, and its colour. */
function areaLookup(items: WorkItem[]) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return (id: string): SkyMark["area"] => {
    let cur = byId.get(id);
    for (let n = 0; cur?.parentId && n < 100; n++) cur = byId.get(cur.parentId);
    return cur && cur.kind === "area" ? { title: cur.title, color: cur.settings?.color ?? null } : undefined;
  };
}

/** Completed cards from the synced task sources (Skylight chores, Google Tasks), as this person may see them. */
function sourceStars(user: CurrentUser, date: string, timezone: string, now: Date): SkyMark[] {
  const out: SkyMark[] = [];
  for (const source of ["skylight", "todos"] as const) {
    if (!sourceVisible(user, source)) continue;
    const r = scopeResult(user, cachedSource(source, now));
    if (!r) continue;
    const scoped = source === "skylight" ? homeScopedSkylight(r) : r;
    const done = (scoped.data?.actions ?? []).filter((a: NextAction) => a.status === "completed");
    if (!done.length) continue;
    // Skylight's timestamps move on sync. This is first OBSERVED done, not exact completion.
    const firstSeen =
      source === "skylight"
        ? new Map(
            getDb()
              .select({ sourceId: schema.sourceCompletions.sourceId, completedAt: schema.sourceCompletions.completedAt })
              .from(schema.sourceCompletions)
              .where(
                and(
                  eq(schema.sourceCompletions.source, "skylight"),
                  eq(schema.sourceCompletions.day, date),
                  eq(schema.sourceCompletions.outcome, "completed"),
                  inArray(
                    schema.sourceCompletions.sourceId,
                    done.map((a) => a.sourceId),
                  ),
                ),
              )
              .all()
              .map((c) => [c.sourceId, c.completedAt]),
          )
        : new Map<string, string>();
    for (const a of done) {
      const at = source === "skylight" ? firstSeen.get(a.sourceId) : a.completedAt;
      // No trustworthy completion/observation stamp: do not invent a day from updatedAt or dueAt.
      if (!isSkyInstant(at) || localDate(new Date(at), timezone) !== date) continue;
      out.push({
        kind: "star",
        id: `star:${source}:${a.sourceId}`,
        title: a.title,
        detail: a.sourceLabel ?? (source === "skylight" ? "Skylight" : "Google Tasks"),
        at,
        timeBasis: source === "skylight" ? "observed" : "completed",
        href: a.href,
      });
    }
  }
  return out;
}

/**
 * Today's sky for one person: a star for each task finished today (settled work,
 * Skylight chores, Google Tasks), a dot for each question answered today, and a
 * glow for each insight still waiting (open, or put off until a day that has come). Everything is read from
 * Atlas' own tables and the cached source snapshots: no upstream, no model.
 * The day is the household's local day; a task done and then reopened the same
 * day is no longer done, so it leaves no star.
 */
export function skyFor(user: CurrentUser, opts: { date?: string; now?: Date } = {}): SkyView {
  const now = opts.now ?? new Date();
  const timezone = getPreferences().timezone;
  const date = opts.date ?? localDate(now, timezone);
  const onDay = (at: string | null | undefined) => isSkyInstant(at) && localDate(new Date(at), timezone) === date;
  const marks: SkyMark[] = [];

  if (can(user, "work.use")) {
    const items = listItems(user.id);
    const areaOf = areaLookup(items);
    const byId = new Map(items.map((i) => [i.id, i]));
    for (const i of items) {
      // Only settled work is finished: abandoned and superseded also stamp completedAt.
      if (NOT_TASKS.has(i.kind) || i.status !== "settled" || !onDay(i.completedAt)) continue;
      const area = areaOf(i.id);
      marks.push({
        kind: "star",
        id: `star:work:${i.id}`,
        title: i.title,
        detail: area ? `Finished in ${area.title}` : "Finished",
        ...(area ? { area } : {}),
        at: i.completedAt!,
        timeBasis: "completed",
        href: `/areas?item=${encodeURIComponent(i.id)}`,
      });
    }
    const answered = getDb()
      .select({
        id: schema.decisions.id,
        seq: schema.decisions.seq,
        itemId: schema.decisions.itemId,
        question: schema.decisions.question,
        state: schema.decisions.state,
        choice: schema.decisions.answeredChoice,
        answeredAt: schema.decisions.answeredAt,
      })
      .from(schema.decisions)
      .where(and(eq(schema.decisions.userId, user.id), inArray(schema.decisions.state, ["answered", "defaulted"])))
      .all();
    for (const d of answered) {
      // Decisions on hidden (archived) branches stay out, like the work itself.
      if (!onDay(d.answeredAt) || !byId.has(d.itemId)) continue;
      const area = areaOf(d.itemId);
      const how = d.state === "defaulted" ? "Went with the default" : "You chose";
      marks.push({
        kind: "decision",
        id: `decision:${d.id}`,
        title: clip(d.question, 120),
        detail: d.choice ? `${how}: ${clip(d.choice, 80)}` : how,
        ...(area ? { area } : {}),
        at: d.answeredAt!,
        href: `/areas?item=${encodeURIComponent(d.itemId)}`,
      });
    }
  }

  marks.push(...sourceStars(user, date, timezone, now));

  // Insights waiting: what the brief noticed and the person hasn't archived, acted on or put off.
  for (const i of waitingInsights(user.id, date)) {
    marks.push({
      kind: "insight",
      id: `insight:${i.id}`,
      title: clip(i.title, 120),
      detail: INSIGHT_KIND_LABEL[i.kind],
      at: i.createdAt,
      href: "/insights",
    });
  }

  // Aurora: a weekly commitment that reached its target today (only today's sky; the week is this week).
  if (date === localDate(now, timezone)) {
    for (const c of listCommitments(user, now).commitments) {
      if (c.reachedOn !== date) continue;
      marks.push({
        kind: "aurora",
        id: `aurora:${c.id}:${date}`,
        title: clip(c.title, 120),
        detail: `${c.targetPerWeek} of ${c.targetPerWeek} this week`,
        ...(c.lifeArea ? { area: { title: c.lifeArea, color: null } } : {}),
        at: commitmentReachedAt(user.id, c, timezone) ?? iso(now),
        href: "/insights#ins-commitments-h",
      });
    }
  }

  marks.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1));
  return { date, timezone, generatedAt: iso(now), marks, counts: countMarks(marks) };
}
