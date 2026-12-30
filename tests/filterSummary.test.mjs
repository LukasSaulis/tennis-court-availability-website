import assert from "node:assert/strict";
import test from "node:test";
import { dropdownSummary, filterBadge } from "../src/react-app/filterSummary.ts";

function selection(title, labels, selectedValues = labels) {
  return { title, options: labels.map(label => ({ value: label, label })), selectedValues };
}

test("unrestricted fields and empty venue lists do not add badges", () => {
  const all = selection("Free Courts", ["Yes", "No"], ["No", "Yes"]);
  assert.equal(dropdownSummary(all), "All");
  assert.equal(filterBadge(all), null);
  const empty = selection("Venues", []);
  assert.equal(dropdownSummary(empty), "No matching venues");
  assert.equal(filterBadge(empty), null);
});

test("badges distinguish both sides of each yes/no filter", () => {
  for (const [title, yes, no] of [
    ["Indoors", "Indoor courts", "Outdoor courts"],
    ["Floodlights", "With floodlights", "No floodlights"],
    ["Free Courts", "Free courts", "Paid courts"],
    ["Tower Hamlets", "Tower Hamlets", "Outside Tower Hamlets"],
  ]) {
    assert.equal(filterBadge(selection(title, ["Yes", "No"], ["Yes"])), yes);
    assert.equal(filterBadge(selection(title, ["Yes", "No"], ["No"])), no);
  }
  assert.equal(filterBadge(selection("Travel Difficulty", ["Easy", "Hard"], ["Hard"])), "Hard travel");
});

test("multi-select badges describe the chosen options in menu order", () => {
  const quality = selection("Court Quality", ["Great", "Good", "Bad", "Unconfirmed"], ["Good", "Great"]);
  assert.equal(dropdownSummary(quality), "Multiple");
  assert.equal(filterBadge(quality), "Quality · Great, Good");
  const distances = ["< 30m", "30m - 45m", "45m - 1h", "1h+"];
  assert.equal(filterBadge(selection("Travel Distance", distances, distances.slice(0, 3))), "Travel under 1h");
  assert.equal(filterBadge(selection("Travel Distance", distances, ["1h+", "< 30m"])), "Distance · < 30m, 1h+");
  const price = selection("Travel Price (£)", ["< 2", "2 - 3", "3 - 4", "4+"], ["2 - 3", "4+"]);
  assert.equal(filterBadge(price), "Price (£) · 2–3, 4+");
});

test("venue badges use the venue label or count and preserve the detailed button summary", () => {
  const venues = {
    title: "Venues", listMultipleSelections: true,
    options: ["Elmhurst", "Gladstone", "Loxford", "Valentines"].map((label, i) => ({ label, value: String(i) })),
    selectedValues: ["2"],
  };
  assert.equal(filterBadge(venues), "Loxford");
  const several = { ...venues, selectedValues: ["2", "0", "1"] };
  assert.equal(filterBadge(several), "3 venues");
  assert.equal(dropdownSummary(several), "Elmhurst, Gladstone + 1 more");
  assert.equal(filterBadge({ ...several, options: several.options.slice(0, 3) }), null);
});
