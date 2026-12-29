import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { includesStartTime, type GridResponse, type ScanMode } from "../availability";
import { londonTime } from "../london";
import { METRICS } from "../weather";
import { forecastView } from "./forecast";
import { metricLabels } from "./weatherValues";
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

function SolarIcon({ sunrise }: { sunrise: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 18h20M5 21h14M6 18a6 6 0 0 1 12 0M4 10l2 2m14-2-2 2M12 9V2" />
      <path d={sunrise ? "m9 5 3-3 3 3" : "m9 6 3 3 3-3"} />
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
  const days = useMemo(() => bookingDays(today, mode), [today, mode]);
  const times = useMemo(() => bookingTimes(data?.slots ?? []), [data?.slots]);
  const { conditions, tableStyle } = useMemo(() => {
    // Give each metric one track shared by every cell. Long venue ranges
    // can widen the scrollable table without shrinking individual readings.
    const widths = METRICS.map(() => 1);
    const conditions = times.map(time => days.map(({ date }) => {
      const readings = weather.hour(date, time);
      readings.forEach(({ lower, text }, i) => {
        widths[i] = Math.max(widths[i], text.length + (lower ? lower.text.length + 1 : 0));
      });
      return readings;
    }));
    const tableStyle = {
      "--reading-tracks": widths.map(width => width + "ch").join(" "),
      "--reading-width": widths.reduce((sum, width) => sum + width, 0) + "ch",
      "--day-count": days.length,
    } as CSSProperties;
    return { conditions, tableStyle };
  }, [weather, days, times]);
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
        <table style={tableStyle}>
          <thead>
            <tr>
              <th scope="col" aria-label="Time in London" />
              {days.map(day => {
                const sun = weather.solar(day.date);
                return (
                  <th scope="col" key={day.date}>
                    <time dateTime={day.date}>{day.label}</time>
                    <div className="solar">
                      <span aria-label="Sunrise"><SolarIcon sunrise />{sun.sunrise ?? "—"}</span>
                      <span aria-label="Sunset"><SolarIcon sunrise={false} />{sun.sunset ?? "—"}</span>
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
                {days.map(({ date, label, window }, dayIndex) => {
                  const key = date + time;
                  const slot = slots.get(key);
                  const outside = !window || !includesStartTime(window, time);
                  const past = date === today && time < currentTime;
                  const state = outside ? "outside" : past ? "past" : loading ? "loading"
                    : slot?.count ? "available" : error || failedDates.has(date) ? "failed"
                    : slot?.status === "booked" ? "booked" : "unknown";
                  return (
                    <td key={key} className={state + (highlights.has(key) ? " favourite" : "")}
                      aria-description={outside ? "Not scanned" : undefined}>
                      <div className="conditions">
                        {conditions[i][dayIndex].map(({ metric, text, colour, lower }) => (
                          <span key={metric} data-colour={colour}
                            aria-label={`${metricLabels[metric]} ${lower ? lower.text + "–" : ""}${text}`}>
                            {lower && <span data-colour={lower.colour}>{lower.text}–</span>}{text}
                          </span>
                        ))}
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
