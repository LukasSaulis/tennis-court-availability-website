import { MAX_BOOKING_DAYS } from "./availability.ts";

export const WEATHER_INTERVAL = 30 * 60_000;
export const FORECAST_DAYS = MAX_BOOKING_DAYS;

// Offsets are relative to the start of the slot's London hour. Open-Meteo
// timestamps precipitation totals and probabilities at the end of that hour.
export const HOURLY_FIELDS = {
  temperature: { name: "apparent_temperature", unit: "°C", offset: 0, min: -100, max: 100 },
  rain: { name: "precipitation_probability", unit: "%", offset: 1, min: 0, max: 100 },
  precipitation: { name: "precipitation", unit: "mm", offset: 1, min: 0, max: Infinity },
  wind: { name: "wind_speed_10m", unit: "km/h", offset: 0, min: 0, max: Infinity },
} as const;
export type Metric = keyof typeof HOURLY_FIELDS;
export const METRICS = Object.keys(HOURLY_FIELDS) as Metric[];

export type Reading = number | null;
export function validReading(metric: Metric, value: unknown): value is number {
  const { min, max } = HOURLY_FIELDS[metric];
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export type Forecast = Record<Metric, Reading[]> & {
  // Unix seconds, with hourly values indexed by elapsed hours (including DST changes).
  start: number;
  sunrise: number[];
  sunset: number[];
  updatedAt: number;
  partial: boolean;
  cached?: boolean;
};

export type WeatherSnapshot = {
  // Older snapshots predate the list of requested hourly fields.
  hourly?: string;
  attemptedAt: number;
  updatedAt: number | null;
  forecasts: Record<string, Forecast>;
};
