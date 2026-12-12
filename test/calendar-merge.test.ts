import { describe, expect, it } from "vitest";
import { mergeCalendarEvents, uidForms } from "@/lib/calendar-merge";
import type { CalendarEvent } from "@/lib/contracts";

const START = "2026-12-11T18:00:00.000Z";
const END = "2026-12-11T19:00:00.000Z";

const sky = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "skylight:900745",
  title: "Swim lessons",
  startsAt: START,
  endsAt: END,
  allDay: false,
  source: "skylight",
  externalUid: "65i30abcdef",
  skylight: { eventId: "900745", editable: true, calendarId: "family@group.calendar.google.com", uid: "65i30abcdef", provider: "google" },
  ...over,
});

const ha = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "ha:calendar.family:65i30abcdef@google.com:",
  title: "Swim lessons",
  startsAt: START,
  endsAt: END,
  allDay: false,
  calendar: "calendar.family",
  source: "home_assistant",
  externalUid: "65i30abcdef@google.com",
  ...over,
});

describe("mergeCalendarEvents", () => {
  it("folds Home Assistant's copy of a Skylight-synced Google event into one row, keeping both provenances", () => {
    const out = mergeCalendarEvents([sky()], [ha()]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      id: "skylight:900745",
      source: "skylight",
      externalUid: "65i30abcdef",
      skylight: { eventId: "900745", calendarId: "family@group.calendar.google.com", uid: "65i30abcdef", provider: "google" },
      alsoFrom: [
        { source: "home_assistant", id: "ha:calendar.family:65i30abcdef@google.com:", calendar: "calendar.family", externalUid: "65i30abcdef@google.com" },
      ],
    });
  });

  it("drops an exact repeat of the same occurrence id", () => {
    const out = mergeCalendarEvents([sky({ externalUid: undefined }), sky({ externalUid: undefined })], [ha({ externalUid: undefined, id: "ha:x" })]);
    expect(out.map((e) => e.id)).toEqual(["skylight:900745", "ha:x"]);
  });

  it("keeps occurrences that share a row id but not an interval (HA series without recurrence ids)", () => {
    const week1 = ha({ id: "ha:cal:uid:", externalUid: undefined });
    const week2 = ha({ id: "ha:cal:uid:", externalUid: undefined, startsAt: "2026-12-18T18:00:00.000Z", endsAt: "2026-12-18T19:00:00.000Z" });
    expect(mergeCalendarEvents([week1, week2, week1])).toHaveLength(2);
  });

  it("never merges on title and time alone", () => {
    // Same title and interval, no uid on one side: two rows.
    expect(mergeCalendarEvents([sky({ externalUid: undefined })], [ha()])).toHaveLength(2);
    expect(mergeCalendarEvents([sky()], [ha({ externalUid: undefined })])).toHaveLength(2);
    // Same title and interval, different uids: two rows.
    expect(mergeCalendarEvents([sky()], [ha({ externalUid: "zzz999@google.com" })])).toHaveLength(2);
  });

  it("needs the same interval too: other occurrences of a recurring event stay apart", () => {
    expect(mergeCalendarEvents([sky()], [ha({ startsAt: "2026-12-18T18:00:00.000Z", endsAt: "2026-12-18T19:00:00.000Z" })])).toHaveLength(2);
    expect(mergeCalendarEvents([sky()], [ha({ endsAt: "2026-12-11T19:30:00.000Z" })])).toHaveLength(2);
    expect(mergeCalendarEvents([sky()], [ha({ allDay: true, startsAt: "2026-12-11", endsAt: "2026-12-12" })])).toHaveLength(2);
  });

  it("matches a recurring occurrence id from Skylight against Home Assistant's iCalUID at the same interval", () => {
    const occurrence = sky({ externalUid: "65i30abcdef_20261211T180000Z" });
    const out = mergeCalendarEvents([occurrence], [ha({ recurrenceId: "20261211T180000Z" })]);
    expect(out).toHaveLength(1);
    expect(out[0]!.alsoFrom).toHaveLength(1);
  });

  it("keeps two occurrences of one series moved onto the same interval apart (different recurrence ids)", () => {
    const a = ha({ id: "ha:cal:a", recurrenceId: "20261204T180000Z" });
    const b = ha({ id: "ha:cal:b", recurrenceId: "20261211T180000Z" });
    expect(mergeCalendarEvents([a, b])).toHaveLength(2);
    // Skylight's copy (no recurrence id) folds into the first; the second occurrence stays its own row.
    const out = mergeCalendarEvents([sky()], [a, b]);
    expect(out.map((e) => e.id)).toEqual(["skylight:900745", "ha:cal:b"]);
    // The same occurrence from two calendars still folds.
    expect(mergeCalendarEvents([a], [ha({ id: "ha:other:a", recurrenceId: "20261204T180000Z" })])).toHaveLength(1);
    // Two Skylight occurrences of one series moved onto one interval stay two.
    const s1 = sky({ id: "skylight:s1", externalUid: "series_20261204T180000Z" });
    const s2 = sky({ id: "skylight:s2", externalUid: "series_20261211T180000Z" });
    expect(mergeCalendarEvents([s1, s2])).toHaveLength(2);
  });

  it("compares instants, not strings, and keeps all-day dates by day", () => {
    expect(mergeCalendarEvents([sky()], [ha({ startsAt: "2026-12-11T12:00:00-06:00", endsAt: "2026-12-11T13:00:00-06:00" })])).toHaveLength(1);
    const allDaySky = sky({ allDay: true, startsAt: "2026-12-11", endsAt: "2026-12-12" });
    expect(mergeCalendarEvents([allDaySky], [ha({ allDay: true, startsAt: "2026-12-11", endsAt: "2026-12-12" })])).toHaveLength(1);
  });

  it("keeps the order of the first source and tolerates missing lists", () => {
    const later = ha({ id: "ha:later", externalUid: "later@google.com", startsAt: "2026-12-12T18:00:00.000Z", endsAt: undefined });
    expect(mergeCalendarEvents(undefined, [sky()], undefined, [ha(), later]).map((e) => e.id)).toEqual(["skylight:900745", "ha:later"]);
  });
});

describe("uidForms", () => {
  it("knows the Google iCalUID suffix and occurrence ids", () => {
    expect(uidForms("abc@google.com")).toEqual(["abc@google.com", "abc"]);
    expect(uidForms("abc_20261211T180000Z")).toEqual(["abc_20261211T180000Z", "abc"]);
    expect(uidForms("abc_20261211")).toEqual(["abc_20261211", "abc"]);
    expect(uidForms("  ")).toEqual([]);
    expect(uidForms(undefined)).toEqual([]);
  });
});
