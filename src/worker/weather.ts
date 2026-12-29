import { locations } from "../locations.ts";
import { LONDON_TIME_ZONE } from "../london.ts";
import {
  FORECAST_DAYS, HOURLY_FIELDS, METRICS, WEATHER_INTERVAL, validReading,
  type Forecast, type WeatherSnapshot,
} from "../weather.ts";

const BATCH_SIZE = 24;
const TIMEOUT_MS = 15_000;
const HOURS = FORECAST_DAYS * 24;
const HOURLY = METRICS.map(metric => HOURLY_FIELDS[metric].name).join(",");

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function reading(value: unknown, low: number, high: number) {
  return typeof value === "number" && value >= low && value <= high ? value : null;
}

function parseLocation(raw: unknown, key: string, now: number, previous?: Forecast): Forecast | undefined {
  if (!record(raw) || !record(raw.hourly)) return;
  const [lat, lon] = locations.get(key)!;
  // Open-Meteo returns the centre of a nearby model cell, not the exact input point.
  if (reading(raw.latitude, lat - 0.15, lat + 0.15) === null ||
      reading(raw.longitude, lon - 0.2, lon + 0.2) === null) return;
  const time = array(raw.hourly.time);
  const start = time[0];
  if (typeof start !== "number" || !Number.isInteger(start) || start % 3600 ||
      start * 1000 > now + 3600_000 || now - start * 1000 > 26 * 3600_000) return;
  const units = record(raw.hourly_units) ? raw.hourly_units : {};
  const daily = record(raw.daily) ? raw.daily : {};
  const sun = (values: unknown) => array(values).filter((v): v is number =>
    typeof v === "number" && v >= start && v < start + HOURS * 3600
  ).slice(0, FORECAST_DAYS);
  const forecast: Forecast = {
    start, temperature: [], rain: [], precipitation: [], wind: [],
    sunrise: sun(daily.sunrise), sunset: sun(daily.sunset),
    updatedAt: now, partial: false,
  };
  let received = false;
  for (const metric of METRICS) {
    const { name, unit, offset } = HOURLY_FIELDS[metric];
    const values = units[name] === undefined || units[name] === unit ? array(raw.hourly[name]) : [];
    for (let i = 0; i < HOURS; i++) {
      const timestamp = start + i * 3600;
      const value = values[i];
      // Only accept hourly accumulations. A total in mm over one hour is
      // numerically the mean rate in mm/h, even across London clock changes.
      const hourly = !offset || i === 0 || time[i - 1] === timestamp - 3600;
      if (hourly && time[i] === timestamp && validReading(metric, value)) {
        received ||= timestamp * 1000 >= now - 3600_000;
        forecast[metric].push(value);
      } else {
        forecast.partial = true;
        // Match cached values by instant across midnight and tolerate older
        // snapshots that only contain temperature and rain probability.
        const oldIndex = previous ? (timestamp - previous.start) / 3600 : -1;
        const old = previous?.[metric]?.[oldIndex];
        if (old != null) forecast.cached = true;
        forecast[metric].push(old ?? null);
      }
    }
  }
  if (!received) return;
  for (const field of ["sunrise", "sunset"] as const) {
    if (forecast[field].length < FORECAST_DAYS) forecast.partial = true;
    // Sunrise and sunset in London always fall on the same UTC and local date.
    const day = (seconds: number) => Math.floor(seconds / 86400);
    const freshDays = new Set(forecast[field].map(day));
    for (const seconds of previous?.[field] ?? []) {
      if (seconds >= start && seconds < start + HOURS * 3600 && !freshDays.has(day(seconds))) {
        forecast[field].push(seconds);
        forecast.cached = true;
      }
    }
  }
  return forecast;
}

async function fetchBatch(keys: string[], snapshot: WeatherSnapshot) {
  const points = keys.map(key => locations.get(key)!);
  const params = new URLSearchParams({
    latitude: points.map(p => p[0]).join(","),
    longitude: points.map(p => p[1]).join(","),
    hourly: HOURLY,
    daily: "sunrise,sunset",
    forecast_days: String(FORECAST_DAYS),
    timezone: LONDON_TIME_ZONE,
    timeformat: "unixtime",
    temperature_unit: "celsius",
    precipitation_unit: "mm",
    wind_speed_unit: "kmh",
  });
  const response = await fetch("https://api.open-meteo.com/v1/forecast?" + params, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Open-Meteo HTTP ${response.status}`);
  const body: unknown = await response.json();
  const list = Array.isArray(body) ? body : [body];
  // Locations are returned in request order. Never shift a shorter response onto other venues.
  if (list.length !== keys.length) throw new Error("Incomplete Open-Meteo location list");
  for (const [i, key] of keys.entries()) {
    const next = parseLocation(list[i], key, snapshot.attemptedAt, snapshot.forecasts[key]);
    if (next) {
      snapshot.forecasts[key] = next;
      snapshot.updatedAt = snapshot.attemptedAt;
    }
  }
}

export async function refreshForecasts(previous?: WeatherSnapshot): Promise<WeatherSnapshot> {
  const snapshot: WeatherSnapshot = {
    hourly: HOURLY, attemptedAt: Date.now(), updatedAt: previous?.updatedAt ?? null,
    forecasts: { ...previous?.forecasts },
  };
  const keys = [...locations.keys()];
  const batches = [];
  for (let i = 0; i < keys.length; i += BATCH_SIZE) {
    batches.push(fetchBatch(keys.slice(i, i + BATCH_SIZE), snapshot));
  }
  const results = await Promise.allSettled(batches);
  for (const result of results) {
    if (result.status === "rejected") console.warn("Weather batch failed", result.reason);
  }
  return snapshot;
}

// One named SQLite Durable Object owns the persisted snapshot across all Worker isolates.
export class WeatherCache {
  private state: DurableObjectState;
  private snapshot?: WeatherSnapshot;
  private pending?: Promise<void>;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async refreshIfDue() {
    const storage = this.state.storage;
    this.snapshot ??= await storage.get<WeatherSnapshot>("snapshot");
    const now = Date.now();
    const period = now - now % WEATHER_INTERVAL;
    // Upgrade an older query immediately. Keep its valid readings as fallback
    // and record the attempt even on failure so repeated reads can't retry it.
    if (this.snapshot?.hourly !== HOURLY || this.snapshot.attemptedAt < period) {
      const next = await refreshForecasts(this.snapshot);
      await storage.put("snapshot", next);
      this.snapshot = next;
    }
    // Cron normally moves this alarm forward before it fires. In wrangler dev
    // or after a missed trigger, the alarm keeps the same half-hour cadence.
    await storage.setAlarm(period + WEATHER_INTERVAL + 30_000);
  }

  private sync() {
    return this.pending ??= this.refreshIfDue().finally(() => { this.pending = undefined; });
  }

  async alarm() {
    await this.sync();
  }

  async fetch(request: Request) {
    const scheduled = request.method === "POST";
    if (!this.snapshot || scheduled || this.pending) await this.sync();
    if (scheduled) return new Response(null, { status: 204 });
    const etag = `"${HOURLY}-${this.snapshot!.attemptedAt}"`;
    const headers = { "Cache-Control": "no-cache", ETag: etag };
    return request.headers.get("If-None-Match") === etag
      ? new Response(null, { status: 304, headers })
      : Response.json(this.snapshot, { headers });
  }
}
