import "server-only";
import type { CurrentUser } from "@/server/auth";
import { cachedSource, scopeResult } from "@/server/sources";
import { listSavedPlaces } from "@/server/workflows/runs";
import { sunTimes, type Outside } from "@/lib/outside";

/**
 * What the sky on Home shows about outside: Home Assistant's weather and today's sunrise and sunset
 * (worked out in the adapter from Home Assistant's own location). Without that, sunset comes from a
 * saved place called Home. Read from the cache and the database only: no fetch, no key, no model.
 */
export function outsideFor(user: CurrentUser, today: string, now = new Date()): Outside | undefined {
  const r = scopeResult(user, cachedSource("home_assistant", now));
  const ha = r?.data?.extra?.outside as (Outside & { date?: string }) | undefined;
  const fresh = ha && ha.date === today ? ha : undefined;
  const out: Outside = {
    ...(fresh?.weather ? { weather: fresh.weather } : {}),
    ...(fresh?.sunrise && fresh.sunset ? { sunrise: fresh.sunrise, sunset: fresh.sunset } : {}),
  };
  if (!out.sunset) {
    const home = listSavedPlaces(user.id).find((p) => p.label.trim().toLowerCase() === "home" && p.lat !== null && p.lng !== null);
    const sun = home ? sunTimes(today, home.lat!, home.lng!) : null;
    if (sun) Object.assign(out, { sunrise: sun.sunrise.toISOString(), sunset: sun.sunset.toISOString() });
  }
  return out.weather || out.sunset ? out : undefined;
}
