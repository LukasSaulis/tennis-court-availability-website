import {
  AVAILABILITY_STREAM,
  type AvailabilityMessage,
  type GridResponse,
  type VenueScan,
} from "../availability.ts";

export async function readAvailability(
  response: Response,
  onVenue: (scan: VenueScan) => void
): Promise<GridResponse> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!response.headers.get("Content-Type")?.includes(AVAILABILITY_STREAM)) {
    return response.json();
  }
  if (!response.body) throw new Error("Missing availability response");

  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("The scan ended before the availability grid arrived.");

      // One network chunk can contain part of a message or several complete messages.
      const lines = (pending + value).split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        const message = JSON.parse(line) as AvailabilityMessage;
        if (message.type === "grid") return message.grid;
        onVenue(message);
      }
    }
  } finally {
    reader.releaseLock();
  }
}
