# Values, life balance and commitments

Owner plan 2026-11-29 ("Atlas build plan: Home sky and Insights", steps 5 and 6). Say what you value, see where your time actually went, keep a few weekly commitments, and get a short write-up of the week every Sunday evening.

## Values (Settings → Values)

Each value is a life area (free text, like "Family" or "Health") with a weight; the weights add up to 100. A value also says which time belongs to it:

- **Calendars that count here:** events on a calendar with this name (any case) go to this area.
- **Words in an event's title:** otherwise, an event whose title has one of these words goes here (the first value that matches wins).
- **Workouts count here:** one area at most takes the workouts.

Time no rule matched is listed under the editor so a calendar or word can be added for it. Saving checks every row has a name, no name is listed twice and the weights add up to 100.

**Import from Life Progress:** paste the same shape as JSON (`{"values": [...]}`); it is saved as `source: "import"`. There is no Notion or n8n hook yet.

## Where time went

Every hour (`time_allocation` job) and whenever the balance is read, the visible calendar (the same events Home shows, `visibleEvents`) and finished workouts are written to `time_allocation`:

- Events are cut at local midnight and at now, so only time already spent counts. All-day events, events with no end and anything over 12 hours are left out.
- A workout counts 45 minutes on its day (sessions have no duration yet).
- An event that is gone from the calendar is removed for the days the calendar still covers; a deleted workout is removed.
- The life area is worked out when the balance is read, not stored, so changing a rule re-sorts past weeks too.

## Life balance (on `/insights`)

This week (Monday to today) or the last 4 weeks:

- **Share** of sorted time per area (largest remainder, so it adds up to 100) beside its **weight**; the gap is share minus weight.
- **Alignment:** 100 minus half the sum of the gaps, never below 0.
- **Biggest gap**, as a sentence: "Family is 40% of what you value but got 13% of your time this week."
- **Time counted** and how much was unsorted, with a link to Settings → Values.

## Commitments (on `/insights`)

Up to 20 things with a target per week, counted one of three ways:

| Counted by | How                                                             |
| ---------- | --------------------------------------------------------------- |
| `manual`   | tick the days you did it (Monday up to today)                   |
| `workouts` | each day with a finished workout                                |
| `calendar` | each day with a past event whose title has the words in `match` |

A commitment is **kept** on the day its count reaches the target. That day Home's sky shows an **aurora** with one mark per kept commitment ("Commitment kept", "3 of 3 this week", linking to the commitments on Insights). Archive takes a commitment off the list; its ticks stay.

## The Sunday write-up

At 7pm local on Sunday (`weekly_write_up` job, checked every 10 minutes) each person with `brief.use` gets one insight of kind `week` ("Your week"), titled "The week of Jun 15". No model is called; it says in a few sentences how many tasks were finished, workouts, commitments kept, the biggest gap and how many nightly check-ins there were. Its steps (up to 4) are "Make room for X next week" for each commitment missed, and "Block an hour for Y next week" for the area furthest under its weight; Act turns them into tasks like any idea. It is written once per week (dedupe key), shows in Insights and the brief's "About you", and glows in the sky until archived.

## Storage

Migration `drizzle/0053_values_commitments.sql` (additive): `life_values` (one row per area per person), `time_allocation` (per source, ref and day), `commitments` and `commitment_checks`.

## API

All routes need `brief.use`, go through `api()` and only touch the caller's own rows.

| Route                              | What                                               |
| ---------------------------------- | -------------------------------------------------- |
| `GET /api/values`                  | values                                             |
| `PUT /api/values`                  | `{values, source}`: replaces the whole list        |
| `GET /api/balance?period=week\|4w` | the balance                                        |
| `GET /api/commitments`             | this week's commitments with counts                |
| `POST /api/commitments`            | add one                                            |
| `PATCH /api/commitments/:id`       | change or archive (`{archived: true}`)             |
| `POST /api/commitments/:id/check`  | `{day, done}` for a manual one, a day of this week |

## Not yet

- Deep focus time, sleep and screen time are not counted.
- Values are edited under Settings, not a "You" page.
- Android does not show any of this yet.
