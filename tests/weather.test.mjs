import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import worker, { WeatherCache } from "../src/worker/index.ts";
import { refreshForecast } from "../src/worker/weather.ts";
import { londonTime } from "../src/london.ts";
import { WEATHER_INTERVAL } from "../src/weather.ts";
import { forecastView } from "../src/react-app/forecast.ts";
import { weatherColour, weatherValue } from "../src/react-app/weatherValues.ts";

const today = Date.parse("2026-12-20T00:00Z");
const point = [51.51, -0.12];

function displayed(view, date, time) {
  return view.hour(date, time).map(({ text }) => text);
}

function fakeStorage() {
  const storage = new Map();
  return {
    get: async k => storage.get(k),
    put: async (k, v) => storage.set(k, structuredClone(v)),
    setAlarm: async at => storage.set("alarm", at),
  };
}

function environment(storage, coordinates = point.join(",")) {
  const cache = new WeatherCache({ storage }, { WEATHER_COORDINATES: coordinates });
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
    assert.equal(params.get("daily"), "sunrise,sunset");
    const lat = params.get("latitude");
    const lon = params.get("longitude");
    assert.ok(lat && !lat.includes(","));
    assert.ok(lon && !lon.includes(","));
    const n = 24 * Number(params.get("forecast_days"));
    assert.ok(n >= 14 * 24);
    requests.push(lat + "," + lon);
    const entry = {
      latitude: Number(lat), longitude: Number(lon),
      hourly_units: { apparent_temperature: "°C", precipitation_probability: "%", precipitation: "mm", wind_speed_10m: "km/h" },
      hourly: {
        time: Array.from({ length: n }, (_, hour) => today / 1000 + hour * 3600),
        apparent_temperature: Array(n).fill(0),
        precipitation_probability: Array.from({ length: n }, (_, hour) => hour % 24),
        precipitation: Array.from({ length: n }, (_, hour) => (hour % 24) / 100),
        wind_speed_10m: Array.from({ length: n }, (_, hour) => hour % 24),
      },
      daily: {
        sunrise: Array.from({ length: n / 24 }, (_, i) => today / 1000 + i * 86400 + 8 * 3600),
        sunset: Array.from({ length: n / 24 }, (_, i) => today / 1000 + i * 86400 + 16 * 3600),
      },
    };
    return responder ? responder(entry) : Response.json(entry);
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
      assert.deepEqual(values.map(v => weatherValue(metric, v).colour), expected, metric + " " + boundary);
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
    assert.deepEqual(weatherValue(metric, value), { metric, text, colour });
    for (const invalid of [null, undefined, NaN, Infinity, -Infinity, false, "0", {}, []]) {
      assert.equal(weatherColour(metric, invalid), "neutral");
      assert.equal(weatherValue(metric, invalid).text, "—");
    }
  }
});

test("switching from venue data or another location cannot reuse its forecast, even during an outage", async t => {
  let offline = false;
  const requests = simulateWeather(t, entry => offline ? new Response(null, { status: 503 }) : Response.json(entry));
  const storage = fakeStorage();
  const previous = await refreshForecast(point);
  const venue = "51.55,-0.07";
  await storage.put("snapshot", { attemptedAt: today, forecasts: { [venue]: previous.forecast } });
  const current = await (await read(environment(storage))).json();
  assert.ok(current.forecast);
  assert.deepEqual(requests, [point.join(","), point.join(",")]);
  offline = true;
  const newLocation = "51.505,0.004";
  const env = environment(storage, newLocation);
  const result = await (await read(env)).json();
  assert.equal(result.forecast, null);
  assert.equal(result.updatedAt, null);
  assert.equal(requests.at(-1), newLocation);
  offline = false;
  t.mock.timers.tick(WEATHER_INTERVAL);
  await tick(env);
  assert.ok((await (await read(env)).json()).forecast);
  assert.deepEqual(requests, [point.join(","), point.join(","), newLocation, newLocation]);
});

test("missing or invalid coordinates never trigger a request or return an unrelated location", async t => {
  const requests = simulateWeather(t);
  const storage = fakeStorage();
  await read(environment(storage));
  for (const invalid of [null, "", ",", "51,", "NaN,1", "-91,1", "1,181", "50,1,2"]) {
    const result = await (await read(environment(storage, invalid))).json();
    assert.equal(result.forecast, null);
  }
  assert.deepEqual(requests, [point.join(",")]);
});

test("a two-field snapshot upgrades immediately on startup even within the same half hour", async t => {
  const calls = simulateWeather(t);
  const snapshot = await refreshForecast(point);
  delete snapshot.forecast.precipitation;
  delete snapshot.forecast.wind;
  const storage = fakeStorage();
  await storage.put("snapshot", { location: point.join(","), snapshot });
  const env = environment(storage);
  const [first] = await Promise.all([read(env, { "If-None-Match": `"${today}"` }), read(env), tick(env)]);
  assert.equal(first.status, 200);
  const fresh = forecastView(await first.json());
  assert.equal(fresh.partial, false);
  assert.deepEqual(displayed(fresh, "2026-12-20", "10:00"), ["0°C", "11%", "0.11mm/h", "10km/h"]);
  await read(environment(storage));
  assert.equal(calls.length, 2);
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
  assert.equal((await storage.get("snapshot")).snapshot.updatedAt, alarm);
  assert.equal(await storage.get("alarm"), alarm + WEATHER_INTERVAL);
  await tick(env);
  assert.equal(calls.length, 3);
  t.mock.timers.tick(WEATHER_INTERVAL);
  await Promise.all([tick(env), env.alarm(), read(env)]);
  assert.equal(calls.length, 4);
});

test("an unsuccessful upgrade keeps the legacy readings and waits until the next period to retry", async t => {
  let offline = false;
  const calls = simulateWeather(t, entry => offline ? new Response(null, { status: 503 }) : Response.json(entry));
  const previous = await refreshForecast(point);
  delete previous.forecast.precipitation;
  delete previous.forecast.wind;
  const storage = fakeStorage();
  await storage.put("snapshot", { location: point.join(","), snapshot: previous });
  offline = true;
  const cached = await (await read(environment(storage))).json();
  assert.deepEqual(displayed(forecastView(cached), "2026-12-20", "10:00"), ["0°C", "11%", "—", "—"]);
  const restarted = environment(storage);
  await read(restarted);
  assert.equal(calls.length, 2);
  offline = false;
  t.mock.timers.tick(WEATHER_INTERVAL);
  await restarted.alarm();
  const next = await (await read(restarted)).json();
  assert.deepEqual(displayed(forecastView(next), "2026-12-20", "10:00"), ["0°C", "11%", "0.11mm/h", "10km/h"]);
});

test("a sub-hourly interval cannot be reported as an hourly precipitation rate", async t => {
  simulateWeather(t, entry => {
    entry.hourly.time[10] += 45 * 60;
    entry.hourly.precipitation[11] = 0.6;
    return Response.json(entry);
  });
  const view = forecastView(await refreshForecast(point));
  assert.deepEqual(displayed(view, "2026-12-20", "10:00"), Array(4).fill("—"));
  assert.deepEqual(displayed(view, "2026-12-20", "11:00"), ["0°C", "12%", "0.12mm/h", "11km/h"]);
});

test("cron runs twice an hour without visitors, requests only the configured location, and persists across restarts", async t => {
  const config = JSON.parse(readFileSync("wrangler.json", "utf8"));
  assert.deepEqual(config.triggers.crons, ["*/30 * * * *"]);
  const requests = simulateWeather(t);
  const storage = fakeStorage();
  const env = environment(storage);
  await tick(env);
  assert.deepEqual(requests, [point.join(",")]);
  t.mock.timers.tick(WEATHER_INTERVAL);
  await Promise.all([tick(env), tick(env)]);
  assert.equal(requests.length, 2);
  const afterRestart = environment(storage);
  const response = await read(afterRestart);
  assert.equal((await response.json()).updatedAt, today + WEATHER_INTERVAL);
  const recheck = await read(afterRestart, { "If-None-Match": response.headers.get("ETag") });
  assert.equal(recheck.status, 304);
  assert.equal(requests.length, 2);
});

test("a cold cache loads once, simultaneous startup and cron share work, later reads are cache-only", async t => {
  const requests = simulateWeather(t);
  const env = environment(fakeStorage());
  const [response] = await Promise.all([read(env), read(env), tick(env)]);
  const snapshot = await response.json();
  assert.equal(snapshot.updatedAt, today);
  const single = forecastView(snapshot);
  assert.deepEqual(displayed(single, "2026-12-22", "10:30"), ["0°C", "11%", "0.11mm/h", "10km/h"]);
  assert.deepEqual(single.solar("2026-12-20"), { sunrise: "08:00", sunset: "16:00" });
  assert.deepEqual(displayed(single, "2027-01-02", "22:00"), ["0°C", "23%", "0.23mm/h", "22km/h"]);
  assert.deepEqual(Object.keys(snapshot).sort(), ["attemptedAt", "forecast", "updatedAt"]);
  for (const coordinate of point) {
    assert.ok(!JSON.stringify(snapshot).includes(String(coordinate)));
    assert.ok(!response.headers.get("ETag").includes(String(coordinate)));
  }
  assert.equal(single.stale(today), false);
  assert.equal(single.partial, false);
  assert.equal(single.stale(today + WEATHER_INTERVAL * 2), true);
  t.mock.timers.tick(2 * WEATHER_INTERVAL);
  await read(env);
  await read(env);
  assert.deepEqual(requests, [point.join(",")]);
});

test("failed refreshes retain timestamps and forecasts, a cold failure never fabricates readings", async t => {
  let failure;
  const calls = simulateWeather(t, entry => {
    if (failure === "timeout") throw new DOMException("Timeout", "TimeoutError");
    if (failure === "malformed") return new Response("<html>");
    if (failure === "empty") return Response.json([]);
    if (failure === "wrong location") return Response.json({ ...entry, latitude: 33 });
    if (failure === "http") return new Response(null, { status: 502 });
    return Response.json(entry);
  });
  const env = environment(fakeStorage());
  const initial = await (await read(env)).json();
  for (failure of ["http", "malformed", "empty", "wrong location", "timeout"]) {
    t.mock.timers.tick(WEATHER_INTERVAL);
    await tick(env);
    const cached = await (await read(env)).json();
    assert.equal(cached.updatedAt, initial.updatedAt);
    assert.deepEqual(cached.forecast, initial.forecast);
    assert.ok(forecastView(cached).stale(Date.now()));
  }
  const empty = environment(fakeStorage());
  const result = await (await read(empty)).json();
  await read(empty);
  assert.equal(result.updatedAt, null);
  assert.deepEqual(displayed(forecastView(result), "2026-12-20", "10:00"), Array(4).fill("—"));
  assert.equal(calls.length, 7);
});

test("partial responses preserve valid fields and mark gaps", async t => {
  let partial = false;
  simulateWeather(t, entry => {
    if (partial) {
      entry.hourly.apparent_temperature[10] = -3;
      entry.hourly.precipitation_probability[11] = 101;
      entry.hourly.precipitation[11] = -1;
      entry.hourly.wind_speed_10m[10] = null;
      entry.hourly.time[12] = null;
    }
    return Response.json(entry);
  });
  const initial = await refreshForecast(point);
  partial = true;
  t.mock.timers.tick(WEATHER_INTERVAL);
  const next = await refreshForecast(point, initial);
  const view = forecastView(next);
  assert.ok(view.partial);
  assert.ok(view.stale(Date.now()));
  assert.deepEqual(displayed(view, "2026-12-20", "10:00"), ["-3°C", "11%", "0.11mm/h", "10km/h"]);
  const uncached = forecastView(await refreshForecast(point));
  assert.deepEqual(displayed(uncached, "2026-12-20", "10:00"), ["-3°C", "—", "—", "—"]);
  assert.deepEqual(displayed(uncached, "2026-12-20", "12:00"), Array(4).fill("—"));
});

test("cached values are matched by timestamp across midnight and invalid units are ignored", async t => {
  let nextDay = false;
  simulateWeather(t, entry => {
    if (!nextDay) {
      entry.hourly.apparent_temperature[34] = -4;
      entry.hourly.precipitation[35] = 0.35;
      entry.hourly.wind_speed_10m[34] = 27;
    } else {
      entry.hourly.time = entry.hourly.time.map(s => s + 86400);
      entry.hourly_units = { apparent_temperature: "°F", precipitation_probability: "%", precipitation: "inch", wind_speed_10m: "mph" };
      entry.hourly.precipitation_probability[11] = 72;
      entry.daily.sunrise[1] = null;
    }
    return Response.json(entry);
  });
  const initial = await refreshForecast(point);
  t.mock.timers.tick(86400_000);
  nextDay = true;
  const snapshot = await refreshForecast(point, initial);
  const view = forecastView(snapshot);
  assert.ok(view.stale(Date.now()));
  assert.deepEqual(displayed(view, "2026-12-21", "10:00"), ["-4°C", "72%", "0.35mm/h", "27km/h"]);
  assert.equal(view.solar("2026-12-21").sunrise, "08:00");
  assert.deepEqual(displayed(view, "2027-01-03", "10:00"), ["—", "11%", "—", "—"]);
  snapshot.forecast.start = 1e30;
  assert.equal(forecastView(snapshot).count, 0);
});

test("London daylight saving changes use the right instant for each hour", () => {
  for (const [date, expected] of [["2026-03-29", 9], ["2026-10-25", 10]]) {
    const start = Date.parse(date + "T00:00:00Z") / 1000;
    const values = Array.from({ length: 24 }, (_, i) => i);
    const view = forecastView({ forecast: {
      start, temperature: values, rain: values, precipitation: values, wind: values, updatedAt: today,
    } });
    assert.deepEqual(displayed(view, date, "10:00"), [
      expected + "°C", (expected + 1) + "%", (expected + 1) + "mm/h", expected + "km/h",
    ]);
    assert.deepEqual(displayed(view, date, "01:00"), Array(4).fill("—"));
  }
  assert.equal(londonTime(Date.parse("2026-06-01T23:00Z")).date, "2026-06-02");
});
