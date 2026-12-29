import { londonTime } from "../london.ts";
import {
  FORECAST_DAYS, HOURLY_FIELDS, METRICS, WEATHER_INTERVAL, type WeatherSnapshot,
} from "../weather.ts";
import { weatherValue } from "./weatherValues.ts";

function validTime(ms: number) {
  return Number.isSafeInteger(ms) && ms > 0 && Number.isFinite(new Date(ms).valueOf());
}

// Build the time index once per forecast. Repeated autumn
// clock hours have no unique match for a wall-clock booking and stay unknown.
function indexHours(start: number) {
  const index = new Map<string, number>();
  for (let i = 0; i < FORECAST_DAYS * 24; i++) {
    const { date, time } = londonTime((start + i * 3600) * 1000);
    const key = date + time.slice(0, 2);
    index.set(key, index.has(key) ? -1 : i);
  }
  return index;
}

function solarTimes(values?: number[]) {
  const times = new Map<string, string>();
  if (Array.isArray(values)) {
    for (const seconds of values) {
      if (!Number.isSafeInteger(seconds) || !validTime(seconds * 1000)) continue;
      const { date, time } = londonTime(seconds * 1000);
      times.set(date, time);
    }
  }
  return times;
}

export function forecastView(snapshot: WeatherSnapshot | null) {
  const f = snapshot?.forecast;
  const forecast = f && Number.isSafeInteger(f.start) && f.start % 3600 === 0 && validTime(f.updatedAt) &&
    validTime(f.start * 1000) && validTime((f.start + FORECAST_DAYS * 86400) * 1000) &&
    METRICS.some(metric => Array.isArray(f[metric])) ? f : null;
  const index = forecast ? indexHours(forecast.start) : null;
  const dawn = solarTimes(forecast?.sunrise);
  const dusk = solarTimes(forecast?.sunset);

  return {
    count: forecast ? 1 : 0,
    updatedAt: forecast?.updatedAt ?? null,
    partial: !forecast || forecast.partial || METRICS.some(metric => !Array.isArray(forecast[metric])),
    stale(now: number) {
      return !!forecast && (forecast.cached || forecast.updatedAt < snapshot!.attemptedAt ||
        now - forecast.updatedAt > WEATHER_INTERVAL + 5 * 60_000);
    },
    solar(date: string) {
      return { sunrise: dawn.get(date), sunset: dusk.get(date) };
    },
    hour(date: string, time: string) {
      const i = index?.get(date + time.slice(0, 2));
      // At 10:00 pick instantaneous temperature/wind at 10:00 and the
      // probability and accumulation covering 10:00–11:00, stamped 11:00.
      return METRICS.map(metric => {
        const readings = forecast?.[metric];
        const value = i !== undefined && i >= 0 && Array.isArray(readings)
          ? readings[i + HOURLY_FIELDS[metric].offset] : null;
        return weatherValue(metric, value);
      });
    },
  };
}
