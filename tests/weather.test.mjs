import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import worker, { WeatherCache } from "../src/worker/index.ts";
import { refreshForecasts } from "../src/worker/weather.ts";
import { locations, VENUE_COORDINATES } from "../src/locations.ts";
import { londonTime } from "../src/london.ts";
import { WEATHER_INTERVAL } from "../src/weather.ts";
import { forecastView } from "../src/react-app/forecast.ts";
import { weatherColour, weatherValue } from "../src/react-app/weatherValues.ts";

const today = Date.parse("2026-12-20T00:00Z");
const testId = "barley_lane_rec_ground";
const key = VENUE_COORDINATES[testId].join(",");

function displayed(view, date, time) {
  return view.hour(date, time).map(({ lower, text }) => (lower ? lower.text + "–" : "") + text);
}

function fakeStorage() {
  const storage = new Map();
  return {
    get: async k => storage.get(k),
    put: async (k, v) => storage.set(k, structuredClone(v)),
    setAlarm: async at => storage.set("alarm", at),
  };
}

function environment(storage) {
  const cache = new WeatherCache({ storage });
  return { alarm: () => cache.alarm(), WEATHER: {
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
    assert.equal(params.get("hourly"), "apparent_temperature,precipitation_probability,precipitation,wind_speed_10m");
    assert.equal(params.get("temperature_unit"), "celsius");
    assert.equal(params.get("precipitation_unit"), "mm");
    assert.equal(params.get("wind_speed_unit"), "kmh");
    const lat = params.get("latitude").split(",");
    const lon = params.get("longitude").split(",");
    const n = 24 * Number(params.get("forecast_days"));
    assert.ok(n >= 14 * 24);
    const keys = lat.map((value, i) => value + "," + lon[i]);
    requests.push(...keys);
    const entries = keys.map((id, i) => ({
      latitude: Number(lat[i]), longitude: Number(lon[i]),
      hourly_units: { apparent_temperature: "°C", precipitation_probability: "%", precipitation: "mm", wind_speed_10m: "km/h" },
      hourly: {
        time: Array.from({ length: n }, (_, hour) => today / 1000 + hour * 3600),
        apparent_temperature: Array(n).fill(id === key ? 0 : 7),
        precipitation_probability: Array.from({ length: n }, (_, hour) => hour % 24),
        precipitation: Array.from({ length: n }, (_, hour) => id === key ? (hour % 24) / 100 : 0.6),
        wind_speed_10m: Array.from({ length: n }, (_, hour) => id === key ? hour % 24 : 32),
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

test("weather colours immediately below, at and above each threshold use unrounded readings", () => {
  const cases = {
    temperature: [
      [0, "light-blue", "blue", "blue"],
      [10, "blue", "green", "green"],
      [20, "green", "yellow", "yellow"],
      [25, "yellow", "red", "red"],
      [30, "red", "purple", "purple"],
    ],
    rain: [
      [0, "neutral", "green", "green"],
      [10, "green", "green", "yellow"],
      [25, "yellow", "yellow", "orange"],
      [50, "orange", "orange", "red"],
      [75, "red", "red", "purple"],
      [100, "purple", "purple", "neutral"],
    ],
    precipitation: [
      [0, "neutral", "green", "yellow"],
      [0.2, "yellow", "yellow", "orange"],
      [0.5, "orange", "orange", "red"],
      [1, "red", "red", "purple"],
    ],
    wind: [
      [0, "neutral", "green", "green"],
      [5, "green", "yellow", "yellow"],
      [10, "yellow", "orange", "orange"],
      [20, "orange", "red", "red"],
      [30, "red", "purple", "purple"],
    ],
  };
  for (const [metric, casesForMetric] of Object.entries(cases)) {
    for (const [boundary, ...expected] of casesForMetric) {
      const values = [boundary - 0.0001, boundary, boundary + 0.0001];
      assert.deepEqual(values.map(v => weatherValue(metric, [v]).colour), expected, metric + " " + boundary);
    }
  }
});

test("weather values omit trailing zeros, retain valid zeroes and use neutral dashes for invalid data", () => {
  const cases = [
    ["temperature", 12, "12°C", "green"],
    ["rain", 21, "21%", "yellow"],
    ["precipitation", 0.6, "0.6mm/h", "red"],
    ["wind", 32, "32km/h", "purple"],
    ["temperature", -0.2, "0°C", "light-blue"],
    ["temperature", 9.9, "10°C", "blue"],
    ["rain", 10.1, "10%", "yellow"],
    ["precipitation", 0, "0mm/h", "green"],
    ["precipitation", 0.05, "0.05mm/h", "yellow"],
    ["precipitation", 0.204, "0.2mm/h", "orange"],
    ["precipitation", 1.235, "1.24mm/h", "purple"],
    ["wind", 29.8, "30km/h", "red"],
  ];
  for (const [metric, value, text, colour] of cases) {
    assert.deepEqual(weatherValue(metric, [value]), { metric, text, colour, lower: null });
    for (const invalid of [null, undefined, NaN, Infinity, -Infinity, false, "0", {}, []]) {
      assert.equal(weatherColour(metric, invalid), "neutral");
      assert.equal(weatherValue(metric, [invalid]).text, "—");
    }
  }
});

test("a two-field snapshot upgrades immediately on startup even within the same half hour", async t => {
  const calls = simulateWeather(t);
  const snapshot = await refreshForecasts();
  delete snapshot.hourly;
  for (const forecast of Object.values(snapshot.forecasts)) {
    delete forecast.precipitation;
    delete forecast.wind;
  }
  const storage = fakeStorage();
  await storage.put("snapshot", snapshot);
  const env = environment(storage);
  const [first] = await Promise.all([read(env, { "If-None-Match": `"${today}"` }), read(env), tick(env)]);
  assert.equal(first.status, 200);
  const fresh = forecastView(await first.json(), [testId]);
  assert.equal(fresh.partial, false);
  assert.deepEqual(displayed(fresh, "2026-12-20", "10:00"), ["0°C", "11%", "0.11mm/h", "10km/h"]);
  await read(environment(storage));
  assert.equal(calls.length, locations.size * 2);
});

test("after a missed cron, a cold start catches up and alarms refresh without visitors", async t => {
  const calls = simulateWeather(t);
  const storage = fakeStorage();
  await read(environment(storage));
  t.mock.timers.tick(3 * WEATHER_INTERVAL);
  const env = environment(storage);
  const snapshot = await (await read(env)).json();
  assert.equal(snapshot.updatedAt, Date.now());
  const alarm = await storage.get("alarm");
  assert.equal(alarm, today + 4 * WEATHER_INTERVAL + 30_000);
  t.mock.timers.tick(alarm - Date.now());
  await env.alarm();
  assert.equal((await storage.get("snapshot")).updatedAt, alarm);
  assert.equal(await storage.get("alarm"), alarm + WEATHER_INTERVAL);
  await tick(env);
  assert.equal(calls.length, locations.size * 3);
  t.mock.timers.tick(WEATHER_INTERVAL);
  await Promise.all([tick(env), env.alarm(), read(env)]);
  assert.equal(calls.length, locations.size * 4);
});

test("an unsuccessful upgrade keeps the legacy readings and waits until the next period to retry", async t => {
  let offline = false;
  const calls = simulateWeather(t, entries => offline ? new Response(null, { status: 503 }) : Response.json(entries));
  const previous = await refreshForecasts();
  delete previous.hourly;
  delete previous.forecasts[key].precipitation;
  delete previous.forecasts[key].wind;
  const storage = fakeStorage();
  await storage.put("snapshot", previous);
  offline = true;
  const cached = await (await read(environment(storage))).json();
  assert.deepEqual(displayed(forecastView(cached, [testId]), "2026-12-20", "10:00"), ["0°C", "11%", "—", "—"]);
  const restarted = environment(storage);
  await read(restarted);
  assert.equal(calls.length, locations.size * 2);
  offline = false;
  t.mock.timers.tick(WEATHER_INTERVAL);
  await restarted.alarm();
  const next = await (await read(restarted)).json();
  assert.deepEqual(displayed(forecastView(next, [testId]), "2026-12-20", "10:00"), ["0°C", "11%", "0.11mm/h", "10km/h"]);
});

test("a sub-hourly interval cannot be reported as an hourly precipitation rate", async t => {
  simulateWeather(t, entries => {
    for (const location of entries) {
      location.hourly.time[10] += 45 * 60;
      location.hourly.precipitation[11] = 0.6;
    }
    return Response.json(entries);
  });
  const view = forecastView(await refreshForecasts(), [testId]);
  assert.deepEqual(displayed(view, "2026-12-20", "10:00"), Array(4).fill("—"));
  assert.deepEqual(displayed(view, "2026-12-20", "11:00"), ["0°C", "12%", "0.12mm/h", "11km/h"]);
});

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
  assert.deepEqual(displayed(single, "2026-12-22", "10:30"), ["0°C", "11%", "0.11mm/h", "10km/h"]);
  assert.deepEqual(single.solar("2026-12-20"), { sunrise: "08:00", sunset: "16:00" });
  assert.deepEqual(displayed(single, "2027-01-02", "22:00"), ["0°C", "23%", "0.23mm/h", "22km/h"]);
  const multiple = forecastView(snapshot, [testId, "st_johns_park"]);
  assert.deepEqual(displayed(multiple, "2026-12-20", "10:00"), ["0–7°C", "11%", "0.11–0.6mm/h", "10–32km/h"]);
  const wind = multiple.hour("2026-12-20", "10:00")[3];
  assert.equal(wind.lower.colour, "orange");
  assert.equal(wind.colour, "purple");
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
  assert.deepEqual(displayed(forecastView(result, [testId]), "2026-12-20", "10:00"), Array(4).fill("—"));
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
        entry.hourly.precipitation[11] = -1;
        entry.hourly.wind_speed_10m[10] = null;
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
  assert.deepEqual(displayed(view, "2026-12-20", "10:00"), ["-3°C", "11%", "0.11mm/h", "10km/h"]);
  assert.ok(forecastView(next, ["bethnal_green_gardens"]).stale(Date.now()));
  const uncached = forecastView(await refreshForecasts(), [testId]);
  assert.deepEqual(displayed(uncached, "2026-12-20", "10:00"), ["-3°C", "—", "—", "—"]);
  assert.deepEqual(displayed(uncached, "2026-12-20", "12:00"), Array(4).fill("—"));
});

test("cached values are matched by timestamp across midnight and invalid units are ignored", async t => {
  let nextDay = false;
  simulateWeather(t, entries => {
    for (const location of entries) {
      if (!nextDay) {
        location.hourly.apparent_temperature[34] = -4;
        location.hourly.precipitation[35] = 0.35;
        location.hourly.wind_speed_10m[34] = 27;
        continue;
      }
      location.hourly.time = location.hourly.time.map(s => s + 86400);
      location.hourly_units = { apparent_temperature: "°F", precipitation_probability: "%", precipitation: "inch", wind_speed_10m: "mph" };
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
  assert.deepEqual(displayed(view, "2026-12-21", "10:00"), ["-4°C", "72%", "0.35mm/h", "27km/h"]);
  assert.equal(view.solar("2026-12-21").sunrise, "08:00");
  assert.deepEqual(displayed(view, "2027-01-03", "10:00"), ["—", "11%", "—", "—"]);
  snapshot.forecasts[key].start = 1e30;
  assert.equal(forecastView(snapshot, [testId]).count, 0);
});

test("London daylight saving changes use the right instant for each hour", () => {
  for (const [date, expected] of [["2026-03-29", 9], ["2026-10-25", 10]]) {
    const start = Date.parse(date + "T00:00:00Z") / 1000;
    const values = Array.from({ length: 24 }, (_, i) => i);
    const view = forecastView({ forecasts: { [key]: {
      start, temperature: values, rain: values, precipitation: values, wind: values, updatedAt: today,
    } } }, [testId]);
    assert.deepEqual(displayed(view, date, "10:00"), [
      expected + "°C", (expected + 1) + "%", (expected + 1) + "mm/h", expected + "km/h",
    ]);
    assert.deepEqual(displayed(view, date, "01:00"), Array(4).fill("—"));
  }
  assert.equal(londonTime(Date.parse("2026-06-01T23:00Z")).date, "2026-06-02");
});
