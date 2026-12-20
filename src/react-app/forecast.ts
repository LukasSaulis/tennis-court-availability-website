import { londonTime } from "../london.ts";
import { locations, VENUE_COORDINATES } from "../locations.ts";
import { FORECAST_DAYS, WEATHER_INTERVAL, type Forecast, type WeatherSnapshot } from "../weather.ts";

function validTime(ms: number) {
  return Number.isSafeInteger(ms) && ms > 0 && Number.isFinite(new Date(ms).valueOf());
}

function range(values: number[], unit: string) {
  if (!values.length) return "—";
  const low = Math.round(Math.min(...values));
  const high = Math.round(Math.max(...values));
  return (low === high ? low : low + "–" + high) + unit;
}

// Build the time index once for each distinct forecast start. Repeated autumn
// clock hours have no unique match for a wall-clock booking and stay unknown.
function indexHours(forecast: Forecast) {
  const index = new Map<string, number>();
  for (let i = 0; i < forecast.temperature.length; i++) {
    const { date, time } = londonTime((forecast.start + i * 3600) * 1000);
    const key = date + time.slice(0, 2);
    index.set(key, index.has(key) ? -1 : i);
  }
  return index;
}

export function forecastView(snapshot: WeatherSnapshot | null, venueIds: string[]) {
  const keys = venueIds.length
    ? new Set(venueIds.map(id => VENUE_COORDINATES[id]?.join(",")))
    : new Set(locations.keys());
  const indexes = new Map<number, Map<string, number>>();
  const sites: { forecast: Forecast; index: Map<string, number> }[] = [];
  const dawn = new Map<string, string>();
  const dusk = new Map<string, string>();
  const solarTimes = new Map<number, ReturnType<typeof londonTime>>();
  const collect = (values: number[], times: Map<string, string>, latest: boolean) => {
    for (const seconds of values) {
      if (!Number.isSafeInteger(seconds) || !validTime(seconds * 1000)) continue;
      if (!solarTimes.has(seconds)) solarTimes.set(seconds, londonTime(seconds * 1000));
      const { date, time } = solarTimes.get(seconds)!;
      const prior = times.get(date);
      if (!prior || (latest ? time > prior : time < prior)) times.set(date, time);
    }
  };

  for (const key of keys) {
    const f = snapshot?.forecasts[key];
    if (!f || !Number.isSafeInteger(f.start) || f.start % 3600 || !validTime(f.updatedAt) ||
        !validTime(f.start * 1000) || !validTime((f.start + FORECAST_DAYS * 86400) * 1000) ||
        !Array.isArray(f.temperature) || !Array.isArray(f.rain) ||
        f.temperature.length > FORECAST_DAYS * 24 || f.rain.length > FORECAST_DAYS * 24) continue;
    if (!indexes.has(f.start)) indexes.set(f.start, indexHours(f));
    sites.push({ forecast: f, index: indexes.get(f.start)! });
    // Shared daylight across the chosen courts.
    if (Array.isArray(f.sunrise)) collect(f.sunrise, dawn, true);
    if (Array.isArray(f.sunset)) collect(f.sunset, dusk, false);
  }

  return {
    count: sites.length,
    updatedAt: sites.length ? Math.max(...sites.map(s => s.forecast.updatedAt)) : null,
    partial: sites.length !== keys.size || sites.some(s => s.forecast.partial),
    stale(now: number) {
      return sites.some(({ forecast }) => forecast.cached || forecast.updatedAt < snapshot!.attemptedAt ||
        now - forecast.updatedAt > WEATHER_INTERVAL + 5 * 60_000);
    },
    solar(date: string) {
      return { sunrise: dawn.get(date), sunset: dusk.get(date) };
    },
    hour(date: string, time: string) {
      const temperatures: number[] = [];
      const rain: number[] = [];
      for (const { forecast, index } of sites) {
        const i = index.get(date + time.slice(0, 2));
        if (i === undefined || i < 0) continue;
        const t = forecast.temperature[i];
        // Open-Meteo's probability at 11:00 covers the preceding hour, 10:00–11:00.
        const p = forecast.rain[i + 1];
        if (typeof t === "number" && t >= -100 && t <= 100) temperatures.push(t);
        if (typeof p === "number" && p >= 0 && p <= 100) rain.push(p);
      }
      return { temperature: range(temperatures, "°C"), rain: range(rain, "%") };
    },
  };
}
