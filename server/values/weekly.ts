import "server-only";
import { getDb, schema } from "@/server/db";
import { can } from "@/server/access";
import { userById, type CurrentUser } from "@/server/auth";
import { newId } from "@/server/crypto";
import { getPreferences } from "@/server/settings";
import { BRIEF_CAP } from "@/server/brief";
import { dedupeKey, insightWeek } from "@/server/insights/store";
import { activeUserIds, balance, listCommitments, recordTime } from "@/server/values/store";
import { localDate, localMinutes } from "@/lib/time";

/** Sunday at 7 PM, household time. */
export const WEEKLY_AT = { day: 0, minutes: 19 * 60 };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const monthDay = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** "The week of Nov 23": one per week, so the same week is never written up twice. */
export const weeklyTitle = (start: string) => `The week of ${monthDay(start)}`;

/**
 * The Sunday write-up, by rules with no model: what got done against what came in, workouts, commitments kept,
 * the biggest gap between time and values, and what the nightly check-ins kept naming. Missed commitments and
 * an area short of time become steps that Act turns into tasks.
 */
export function composeWeekly(user: CurrentUser, now = new Date()) {
  const week = insightWeek(user, now);
  const { commitments } = listCommitments(user, now);
  const bal = balance(user, "week", now, { record: false });
  const lines: string[] = [];

  lines.push(`You finished ${plural(week.numbers.done, "task")} and added ${week.numbers.added}.`);
  if (week.workouts) {
    const n = week.workouts.at(-1)?.sessions ?? 0;
    lines.push(n ? `You worked out ${n === 1 ? "once" : `${n} times`}.` : "No workouts this week.");
  }
  const kept = commitments.filter((c) => c.count >= c.targetPerWeek);
  const missed = commitments.filter((c) => c.count < c.targetPerWeek);
  if (commitments.length)
    lines.push(
      kept.length === commitments.length
        ? `You kept all ${plural(commitments.length, "commitment")}.`
        : `You kept ${kept.length} of ${plural(commitments.length, "commitment")}; ${missed.map((c) => `${c.title} reached ${c.count} of ${c.targetPerWeek}`).join(", ")}.`,
    );
  if (bal.biggestGap) lines.push(bal.biggestGap.text);
  if (week.checkins.length) {
    const named = new Map<string, number>();
    for (const c of week.checkins) for (const p of c.priorities) named.set(p, (named.get(p) ?? 0) + 1);
    const top = [...named.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
    lines.push(
      `Your check-ins came in on ${plural(week.checkins.length, "night")}${top.length ? `, and kept naming ${top.map(([p]) => p).join(" and ")}` : ""}.`,
    );
  }

  const short = [...bal.areas].filter((a) => a.gap < 0).sort((a, b) => a.gap - b.gap)[0];
  const steps = [
    ...missed.slice(0, 3).map((c) => `Make room for ${c.title} next week`),
    ...(short ? [`Block an hour for ${short.lifeArea} next week`] : []),
  ].slice(0, 4);
  return { start: week.start, title: weeklyTitle(week.start), body: lines.join(" "), steps };
}

/** Write this week's write-up into Insights if it hasn't been. Returns whether one was added. */
export function writeWeekly(user: CurrentUser, now = new Date()) {
  const w = composeWeekly(user, now);
  const at = now.toISOString();
  const r = getDb()
    .insert(schema.insights)
    .values({
      id: newId("ins"),
      userId: user.id,
      kind: "week",
      title: w.title,
      body: w.body,
      stepsJson: JSON.stringify(w.steps),
      source: "weekly",
      date: localDate(now, getPreferences().timezone),
      dedupeKey: dedupeKey("week", w.title + " " + w.start),
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoNothing()
    .run();
  return r.changes > 0;
}

/** Hourly: record where each person's time went. */
export function recordTimeTick(now = new Date()) {
  let n = 0;
  for (const id of activeUserIds()) {
    const user = userById(id);
    if (!user || !can(user, BRIEF_CAP)) continue;
    try {
      recordTime(user, now);
      n++;
    } catch (e) {
      console.error("[jarvis] time recording failed", (e as Error).message.slice(0, 200));
    }
  }
  return n;
}

/** From Sunday 7 PM until the week ends: write each person's week up, once. */
export function weeklyTick(now = new Date()) {
  const tz = getPreferences().timezone;
  const today = localDate(now, tz);
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (dow !== WEEKLY_AT.day || localMinutes(now, tz) < WEEKLY_AT.minutes) return 0;
  let n = 0;
  for (const id of activeUserIds()) {
    const user = userById(id);
    if (!user || !can(user, BRIEF_CAP)) continue;
    try {
      recordTime(user, now);
      if (writeWeekly(user, now)) n++;
    } catch (e) {
      console.error("[jarvis] weekly write-up failed", (e as Error).message.slice(0, 200));
    }
  }
  return n;
}
