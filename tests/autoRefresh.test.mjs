import assert from "node:assert/strict";
import test from "node:test";
import { startAutoRefresh } from "../src/react-app/autoRefresh.ts";

const MINUTE = 60_000;

function setup(t, random = () => 0.5) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  t.mock.method(Math, "random", random);
  const select = Object.assign(new EventTarget(), { value: String(30 * MINUTE) });
  const readVenueIds = t.mock.fn(() => ["original"]);
  const refresh = t.mock.fn();
  const stop = startAutoRefresh(select, readVenueIds, refresh);
  t.after(stop);
  return { select, readVenueIds, refresh, stop };
}

test("each refresh gets a new offset within one minute of the selected interval", (t) => {
  let sample = 0;
  const { refresh } = setup(t, () => sample);
  sample = 1 - Number.EPSILON;

  t.mock.timers.tick(29 * MINUTE - 1);
  assert.equal(refresh.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(refresh.mock.callCount(), 1);
  t.mock.timers.tick(31 * MINUTE - 1);
  assert.equal(refresh.mock.callCount(), 1);
  t.mock.timers.tick(1);
  assert.equal(refresh.mock.callCount(), 2);
});

test("changing the dropdown immediately replaces the previous timer", (t) => {
  const { select, refresh } = setup(t);
  t.mock.timers.tick(5_000);
  select.value = String(60 * MINUTE);
  select.dispatchEvent(new Event("change"));

  t.mock.timers.tick(60 * MINUTE - 1);
  assert.equal(refresh.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(refresh.mock.callCount(), 1);
});

test("venue selections are read only when the refresh is due, without polling", (t) => {
  const { select, readVenueIds, refresh } = setup(t);
  t.mock.timers.tick(MINUTE);
  select.value = String(15 * MINUTE);
  select.dispatchEvent(new Event("change"));
  readVenueIds.mock.mockImplementation(() => ["new"]);
  t.mock.timers.tick(15 * MINUTE - 1);
  assert.equal(readVenueIds.mock.callCount(), 0);
  assert.equal(refresh.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(readVenueIds.mock.callCount(), 1);
  assert.equal(refresh.mock.callCount(), 1);
  assert.deepEqual(refresh.mock.calls[0].arguments, [["new"]]);
});

test("venue edits preserve the deadline and include last-second changes", (t) => {
  const { readVenueIds, refresh } = setup(t, () => 0.51);
  readVenueIds.mock.mockImplementation(() => ["after-filter"]);
  t.mock.timers.tick(30 * MINUTE);
  assert.equal(refresh.mock.callCount(), 0);
  readVenueIds.mock.mockImplementation(() => ["latest", "also-selected"]);
  t.mock.timers.tick(1_200);
  assert.equal(refresh.mock.callCount(), 1);
  assert.deepEqual(refresh.mock.calls[0].arguments, [["latest", "also-selected"]]);
});

test("automatic refresh reads the current mode and venues together", (t) => {
  const { readVenueIds, refresh } = setup(t);
  let settings = { venueIds: ["original"], mode: "working" };
  readVenueIds.mock.mockImplementation(() => settings);
  t.mock.timers.tick(30 * MINUTE - 1);
  settings = { venueIds: ["updated"], mode: "vacation" };
  t.mock.timers.tick(1);
  assert.deepEqual(refresh.mock.calls[0].arguments, [settings]);
  settings = { ...settings, mode: "working" };
  t.mock.timers.tick(30 * MINUTE);
  assert.deepEqual(refresh.mock.calls[1].arguments, [settings]);
});

test("clearing venues drops the old list and later selections still refresh", (t) => {
  const { readVenueIds, refresh } = setup(t);
  readVenueIds.mock.mockImplementation(() => []);
  t.mock.timers.tick(30 * MINUTE);
  assert.deepEqual(refresh.mock.calls[0].arguments, [[]]);
  readVenueIds.mock.mockImplementation(() => ["reselected"]);
  t.mock.timers.tick(30 * MINUTE);
  assert.deepEqual(refresh.mock.calls[1].arguments, [["reselected"]]);
});

test("a change event for the same interval preserves the deadline", (t) => {
  const { select, refresh } = setup(t);
  t.mock.timers.tick(30 * MINUTE - 1);
  select.dispatchEvent(new Event("change"));
  t.mock.timers.tick(1);
  assert.equal(refresh.mock.callCount(), 1);
});

test("a silent interval change is caught before the old deadline triggers a request", (t) => {
  const { select, refresh } = setup(t, () => 0.51);
  t.mock.timers.tick(30 * MINUTE + 1_199);
  select.value = String(60 * MINUTE);
  t.mock.timers.tick(1);
  assert.equal(refresh.mock.callCount(), 0);
  t.mock.timers.tick(60 * MINUTE + 1_200);
  assert.equal(refresh.mock.callCount(), 1);
});

test("cleanup cancels the refresh and removes the change listener", (t) => {
  const { select, readVenueIds, refresh, stop } = setup(t);
  stop();
  select.value = String(15 * MINUTE);
  select.dispatchEvent(new Event("change"));
  t.mock.timers.tick(60 * MINUTE);
  assert.equal(readVenueIds.mock.callCount(), 0);
  assert.equal(refresh.mock.callCount(), 0);
});
