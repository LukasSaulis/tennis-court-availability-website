import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import worker, { WeatherCache } from "../src/worker/index.ts";
import { refreshForecasts } from "../src/worker/weather.ts";
import { locations, VENUE_COORDINATES } from "../src/locations.ts";
import { londonTime } from "../src/london.ts";
import { WEATHER_INTERVAL } from "../src/weather.ts";
import { forecastView } from "../src/react-app/forecast.ts";

const today = Date.parse("2026-12-20T00:00Z");
const testId = "barley_lane_rec_ground";
const key = VENUE_COORDINATES[testId].join(",");

function fakeStorage() {
  const storage = new Map();
  return { get: async k => storage.get(k), put: async (k, v) => storage.set(k, structuredClone(v)) };
}

function environment(storage) {
  const cache = new WeatherCache({ storage });
  return { WEATHER: {
    idFromName: name => name,
    get(name) {
      assert.equal(name, "london");
      return { fetch: (url, options) => cache.fetch(new Request(url, options)) };
    },
  } };
}

function simulateWeather(t, responder) {
  t.mock.timers.enable({ apis: ["Date"], now: today });
  t.mock.method(console, "warn", () => {});
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const parsed = new URL(url);
    assert.equal(parsed.hostname, "api.open-meteo.com");
    assert.ok(options.signal instanceof AbortSignal);
    const params = parsed.searchParams;
    assert.equal(params.get("timezone"), "Europe/London");
    assert.equal(params.get("timeformat"), "unixtime");
    assert.equal(params.get("hourly"), "apparent_temperature,precipitation_probability");
    const lat = params.get("latitude").split(",");
    const lon = params.get("longitude").split(",");
    const n = 24 * Number(params.get("forecast_days"));
    assert.ok(n >= 14 * 24);
    const keys = lat.map((value, i) => value + "," + lon[i]);
    requests.push(...keys);
    const entries = keys.map((id, i) => ({
      latitude: Number(lat[i]), longitude: Number(lon[i]),
      hourly: {
        time: Array.from({ length: n }, (_, hour) => today / 1000 + hour * 3600),
        apparent_temperature: Array(n).fill(id === key ? 0 : 7),
        precipitation_probability: Array.from({ length: n }, (_, hour) => hour % 24),
      },
      daily: {
        sunrise: Array.from({ length: n / 24 }, (_, i) => today / 1000 + i * 86400 + 8 * 3600),
        sunset: Array.from({ length: n / 24 }, (_, i) => today / 1000 + i * 86400 + 16 * 3600),
      },
    }));
    return responder ? responder(entries) : Response.json(entries);
  });
  return requests;
}

const read = (env, headers) => worker.fetch(new Request("https://app.test/api/weather", { headers }), env);
const tick = env => worker.scheduled({ scheduledTime: Date.now(), cron: "*/30 * * * *" }, env);

test("cron runs twice an hour without visitors, covers every venue, and persists across restarts", async t => {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  assert.deepEqual(config.triggers.crons, ["*/30 * * * *"]);
  const requests = simulateWeather(t);
  const storage = fakeStorage();
  const env = environment(storage);
  await tick(env);
  assert.deepEqual(new Set(requests), new Set(locations.keys()));
  assert.equal(requests.length, locations.size);
  t.mock.timers.tick(WEATHER_INTERVAL);
  await Promise.all([tick(env), tick(env)]);
  assert.equal(requests.length, locations.size * 2);
  const afterRestart = environment(storage);
  const response = await read(afterRestart);
  assert.equal((await response.json()).updatedAt, today + WEATHER_INTERVAL);
  const recheck = await read(afterRestart, { "If-None-Match": response.headers.get("ETag") });
  assert.equal(recheck.status, 304);
  const health = await (await worker.fetch(new Request("https://app.test/api/health"))).json();
  assert.deepEqual(Object.keys(VENUE_COORDINATES).sort(), health.venues.sort());
  assert.equal(requests.length, locations.size * 2);
});

test("a cold cache loads once, simultaneous startup and cron share work, later reads are cache-only", async t => {
  const requests = simulateWeather(t);
  const env = environment(fakeStorage());
  const [response] = await Promise.all([read(env), read(env), tick(env)]);
  const snapshot = await response.json();
  assert.equal(snapshot.updatedAt, today);
  const single = forecastView(snapshot, [testId]);
  assert.deepEqual(single.hour("2026-12-22", "10:30"), { temperature: "0°C", rain: "11%" });
  assert.deepEqual(single.solar("2026-12-20"), { sunrise: "08:00", sunset: "16:00" });
  assert.deepEqual(single.hour("2027-01-02", "22:00"), { temperature: "0°C", rain: "23%" });
  const multiple = forecastView(snapshot, [testId, "st_johns_park"]);
  assert.equal(multiple.hour("2026-12-20", "10:00").temperature, "0–7°C");
  assert.equal(single.stale(today), false);
  assert.equal(single.partial, false);
  assert.equal(single.stale(today + WEATHER_INTERVAL * 2), true);
  t.mock.timers.tick(2 * WEATHER_INTERVAL);
  await read(env);
  await read(env);
  assert.equal(requests.length, locations.size);
});

test("failed refreshes retain timestamps and forecasts, a cold failure never fabricates readings", async t => {
  let failure;
  const calls = simulateWeather(t, entries => {
    if (failure === "timeout") throw new DOMException("Timeout", "TimeoutError");
    if (failure === "malformed") return new Response("<html>");
    if (failure === "empty") return Response.json([]);
    if (failure === "http") return new Response(null, { status: 502 });
    return Response.json(entries);
  });
  const env = environment(fakeStorage());
  const initial = await (await read(env)).json();
  for (failure of ["http", "malformed", "empty", "timeout"]) {
    t.mock.timers.tick(WEATHER_INTERVAL);
    await tick(env);
    const cached = await (await read(env)).json();
    assert.equal(cached.updatedAt, initial.updatedAt);
    assert.deepEqual(cached.forecasts[key], initial.forecasts[key]);
    assert.ok(forecastView(cached, [testId]).stale(Date.now()));
  }
  const empty = environment(fakeStorage());
  const result = await (await read(empty)).json();
  await read(empty);
  assert.equal(result.updatedAt, null);
  assert.deepEqual(forecastView(result, [testId]).hour("2026-12-20", "10:00"), { temperature: "—", rain: "—" });
  assert.equal(calls.length, locations.size * 6);
});

test("partial responses preserve valid fields, avoid location shifts and mark gaps", async t => {
  let partial = false;
  simulateWeather(t, entries => {
    if (partial) {
      entries[0] = null;
      for (const entry of entries.slice(1)) {
        entry.hourly.apparent_temperature[10] = -3;
        entry.hourly.precipitation_probability[11] = 101;
        entry.hourly.time[12] = null;
      }
    }
    return Response.json(entries);
  });
  const initial = await refreshForecasts();
  partial = true;
  t.mock.timers.tick(WEATHER_INTERVAL);
  const next = await refreshForecasts(initial);
  const view = forecastView(next, [testId]);
  assert.ok(view.partial);
  assert.ok(view.stale(Date.now()));
  assert.deepEqual(view.hour("2026-12-20", "10:00"), { temperature: "-3°C", rain: "11%" });
  assert.ok(forecastView(next, ["bethnal_green_gardens"]).stale(Date.now()));
  const uncached = forecastView(await refreshForecasts(), [testId]);
  assert.deepEqual(uncached.hour("2026-12-20", "10:00"), { temperature: "-3°C", rain: "—" });
  assert.equal(uncached.hour("2026-12-20", "12:00").temperature, "—");
});

test("cached values are matched by timestamp across midnight and invalid units are ignored", async t => {
  let nextDay = false;
  simulateWeather(t, entries => {
    for (const location of entries) {
      if (!nextDay) {
        location.hourly.apparent_temperature[34] = -4;
        continue;
      }
      location.hourly.time = location.hourly.time.map(s => s + 86400);
      location.hourly_units = { apparent_temperature: "°F", precipitation_probability: "%" };
      location.hourly.precipitation_probability[11] = 72;
      location.daily.sunrise[1] = null;
    }
    return Response.json(entries);
  });
  const initial = await refreshForecasts();
  t.mock.timers.tick(86400_000);
  nextDay = true;
  const snapshot = await refreshForecasts(initial);
  const view = forecastView(snapshot, [testId]);
  assert.ok(view.stale(Date.now()));
  assert.deepEqual(view.hour("2026-12-21", "10:00"), { temperature: "-4°C", rain: "72%" });
  assert.equal(view.solar("2026-12-21").sunrise, "08:00");
  assert.equal(view.hour("2027-01-03", "10:00").temperature, "—");
  snapshot.forecasts[key].start = 1e30;
  assert.equal(forecastView(snapshot, [testId]).count, 0);
});

test("London daylight saving changes use the right instant for each hour", () => {
  for (const [date, expected] of [["2026-03-29", 9], ["2026-10-25", 10]]) {
    const start = Date.parse(date + "T00:00:00Z") / 1000;
    const values = Array.from({ length: 24 }, (_, i) => i);
    const view = forecastView({ forecasts: { [key]: {
      start, temperature: values, rain: values, updatedAt: today,
    } } }, [testId]);
    assert.deepEqual(view.hour(date, "10:00"), { temperature: expected + "°C", rain: (expected + 1) + "%" });
    assert.equal(view.hour(date, "01:00").temperature, "—");
  }
  assert.equal(londonTime(Date.parse("2026-06-01T23:00Z")).date, "2026-06-02");
});
