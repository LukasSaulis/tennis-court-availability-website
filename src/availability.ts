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
export function slotWindow(dateISO: string, mode: ScanMode): SlotWindow {
  if (mode === "test") return TEST_SCAN;
  const weekday = new Date(dateISO + "T00:00:00Z").getUTCDay();
  const startTime = mode === "working" && weekday >= 1 && weekday <= 5 ? "18:00" : "00:00";
  return { startTime, endTime: "24:00" };
}

export function includesStartTime(window: SlotWindow, time: string) {
  return time >= window.startTime && time <= window.endTime;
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
