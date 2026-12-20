import { MAX_BOOKING_DAYS } from "./availability.ts";

export const WEATHER_INTERVAL = 30 * 60_000;
export const FORECAST_DAYS = MAX_BOOKING_DAYS;

export type Reading = number | null;
export type Forecast = {
  // Unix seconds, with hourly values indexed by elapsed hours (including DST changes).
  start: number;
  temperature: Reading[];
  rain: Reading[];
  sunrise: number[];
  sunset: number[];
  updatedAt: number;
  partial: boolean;
  cached?: boolean;
};

export type WeatherSnapshot = {
  attemptedAt: number;
  updatedAt: number | null;
  forecasts: Record<string, Forecast>;
};
