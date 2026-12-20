import { useEffect, useState } from "react";
import { WEATHER_INTERVAL, type WeatherSnapshot } from "../weather";

// This reads only the server's shared snapshot. Court settings and scans never
// enter the effect, and the scheduled Worker runs even when every tab is closed.
export function useWeather() {
  const [snapshot, setSnapshot] = useState<WeatherSnapshot | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let etag: string | null = null;
    async function readCache() {
      let retry = false;
      try {
        const response = await fetch("/api/weather", {
          headers: etag ? { "If-None-Match": etag } : {},
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
          cache: "no-store",
        });
        if (response.status !== 304) {
          if (!response.ok) throw new Error("Weather cache unavailable");
          const next: WeatherSnapshot = await response.json();
          if (!Number.isFinite(next?.attemptedAt) || !next.forecasts || typeof next.forecasts !== "object" ||
              Array.isArray(next.forecasts)) throw new Error("Invalid weather cache");
          if (controller.signal.aborted) return;
          etag = response.headers.get("ETag");
          setSnapshot(next);
        }
        setFailed(false);
      } catch {
        if (controller.signal.aborted) return;
        setFailed(true);
        retry = true;
      }
      // Pick up each cron result a minute after the half hour.
      const nextRead = WEATHER_INTERVAL - ((Date.now() - 60_000) % WEATHER_INTERVAL);
      timer = window.setTimeout(readCache, retry ? Math.min(nextRead, 300_000) : nextRead);
    }
    timer = window.setTimeout(readCache, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, []);
  return { snapshot, failed };
}
