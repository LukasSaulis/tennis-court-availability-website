import assert from "node:assert/strict";
import test from "node:test";
import { AVAILABILITY_STREAM } from "../src/availability.ts";
import { readAvailability } from "../src/react-app/readAvailability.ts";
import worker from "../src/worker/index.ts";

function scan(venues, days = 1, accept = "application/json", mode) {
  const url = new URL(`https://test.local/api/availability?venues=${venues}&days=${days}`);
  if (mode) url.searchParams.set("mode", mode);
  return worker.fetch(new Request(url, { headers: { Accept: accept } }));
}

function courtPage(status, times = ["6pm"]) {
  return new Response(times.map((time) => `<tr><th class="time">${time}</th>
    <td><span class="button ${status}">Court 1<span class="price"></span></span></td></tr>`).join(""));
}

test("Working defaults to 18:00 on London weekdays and keeps the entire weekend", async (t) => {
  // Thursday in UTC, Friday in London.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-02T23:30:00Z") });
  t.mock.method(globalThis, "fetch", async () => courtPage("available", ["9am", "5:59pm", "6pm", "8pm"]));
  const grid = await readAvailability(await scan("st_johns_park", 4, AVAILABILITY_STREAM), () => {});
  const dates = ["2026-07-03", "2026-07-04", "2026-07-05", "2026-07-06"];
  assert.deepEqual(grid.days.map((day) => day.date), dates);
  for (const [index, date] of dates.entries()) {
    const times = index === 1 || index === 2 ? ["09:00", "17:59", "18:00", "20:00"] : ["18:00", "20:00"];
    for (const rows of [grid.slots, grid.venue_slots]) {
      assert.deepEqual(rows.filter((row) => row.date === date).map((row) => row.time), times);
    }
  }
});

test("a morning-only weekday still scans successfully and remains cached for Vacation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-06T07:00:00Z") });
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response("09:00 - 10:00\n1 space available"));
  const venue = "islington_tennis_centre_indoors";
  const working = await (await scan(venue, 1, "application/json", "working")).json();
  assert.equal(working.venue_scan_status[venue], "success");
  assert.deepEqual(working.slots, []);
  assert.deepEqual(working.venue_slots, []);
  const vacation = await (await scan(venue, 1, "application/json", "vacation")).json();
  assert.equal(vacation.venue_slots[0].time, "09:00");
  assert.equal(upstream.mock.callCount(), 1);
});

test("ClubSpark starts stay aligned to their booking intervals across the cutoff", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-14T10:00:00Z") });
  const Sessions = [
    { Category: 0, StartTime: 17 * 60 + 30, EndTime: 19 * 60, Interval: 30 },
    { Category: 0, StartTime: 17 * 60 + 45, EndTime: 19 * 60 + 45, Interval: 60 },
  ];
  t.mock.method(globalThis, "fetch", async () => Response.json({ Resources: [{ Name: "Court 1", Days: [{ Sessions }] }] }));
  const working = await (await scan("west_ham_park")).json();
  assert.deepEqual(working.slots.map((slot) => slot.time), ["18:00", "18:30", "18:45"]);
  const vacation = await (await scan("west_ham_park", 1, "application/json", "vacation")).json();
  assert.deepEqual(vacation.slots.map((slot) => slot.time), ["17:30", "17:45", "18:00", "18:30", "18:45"]);
});

test("weekday slot details before 18:00 skip upstream requests only in Working mode", async (t) => {
  const upstream = t.mock.method(globalThis, "fetch", async () => courtPage("available", ["5:59pm", "6pm"]));
  async function details(date, time, mode) {
    const request = new Request(`https://test.local/api/slot-details?venues=st_johns_park&date=${date}&time=${time}&mode=${mode}`);
    const result = await (await worker.fetch(request)).json();
    return result.venues.length;
  }
  assert.equal(await details("2026-12-14", "17:59", "working"), 0);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal(await details("2026-12-14", "18:00", "working"), 1);
  assert.equal(await details("2026-12-14", "17:59", "vacation"), 1);
  assert.equal(await details("2026-12-13", "17:59", "working"), 1);
  assert.equal(upstream.mock.callCount(), 3);
});

test("reports each venue before the grid and distinguishes booked from failed", { timeout: 3000 }, async (t) => {
  t.mock.method(console, "warn", () => {});
  const second = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.includes("wapping-gardens")) return courtPage("booked");
    await second.promise;
    return new Response("Service unavailable", { status: 503 });
  });

  const response = await scan("wapping_gardens,st_johns_park", 1, AVAILABILITY_STREAM);
  const updates = [];
  const grid = await readAvailability(response, (update) => {
    updates.push(update);
    second.resolve();
  });
  assert.deepEqual(updates, [
    { type: "venue", venue_id: "wapping_gardens", status: "success" },
    { type: "venue", venue_id: "st_johns_park", status: "failed" },
  ]);
  assert.deepEqual(grid.venue_scan_status, { wapping_gardens: "success", st_johns_park: "failed" });
  assert.equal(grid.slots[0].count, 0);
  assert.deepEqual(grid.venue_slots, []);
});

test("one failed date marks a scan incomplete while keeping slots from successful dates", async (t) => {
  t.mock.method(console, "warn", () => {});
  let firstUrl;
  const upstream = t.mock.method(globalThis, "fetch", async (url) => {
    firstUrl ??= url;
    if (url === firstUrl) throw new Error("Network error");
    return courtPage("available");
  });

  const grid = await (await scan("st_johns_park", 2)).json();
  assert.equal(upstream.mock.callCount(), 4);
  assert.equal(grid.venue_scan_status.st_johns_park, "failed");
  assert.equal(grid.venue_slots.length, 1);
  assert.equal(grid.venue_slots[0].date, grid.days[1].date);
});

test("a recovered retry is successful even when the booking window excludes later dates", async (t) => {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++attempts === 1) return new Response("broken page");
    return Response.json({ Resources: [{ Name: "Court 1", Days: [{ Sessions: [] }] }] });
  });
  const grid = await readAvailability(await scan("west_ham_park", 8), assert.fail);
  assert.equal(attempts, 3);
  assert.equal(grid.venue_scan_status.west_ham_park, "success");
  assert.deepEqual(grid.venue_slots, []);
});

test("an invalid ClubSpark payload is a failed scan even with HTTP 200", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Unavailable" }));
  const grid = await (await scan("west_ham_park")).json();
  assert.equal(grid.venue_scan_status.west_ham_park, "failed");
});

test("stale cached availability is preserved but the failed rescan is reported", async (t) => {
  t.mock.method(console, "warn", () => {});
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response("18:00 - 19:00\n1 space available"));
  const first = await (await scan("britannia_leisure_centre")).json();
  assert.equal(first.venue_scan_status.britannia_leisure_centre, "success");
  assert.equal(first.venue_slots.length, 1);
  clock.mock.mockImplementation(() => now + 180_000);
  upstream.mock.mockImplementation(async () => new Response("Missing schedule"));
  const second = await (await scan("britannia_leisure_centre")).json();
  assert.equal(second.venue_scan_status.britannia_leisure_centre, "failed");
  assert.deepEqual(second.venue_slots, first.venue_slots);
});

test("split status messages survive an interrupted stream", async () => {
  const body = new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      controller.enqueue(encoder.encode('{"type":"venue","venue_'));
      controller.enqueue(encoder.encode('id":"st_johns_park","status":"success"}\n'));
      controller.close();
    },
  });
  const updates = [];
  const response = new Response(body, { headers: { "Content-Type": AVAILABILITY_STREAM } });
  await assert.rejects(readAvailability(response, (event) => updates.push(event)), /scan ended/);
  assert.deepEqual(updates, [{ type: "venue", venue_id: "st_johns_park", status: "success" }]);
});
