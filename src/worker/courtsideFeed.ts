const BASE = "https://api.premiertennis.co.uk/openactive/feed/";
export const FEEDS = {
  facilities: BASE + "facility-uses",
  slots: BASE + "individual-facility-use-slots",
};

export const FACILITIES: Record<number, string> = {
  251: "bethnal_green_gardens",
  252: "king_edward_memorial_park",
  253: "poplar_recreation_ground",
  254: "ropemakers_fields",
  255: "st_johns_park",
  256: "victoria_park",
  257: "wapping_gardens",
};

export type Feed = keyof typeof FEEDS;
export type Courts = Record<string, { venue: string; number: number }>;
type Fields = Record<string, unknown>;
export type Change = {
  id: number;
  modified: number;
  data: Fields | null;
};

export class FeedError extends Error {
  retryAt: number;
  invalidCursor: boolean;

  constructor(message: string, retryAt = 0, invalidCursor = false) {
    super(message);
    this.retryAt = retryAt;
    this.invalidCursor = invalidCursor;
  }
}

function object(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function integer(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// These feeds use the RPDE (modified, id) cursor. Validate both persisted and
// returned URLs, then pass the original string to fetch without rebuilding it.
function cursor(feed: Feed, url: unknown, saved = false) {
  const base = FEEDS[feed];
  if (url === base) return [-1, -1];
  if (typeof url === "string" && url.startsWith(base + "?") && !url.includes("#")) {
    const params = new URL(url).searchParams;
    const parts = [params.get("afterTimestamp"), params.get("afterId")];
    if ([...params].length === 2 && parts.every(v => v && /^\d+$/.test(v) && integer(Number(v)))) {
      return parts.map(Number);
    }
  }
  throw new FeedError("Invalid " + feed + " cursor", 0, saved);
}

function retryAfter(value: string | null) {
  if (!value) return 0;
  return /^\d+$/.test(value) ? Date.now() + Number(value) * 1000 : Date.parse(value) || 0;
}

function change(feed: Feed, raw: unknown): Change {
  if (!object(raw) || !integer(raw.id) || !integer(raw.modified) ||
      raw.kind !== (feed === "facilities" ? "FacilityUse" : "IndividualFacilityUse/Slot")) {
    throw new FeedError("Invalid " + feed + " change");
  }
  const { id, modified, state, data } = raw;
  if (state === "deleted") return { id, modified, data: null };
  if (state !== "updated" || !object(data)) throw new FeedError("Invalid " + feed + " state or data");
  return { id, modified, data };
}

export async function readPage(feed: Feed, url: string) {
  const [timestamp, id] = cursor(feed, url, true);
  const response = await fetch(url, {
    headers: { Accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const status = response.status;
    const expired = url !== FEEDS[feed] && [400, 404, 410, 422].includes(status);
    const delay = [429, 503].includes(status) ? Date.now() + 60_000 : 0;
    throw new FeedError(feed + " HTTP " + status, Math.max(delay, retryAfter(response.headers.get("Retry-After"))), expired);
  }
  const page: unknown = await response.json();
  if (!object(page) || !Array.isArray(page.items) || typeof page.next !== "string") {
    throw new FeedError("Malformed " + feed + " page");
  }
  const [nextTimestamp, nextId] = cursor(feed, page.next);
  const done = !page.items.length && url === page.next;
  if (!done && (nextTimestamp < timestamp || (nextTimestamp === timestamp && nextId <= id))) {
    throw new FeedError("Loop or backwards cursor in " + feed);
  }
  return { next: page.next, done, items: page.items.map(raw => change(feed, raw)) };
}

export function updateCourts(courts: Courts, { id, data }: Change) {
  const venue = FACILITIES[id];
  if (!venue) return;
  const previous = Object.keys(courts).filter(key => courts[key].venue === venue);
  for (const key of previous) delete courts[key];
  if (!data) return;

  const facility = FEEDS.facilities + "/" + id;
  const tennis = data.facilityType === undefined || (Array.isArray(data.facilityType) &&
    data.facilityType.some(type => object(type) && type.prefLabel === "Tennis Court"));
  if (!tennis || data["@id"] !== facility || !Array.isArray(data.individualFacilityUse)) {
    throw new FeedError("Invalid directory entry for " + venue);
  }
  const seen = new Set<number>();
  for (const entry of data.individualFacilityUse) {
    if (!object(entry) || typeof entry.name !== "string") throw new FeedError("Missing court name for " + venue);
    if (/padel/i.test(entry.name)) continue;
    const match = /^(?:tennis\s+)?court\s+(\d+)$/i.exec(entry.name.trim());
    const key = entry["@id"];
    const number = Number(match?.[1]);
    const prefix = facility + "/individual-facility-uses/";
    if (!number || seen.has(number) || typeof key !== "string" || !key.startsWith(prefix) ||
        !/^\d+$/.test(key.slice(prefix.length)) || courts[key]) {
      throw new FeedError("Invalid tennis court for " + venue);
    }
    seen.add(number);
    courts[key] = { venue, number };
  }
  if (!seen.size) throw new FeedError("No tennis courts in " + venue);
}

function instant(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new FeedError("Invalid slot timestamp");
  return Date.parse(value);
}

export function slotChange(courts: Courts, { data }: Change) {
  if (!data) return null;
  const court = data.facilityUse;
  if (typeof court !== "string" || !court.startsWith(FEEDS.facilities + "/") ||
      !/^\/\d+\/individual-facility-uses\/\d+$/.test(court.slice(FEEDS.facilities.length))) {
    throw new FeedError("Invalid slot facilityUse");
  }
  if (!courts[court]) return null;
  const starts = instant(data.startDate);
  const ends = instant(data.endDate);
  const uses = data.remainingUses ?? null;
  if (ends <= starts || (uses !== null && !integer(uses))) throw new FeedError("Invalid court slot");
  const offer = Array.isArray(data.offers) && data.offers.find(o =>
    object(o) && o.identifier === "base" && o.priceCurrency === "GBP");
  const price = offer && typeof offer.price === "number" && Number.isFinite(offer.price) && offer.price >= 0
    ? offer.price : null;
  return { court, starts, ends, uses, price };
}
