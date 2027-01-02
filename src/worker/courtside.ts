import { londonTime } from "../london.ts";
import { FACILITIES, FEEDS, FeedError, readPage, slotChange, updateCourts, type Change, type Courts, type Feed } from "./courtsideFeed.ts";

type Settings = { COURTSIDE_INTERVAL_MINUTES?: string; COURTSIDE_RESYNC?: string };
type Checkpoint = { courts: Courts; cursors: Record<Feed, string> };
type Job = Checkpoint & {
  feed: Feed;
  full: boolean;
  recovered?: boolean;
  started: number;
  requests: number;
  received: number;
  updated: number;
  deleted: number;
};
type SyncState = {
  published?: Checkpoint & { syncedAt: number };
  job?: Job;
  generation?: string;
  retryAt?: number;
  failures?: number;
  due?: number;
};
type Row = {
  id: number; court: string; starts: number; ends: number;
  uses: number | null; price: number | null; modified: number;
};

export type CourtSlot = {
  id: number;
  court: string;
  date: string;
  time: string;
  endDate: string;
  endTime: string;
  status: "available" | "booked" | "unknown";
  price: number | null;
};

export type CourtsideSnapshot = {
  syncedAt: number | null;
  venues: Record<string, { courtCount: number; slots: CourtSlot[] }>;
};

export function nextSync(now: number, interval: number) {
  const offset = 55_000;
  return (Math.floor((now - offset) / interval) + 1) * interval + offset;
}

function newJob(previous?: Checkpoint): Job {
  return {
    full: !previous, feed: "facilities", started: Date.now(),
    requests: 0, received: 0, updated: 0, deleted: 0,
    courts: { ...previous?.courts }, cursors: { ...(previous?.cursors ?? FEEDS) },
  };
}

const SCHEMA = "(id INTEGER PRIMARY KEY, court TEXT, starts INTEGER, ends INTEGER, uses INTEGER, price REAL, modified INTEGER)";

// The cron trigger only arms the singleton. Alarms do the network work, in
// bounded slices. The public Worker can read the published rows during a sync.
export class CourtsideCache {
  private storage: DurableObjectStorage;
  private sql: SqlStorage;
  private interval: number;
  private generation: string;
  private running?: Promise<void>;

  constructor(state: DurableObjectState, env: Settings) {
    this.storage = state.storage;
    this.sql = state.storage.sql;
    const minutes = Number(env.COURTSIDE_INTERVAL_MINUTES);
    this.interval = (Number.isSafeInteger(minutes) && minutes > 0 ? minutes : 3) * 60_000;
    this.generation = env.COURTSIDE_RESYNC ?? "";
    this.sql.exec("CREATE TABLE IF NOT EXISTS slots " + SCHEMA);
    this.sql.exec("CREATE INDEX IF NOT EXISTS by_end ON slots(ends)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS pending " + SCHEMA);
  }

  private state(): SyncState {
    return this.storage.kv.get<SyncState>("sync") ?? {};
  }

  async fetch(request: Request) {
    if (request.method === "POST") {
      const state = this.state();
      if (!this.running) {
        // Re-arm from the durable deadline even if a previous alarm was lost
        // on restart. An interrupted import can resume immediately.
        const due = state.job || state.generation !== this.generation ? 0 : state.due ?? 0;
        await this.storage.setAlarm(Math.max(Date.now(), state.retryAt || due));
      }
      return new Response(null, { status: 204 });
    }
    const params = new URL(request.url).searchParams;
    const from = params.get("from");
    const to = params.get("to");
    if (!from || !to) return new Response(null, { status: 400 });
    return Response.json(this.snapshot(from, to));
  }

  alarm() {
    return this.running ??= this.run().finally(() => { this.running = undefined; });
  }

  private async run() {
    const state = this.state();
    const start = Date.now();
    const reset = state.generation !== this.generation;
    const due = state.retryAt || (reset || state.job ? 0 : state.due ?? 0);
    if (due > start) return this.storage.setAlarm(due);

    if (!state.job || reset) {
      state.job = newJob(reset ? undefined : state.published);
      state.generation = this.generation;
      this.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM pending");
        this.storage.kv.put("sync", state);
      });
      console.info("Courtside sync started", { at: new Date(start).toISOString(), full: state.job.full });
    }

    const job = state.job;
    try {
      // Page and wall-time budgets limit one alarm, never the length of a feed.
      for (let i = 0; i < 12 && Date.now() - start < 40_000; i++) {
        const page = await readPage(job.feed, job.cursors[job.feed]);
        this.storage.transactionSync(() => {
          job.requests++;
          job.received += page.items.length;
          job.cursors[job.feed] = page.next;
          if (job.feed === "facilities") {
            for (const item of page.items) updateCourts(job.courts, item);
            if (page.done) {
              if (!Object.keys(job.courts).length) throw new FeedError("No Tower Hamlets courts found");
              // A newly listed court may have slots older than the saved cursor.
              if (!job.full && Object.keys(job.courts).some(key => !state.published?.courts[key])) {
                job.full = true;
                job.cursors.slots = FEEDS.slots;
              }
              job.feed = "slots";
            }
          } else {
            this.stage(job, page.items);
            if (page.done) {
              this.publish(job, state.published);
              state.published = { cursors: job.cursors, courts: job.courts, syncedAt: Date.now() };
              state.due = nextSync(state.published.syncedAt, this.interval);
              delete state.job;
            }
          }
          state.failures = 0;
          state.retryAt = 0;
          this.storage.kv.put("sync", state);
        });
        if (!state.job) break;
      }
    } catch (error) {
      // A failed transaction may have mutated the in-memory cursor. Reload
      // exactly the checkpoint that committed together with its staged rows.
      const saved = this.state();
      const interrupted = saved.job;
      if (!interrupted) throw error;
      interrupted.requests++;
      saved.failures = (saved.failures ?? 0) + 1;
      const delay = Math.min(3600_000, 60_000 * 2 ** (saved.failures - 1));
      saved.retryAt = Math.max(Date.now() + delay, error instanceof FeedError ? error.retryAt : 0);
      this.storage.transactionSync(() => {
        // Recover once even if the expired cursor belonged to an initial
        // import. A persistently broken feed must not cause endless rebuilds.
        if (error instanceof FeedError && error.invalidCursor && !interrupted.recovered) {
          saved.job = { ...newJob(), recovered: true };
          this.sql.exec("DELETE FROM pending");
        }
        this.storage.kv.put("sync", saved);
      });
      console.warn("Courtside sync paused", {
        reason: error instanceof Error ? error.message : String(error),
        feed: interrupted.feed, requests: interrupted.requests, received: interrupted.received,
        retry: new Date(saved.retryAt).toISOString(),
        lastSuccess: saved.published ? new Date(saved.published.syncedAt).toISOString() : null,
      });
      return this.storage.setAlarm(saved.retryAt);
    }
    await this.storage.setAlarm(state.job ? Date.now() + 500 : state.due!);
    if (!state.job && state.published) {
      console.info("Courtside sync completed", this.stats(job, state.published.syncedAt));
    }
  }

  private stage(job: Job, items: Change[]) {
    for (const item of items) {
      const slot = slotChange(job.courts, item);
      if (slot && slot.ends > Date.now()) {
        this.sql.exec("INSERT OR REPLACE INTO pending VALUES (?, ?, ?, ?, ?, ?, ?)",
          item.id, slot.court, slot.starts, slot.ends, slot.uses, slot.price, item.modified);
        job.updated++;
      } else {
        // Deleted items have no data. Also forget slots moved to another site.
        // Store tombstones only for IDs actually present in our published data.
        const removed = this.sql.exec("DELETE FROM pending WHERE id = ?", item.id).rowsWritten;
        const existing = !job.full && this.sql.exec(
          "INSERT INTO pending(id) SELECT id FROM slots WHERE id = ?", item.id
        ).rowsWritten;
        if (removed || existing) job.deleted++;
      }
    }
  }

  private publish(job: Job, previous?: Checkpoint) {
    if (job.full) this.sql.exec("DELETE FROM slots");
    this.sql.exec("DELETE FROM slots WHERE id IN (SELECT id FROM pending WHERE court IS NULL)");
    this.sql.exec("INSERT OR REPLACE INTO slots SELECT * FROM pending WHERE court IS NOT NULL");
    this.sql.exec("DELETE FROM pending");
    this.sql.exec("DELETE FROM slots WHERE ends <= ?", Date.now());
    for (const court of Object.keys(previous?.courts ?? {})) {
      if (!job.courts[court]) this.sql.exec("DELETE FROM slots WHERE court = ?", court);
    }
  }

  private stats(job: Job, syncedAt: number) {
    const available = Object.fromEntries(Object.values(FACILITIES).map(venue => [venue, 0]));
    for (const row of this.sql.exec<{ court: string; count: number }>(
      "SELECT court, count(*) AS count FROM slots WHERE uses > 0 GROUP BY court"
    )) {
      available[job.courts[row.court].venue] += row.count;
    }
    return {
      started: new Date(job.started).toISOString(), lastSuccess: new Date(syncedAt).toISOString(),
      elapsedMs: syncedAt - job.started, requests: job.requests, received: job.received,
      updated: job.updated, deleted: job.deleted, available,
    };
  }

  private snapshot(from: string, to: string): CourtsideSnapshot {
    const { published } = this.state();
    const venues: CourtsideSnapshot["venues"] = {};
    if (!published) return { syncedAt: null, venues };
    for (const { venue } of Object.values(published.courts)) {
      venues[venue] ??= { courtCount: 0, slots: [] };
      venues[venue].courtCount++;
    }
    // Slot identity remains the provider ID. Count each court once at a given
    // start even when a replacement ID precedes the old record's deletion.
    const seen = new Set<string>();
    for (const row of this.sql.exec<Row>(
      "SELECT * FROM slots WHERE ends > ? ORDER BY starts, court, modified DESC, id DESC", Date.now()
    )) {
      const { date, time } = londonTime(row.starts);
      if (date < from || date > to) continue;
      const key = row.court + "|" + date + time;
      if (seen.has(key)) continue;
      seen.add(key);
      const end = londonTime(row.ends);
      const { venue, number } = published.courts[row.court];
      venues[venue].slots.push({
        id: row.id, court: "Court " + number, date, time, endDate: end.date, endTime: end.time,
        status: row.uses === null ? "unknown" : row.uses > 0 ? "available" : "booked", price: row.price,
      });
    }
    return { syncedAt: published.syncedAt, venues };
  }
}
