import { useEffect, useMemo, useState } from "react";
import { includesStartTime, type GridResponse, type ScanMode } from "../availability";
import { londonTime } from "../london";
import { forecastView } from "./forecast";
import { bookingDays, bookingTimes, sunlightStyle } from "./grid";
import { useWeather } from "./useWeather";
import "./AvailabilityTable.css";

type Props = {
  mode: ScanMode;
  venueIds: string[];
  data: GridResponse | null;
  loading: boolean;
  error: string | null;
  openSlot: (date: string, time: string, count: number) => void;
};

const labels = {
  past: "Past", loading: "Loading…", failed: "Unknown",
  unknown: "Unknown", booked: "Booked", available: "Available",
};

function Icon({ name }: { name: "temperature" | "rain" | "rise" | "set" }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {name === "temperature" ? <path d="M14.5 13.5V5a2.5 2.5 0 0 0-5 0v8.5a4.5 4.5 0 1 0 5 0ZM12 10v8m0 0h.01" />
        : name === "rain" ? <path d="M5 15a4.4 4.4 0 0 1 .4-8.6A6.3 6.3 0 0 1 17 7a4 4 0 0 1 2 7.8M9 14l-2 4m7-4-3 7m8-4-1 2" />
        : <><path d="M2 18h20M5 21h14M6 18a6 6 0 0 1 12 0M4 10l2 2m14-2-2 2M12 9V2" />
          <path d={name === "rise" ? "m9 5 3-3 3 3" : "m9 6 3 3 3-3"} /></>}
    </svg>
  );
}

export function AvailabilityTable({ mode, venueIds, data, loading, error, openSlot }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(clock);
  }, []);
  const { snapshot, failed } = useWeather();
  const weather = useMemo(() => forecastView(snapshot, venueIds), [snapshot, venueIds]);
  const { date: today, time: currentTime } = londonTime(now);
  const days = bookingDays(today, mode);
  const times = bookingTimes(data?.slots ?? []);
  const slots = new Map(data?.slots.map(s => [s.date + s.time, s]));
  const highlights = new Set(data?.venue_slots.filter(s => s.venue_id === "st_johns_park")
    .map(s => s.date + s.time));
  const hasFailures = venueIds.some(id => data?.venue_scan_status[id] === "failed");
  const failedDates = new Set(data?.failed_dates ?? (hasFailures ? days.map(d => d.date) : []));
  const weatherWarning = !snapshot && !failed ? null : !weather.count ? "Weather unavailable"
    : failed || weather.stale(now) ? "Stale forecast" : weather.partial ? "Partial forecast" : null;

  const scanStatus = !venueIds.length ? "No matching venues" : loading ? "Scanning courts…"
    : error || hasFailures ? null
    : !data ? "Waiting for refresh"
    : !data.slots.some(s => s.count || s.status === "booked") ? "No confirmed availability data" : "Court availability";
  const { sunrise, sunset } = weather.solar(today);

  return (
    <section className="availability" aria-label="Court availability">
      {(scanStatus || weatherWarning) && (
        <div className="grid-summary" role="status">
          {scanStatus && <strong>{scanStatus}</strong>}
          {weatherWarning && <span className="warning">{weatherWarning}</span>}
        </div>
      )}
      <div className="grid-scroll" tabIndex={0} role="region" aria-label="Hourly court availability and weather">
        <table>
          <thead>
            <tr>
              <th scope="col" aria-label="Time in London" />
              {days.map(day => {
                const sun = weather.solar(day.date);
                return (
                  <th scope="col" key={day.date}>
                    <time dateTime={day.date}>{day.label}</time>
                    <div className="solar">
                      <span aria-label="Sunrise"><Icon name="rise" />{sun.sunrise ?? "—"}</span>
                      <span aria-label="Sunset"><Icon name="set" />{sun.sunset ?? "—"}</span>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {times.map((time, i) => (
              <tr key={time}>
                <th scope="row" style={sunlightStyle(time, times[i + 1], sunrise, sunset)}>{time}</th>
                {days.map(({ date, label, window }) => {
                  const key = date + time;
                  const slot = slots.get(key);
                  const conditions = weather.hour(date, time);
                  const outside = !window || !includesStartTime(window, time);
                  const past = date === today && time < currentTime;
                  const state = outside ? "outside" : past ? "past" : loading ? "loading"
                    : slot?.count ? "available" : error || failedDates.has(date) ? "failed"
                    : slot?.status === "booked" ? "booked" : "unknown";
                  return (
                    <td key={key} className={state + (highlights.has(key) ? " favourite" : "")}
                      aria-description={outside ? "Not scanned" : undefined}>
                      <div className="conditions">
                        <span aria-label={`Feels like ${conditions.temperature}`}>
                          <Icon name="temperature" />{conditions.temperature}
                        </span>
                        <span aria-label={`Precipitation probability ${conditions.rain}`}>
                          <Icon name="rain" />{conditions.rain}
                        </span>
                      </div>
                      {state === "available" && slot ? (
                        <button type="button" onClick={() => openSlot(date, time, slot.count)}
                          aria-label={`${label} ${time}, ${slot.count} available ${slot.count === 1 ? "venue" : "venues"}`}>
                          <b>{slot.count > 9 ? "10+" : slot.count}</b>
                          {slot.count === 1 ? "venue" : "venues"}
                        </button>
                      ) : state !== "outside" && (
                        <span className="cell-label">
                          {state === "failed" && <span aria-label="Scan failed">!</span>}
                          {labels[state]}
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
