import assert from "node:assert/strict";
import test from "node:test";
import { AVAILABILITY_STREAM } from "../src/availability.ts";
import { readAvailability } from "../src/react-app/readAvailability.ts";
import worker from "../src/worker/index.ts";

function scan(venues, days = 1, accept = "application/json") {
  const url = `https://test.local/api/availability?venues=${venues}&days=${days}`;
  return worker.fetch(new Request(url, { headers: { Accept: accept } }));
}

function courtPage(status) {
  return new Response(`<tr><th class="time">9am</th>
    <td><span class="button ${status}">Court 1<span class="price"></span></span></td></tr>`);
}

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
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response("09:00 - 10:00\n1 space available"));
  const first = await (await scan("britannia_leisure_centre")).json();
  assert.equal(first.venue_scan_status.britannia_leisure_centre, "success");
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
