import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import worker, { CourtsideCache } from "../src/worker/index.ts";
import { nextSync } from "../src/worker/courtside.ts";
import { FACILITIES, FEEDS, readPage } from "../src/worker/courtsideFeed.ts";
import { validateGrid } from "../src/react-app/grid.ts";

const day = "2027-01-02";
const start = Date.parse("2027-01-01T12:00:55Z");
const cursor = (feed, n) => FEEDS[feed] + "?afterTimestamp=100&afterId=" + n;
const directory = cursor("facilities", 7);
const initial = cursor("slots", 10);
const ids = { 251: [154, 155, 156, 157], 252: [158, 159], 253: [162, 163], 254: [164, 165],
  255: [166, 167], 256: [168, 169, 171, 172], 257: [170] };
const courtUrl = (facility, court) => FEEDS.facilities + "/" + facility + "/individual-facility-uses/" + court;

function facility(id, courts) {
  const entries = courts.map((court, i) => ({
    "@id": courtUrl(id, court), name: (id === 251 ? "Tennis court " : "Court ") + (i + 1),
  }));
  if (id === 251 || id === 252) entries.unshift({ "@id": courtUrl(id, 243), name: "Padel court 1" });
  return {
    kind: "FacilityUse", id, state: "updated", modified: 100,
    data: { "@id": FEEDS.facilities + "/" + id, individualFacilityUse: entries },
  };
}
const facilities = Object.entries(ids).map(([id, courts]) => facility(Number(id), courts));

function slot(id, uses, court = 166, date = day) {
  const data = {
    facilityUse: courtUrl(255, court),
    startDate: date + "T10:15:00Z", endDate: date + "T11:45:00Z",
    offers: [
      { identifier: "base", priceCurrency: "EUR", price: 10 },
      { identifier: "other", priceCurrency: "GBP", price: 2 },
      { identifier: "base", priceCurrency: "GBP", price: 6.5 },
    ],
  };
  if (uses !== undefined) data.remainingUses = uses;
  return { state: "updated", kind: "IndividualFacilityUse/Slot", modified: 101, id, data };
}

function page(next, items = []) {
  return { next, items };
}

function firstPages(items) {
  return [page(directory, facilities), page(directory), page(initial, items), page(initial)];
}

// Exercise the actual SQL, including rollback of the KV checkpoint together
// with a partially processed page. Reconstruct the object for cold starts.
function sqlite(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT)");
  return {
    kv: {
      get(key) {
        const row = db.prepare("SELECT value FROM kv WHERE key=?").get(key);
        return row && JSON.parse(row.value);
      },
      put(key, value) {
        db.prepare("INSERT OR REPLACE INTO kv VALUES (?,?)").run(key, JSON.stringify(value));
      },
    },
    sql: {
      exec(query, ...args) {
        const statement = db.prepare(query);
        if (!statement.columns().length) return { rowsWritten: statement.run(...args).changes };
        const rows = statement.all(...args);
        rows.toArray = () => [...rows];
        return rows;
      },
    },
    transactionSync(action) {
      db.exec("BEGIN");
      try {
        action();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    async setAlarm(at) { this.alarm = at; },
  };
}

function fixture(t, pages = []) {
  t.mock.timers.enable({ apis: ["Date"], now: start });
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "warn", () => {});
  const storage = sqlite(t);
  const calls = [];
  const settings = {};
  let object = new CourtsideCache({ storage }, settings);
  const env = { COURTSIDE: {
    idFromName: name => name,
    get(name) {
      assert.equal(name, "tower-hamlets");
      return { fetch: (url, init) => object.fetch(new Request(url, init)) };
    },
  } };
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push(url);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, "manual");
    const next = pages.shift();
    if (!next) throw new Error("Unexpected upstream request " + url);
    if (next instanceof Response) return next;
    return Response.json(next);
  });
  const get = async path => (await worker.fetch(new Request("https://app.test/api/" + path), env)).json();
  const park = (date = day) => get("debug-scrape?venue=st_johns_park&date=" + date);
  const grid = () => get("availability?test=no&mode=vacation&venues=st_johns_park&days=2");
  const arm = () => worker.scheduled({ cron: "*/3 * * * *" }, env);
  const tick = async () => {
    t.mock.timers.setTime(storage.alarm ?? start);
    await object.alarm();
  };
  const restart = (changes = {}) => {
    Object.assign(settings, changes);
    object = new CourtsideCache({ storage }, settings);
  };
  return { storage, calls, pages, get, park, grid, arm, tick, restart, alarm: () => object.alarm() };
}

test("one scheduled job follows advancing empty pages, excludes padel and publishes London slots with prices", async t => {
  const padel = slot(3, 1);
  padel.data.facilityUse = courtUrl(251, 243);
  const summer = slot(4, 2, 167, "2027-07-01");
  summer.data.offers = summer.data.offers.slice(0, 2);
  const first = cursor("slots", 2);
  const pages = firstPages([slot(1, 1), slot(2, undefined, 167), padel, summer, slot(5, 1, 166, "2026-12-20")]);
  pages.splice(2, 0, page(first));
  const f = fixture(t, pages);
  assert.equal((await f.grid()).venue_scan_status.st_johns_park, "failed");
  await f.arm();
  assert.deepEqual(f.calls, []);
  await Promise.all([f.alarm(), f.alarm(), f.arm()]);
  assert.deepEqual(f.calls, [FEEDS.facilities, directory, FEEDS.slots, first, initial]);
  const state = f.storage.kv.get("sync");
  assert.equal(state.published.syncedAt, start);
  assert.equal(Object.keys(state.published.courts).length, 17);
  for (const [facility, courts] of Object.entries(ids)) {
    for (const [i, court] of courts.entries()) {
      assert.deepEqual(state.published.courts[courtUrl(facility, court)], { venue: FACILITIES[facility], number: i + 1 });
    }
  }
  assert.equal(f.storage.sql.exec("SELECT COUNT(*) AS n FROM slots")[0].n, 3);
  const winter = await f.park();
  assert.equal(winter.courtCount, 2);
  assert.equal(winter.slots.find(s => s.id === 2).status, "unknown");
  assert.equal(winter.slots.find(s => s.id === 1).time, "10:15");
  const summerSlot = (await f.park("2027-07-01")).slots[0];
  assert.deepEqual([summerSlot.time, summerSlot.endTime, summerSlot.status, summerSlot.price], ["11:15", "12:45", "available", null]);
  const grid = validateGrid(await f.grid(), ["st_johns_park"]);
  assert.equal(grid.slots[0].count, 1);
  const detail = grid.venue_slots[0];
  assert.equal(detail.booking_url, "https://tennistowerhamlets.com/book/courts/st-johns-park/2027-01-02#book");
  assert.deepEqual(detail.courts, [{ court: "Court 1", price: 6.5, endDate: day, endTime: "11:45" }]);
  const res = await f.get("slot-details?test=no&venues=st_johns_park&date=" + day + "&time=10:15");
  assert.deepEqual(res.venues, [detail]);
  assert.equal(f.calls.length, 5);
  assert.equal(f.storage.alarm, start + 180_000);
});

test("cold starts, no-op sync, re-opening a court, duplicate IDs, directory changes and data-less deletions", async t => {
  const f = fixture(t, firstPages([slot(1, 0), slot(2, 0, 167)]));
  await f.tick();
  const before = await f.grid();
  assert.equal(before.slots[0].status, "booked");
  f.restart();
  f.pages.push(page(directory), page(initial));
  await f.tick();
  assert.deepEqual(f.calls.slice(-2), [directory, initial]);
  assert.deepEqual((await f.grid()).slots, before.slots);
  const next = cursor("slots", 11);
  f.pages.push(page(directory), page(next, [slot(1, 1), slot(1, 1)]), page(next));
  await f.tick();
  const reopened = await f.grid();
  assert.equal(reopened.slots[0].status, "available");
  assert.equal(reopened.venue_slots[0].count, 1);
  const last = cursor("slots", 12);
  f.pages.push(page(directory), page(last, [{ id: 1, state: "deleted", kind: "IndividualFacilityUse/Slot", modified: 108 }]), page(last));
  await f.tick();
  assert.equal((await f.grid()).slots[0].status, "unknown");
  assert.equal((await f.park()).slots.length, 1);
  const changed = cursor("facilities", 9);
  f.pages.push(page(changed, [facility(255, [167])]), page(changed), page(last));
  await f.tick();
  assert.deepEqual(f.calls.slice(-3), [directory, changed, last]);
  assert.equal((await f.park()).slots[0].court, "Court 1");
  assert.equal((await f.grid()).slots[0].status, "booked");
});

test("initial checkpoints survive interruption without publishing intermediate rows", async t => {
  const f = fixture(t, [page(directory, facilities), page(directory), page(initial, [slot(1, 1)])]);
  for (let i = 11; i <= 21; i++) f.pages.push(page(cursor("slots", i)));
  f.pages.push(page(cursor("slots", 21)));
  await f.tick();
  assert.equal((await f.park()).syncedAt, null);
  assert.equal(f.calls.length, 12);
  const saved = f.storage.kv.get("sync").job;
  f.restart();
  await f.arm();
  await f.tick();
  assert.equal(f.calls[12], saved.cursors.slots);
  assert.equal((await f.park()).slots[0].id, 1);
});

test("directory additions backfill earlier slots, and facility deletions remove only the affected venue", async t => {
  const f = fixture(t, firstPages([slot(1, 1)]));
  await f.tick();
  const added = cursor("facilities", 8);
  const removed = cursor("facilities", 9);
  const newCourt = slot(3, 1, 900);
  const other = slot(4, 1);
  other.data.facilityUse = courtUrl(257, 170);
  f.pages.push(page(added, [facility(255, [166, 167, 900])]), page(added),
    page(initial, [slot(1, 1), newCourt, other]), page(initial));
  await f.tick();
  assert.deepEqual(f.calls.slice(-4), [directory, added, FEEDS.slots, initial]);
  assert.equal((await f.park()).courtCount, 3);
  assert.equal((await f.grid()).venue_slots[0].count, 2);
  f.pages.push(page(removed, [{ state: "deleted", kind: "FacilityUse", id: 255, modified: 102 }]),
    page(removed), page(initial));
  await f.tick();
  assert.equal((await f.park()).parsedSlotCount, 0);
  assert.equal((await f.grid()).venue_scan_status.st_johns_park, "failed");
  const wapping = await f.get("debug-scrape?venue=wapping_gardens&date=" + day);
  assert.equal(wapping.slots[0].id, 4);
});

test("a rejected initial checkpoint gets one automatic restart and cannot cause a rebuild loop", async t => {
  const f = fixture(t, [page(directory, facilities), new Response(null, { status: 410 })]);
  await f.tick();
  assert.equal(f.storage.kv.get("sync").job.recovered, true);
  f.pages.push(page(directory, facilities), new Response(null, { status: 410 }));
  await f.tick();
  assert.equal(f.storage.kv.get("sync").job.cursors.facilities, directory);
  f.pages.push(page(directory), page(initial, [slot(1, 1)]), page(initial));
  await f.tick();
  assert.deepEqual(f.calls.slice(-3), [directory, FEEDS.slots, initial]);
  assert.equal((await f.park()).parsedSlotCount, 1);
});

test("429 and 503 persist backoff across restarts, with staged changes hidden and failed pages rolled back", async t => {
  const f = fixture(t, firstPages([slot(1, 1)]));
  await f.tick();
  const previous = await f.park();
  const next = cursor("slots", 15);
  const last = cursor("slots", 16);
  f.pages.push(page(directory), page(next, [slot(1, 0)]),
    new Response(null, { status: 429, headers: { "Retry-After": "400" } }));
  await f.tick();
  assert.deepEqual(await f.park(), previous);
  assert.equal(f.storage.alarm, Date.now() + 400_000);
  f.restart();
  await f.arm();
  await f.alarm();
  assert.equal(f.calls.length, 7);
  const retry = f.storage.alarm + 600_000;
  f.pages.push(new Response(null, { status: 503, headers: { "Retry-After": new Date(retry).toUTCString() } }));
  await f.tick();
  assert.equal(f.storage.alarm, retry);
  const broken = slot(3, 1);
  broken.data.startDate = "bad";
  f.pages.push(page(last, [slot(2, 1, 167), broken]));
  await f.tick();
  assert.equal(f.storage.kv.get("sync").job.cursors.slots, next);
  assert.equal(f.storage.sql.exec("SELECT COUNT(*) AS n FROM pending")[0].n, 1);
  assert.deepEqual(await f.park(), previous);
  f.pages.push(page(last), page(last));
  await f.tick();
  assert.deepEqual(f.calls.slice(-4), [next, next, next, last]);
  assert.equal((await f.park()).slots[0].status, "booked");
  assert.equal(f.storage.kv.get("sync").retryAt, 0);
});

test("an expired cursor or a manual generation change rebuilds safely without clearing the live snapshot", async t => {
  const f = fixture(t, firstPages([slot(1, 1)]));
  await f.tick();
  const previous = await f.park();
  f.pages.push(page(directory), new Response(null, { status: 410 }));
  await f.tick();
  assert.deepEqual(await f.park(), previous);
  f.pages.push(...firstPages([slot(2, 0, 167)]));
  await f.tick();
  assert.equal(f.calls.at(-4), FEEDS.facilities);
  assert.deepEqual((await f.park()).slots.map(s => s.id), [2]);
  f.restart({ COURTSIDE_RESYNC: "new-generation", COURTSIDE_INTERVAL_MINUTES: "5" });
  await f.arm();
  f.pages.push(...firstPages([slot(3, 1)]));
  await f.tick();
  assert.deepEqual((await f.park()).slots.map(s => s.id), [3]);
  assert.equal(f.storage.alarm, nextSync(Date.now(), 300_000));
  f.restart();
  f.pages.push(page(directory), page(initial));
  await f.tick();
  assert.deepEqual(f.calls.slice(-2), [directory, initial]);
});

test("bad URLs, backwards cursors, loops and malformed pages cannot advance a feed", async t => {
  let payload;
  const http = t.mock.method(globalThis, "fetch", async () => Response.json(payload));
  for (payload of [
    null, {}, { items: {}, next: initial }, page("https://example.org/feed"),
    page(initial.replace("https://", "http://")), page(directory), page(FEEDS.slots),
    page(cursor("slots", 9)), page(initial, [slot(1, 1)]), page(cursor("slots", 11), [null]),
    page(cursor("slots", 11), [{ state: "updated", id: 1, kind: "IndividualFacilityUse/Slot", modified: 101 }]),
  ]) {
    await assert.rejects(readPage("slots", initial));
  }
  const count = http.mock.callCount();
  await assert.rejects(readPage("slots", "https://example.org/bad"));
  assert.equal(http.mock.callCount(), count);
});

test("cron bootstraps the shared alarm, independent of weather, at 55 seconds past each interval", () => {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  assert.deepEqual(config.triggers.crons, ["*/30 * * * *", "*/3 * * * *"]);
  assert.equal(config.vars.COURTSIDE_INTERVAL_MINUTES, "3");
  assert.equal(nextSync(start - 1, 180_000), start);
  assert.equal(nextSync(start, 180_000), start + 180_000);
  assert.equal(nextSync(start + 179_999, 180_000), start + 180_000);
});
