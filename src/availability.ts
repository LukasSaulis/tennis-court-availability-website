export const AVAILABILITY_STREAM = "application/x-ndjson";

export type Mode = "working" | "vacation";
export const DEFAULT_MODE: Mode = "working";

// The ISO date is already the London booking date. Keep its weekday independent
// of the machine's time zone and of British Summer Time.
export function earliestSlotTime(dateISO: string, mode: Mode): string {
  const weekday = new Date(dateISO + "T00:00:00Z").getUTCDay();
  return mode === "working" && weekday >= 1 && weekday <= 5 ? "18:00" : "00:00";
}

export type Day = { date: string; label: string };

export type AvailabilitySlot = {
  time: string;
  date: string;
  count: number;
};

export type SlotDetail = AvailabilitySlot & {
  venue_id: string;
  booking_url: string;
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
};

export type VenueScan = { type: "venue"; venue_id: string; status: ScanStatus };
export type AvailabilityMessage = VenueScan | { type: "grid"; grid: GridResponse };
