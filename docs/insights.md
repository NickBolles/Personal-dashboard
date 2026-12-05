# Insights

Owner plan 2026-11-29 ("Atlas build plan: Home sky and Insights", steps 3 and 4). What the brief noticed about the person, kept as rows, so a card can be archived, put off until tomorrow or turned into tasks, and so a decision on one device takes the card (and its glow in Home's sky) away on every device.

## Where insights come from

Every saved brief (AI or rules, `saveBuiltBrief` in `server/brief/index.ts`) hands its insight, idea and callout cards to `insightsFromBrief` (`server/insights/store.ts`). Reading the list also takes in today's brief, so one built before this existed shows up too.

| Brief card | Insight kind | Label       |
| ---------- | ------------ | ----------- |
| insight    | `noticed`    | Noticed     |
| idea       | `idea`       | Idea        |
| callout    | `take`       | Honest take |

The Sunday write-up of the week is an insight too, kind `week` ("Your week"); see docs/values.md.

- **One row per thing:** the dedupe key is the kind plus the title, lowercased with punctuation and spacing folded. A rebuilt brief updates a card that is still waiting (newer wording and steps, and which brief and card it points at). One the person archived or acted on never comes back, even when tomorrow's brief says it again; one put off with Later keeps its snooze.
- Nothing here calls a model. The cards were already checked when the brief was built (cards about the person must cite an input that was sent).

## Archive, Later, Act

`POST /api/insights/:id` with `{action}`:

| Action    | What                                                                                                                                                                                                                         |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `archive` | gone for good                                                                                                                                                                                                                |
| `later`   | back tomorrow (the household's local day, Settings time zone)                                                                                                                                                                |
| `act`     | `{steps: [indexes]}`: each picked step of an idea becomes a task with status Ready, under the insight's area if it still exists, else under Miscellaneous. Needs `work.use`. Each task is recorded as an operation for Undo. |
| `reopen`  | Undo of any of the three: back to waiting; Act's tasks are undone too                                                                                                                                                        |

Every action offers Undo on screen for 8 seconds. The list updates at once and comes back if the save fails.

## On the brief

The "About you" carousel on the brief (and so on Home) reads the store: each waiting insight with Archive and Later under it, and a link to the Insights page ("See all, with your week"). Home's sky shows one glow per waiting insight; archiving removes it.

## The Insights page (`/insights`)

Needs `brief.use`; in the navigation as Insights.

- **This week** (Monday to today, local): four numbers. Done (with how many were added), workouts, nightly check-ins out of the days so far, and insights acted on out of those raised this week.
- **Life balance** and **Commitments** (docs/values.md): where your time went against what you value, and this week's commitments with their ticks.
- **For you:** the waiting insights as a stack, one card at a time. Drag the card left past 90px (or press Archive, or the left arrow with the card focused) to archive, right (Later, or the right arrow) to see it tomorrow. An idea's steps are checkboxes; "Add 2 to Ready" turns the picked ones into tasks.
- **Focus** (`lib/insights-ahead.ts`): unbroken time on the calendar this week, Monday to Friday, in hours. A working day's time between 8 and 6 that no event covers, in stretches of 90 minutes or more, counts; events titled as focus time ("Focus", "Deep work", "Heads down", "No meetings") protect time instead of breaking it, and are listed by life area (the values' calendars and keywords). Also: mornings with nothing before 10, out of the working days so far. Read from the time recorded for Life balance plus the cached calendars (the rest of today); days still to come are empty. With no calendar it says so. It measures room for deep work, not what was done in it.
- **Up next:** the Ready queue (nearest target date first, then the queue's order; the first five and how many in all, with `work.use`) and what is coming with a time over the next week (open dated to-dos and chores from Home's sources, and timed calendar events), soonest first.
- **Finished by day**, **Done and added, last 4 weeks**, **Open by area** (open tasks per area), **Workouts** per week (only with `workouts.use`) and **From your check-ins** (the nightly journal, only with `daily_compass.use`).
- Tasks count only settled work that is not under an archived area.

## Storage

Migration `drizzle/0052_insights.sql` (additive): `insights` (kind, title, body, steps, ask, area, which brief and card it came from, the local day it was raised, status `open | later | archived | acted`, snooze day, the tasks Act made with their operation ids, dedupe key unique per person).

## API

All routes need `brief.use`, go through `api()` and only touch the caller's own rows.

| Route                       | What                                                                         |
| --------------------------- | ---------------------------------------------------------------------------- |
| `GET /api/insights?status=` | `open` (default: waiting, including Later ones due today) or `all` (30 days) |
| `POST /api/insights/:id`    | `{action: archive, later, act or reopen, steps?}`                            |
| `GET /api/insights/week`    | this week's numbers and the charts on the Insights page                      |
| `GET /api/insights/ahead`   | Focus (unbroken calendar time this week) and Up next                         |

## Not yet

- Focus reads the calendar only; time actually spent on deep work (a timer, check-ins) isn't recorded yet.
- Android does not show Insights yet.
