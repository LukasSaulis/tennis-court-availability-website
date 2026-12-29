import { HOURLY_FIELDS, validReading, type Metric } from "../weather.ts";

const severity = ["green", "yellow", "orange", "red", "purple"] as const;
const bands = {
  temperature: {
    limits: [0, 10, 20, 25, 30], inclusive: false,
    colours: ["light-blue", "blue", "green", "yellow", "red", "purple"],
  },
  rain: { limits: [10, 25, 50, 75], inclusive: true, colours: severity },
  precipitation: { limits: [0, 0.2, 0.5, 1], inclusive: true, colours: severity },
  wind: { limits: [5, 10, 20, 30], inclusive: false, colours: severity },
} as const;

export function weatherColour(metric: Metric, value: unknown) {
  if (!validReading(metric, value)) return "neutral";
  const { limits, inclusive, colours } = bands[metric];
  const index = limits.findIndex(limit => inclusive ? value <= limit : value < limit);
  return colours[index < 0 ? limits.length : index];
}

export const metricLabels = {
  temperature: "Feels like",
  rain: "Precipitation probability",
  precipitation: "Precipitation intensity",
  wind: "Wind speed",
};

const decimal = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 2, useGrouping: false });

function endpoint(metric: Metric, value: number) {
  const colour = weatherColour(metric, value);
  const text = metric === "precipitation" ? decimal.format(Math.abs(value)) : String(Math.round(value));
  return { colour, text };
}

export function weatherValue(metric: Metric, values: unknown[]) {
  const readings = values.filter((value): value is number => validReading(metric, value));
  if (!readings.length) return { metric, text: "—", colour: "neutral", lower: null };
  const low = endpoint(metric, Math.min(...readings));
  const high = endpoint(metric, Math.max(...readings));
  const unit = metric === "precipitation" ? "mm/h" : HOURLY_FIELDS[metric].unit;
  // Keep the existing venue range, collapsing identical rounded endpoints.
  const lower = low.text !== high.text ? low : null;
  return { metric, text: high.text + unit, colour: high.colour, lower };
}
