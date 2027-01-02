import assert from "node:assert/strict";
import test from "node:test";
import { AVAILABILITY_STREAM } from "../src/availability.ts";
import { readAvailability } from "../src/react-app/readAvailability.ts";
import { bookingDays, bookingTimes, sunlightStyle, validateGrid } from "../src/react-app/grid.ts";
import worker from "../src/worker/index.ts";

function scan(venues, days = 1, accept = "application/json", mode, env) {
  const url = new URL(`https://test.local/api/availability?test=no&venues=${venues}&days=${days}`);
  if (mode) url.searchParams.set("mode", mode);
  return worker.fetch(new Request(url, { headers: { Accept: accept } }), env);
}

function cachedCourts(t, venues) {
  const fetch = t.mock.fn(async () => Response.json({ syncedAt: Date.now(), venues }));
  return { COURTSIDE: { idFromName: id => id, get: () => ({ fetch }) }, fetch };
}

function oneCourt(dates, times, status = "available") {
  return dates.flatMap(date => times.map(time => ({ date, time, status, court: "Court 1", price: 5 })));
}

function mockStJohnsPark(t, dates) {
  const times = Array.from({ length: 13 }, (_, i) => String(9 + i).padStart(2, "0") + ":00");
  return cachedCourts(t, { st_johns_park: { courtCount: 1, slots: oneCourt(dates, times) } });
}

test("Test defaults to St Johns Park only, two London calendar days ahead, overriding Working and venue filters", async (t) => {
  // Sunday night UTC is already Monday in London. Two days ahead crosses into July.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-28T23:30:00Z") });
  const env = mockStJohnsPark(t, ["2026-07-01"]);
  const upstream = t.mock.method(globalThis, "fetch", assert.fail);
  const request = new Request("https://test.local/api/availability?mode=working&venues=barley_lane_rec_ground,wapping_gardens&days=14", {
    headers: { Accept: AVAILABILITY_STREAM },
  });
  const progress = [];
  const grid = await readAvailability(await worker.fetch(request, env), (event) => progress.push(event));
  assert.deepEqual(progress, [{ type: "venue", venue_id: "st_johns_park", status: "success" }]);
  assert.deepEqual(grid.venue_scan_status, { st_johns_park: "success" });
  assert.deepEqual(grid.days.map((day) => day.date), ["2026-07-01"]);
  const expected = Array.from({ length: 11 }, (_, i) => `${10 + i}:00`);
  assert.deepEqual(grid.slots.map((slot) => slot.time), expected);
  assert.deepEqual(grid.venue_slots.map((slot) => slot.time), expected);
  assert.ok(grid.venue_slots.every((slot) => slot.venue_id === "st_johns_park" && slot.date === "2026-07-01"));
  assert.equal(grid.venue_slots[0].booking_url, "https://tennistowerhamlets.com/book/courts/st-johns-park/2026-07-01#book");
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal(env.fetch.mock.callCount(), 1);
  assert.equal(env.fetch.mock.calls[0].arguments[0], "https://courtside/snapshot?from=2026-07-01&to=2026-07-01");
});

test("Test recalculates the target date each refresh and ignores Vacation and invalid venue selections", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-30T23:59:59Z") });
  const env = mockStJohnsPark(t, ["2027-01-01", "2027-01-02"]);
  const url = "https://test.local/api/availability?test=yes&mode=vacation&venues=unknown&days=8";
  const first = await (await worker.fetch(new Request(url), env)).json();
  assert.deepEqual(first.days.map((day) => day.date), ["2027-01-01"]);
  assert.equal(first.slots[0].time, "10:00");
  assert.equal(first.slots.at(-1).time, "20:00");
  t.mock.timers.tick(1000);
  const next = await (await worker.fetch(new Request(url), env)).json();
  assert.deepEqual(next.days.map((day) => day.date), ["2027-01-02"]);
  assert.equal(next.venue_slots[0].date, "2027-01-02");
});

test("Test slot details are restricted to the same venue, date and inclusive start times", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-14T12:00:00Z") });
  const env = mockStJohnsPark(t, ["2026-12-16"]);
  async function details(date, time) {
    const url = `https://test.local/api/slot-details?test=yes&venues=wapping_gardens&mode=working&date=${date}&time=${time}`;
    const result = await (await worker.fetch(new Request(url), env)).json();
    return result.venues.map((venue) => venue.venue_id);
  }
  assert.deepEqual(await details("2026-12-15", "18:00"), []);
  assert.deepEqual(await details("2026-12-16", "09:59"), []);
  assert.deepEqual(await details("2026-12-16", "20:01"), []);
  assert.equal(env.fetch.mock.callCount(), 0);
  assert.deepEqual(await details("2026-12-16", "10:00"), ["st_johns_park"]);
  assert.deepEqual(await details("2026-12-16", "20:00"), ["st_johns_park"]);
});

test("Working defaults to 18:00 on London weekdays and keeps the entire weekend", async (t) => {
  // Thursday in UTC, Friday in London.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-02T23:30:00Z") });
  const dates = ["2026-07-03", "2026-07-04", "2026-07-05", "2026-07-06"];
  const slots = oneCourt(dates, ["09:00", "17:59", "18:00", "20:00"]);
  const env = cachedCourts(t, { st_johns_park: { courtCount: 2, slots } });
  const grid = await readAvailability(await scan("st_johns_park", 4, AVAILABILITY_STREAM, undefined, env), () => {});
  assert.equal(env.fetch.mock.callCount(), 1);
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

test("weekday slot details before 18:00 skip snapshot reads only in Working mode", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-13T08:00Z") });
  const slots = oneCourt(["2026-12-13", "2026-12-14"], ["17:59", "18:00"]);
  const env = cachedCourts(t, { st_johns_park: { courtCount: 2, slots } });
  async function details(date, time, mode) {
    const request = new Request(`https://test.local/api/slot-details?test=no&venues=st_johns_park&date=${date}&time=${time}&mode=${mode}`);
    const result = await (await worker.fetch(request, env)).json();
    return result.venues.length;
  }
  assert.equal(await details("2026-12-14", "17:59", "working"), 0);
  assert.equal(env.fetch.mock.callCount(), 0);
  assert.equal(await details("2026-12-14", "18:00", "working"), 1);
  assert.equal(await details("2026-12-14", "17:59", "vacation"), 1);
  assert.equal(await details("2026-12-13", "17:59", "working"), 1);
  assert.equal(env.fetch.mock.callCount(), 3);
});

test("reports each venue before the grid and distinguishes booked from failed", { timeout: 3000 }, async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T08:00Z") });
  const slots = oneCourt(["2026-12-20"], ["18:00"], "booked");
  const env = cachedCourts(t, { wapping_gardens: { courtCount: 1, slots } });
  const response = await scan("wapping_gardens,st_johns_park", 1, AVAILABILITY_STREAM, undefined, env);
  const updates = [];
  const grid = await readAvailability(response, (update) => {
    updates.push(update);
  });
  assert.deepEqual(updates, [
    { type: "venue", venue_id: "wapping_gardens", status: "success" },
    { type: "venue", venue_id: "st_johns_park", status: "failed" },
  ]);
  assert.deepEqual(grid.venue_scan_status, { wapping_gardens: "success", st_johns_park: "failed" });
  assert.equal(env.fetch.mock.callCount(), 1);
  assert.equal(grid.slots[0].count, 0);
  assert.equal(grid.slots[0].status, "unknown");
  assert.deepEqual(grid.failed_dates, [grid.days[0].date]);
  assert.deepEqual(grid.venue_slots, []);
});

test("Working evenings count only the Tower Hamlets parks listing each start", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T11:59:40Z") });
  const tuesday = ["2027-01-05"];
  const venues = {
    bethnal_green_gardens: { courtCount: 4, slots: [] },
    king_edward_memorial_park: { courtCount: 2, slots: [] },
    poplar_recreation_ground: { courtCount: 2, slots: [] },
    ropemakers_fields: { courtCount: 2, slots: [] },
    st_johns_park: { courtCount: 2, slots: [
      ...oneCourt(tuesday, ["17:00", "18:00", "19:00", "20:00"], "booked"),
      ...oneCourt(tuesday, ["18:00", "19:00"], "booked").map(s => ({ ...s, court: "Court 2" })),
      ...oneCourt(tuesday, ["20:00"]).map(s => ({ ...s, court: "Court 2" })),
    ] },
    victoria_park: { courtCount: 4, slots: [] },
    wapping_gardens: { courtCount: 1, slots: oneCourt(tuesday, ["18:00", "20:00"], "booked") },
  };
  const env = cachedCourts(t, venues);
  const ids = Object.keys(venues);
  const response = await scan(ids.join(","), 8, AVAILABILITY_STREAM, "working", env);
  const grid = validateGrid(await readAvailability(response, () => {}), ids);
  assert.equal(env.fetch.mock.callCount(), 1);
  assert.ok(ids.every(id => grid.venue_scan_status[id] === "success"));
  assert.deepEqual(grid.slots.map(s => [s.date, s.time, s.status, s.count]), [
    ["2027-01-05", "18:00", "booked", 0],
    ["2027-01-05", "19:00", "booked", 0],
    ["2027-01-05", "20:00", "available", 1],
  ]);
  assert.deepEqual(grid.venue_slots.map(s => s.venue_id), ["st_johns_park"]);
});

test("booked requires complete evidence from listed courts and other providers", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T08:00Z") });
  const slots = oneCourt(["2026-12-20"], ["18:00", "19:00"], "booked");
  const env = cachedCourts(t, { wapping_gardens: { courtCount: 1, slots }, st_johns_park: { courtCount: 2, slots } });
  t.mock.method(globalThis, "fetch", async url => {
    assert.match(url, /islington/);
    return new Response("17:00 - 18:00\n18:00 - 19:00\nFully booked\n19:00 - 20:00");
  });
  const ids = ["wapping_gardens", "islington_tennis_centre_outdoors"];
  const grid = await (await scan(ids.join(","), 1, undefined, undefined, env)).json();
  assert.deepEqual(grid.slots.map(s => [s.time, s.status]), [["18:00", "booked"], ["19:00", "unknown"]]);
  assert.deepEqual(validateGrid(grid, ids).slots, grid.slots);
  // The same one-court response cannot confirm a two-court venue.
  const incomplete = await (await scan("st_johns_park", 1, undefined, undefined, env)).json();
  assert.deepEqual(incomplete.slots.map(s => s.status), ["unknown", "unknown"]);
});

test("at 11:21 the grid and all venues start at noon today and retain earlier times tomorrow", async (t) => {
  const now = Date.parse("2027-01-02T11:21:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const dates = ["2027-01-02", "2027-01-03"];
  const times = ["11:00", "11:30", "11:45", "12:00", "12:30"];
  const slots = oneCourt(dates, times);
  const env = cachedCourts(t, { st_johns_park: { courtCount: 1, slots } });
  const Sessions = [{ Category: 0, StartTime: 11 * 60, EndTime: 13 * 60, Interval: 30 }];
  const upstream = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ Resources: [{ Name: "Court 1", Days: [{ Sessions }] }] }));
  const ids = "west_ham_park,st_johns_park";
  const details = async (date, time) => (await worker.fetch(new Request(
    `https://test.local/api/slot-details?test=no&venues=${ids}&date=${date}&time=${time}`
  ), env)).json();
  assert.deepEqual((await details("2027-01-01", "18:00")).venues, []);
  assert.deepEqual((await details(dates[0], "11:45")).venues, []);
  assert.equal(env.fetch.mock.callCount(), 0);
  assert.equal(upstream.mock.callCount(), 0);
  assert.equal((await details(dates[0], "12:00")).venues.length, 2);

  const days = bookingDays(now, "working");
  assert.equal(days[0].window.startTime, "12:00");
  assert.equal(days[1].window.startTime, "00:00");
  const grid = await readAvailability(await scan(ids, 2, AVAILABILITY_STREAM, "working", env), () => {});
  assert.deepEqual(grid.slots.filter(s => s.date === dates[0]).map(s => [s.time, s.count]),
    [["12:00", 2], ["12:30", 2]]);
  assert.deepEqual(grid.slots.filter(s => s.date === dates[1]).map(s => s.time), times);
  assert.ok(grid.venue_slots.every(s => s.date !== dates[0] || s.time >= "12:00"));
});

test("the London cutoff advances during a scan, including in British Summer Time", async (t) => {
  const now = Date.parse("2027-07-05T17:59:59Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  assert.equal(bookingDays(now, "working")[0].window.startTime, "19:00");
  t.mock.method(globalThis, "fetch", async () => {
    t.mock.timers.tick(1000);
    return new Response("19:00 - 20:00\n1 space available\n20:00 - 21:00\n1 space available");
  });
  const grid = await (await scan("islington_tennis_centre_indoors")).json();
  assert.equal(bookingDays(Date.now(), "working")[0].window.startTime, "20:00");
  assert.deepEqual(grid.slots.map(s => s.time), ["20:00"]);
  assert.deepEqual(grid.venue_slots.map(s => s.time), ["20:00"]);
});

test("slot details that expire while awaiting the provider are discarded", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T11:59:59Z") });
  const slots = oneCourt(["2027-01-02"], ["12:00"]);
  const env = cachedCourts(t, { st_johns_park: { courtCount: 1, slots } });
  const response = worker.fetch(new Request(
    "https://test.local/api/slot-details?test=no&venues=st_johns_park&date=2027-01-02&time=12:00"
  ), env);
  t.mock.timers.tick(1000);
  assert.deepEqual((await (await response).json()).venues, []);
  assert.equal(env.fetch.mock.callCount(), 1);
});

test("after 23:00 today stays on the calendar without any availability requests", async (t) => {
  const now = Date.parse("2027-01-02T23:21:00Z");
  t.mock.timers.enable({ apis: ["Date"], now });
  const env = cachedCourts(t, {});
  const upstream = t.mock.method(globalThis, "fetch", assert.fail);
  const grid = await (await scan("west_ham_park,st_johns_park", 1, undefined, "vacation", env)).json();
  assert.deepEqual(grid.slots, []);
  assert.equal(env.fetch.mock.callCount(), 0);
  assert.equal(upstream.mock.callCount(), 0);
  const days = bookingDays(now, "vacation");
  assert.equal(days[0].date, "2027-01-02");
  assert.equal(days[0].window, null);
  assert.equal(days[1].window.startTime, "00:00");
});

test("all modes show eight London dates and 08:00 through 22:00, independently of the scan window", () => {
  const today = "2026-12-30";
  const now = Date.parse(today + "T09:00Z");
  const days = bookingDays(now, "working");
  assert.equal(days.length, 8);
  assert.equal(days[0].date, today);
  assert.equal(days.at(-1).date, "2027-01-06");
  assert.equal(days[0].window.startTime, "18:00");
  assert.equal(days[3].window.startTime, "00:00");
  const vacation = bookingDays(now, "vacation");
  const trial = bookingDays(now, "test");
  for (const calendar of [trial, vacation]) {
    assert.deepEqual(calendar.map(d => d.date), days.map(d => d.date));
  }
  assert.deepEqual(trial.filter(d => d.window).map(d => d.date), ["2027-01-01"]);
  assert.equal(trial[2].window.startTime, "10:00");
  assert.equal(trial[2].window.endTime, "20:00");
  const hours = Array.from({ length: 15 }, (_, i) => String(8 + i).padStart(2, "0") + ":00");
  assert.deepEqual(bookingTimes([]), hours);
  assert.deepEqual(bookingTimes([{ time: "07:59" }, { time: "08:00" }, { time: "22:01" }]), hours);
});

test("sunlight follows the minute of each transition across rows and in both themes", () => {
  const band = (time, next) => sunlightStyle(time, next, "08:03", "15:54");
  assert.match(band("08:00", "09:00").backgroundImage, /var\(--glow\) 5%/);
  assert.match(band("15:00", "16:00").backgroundImage, /var\(--glow\) 90%/);
  assert.match(band("15:30", "16:00").backgroundImage, /var\(--glow\) 80%/);
  assert.match(band("16:00", "17:00").backgroundImage, /var\(--glow\) -10%/);
  assert.equal(band("12:00", "13:00").color, "var(--night)");
  assert.equal(band("22:00").color, "var(--day)");
  assert.equal(sunlightStyle("08:00", "09:00", undefined, "15:54"), undefined);
});

test("the calendar preserves fractional starts and rejects malformed and unconfirmed slots", () => {
  const today = "2026-12-30";
  const days = bookingDays(Date.parse(today + "T09:00Z"), "working");
  const slot = { date: today, time: "18:30", count: 1, status: "available" };
  const result = {
    generated_at: today + "T09:00:00Z", days, venue_scan_status: { st_johns_park: "success" },
    slots: [null, { ...slot, count: -1 }, { ...slot, time: ["18:00"] }, { ...slot, time: "06:70" },
      { ...slot, count: 0, status: undefined }, { ...slot, count: 1, status: "booked" }, slot],
  };
  const grid = validateGrid(result, ["st_johns_park"]);
  assert.deepEqual(grid.slots, [slot]);
  assert.ok(bookingTimes(grid.slots).includes("18:30"));
  assert.throws(() => validateGrid({ ...result, generated_at: 1 }, []), /Invalid availability/);
  assert.deepEqual(validateGrid({ ...result, slots: [] }, ["st_johns_park"]).slots, []);
});

test("one failed date marks a scan incomplete while keeping slots from successful dates", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T09:00Z") });
  t.mock.method(console, "warn", () => {});
  let firstUrl;
  const upstream = t.mock.method(globalThis, "fetch", async (url) => {
    firstUrl ??= url;
    if (url === firstUrl) throw new Error("Network error");
    const Sessions = [{ Category: 0, StartTime: 18 * 60, EndTime: 19 * 60, Interval: 60 }];
    return Response.json({ Resources: [{ Name: "Court 1", Days: [{ Sessions }] }] });
  });

  const grid = await (await scan("west_ham_park", 2)).json();
  assert.equal(upstream.mock.callCount(), 4);
  assert.equal(grid.venue_scan_status.west_ham_park, "failed");
  assert.equal(grid.venue_slots.length, 1);
  assert.equal(grid.venue_slots[0].date, grid.days[1].date);
  assert.deepEqual(validateGrid(grid, ["west_ham_park"]).slots, grid.slots);
});

test("a recovered retry is successful even when the booking window excludes later dates", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T09:00Z") });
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
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-02T09:00Z") });
  t.mock.method(console, "warn", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json({ error: "Unavailable" }));
  const grid = await (await scan("west_ham_park")).json();
  assert.equal(grid.venue_scan_status.west_ham_park, "failed");
});

test("stale cached availability is preserved but the failed rescan is reported", async (t) => {
  t.mock.method(console, "warn", () => {});
  const now = Date.parse("2027-01-02T09:00Z");
  const clock = t.mock.method(Date, "now", () => now);
  const upstream = t.mock.method(globalThis, "fetch", async () => new Response("18:00 - 19:00\n1 space available"));
  const first = await (await scan("britannia_leisure_centre")).json();
  assert.equal(first.venue_scan_status.britannia_leisure_centre, "success");
  assert.equal(first.venue_slots.length, 1);
  clock.mock.mockImplementation(() => now + 180_000);
  upstream.mock.mockImplementation(async () => new Response("Missing schedule"));
  const second = await (await scan("britannia_leisure_centre")).json();
  assert.equal(second.venue_scan_status.britannia_leisure_centre, "failed");
  assert.deepEqual(second.venue_slots, first.venue_slots.map(detail => ({ ...detail, stale: true })));
  assert.equal(second.slots[0].status, "unknown");
  assert.equal(second.slots[0].count, 0);
  assert.deepEqual(validateGrid(second, ["britannia_leisure_centre"]).venue_slots, []);
  const details = await worker.fetch(new Request(
    `https://test.local/api/slot-details?test=no&venues=britannia_leisure_centre&date=${first.days[0].date}&time=18:00`
  ));
  assert.deepEqual((await details.json()).venues, []);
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
