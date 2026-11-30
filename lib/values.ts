/**
 * Values, life balance and commitments (docs/values.md): what the person values and how much, where their
 * time went against that, and the weekly targets they keep. Client-safe: types and request schemas.
 */
import { z } from "zod";

export type LifeValue = {
  id: string;
  lifeArea: string;
  statement: string;
  /** 0–100; they add up to 100 */
  weight: number;
  source: "atlas" | "import";
  calendars: string[];
  keywords: string[];
  countsWorkouts: boolean;
};

export type ValuesView = { values: LifeValue[] };

const words = z.array(z.string().trim().min(1).max(80)).max(20).default([]);

export const valueInputSchema = z
  .object({
    lifeArea: z.string().trim().min(1).max(60),
    statement: z.string().trim().max(400).default(""),
    weight: z.number().int().min(0).max(100),
    calendars: words,
    keywords: words,
    countsWorkouts: z.boolean().default(false),
  })
  .strict();
export type ValueInput = z.input<typeof valueInputSchema>;

/**
 * The whole list, replacing what was there. `source: "import"` marks it as brought in from a Life Progress
 * export (the same shape), so it can be told apart from what was set here.
 */
export const valuesPutSchema = z
  .object({
    values: z.array(valueInputSchema).max(12),
    source: z.enum(["atlas", "import"]).default("atlas"),
  })
  .strict()
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    for (const [i, x] of v.values.entries()) {
      const k = x.lifeArea.toLowerCase();
      if (seen.has(k)) ctx.addIssue({ code: "custom", path: ["values", i, "lifeArea"], message: `${x.lifeArea} is listed twice` });
      seen.add(k);
    }
    const sum = v.values.reduce((a, x) => a + x.weight, 0);
    if (v.values.length && sum !== 100) ctx.addIssue({ code: "custom", path: ["values"], message: `The weights add up to ${sum}, not 100` });
  });
export type ValuesPut = z.input<typeof valuesPutSchema>;

// --- Balance (GET /api/balance) ---

export const BALANCE_PERIODS = ["week", "4w"] as const;
export type BalancePeriod = (typeof BALANCE_PERIODS)[number];

export type BalanceArea = {
  lifeArea: string;
  minutes: number;
  /** percent of the sorted time; the shares add up to 100 when any time was sorted */
  share: number;
  weight: number;
  /** share minus weight: below zero gets less time than it's worth to you */
  gap: number;
};

export type BalanceView = {
  period: BalancePeriod;
  start: string;
  end: string;
  areas: BalanceArea[];
  /** minutes sorted into an area, and minutes no rule matched (left out of the shares) */
  sortedMinutes: number;
  unsortedMinutes: number;
  /** the calendars with the most unsorted time, to help write a rule */
  unsortedCalendars: { calendar: string; minutes: number }[];
  /** 100 minus half the summed gaps; null without values or sorted time */
  alignment: number | null;
  /** the area furthest from its weight, in a sentence */
  biggestGap: { lifeArea: string; gap: number; text: string } | null;
};

// --- Commitments ---

export const COUNTED_BY = ["manual", "workouts", "calendar"] as const;
export type CountedBy = (typeof COUNTED_BY)[number];

export const COUNTED_BY_LABEL: Record<CountedBy, string> = {
  manual: "Ticked by hand",
  workouts: "Finished workouts",
  calendar: "Calendar events that match",
};

export type CommitmentView = {
  id: string;
  title: string;
  lifeArea: string | null;
  targetPerWeek: number;
  countedBy: CountedBy;
  match: string | null;
  /** this week */
  count: number;
  /** the local day the count reached the target this week, if it has */
  reachedOn: string | null;
  /** manual: the days of this week ticked */
  checked: string[];
};

export type CommitmentList = { start: string; today: string; commitments: CommitmentView[] };

const commitmentFields = {
  title: z.string().trim().min(1).max(120),
  lifeArea: z.string().trim().max(60).nullable().optional(),
  targetPerWeek: z.number().int().min(1).max(21),
  countedBy: z.enum(COUNTED_BY).default("manual"),
  match: z.string().trim().max(80).nullable().optional(),
};
const needsMatch = (v: { countedBy?: CountedBy; match?: string | null }) => v.countedBy !== "calendar" || !!v.match?.trim();

export const commitmentCreateSchema = z
  .object(commitmentFields)
  .strict()
  .refine(needsMatch, { message: "Say which words a calendar event's title has", path: ["match"] });
export type CommitmentCreate = z.input<typeof commitmentCreateSchema>;

export const commitmentPatchSchema = z
  .object({
    ...commitmentFields,
    title: commitmentFields.title.optional(),
    targetPerWeek: commitmentFields.targetPerWeek.optional(),
    countedBy: z.enum(COUNTED_BY).optional(),
    archived: z.boolean().optional(),
  })
  .strict();
export type CommitmentPatch = z.input<typeof commitmentPatchSchema>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
export const commitmentCheckSchema = z.object({ day, done: z.boolean() }).strict();
export type CommitmentCheck = z.infer<typeof commitmentCheckSchema>;
