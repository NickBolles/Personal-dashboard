/**
 * Insights (docs/insights.md): what the brief noticed about the person, kept as rows so a card can be
 * archived, put off until tomorrow, or turned into tasks, and so archiving on one device removes it (and
 * its glow in Home's sky) everywhere. Client-safe: types, labels and the request schemas.
 */
import { z } from "zod";
import type { BriefBlockKind } from "@/lib/brief";

/**
 * noticed: something it saw in what you do. idea: small things worth trying. take: where what you do and what
 * you value drift apart. week: the Sunday write-up of the week (docs/values.md).
 */
export const INSIGHT_KINDS = ["noticed", "idea", "take", "week"] as const;
export type InsightKind = (typeof INSIGHT_KINDS)[number];

export const INSIGHT_KIND_LABEL: Record<InsightKind, string> = { noticed: "Noticed", idea: "Idea", take: "Honest take", week: "Your week" };

/** The brief's card kinds that become insights. */
export const INSIGHT_FROM_BLOCK: Partial<Record<BriefBlockKind, InsightKind>> = { insight: "noticed", idea: "idea", callout: "take" };

export const INSIGHT_STATUSES = ["open", "later", "archived", "acted"] as const;
export type InsightStatus = (typeof INSIGHT_STATUSES)[number];

export type InsightView = {
  id: string;
  kind: InsightKind;
  title: string;
  body: string;
  steps: string[];
  ask?: string;
  status: InsightStatus;
  /** the local day it was first raised */
  date: string;
  /** where it came from, for thumbs (the brief's feedback on `block:<blockId>`) */
  briefId: string | null;
  blockId: string | null;
  /** Later: back on this day */
  snoozeUntil?: string;
  /** tasks Act made */
  acted: { itemId: string }[];
  createdAt: string;
};

export type InsightList = { insights: InsightView[]; today: string };

export const INSIGHT_ACTIONS = ["archive", "later", "act", "reopen"] as const;
export type InsightAction = (typeof INSIGHT_ACTIONS)[number];

/** Archive, Later, Act (the step indexes picked) or Reopen (Undo of any of them). */
export const insightActionSchema = z
  .object({
    action: z.enum(INSIGHT_ACTIONS),
    steps: z.array(z.number().int().min(0).max(9)).max(10).optional(),
  })
  .strict()
  .refine((v) => v.action !== "act" || (v.steps?.length ?? 0) > 0, { message: "Pick at least one step", path: ["steps"] });
export type InsightActionInput = z.infer<typeof insightActionSchema>;

export type InsightActionResult = { insight: InsightView; created: { id: string; title: string }[] };

// --- The week (GET /api/insights/week) ---

export type InsightWeek = {
  /** Monday of the week, and today (local) */
  start: string;
  today: string;
  numbers: {
    done: number;
    added: number;
    workouts: number;
    checkins: number;
    /** days of this week so far (the check-ins are out of these) */
    days: number;
  };
  /** finished tasks per day, Monday to Sunday (days still to come are null) */
  byDay: { date: string; label: string; done: number | null }[];
  /** finished and added per week, oldest first; the last is this week */
  flow: { start: string; done: number; added: number }[];
  /** open tasks per area */
  openByArea: { id: string; title: string; color: string | null; open: number }[];
  /** workouts per week, oldest first (null when Workouts isn't available) */
  workouts: { start: string; sessions: number }[] | null;
  /** what the nightly check-ins said this week */
  checkins: { date: string; summary?: string; priorities: string[]; tomorrow?: string }[];
  /** how this week's insights went */
  insights: { raised: number; acted: number; archived: number; open: number };
};
