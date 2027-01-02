import { addDaysToISO, type londonTime } from "./london.ts";

export const AVAILABILITY_STREAM = "application/x-ndjson";
export const BOOKING_DAYS = 8;
export const MAX_BOOKING_DAYS = 14;

export type Mode = "working" | "vacation";
export const DEFAULT_MODE: Mode = "working";
export type ScanMode = Mode | "test";
export const TEST_SCAN = {
  venueId: "barley_lane_rec_ground",
  daysAhead: 2,
  startTime: "10:00",
  endTime: "20:00",
} as const;

export type SlotWindow = { startTime: string; endTime: string };

// The ISO date is already the London booking date. Keep its weekday independent
// of the machine's time zone and of British Summer Time.
export function slotWindow(dateISO: string, mode: ScanMode, now: ReturnType<typeof londonTime>): SlotWindow | null {
  if (mode === "test") return dateISO === addDaysToISO(now.date, TEST_SCAN.daysAhead) ? TEST_SCAN : null;
  if (dateISO < now.date) return null;
  // Skip the entire hour in progress, including any remaining fractional starts.
  const nextHour = dateISO === now.date ? Number(now.time.slice(0, 2)) + 1 : 0;
  if (nextHour >= 24) return null;
  const weekday = new Date(dateISO + "T00:00:00Z").getUTCDay();
  const earliestHour = mode === "working" && weekday >= 1 && weekday <= 5 ? 18 : 0;
  const startTime = String(Math.max(nextHour, earliestHour)).padStart(2, "0") + ":00";
  return { startTime, endTime: "24:00" };
}

export function includesStartTime(window: SlotWindow | null, time: string) {
  return !!window && time >= window.startTime && time <= window.endTime;
}

export type Day = { date: string; label: string };

export type AvailabilitySlot = {
  time: string;
  date: string;
  count: number;
  status?: "available" | "booked" | "unknown";
};

export type SlotDetail = AvailabilitySlot & {
  venue_id: string;
  booking_url: string;
  courts?: { court: string; endDate: string; endTime: string; price: number | null }[];
  stale?: boolean;
};

export type SlotDetailsResponse = {
  generated_at: string;
  date: string;
  time: string;
  venues: SlotDetail[];
};

export type ScanStatus = "success" | "failed";

export type GridResponse = {
  generated_at: string;
  days: Day[];
  slots: AvailabilitySlot[];
  venue_slots: SlotDetail[];
  venue_scan_status: Record<string, ScanStatus>;
  failed_dates?: string[];
};

export type VenueScan = { type: "venue"; venue_id: string; status: ScanStatus };
export type AvailabilityMessage = VenueScan | { type: "grid"; grid: GridResponse };
