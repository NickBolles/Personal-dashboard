/**
 * What it's like outside, for the sky on Home (docs/brief.md "The sky"): the weather Home Assistant
 * reports and today's sunrise and sunset. Pure: no fetches, no keys. Sunrise and sunset are worked
 * out here from a location the household already gave Atlas (Home Assistant's own, or a saved place
 * called Home), so nothing about where they live leaves Atlas.
 */

export type OutsideWeather = {
  /** Home Assistant's condition word ("sunny", "partlycloudy", "clear-night"…) */
  condition: string;
  /** rounded to a whole degree, in `unit` */
  temperature: number | null;
  unit: string;
};

export type Outside = {
  weather?: OutsideWeather;
  /** today's (local) sunrise and sunset, ISO; absent where the sun doesn't rise or set that day */
  sunrise?: string;
  sunset?: string;
};

const RAD = Math.PI / 180;
const J2000 = 2451545.0;
const DAY_MS = 86_400_000;
const UNIX_JD = 2440587.5;

/**
 * Sunrise and sunset for a calendar day at a place (the "sunrise equation", good to a minute or two
 * away from the poles). `date` is YYYY-MM-DD; longitude is east-positive. Null where the sun stays
 * up or down all day.
 */
export function sunTimes(date: string, lat: number, lng: number): { sunrise: Date; sunset: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  // Julian date at 0h UTC of that day; n counts days since J2000.0 to that day's noon.
  const jd0 = Date.UTC(y, m - 1, d) / DAY_MS + UNIX_JD;
  const n = Math.ceil(jd0 - J2000 + 0.0008);
  const jStar = n - lng / 360;
  const M = (((357.5291 + 0.98560028 * jStar) % 360) + 360) % 360;
  const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const transit = J2000 + jStar + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * lambda * RAD);
  const sinDec = Math.sin(lambda * RAD) * Math.sin(23.4397 * RAD);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosW = (Math.sin(-0.833 * RAD) - Math.sin(lat * RAD) * sinDec) / (Math.cos(lat * RAD) * cosDec);
  if (!Number.isFinite(cosW) || cosW < -1 || cosW > 1) return null;
  const w = Math.acos(cosW) / RAD;
  const at = (j: number) => new Date(Math.round((j - UNIX_JD) * DAY_MS));
  return { sunrise: at(transit - w / 360), sunset: at(transit + w / 360) };
}

/** Home Assistant weather conditions, in a few plain words. Unknown ones are shown as Home Assistant wrote them, de-hyphenated. */
const CONDITION: Record<string, string> = {
  "clear-night": "clear",
  cloudy: "cloudy",
  exceptional: "unusual weather",
  fog: "foggy",
  hail: "hail",
  lightning: "lightning",
  "lightning-rainy": "thunderstorms",
  partlycloudy: "partly cloudy",
  pouring: "pouring",
  rainy: "rain",
  snowy: "snow",
  "snowy-rainy": "sleet",
  sunny: "sunny",
  windy: "windy",
  "windy-variant": "windy and cloudy",
};

export const conditionWords = (condition: string) => CONDITION[condition] ?? condition.replace(/[-_]+/g, " ").trim();

/** "48° and sunny", "Partly cloudy" without a temperature. */
export function weatherLine(w: OutsideWeather): string {
  const words = conditionWords(w.condition);
  if (w.temperature === null) return words.charAt(0).toUpperCase() + words.slice(1);
  return `${w.temperature}° and ${words}`;
}

type HaLikeState = { entity_id: string; state: string; attributes: Record<string, unknown> };

/**
 * The household's weather from Home Assistant states: the configured entity when there is one, else the
 * first `weather.*` entity. Nothing when there is no weather entity or it isn't reporting.
 */
export function weatherFromStates(states: HaLikeState[], preferred?: string): OutsideWeather | undefined {
  const all = states.filter((s) => s.entity_id.startsWith("weather.")).sort((a, b) => a.entity_id.localeCompare(b.entity_id));
  const s = (preferred ? all.find((x) => x.entity_id === preferred) : undefined) ?? all[0];
  if (!s || s.state === "unavailable" || s.state === "unknown" || !s.state) return undefined;
  const t = Number(s.attributes.temperature);
  const unit = typeof s.attributes.temperature_unit === "string" ? s.attributes.temperature_unit : "";
  return { condition: s.state.slice(0, 40), temperature: Number.isFinite(t) ? Math.round(t) : null, unit: unit.slice(0, 8) };
}
