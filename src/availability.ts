export const AVAILABILITY_STREAM = "application/x-ndjson";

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
