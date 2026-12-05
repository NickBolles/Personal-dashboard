import { describe, expect, it } from "vitest";
import { conditionWords, sunTimes, weatherFromStates, weatherLine } from "./outside";

const near = (a: Date, iso: string, minutes = 3) => expect(Math.abs(a.getTime() - Date.parse(iso)) / 60_000).toBeLessThanOrEqual(minutes);

describe("sunTimes", () => {
  it("matches published times in Wisconsin, winter and summer", () => {
    // Sun Prairie, WI: sunrise 7:04 and sunset 4:25 PM CST on Nov 27; 5:17 AM and 8:41 PM CDT on Jun 21.
    const nov = sunTimes("2026-11-27", 43.18, -89.21)!;
    near(nov.sunrise, "2026-11-27T13:04:00Z");
    near(nov.sunset, "2026-11-27T22:25:00Z");
    const jun = sunTimes("2026-06-21", 43.18, -89.21)!;
    near(jun.sunrise, "2026-06-21T10:17:00Z");
    near(jun.sunset, "2026-06-22T01:41:00Z");
  });

  it("works east of Greenwich too", () => {
    // Greenwich at the March equinox: about 6:03 AM and 6:12 PM GMT.
    const r = sunTimes("2026-03-20", 51.48, 0)!;
    near(r.sunrise, "2026-03-20T06:03:00Z");
    near(r.sunset, "2026-03-20T18:12:00Z");
  });

  it("is null in polar night and for nonsense input", () => {
    expect(sunTimes("2026-12-21", 70, 20)).toBeNull();
    expect(sunTimes("2026-06-21", 80, 20)).toBeNull();
    expect(sunTimes("not a date", 43, -89)).toBeNull();
    expect(sunTimes("2026-06-21", 95, -89)).toBeNull();
  });
});

describe("weather", () => {
  const st = (entity_id: string, state: string, attributes: Record<string, unknown> = {}) => ({ entity_id, state, attributes });

  it("reads the first weather entity, rounded", () => {
    const w = weatherFromStates([
      st("light.kitchen", "on"),
      st("weather.zz", "rainy", { temperature: 40 }),
      st("weather.home", "sunny", { temperature: 47.6, temperature_unit: "°F" }),
    ]);
    expect(w).toEqual({ condition: "sunny", temperature: 48, unit: "°F" });
    expect(weatherLine(w!)).toBe("48° and sunny");
  });

  it("prefers the configured entity", () => {
    const w = weatherFromStates([st("weather.home", "sunny", { temperature: 50 }), st("weather.porch", "snowy", { temperature: 28 })], "weather.porch");
    expect(w?.condition).toBe("snowy");
  });

  it("shows nothing for a missing or silent entity", () => {
    expect(weatherFromStates([st("sensor.t", "3")])).toBeUndefined();
    expect(weatherFromStates([st("weather.home", "unavailable")])).toBeUndefined();
  });

  it("says the condition in plain words, without a temperature when there is none", () => {
    expect(conditionWords("partlycloudy")).toBe("partly cloudy");
    expect(conditionWords("clear-night")).toBe("clear");
    expect(conditionWords("some-new_thing")).toBe("some new thing");
    expect(weatherLine({ condition: "fog", temperature: null, unit: "" })).toBe("Foggy");
  });
});
