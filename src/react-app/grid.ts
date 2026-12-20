import {
  BOOKING_DAYS, TEST_SCAN, slotWindow,
  type AvailabilitySlot, type GridResponse, type ScanMode, type ScanStatus,
} from "../availability.ts";
import { addDaysToISO, calendarDays } from "../london.ts";

export function bookingDays(today: string, mode: ScanMode) {
  const testDate = addDaysToISO(today, TEST_SCAN.daysAhead);
  return calendarDays(today, BOOKING_DAYS).map(day => ({
    ...day,
    window: mode === "test" && day.date !== testDate ? null : slotWindow(day.date, mode),
  }));
}

export function bookingTimes(slots: AvailabilitySlot[]) {
  const times = new Set<string>();
  for (let hour = 8; hour <= 22; hour++) {
    times.add(String(hour).padStart(2, "0") + ":00");
  }
  // Keep fractional starts within the displayed hours.
  for (const slot of slots) {
    if (slot.time >= "08:00" && slot.time <= "22:00") times.add(slot.time);
  }
  return [...times].sort();
}

function minutes(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

export function sunlightStyle(time: string, nextTime: string | undefined, sunrise?: string, sunset?: string) {
  if (!sunrise || !sunset) return;
  const start = minutes(time);
  const end = nextTime ? minutes(nextTime) : start + 60;
  const rise = minutes(sunrise);
  const set = minutes(sunset);
  const middle = (start + end) / 2;
  // Each row shows its slice of a continuous gradient. Stops outside 0–100%
  // let a transition span adjoining rows, including short booking intervals.
  const at = (minute: number) => ((minute - start) * 100 / (end - start)) + "%";
  const fade = 40;
  return {
    backgroundImage: `linear-gradient(
      var(--night) ${at(rise - fade)}, var(--glow) ${at(rise)}, var(--day) ${at(rise + fade)},
      var(--day) ${at(set - fade)}, var(--glow) ${at(set)}, var(--night) ${at(set + fade)}
    )`,
    color: middle >= rise - 15 && middle <= set + 15 ? "var(--night)" : "var(--day)",
  };
}

export function validateGrid(grid: GridResponse, venueIds: string[]): GridResponse {
  if (!Array.isArray(grid?.days) || !Array.isArray(grid.slots) || !grid.venue_scan_status ||
      typeof grid.generated_at !== "string" || !Number.isFinite(Date.parse(grid.generated_at))) {
    throw new Error("Invalid availability response");
  }
  const dates = new Set(grid.days.map(day => day?.date).filter(date =>
    typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)));
  const statuses: Record<string, ScanStatus> = {};
  for (const id of venueIds) {
    const status = grid.venue_scan_status[id];
    if (status === "success" || status === "failed") statuses[id] = status;
  }
  const valid = (s: AvailabilitySlot) => s && dates.has(s.date) && typeof s.time === "string" &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(s.time) && Number.isSafeInteger(s.count) && s.count >= 0;
  const failedDates = Array.isArray(grid.failed_dates)
    ? grid.failed_dates.filter(date => dates.has(date)) : undefined;
  const details = Array.isArray(grid.venue_slots) ? grid.venue_slots.filter(s =>
    valid(s) && !s.stale && s.count > 0 && venueIds.includes(s.venue_id) &&
    typeof s.booking_url === "string" && /^https:\/\//i.test(s.booking_url)) : [];
  const confirmed = new Set(details.map(s => s.date + s.time));
  const slots = grid.slots.filter(s => {
    if (!valid(s) || s.count > venueIds.length) return false;
    if (s.count > 0) return (s.status === undefined || s.status === "available") &&
      (venueIds.some(id => statuses[id] === "success") ||
       (s.status === "available" && failedDates && confirmed.has(s.date + s.time)));
    if (s.status === "unknown") return true;
    return s.status === "booked" && venueIds.length > 0 && !confirmed.has(s.date + s.time) &&
      !failedDates?.includes(s.date) && venueIds.every(id => statuses[id] === "success" ||
        (statuses[id] === "failed" && !!failedDates?.length));
  });
  return { ...grid, slots, venue_slots: details, venue_scan_status: statuses, failed_dates: failedDates };
}
