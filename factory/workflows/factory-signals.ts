import { now } from "./lib/records.ts";
import {
  SIGNAL_FETCH_TIMEOUT_MS,
  SIGNAL_RESPONSE_BYTES_MAX,
  checkFeedUrl,
  fetchFeed,
  isDue,
  normalizeText,
  parseFeed,
  planPull,
  signalFailures,
  transportFor,
} from "./lib/signals.ts";

const { workflow, step, skip, every, store, Tick } = T3;

const feedPrefix = "factory/v1/signal-feed/";
const statePrefix = "factory/v1/signal-state/";
const filterPrefix = "factory/v1/signal-filter/";
const watchPrefix = "factory/v1/signal-watch/";
const candidatePrefix = "factory/v1/signal-candidate/";
const taskPrefix = "factory/v1/task/";

const SIGNAL_FILTER_TERMS_MAX = 16;
const SIGNAL_FILTER_TOTAL_TERMS_MAX = 32;
const SIGNAL_FILTER_TERM_LENGTH_MAX = 100;
const SIGNAL_FILTER_HOSTS_MAX = 8;
const SIGNAL_FILTER_HOST_LENGTH_MAX = 253;
const SIGNAL_FILTER_MAX_CANDIDATES_MAX = 50;
const SIGNAL_FILTER_JSON_BYTES_MAX = 4_096;

const FACTORY_SIGNAL_WATCH_MIN_TTL_MS = 60_000;
const FACTORY_SIGNAL_WATCH_MAX_TTL_MS = 7 * 86_400_000;
const FACTORY_SIGNAL_WATCH_CLOCK_SKEW_MS = 5 * 60_000;
const FACTORY_SIGNAL_WATCH_MIN_INTERVAL_MINUTES = 15;
const FACTORY_SIGNAL_WATCH_MAX_INTERVAL_MINUTES = 1_440;
const FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP = 96;

const DOTTED_DECIMAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const ASCII_HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];
const FILTER_ALLOWED_KEYS = new Set([
  "v",
  "match",
  "fields",
  "include",
  "exclude",
  "hosts",
  "maxCandidates",
]);
const FILTER_ALLOWED_FIELDS = ["title", "summary", "link"] as const;
type FilterField = (typeof FILTER_ALLOWED_FIELDS)[number];
const textEncoder = new TextEncoder();

const bounded = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const nonEmpty = Schema.Trim.check(Schema.isMinLength(1));
const sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));
const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const projectId = Schema.NullOr(nonEmpty);
const failure = Schema.NullOr(Schema.Literals(signalFailures));
const httpStatus = Schema.NullOr(Schema.Int);
const isSegment = (id: string) => id.length > 0 && !id.includes("/");

const Feed = Schema.Struct({
  v: Schema.Literal(1),
  id: Schema.String,
  url: bounded(2048),
  label: nonEmpty.check(Schema.isMaxLength(100)),
  projectId,
  addedAt: Schema.String,
});
type Feed = typeof Feed.Type;
const State = Schema.Struct({
  v: Schema.Literal(1),
  feedId: Schema.String,
  lastPullAt: Schema.String,
  lastOkAt: Schema.NullOr(Schema.String),
  etag: Schema.NullOr(bounded(200)),
  lastModified: Schema.NullOr(bounded(200)),
  failures: count,
  failure,
  httpStatus,
  items: count,
});
type State = typeof State.Type;
const SignalFilter = Schema.Struct({
  v: Schema.Literal(1),
  match: Schema.Literals(["any", "all"]),
  fields: Schema.Array(Schema.Literals(FILTER_ALLOWED_FIELDS)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FILTER_ALLOWED_FIELDS.length),
  ),
  include: Schema.Array(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SIGNAL_FILTER_TERM_LENGTH_MAX)),
  ).check(Schema.isMaxLength(SIGNAL_FILTER_TERMS_MAX)),
  exclude: Schema.Array(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SIGNAL_FILTER_TERM_LENGTH_MAX)),
  ).check(Schema.isMaxLength(SIGNAL_FILTER_TERMS_MAX)),
  hosts: Schema.Array(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SIGNAL_FILTER_HOST_LENGTH_MAX)),
  ).check(Schema.isMaxLength(SIGNAL_FILTER_HOSTS_MAX)),
  maxCandidates: Schema.NullOr(
    Schema.Int.check(
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(SIGNAL_FILTER_MAX_CANDIDATES_MAX),
    ),
  ),
});
type SignalFilter = typeof SignalFilter.Type;
const WatchStatus = Schema.Literals(["active", "expired", "cancelled"]);
type WatchStatus = typeof WatchStatus.Type;
const WatchStopReason = Schema.Literals([
  "ttl-expired",
  "poll-cap-reached",
  "owner-settled",
  "cancelled-by-user",
]);
type WatchStopReason = typeof WatchStopReason.Type;
const Watch = Schema.Struct({
  v: Schema.Literal(1),
  id: Schema.String,
  url: bounded(2048),
  label: nonEmpty.check(Schema.isMaxLength(100)),
  projectId,
  feedId: Schema.NullOr(Schema.String),
  ownerTaskId: Schema.NullOr(Schema.String),
  filter: Schema.NullOr(SignalFilter),
  createdAt: Schema.String,
  expiresAt: Schema.String,
  pollIntervalMinutes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(FACTORY_SIGNAL_WATCH_MIN_INTERVAL_MINUTES),
    Schema.isLessThanOrEqualTo(FACTORY_SIGNAL_WATCH_MAX_INTERVAL_MINUTES),
  ),
  maxPolls: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP),
  ),
  status: WatchStatus,
  statusReason: Schema.NullOr(WatchStopReason),
  stoppedAt: Schema.NullOr(Schema.String),
  polls: count,
  lastPullAt: Schema.NullOr(Schema.String),
  lastOkAt: Schema.NullOr(Schema.String),
  etag: Schema.NullOr(bounded(200)),
  lastModified: Schema.NullOr(bounded(200)),
  failures: count,
  failure,
  httpStatus,
  items: count,
});
type Watch = typeof Watch.Type;
const Candidate = Schema.Struct({
  v: Schema.Literal(1),
  id: sha256,
  feedId: Schema.String,
  projectId,
  itemKey: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
  revision: positive,
  sha256,
  title: nonEmpty.check(Schema.isMaxLength(200)),
  summary: bounded(2000),
  link: Schema.NullOr(bounded(2000)),
  state: Schema.Literals(["pending", "admitted", "dismissed"]),
  firstSeenAt: Schema.String,
  changedAt: Schema.String,
  decidedAt: Schema.NullOr(Schema.String),
  decidedRevision: Schema.NullOr(positive),
  decidedSha256: Schema.NullOr(sha256),
  taskId: Schema.NullOr(Schema.String),
});
const FeedPull = Schema.Struct({
  feedId: Schema.String,
  outcome: Schema.Literals(["ok", "not-modified", "failed", "removed", "not-due"]),
  failure,
  httpStatus,
  created: count,
  revised: count,
  reopened: count,
  unchanged: count,
  capped: count,
  skipped: count,
  overflow: count,
  pruned: count,
  filtered: Schema.optionalKey(count),
});
type FeedPull = typeof FeedPull.Type;
const WatchPull = Schema.Struct({
  watchId: Schema.String,
  outcome: Schema.Literals([
    "ok",
    "not-modified",
    "failed",
    "removed",
    "not-due",
    "expired",
    "cancelled",
  ]),
  status: Schema.NullOr(WatchStatus),
  statusReason: Schema.NullOr(WatchStopReason),
  expiresAt: Schema.NullOr(Schema.String),
  stoppedAt: Schema.NullOr(Schema.String),
  polls: count,
  maxPolls: count,
  failure,
  httpStatus,
  created: count,
  revised: count,
  reopened: count,
  unchanged: count,
  filtered: count,
  capped: count,
  skipped: count,
  overflow: count,
  pruned: count,
});
type WatchPull = typeof WatchPull.Type;
const Selection = Schema.Struct({
  due: Schema.Array(Feed),
  blocked: Schema.Array(Schema.String),
  watchesDue: Schema.optionalKey(Schema.Array(Watch)),
  blockedWatches: Schema.optionalKey(Schema.Array(Schema.String)),
  damaged: count,
});
const returns = Schema.Struct({
  feeds: Schema.Array(FeedPull),
  watches: Schema.optionalKey(Schema.Array(WatchPull)),
  damaged: count,
});

function result(
  feedId: string,
  outcome: FeedPull["outcome"],
  failure: FeedPull["failure"] = null,
  httpStatus: number | null = null,
): FeedPull {
  return {
    feedId,
    outcome,
    failure,
    httpStatus,
    created: 0,
    revised: 0,
    reopened: 0,
    unchanged: 0,
    capped: 0,
    skipped: 0,
    overflow: 0,
    pruned: 0,
  };
}

function watchResult(
  watchId: string,
  outcome: WatchPull["outcome"],
  watch: Watch | null,
  failure: WatchPull["failure"] = null,
  httpStatus: number | null = null,
): WatchPull {
  return {
    watchId,
    outcome,
    status: watch?.status ?? null,
    statusReason: watch?.statusReason ?? null,
    expiresAt: watch?.expiresAt ?? null,
    stoppedAt: watch?.stoppedAt ?? null,
    polls: watch?.polls ?? 0,
    maxPolls: watch?.maxPolls ?? 0,
    failure,
    httpStatus,
    created: 0,
    revised: 0,
    reopened: 0,
    unchanged: 0,
    filtered: 0,
    capped: 0,
    skipped: 0,
    overflow: 0,
    pruned: 0,
  };
}

const isPlainObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown));

const isAsciiHost = (raw: string): string | null => {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || /[^\x20-\x7e]/.test(trimmed)) return null;
  const normalized = trimmed.toLowerCase().replace(/\.$/, "");
  if (
    normalized.length === 0 ||
    normalized.length > SIGNAL_FILTER_HOST_LENGTH_MAX ||
    DOTTED_DECIMAL.test(normalized) ||
    !ASCII_HOSTNAME.test(normalized) ||
    LOCAL_SUFFIXES.some((suffix) => normalized.endsWith(suffix))
  ) {
    return null;
  }
  return normalized;
};

function validateSignalFilter(raw: unknown): SignalFilter | null {
  if (!isPlainObject(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!FILTER_ALLOWED_KEYS.has(key)) return null;
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(raw);
  } catch {
    return null;
  }
  if (textEncoder.encode(encoded).byteLength > SIGNAL_FILTER_JSON_BYTES_MAX) return null;
  if (raw.v !== undefined && raw.v !== 1) return null;

  const rawMatch = raw.match === undefined ? "any" : raw.match;
  if (rawMatch !== "any" && rawMatch !== "all") return null;

  let fields: Array<FilterField>;
  if (raw.fields === undefined) {
    fields = ["title", "summary"];
  } else {
    if (
      !Array.isArray(raw.fields) ||
      raw.fields.length === 0 ||
      raw.fields.length > FILTER_ALLOWED_FIELDS.length
    ) {
      return null;
    }
    const seen = new Set<FilterField>();
    fields = [];
    for (const entry of raw.fields) {
      if (entry !== "title" && entry !== "summary" && entry !== "link") return null;
      if (seen.has(entry)) return null;
      seen.add(entry);
      fields.push(entry);
    }
  }

  const parseTerms = (value: unknown) => {
    if (value === undefined) return { terms: [] as Array<string>, rawCount: 0 };
    if (!Array.isArray(value) || value.length > SIGNAL_FILTER_TERMS_MAX) return null;
    const terms: Array<string> = [];
    const seen = new Set<string>();
    for (const entry of value) {
      if (typeof entry !== "string") return null;
      const cleaned = normalizeText(entry);
      if (cleaned.length === 0 || cleaned.length > SIGNAL_FILTER_TERM_LENGTH_MAX) return null;
      const folded = cleaned.toLowerCase();
      if (!seen.has(folded)) {
        seen.add(folded);
        terms.push(cleaned);
      }
    }
    return { terms, rawCount: value.length };
  };

  const include = parseTerms(raw.include);
  const exclude = parseTerms(raw.exclude);
  if (
    include === null ||
    exclude === null ||
    include.rawCount + exclude.rawCount > SIGNAL_FILTER_TOTAL_TERMS_MAX
  ) {
    return null;
  }

  const hosts: Array<string> = [];
  if (raw.hosts !== undefined) {
    if (!Array.isArray(raw.hosts) || raw.hosts.length > SIGNAL_FILTER_HOSTS_MAX) return null;
    const seenHosts = new Set<string>();
    for (const entry of raw.hosts) {
      if (typeof entry !== "string") return null;
      const host = isAsciiHost(entry);
      if (host === null) return null;
      if (!seenHosts.has(host)) {
        seenHosts.add(host);
        hosts.push(host);
      }
    }
  }

  let maxCandidates: number | null = null;
  if (raw.maxCandidates !== undefined && raw.maxCandidates !== null) {
    if (
      typeof raw.maxCandidates !== "number" ||
      !Number.isSafeInteger(raw.maxCandidates) ||
      raw.maxCandidates < 1 ||
      raw.maxCandidates > SIGNAL_FILTER_MAX_CANDIDATES_MAX
    ) {
      return null;
    }
    maxCandidates = raw.maxCandidates;
  }

  const canonical: SignalFilter = {
    v: 1,
    match: rawMatch,
    fields,
    include: include.terms,
    exclude: exclude.terms,
    hosts,
    maxCandidates,
  };
  if (textEncoder.encode(JSON.stringify(canonical)).byteLength > SIGNAL_FILTER_JSON_BYTES_MAX) {
    return null;
  }
  return canonical;
}

type Filterable = {
  readonly title: string;
  readonly summary: string;
  readonly link: string | null;
};

function matchesSignalFilter(item: Filterable, filter: SignalFilter) {
  if (filter.hosts.length > 0) {
    let host: string | null = null;
    if (item.link !== null) {
      try {
        host = new URL(item.link).hostname.toLowerCase().replace(/\.$/, "");
      } catch {
        host = null;
      }
    }
    if (host === null || !filter.hosts.includes(host)) {
      return false;
    }
  }
  const haystacks = filter.fields.map((field) =>
    field === "title"
      ? normalizeText(item.title).toLowerCase()
      : field === "summary"
        ? normalizeText(item.summary).toLowerCase()
        : (item.link ?? "").toLowerCase(),
  );
  const excluded = filter.exclude.some((term) => {
    const needle = term.toLowerCase();
    return haystacks.some((text) => text.includes(needle));
  });
  if (excluded) {
    return false;
  }
  if (filter.include.length > 0) {
    const matched =
      filter.match === "all"
        ? filter.include.every((term) => {
            const needle = term.toLowerCase();
            return haystacks.some((text) => text.includes(needle));
          })
        : filter.include.some((term) => {
            const needle = term.toLowerCase();
            return haystacks.some((text) => text.includes(needle));
          });
    if (!matched) {
      return false;
    }
  }
  return true;
}

// Every filter must match before any cap applies, so one cap never hides items from another filter.
function applySignalFilters<T extends Filterable>(
  items: ReadonlyArray<T>,
  filters: ReadonlyArray<SignalFilter>,
) {
  const caps = filters.flatMap((filter) =>
    filter.maxCandidates === null ? [] : [filter.maxCandidates],
  );
  const cap = caps.length === 0 ? null : Math.min(...caps);
  const kept: Array<T> = [];
  let filtered = 0;
  let capped = 0;
  for (const item of items) {
    if (!filters.every((filter) => matchesSignalFilter(item, filter))) {
      filtered++;
      continue;
    }
    if (cap !== null && kept.length >= cap) {
      capped++;
      continue;
    }
    kept.push(item);
  }
  return { items: kept, filtered, capped };
}

const decodeFeed = Schema.decodeUnknownOption(Feed);
const decodeState = Schema.decodeUnknownOption(State);
const decodeWatch = Schema.decodeUnknownOption(Watch);
const decodeFilter = Schema.decodeUnknownOption(SignalFilter);

// The validator fills in defaults, so a stored filter must first be complete, then pass it on the raw row.
function storedFilterAt(raw: unknown) {
  return Option.isSome(decodeFilter(raw)) ? validateSignalFilter(raw) : null;
}

type RawRow =
  | { readonly kind: "none" }
  | { readonly kind: "bad" }
  | { readonly kind: "ok"; readonly value: unknown };

// A row that is not valid JSON counts as damaged for that row only, never as a failed step.
const readRow = (key: string) =>
  store.entry(key, Schema.Json).get.pipe(
    Effect.map((row): RawRow =>
      Option.isNone(row) ? { kind: "none" } : { kind: "ok", value: row.value },
    ),
    Effect.catchTag("StoreValueError", () => Effect.succeed<RawRow>({ kind: "bad" })),
  );

const SCAN_DIGITS = "0123456789abcdef-";
// store.entries fails on the first row that is not valid JSON. Ids the server mints are UUIDs, so
// narrowing the prefix one digit at a time reads the siblings of a bad row and names the bad one.
const scanRows = Effect.fn("factorySignals.scanRows")(function* (root: string) {
  const rows: Array<{ readonly key: string; readonly value: unknown }> = [];
  const bad: Array<string> = [];
  const pending = [root];
  for (let prefix = pending.pop(); prefix !== undefined; prefix = pending.pop()) {
    const read = yield* store.entries(prefix, Schema.Json).pipe(
      Effect.map((found) => ({ found, failed: null })),
      Effect.catchTag("StoreValueError", (error) =>
        Effect.succeed({ found: [], failed: error.key }),
      ),
    );
    rows.push(...read.found);
    const failed = read.failed;
    if (failed === null) continue;
    if (!failed.startsWith(prefix)) {
      bad.push(failed);
      continue;
    }
    // A bad row at the prefix itself still leaves its children readable.
    if (failed.length === prefix.length || !SCAN_DIGITS.includes(failed.charAt(prefix.length))) {
      bad.push(failed);
    }
    for (const digit of SCAN_DIGITS) pending.push(prefix + digit);
  }
  return { rows, bad };
});
const decodeCandidate = Schema.decodeUnknownOption(Candidate);
function feedAt(id: string, raw: unknown) {
  const feed = decodeFeed(raw);
  return Option.isSome(feed) && feed.value.id === id && isSegment(id) ? feed.value : null;
}
function stateAt(id: string, raw: unknown) {
  const state = decodeState(raw);
  return Option.isSome(state) && state.value.feedId === id && isSegment(id) ? state.value : null;
}
function watchAt(id: string, raw: unknown, at: string): Watch | null {
  if (!isSegment(id)) return null;
  const decoded = decodeWatch(raw);
  if (Option.isNone(decoded)) return null;
  const watch = decoded.value;
  if (watch.id !== id || !checkFeedUrl(watch.url).ok) return null;
  const nowMs = Date.parse(at);
  const createdMs = Date.parse(watch.createdAt);
  const expiresMs = Date.parse(watch.expiresAt);
  const ttlMs = expiresMs - createdMs;
  if (
    Number.isNaN(nowMs) ||
    Number.isNaN(createdMs) ||
    Number.isNaN(expiresMs) ||
    ttlMs < FACTORY_SIGNAL_WATCH_MIN_TTL_MS ||
    ttlMs > FACTORY_SIGNAL_WATCH_MAX_TTL_MS ||
    createdMs > nowMs + FACTORY_SIGNAL_WATCH_CLOCK_SKEW_MS ||
    expiresMs > nowMs + FACTORY_SIGNAL_WATCH_MAX_TTL_MS + FACTORY_SIGNAL_WATCH_CLOCK_SKEW_MS
  ) {
    return null;
  }
  if (watch.feedId !== null && !isSegment(watch.feedId)) return null;
  if (watch.ownerTaskId !== null && !isSegment(watch.ownerTaskId)) return null;
  if (watch.filter === null) return watch;
  // Re-validate the raw row: schema decoding drops unknown keys, which would loosen the filter.
  const rawFilter = isPlainObject(raw) ? raw.filter : undefined;
  const filter = validateSignalFilter(rawFilter);
  return filter === null ? null : { ...watch, filter };
}

function watchExpiryReason(
  watch: Watch,
  at: string,
  ownerSettled: boolean,
): WatchStopReason | null {
  const nowMs = Date.parse(at);
  const expiresMs = Date.parse(watch.expiresAt);
  if (Number.isNaN(nowMs) || Number.isNaN(expiresMs) || nowMs >= expiresMs) return "ttl-expired";
  if (watch.polls >= watch.maxPolls) return "poll-cap-reached";
  if (ownerSettled) return "owner-settled";
  return null;
}

function isWatchDue(watch: Watch, at: string) {
  if (watch.lastPullAt === null) return true;
  const elapsed = Date.parse(at) - Date.parse(watch.lastPullAt);
  return Number.isNaN(elapsed) || elapsed < 0 || elapsed >= watch.pollIntervalMinutes * 60_000;
}

const isOwnerSettled = Effect.fn("factorySignals.isOwnerSettled")(function* (
  ownerTaskId: string | null,
) {
  if (ownerTaskId === null || !isSegment(ownerTaskId)) return false;
  const row = yield* readRow(taskPrefix + ownerTaskId);
  // An unreadable owner is damaged, never silently unsettled.
  if (row.kind === "bad") return null;
  if (row.kind === "none" || !isPlainObject(row.value)) return false;
  const lane = row.value.lane;
  return row.value.id === ownerTaskId && (lane === "done" || lane === "dropped");
});

// Watch and feed candidates share one prefix space, so a watch row whose id is also a feed id must
// never read, write or prune under that id.
const collidesWithFeed = Effect.fn("factorySignals.collidesWithFeed")(function* (id: string) {
  return (yield* readRow(feedPrefix + id)).kind !== "none";
});

const readFeedFilter = Effect.fn("factorySignals.readFeedFilter")(function* (feedId: string) {
  const row = yield* readRow(filterPrefix + feedId);
  if (row.kind === "none") return { status: "none" } as const;
  const filter = row.kind === "ok" ? storedFilterAt(row.value) : null;
  return filter === null ? ({ status: "damaged" } as const) : ({ status: "ok", filter } as const);
});

// A watch linked to a feed obeys that feed's validity, state, and filter in addition to its own.
const linkedFeedGate = Effect.fn("factorySignals.linkedFeedGate")(function* (feedId: string) {
  const feedRow = yield* readRow(feedPrefix + feedId);
  if (feedRow.kind === "bad") return { outcome: "damaged" } as const;
  if (feedRow.kind === "none" || !feedAt(feedId, feedRow.value)) {
    return { outcome: "removed" } as const;
  }
  const stateRow = yield* readRow(statePrefix + feedId);
  if (stateRow.kind === "bad" || (stateRow.kind === "ok" && !stateAt(feedId, stateRow.value))) {
    return { outcome: "damaged" } as const;
  }
  const filter = yield* readFeedFilter(feedId);
  if (filter.status === "damaged") return { outcome: "damaged" } as const;
  return { outcome: "ok", filter: filter.status === "ok" ? filter.filter : null } as const;
});

const selectFeeds = Effect.fn("factorySignals.selectFeeds")(function* () {
  const at = yield* now;
  const feedScan = yield* scanRows(feedPrefix);
  const stateScan = yield* scanRows(statePrefix);
  const filterScan = yield* scanRows(filterPrefix);
  const watchScan = yield* scanRows(watchPrefix);
  const feeds = feedScan.rows;
  const watchRows = watchScan.rows;
  const states = new Map<string, State | null>();
  for (const row of stateScan.rows) {
    const id = row.key.slice(statePrefix.length);
    states.set(id, stateAt(id, row.value));
  }
  const damagedFilters = new Set<string>();
  let damaged = feedScan.bad.length;
  for (const key of stateScan.bad) states.set(key.slice(statePrefix.length), null);
  for (const key of filterScan.bad) {
    damaged++;
    damagedFilters.add(key.slice(filterPrefix.length));
  }
  for (const row of filterScan.rows) {
    const id = row.key.slice(filterPrefix.length);
    if (!isSegment(id) || storedFilterAt(row.value) === null) {
      damaged++;
      damagedFilters.add(id);
    }
  }
  const due: Feed[] = [],
    blocked: string[] = [];
  for (const row of feeds) {
    const id = row.key.slice(feedPrefix.length);
    const feed = feedAt(id, row.value);
    if (!feed) {
      damaged++;
      continue;
    }
    const state = states.get(id);
    if (state === null || damagedFilters.has(id)) blocked.push(id);
    else if (isDue(state ?? null, at)) due.push(feed);
  }
  due.sort((a, b) => {
    const left = states.get(a.id)?.lastPullAt,
      right = states.get(b.id)?.lastPullAt;
    if (left !== right) return left === undefined || (right !== undefined && left < right) ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const watchesDue: Watch[] = [],
    blockedWatches: string[] = [];
  for (const key of watchScan.bad) {
    damaged++;
    const id = key.slice(watchPrefix.length);
    if (id !== "") blockedWatches.push(id);
  }
  const feedIds = new Set([
    ...feedScan.rows.map((row) => row.key.slice(feedPrefix.length)),
    ...feedScan.bad.map((key) => key.slice(feedPrefix.length)),
  ]);
  for (const row of watchRows) {
    const id = row.key.slice(watchPrefix.length);
    const watch = watchAt(id, row.value, at);
    if (!watch || feedIds.has(id)) {
      damaged++;
      blockedWatches.push(id);
      continue;
    }
    if (watch.status !== "active") continue;
    const settled = yield* isOwnerSettled(watch.ownerTaskId);
    if (settled === null) {
      damaged++;
      blockedWatches.push(id);
      continue;
    }
    if (watchExpiryReason(watch, at, settled) !== null || isWatchDue(watch, at)) {
      watchesDue.push(watch);
    }
  }
  watchesDue.sort((a, b) => {
    const left = a.lastPullAt ?? undefined,
      right = b.lastPullAt ?? undefined;
    if (left !== right) return left === undefined || (right !== undefined && left < right) ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return { due, blocked, watchesDue, blockedWatches, damaged };
});

const currentFeed = Effect.fn("factorySignals.currentFeed")(function* (selected: Feed) {
  const row = yield* store.entry(feedPrefix + selected.id, Schema.Json).get;
  if (Option.isNone(row)) return null;
  const current = feedAt(selected.id, row.value);
  return current?.url === selected.url ? current : null;
});

const reserve = Effect.fn("factorySignals.reserve")(function* (feed: Feed, at: string) {
  if (!(yield* currentFeed(feed))) return { outcome: "removed" } as const;
  const filter = yield* readFeedFilter(feed.id);
  if (filter.status === "damaged") return { outcome: "damaged" } as const;
  const key = statePrefix + feed.id;
  const row = yield* store.entry(key, Schema.Json).get;
  let previous: State | null = null;
  if (Option.isSome(row)) {
    previous = stateAt(feed.id, row.value);
    if (!previous) return { outcome: "damaged" } as const;
  }
  if (!isDue(previous, at)) return { outcome: "not-due" } as const;
  const state: State = previous
    ? { ...previous, lastPullAt: at }
    : {
        v: 1,
        feedId: feed.id,
        lastPullAt: at,
        lastOkAt: null,
        etag: null,
        lastModified: null,
        failures: 0,
        failure: null,
        httpStatus: null,
        items: 0,
      };
  yield* store.entry(key, State).set(state);
  return { outcome: "reserved", state } as const;
});

const pull = Effect.fn("factorySignals.pull")(function* (feed: Feed) {
  const at = yield* now;
  const reservation = yield* store.transaction(reserve(feed, at));
  if (reservation.outcome === "damaged") return result(feed.id, "failed", "store");
  if (reservation.outcome !== "reserved") return result(feed.id, reservation.outcome);
  const previous = reservation.state;
  const fetched = yield* Effect.promise(async () => {
    const response = await fetchFeed(feed.url, previous, transportFor(), {
      timeoutMs: SIGNAL_FETCH_TIMEOUT_MS,
      maxBytes: SIGNAL_RESPONSE_BYTES_MAX,
    });
    if (response.kind !== "ok") return response;
    const parsed = parseFeed(response.text);
    return parsed.ok
      ? ({ kind: "ok", parsed, etag: response.etag, lastModified: response.lastModified } as const)
      : ({ kind: "failed", failure: parsed.reason, httpStatus: null } as const);
  });
  return yield* store.transaction(
    Effect.gen(function* () {
      const current = yield* currentFeed(feed);
      if (!current) return result(feed.id, "removed");
      const key = statePrefix + feed.id;
      // A manual store edit during the fetch must not be repaired by overwriting a damaged row.
      const rawState = yield* store.entry(key, Schema.Json).get;
      if (Option.isSome(rawState) && !stateAt(feed.id, rawState.value))
        return result(feed.id, "failed", "store");
      const feedFilter = yield* readFeedFilter(feed.id);
      if (feedFilter.status === "damaged") return result(feed.id, "failed", "store");
      const state = store.entry(key, State);
      if (fetched.kind === "failed") {
        yield* state.set({
          ...previous,
          failures: previous.failures + 1,
          failure: fetched.failure,
          httpStatus: fetched.httpStatus,
        });
        return result(feed.id, "failed", fetched.failure, fetched.httpStatus);
      }
      if (fetched.kind === "not-modified") {
        yield* state.set({
          ...previous,
          lastOkAt: at,
          failures: 0,
          failure: null,
          httpStatus: 304,
          etag: fetched.etag ?? previous.etag,
          lastModified: fetched.lastModified ?? previous.lastModified,
        });
        return result(feed.id, "not-modified", null, 304);
      }
      const { parsed } = fetched;
      const applied =
        feedFilter.status === "ok"
          ? applySignalFilters(parsed.items, [feedFilter.filter])
          : { items: parsed.items, filtered: 0, capped: 0 };
      const prefix = `${candidatePrefix}${feed.id}/`;
      const rows = yield* store.entries(prefix, Schema.Json);
      const heads: Array<typeof Candidate.Type> = [],
        damagedIds: string[] = [];
      for (const row of rows) {
        const id = row.key.slice(prefix.length);
        const candidate = decodeCandidate(row.value);
        if (
          Option.isSome(candidate) &&
          candidate.value.feedId === feed.id &&
          candidate.value.id === id
        )
          heads.push(candidate.value);
        else damagedIds.push(id);
      }
      const { writes, deletes, counts } = planPull({
        feedId: feed.id,
        projectId: current.projectId,
        at,
        items: applied.items,
        heads,
        damagedIds,
      });
      for (const candidate of writes)
        yield* store.entry(prefix + candidate.id, Candidate).set(candidate);
      for (const id of deletes) yield* store.entry(prefix + id, Candidate).delete;
      yield* state.set({
        ...previous,
        lastOkAt: at,
        failures: 0,
        failure: null,
        httpStatus: 200,
        etag: fetched.etag,
        lastModified: fetched.lastModified,
        items: applied.items.length,
      });
      return {
        ...result(feed.id, "ok", null, 200),
        ...counts,
        capped: counts.capped + applied.capped,
        ...(feedFilter.status === "ok" ? { filtered: applied.filtered } : {}),
        skipped: counts.skipped + parsed.skipped,
        overflow: parsed.overflow,
      };
    }),
  );
});

const reserveWatch = Effect.fn("factorySignals.reserveWatch")(function* (
  selected: Watch,
  at: string,
) {
  const key = watchPrefix + selected.id;
  const row = yield* store.entry(key, Schema.Json).get;
  if (Option.isNone(row)) return { outcome: "removed" } as const;
  const current = watchAt(selected.id, row.value, at);
  if (!current || (yield* collidesWithFeed(selected.id))) return { outcome: "damaged" } as const;
  if (current.url !== selected.url) return { outcome: "removed" } as const;
  if (current.status === "cancelled") return { outcome: "cancelled", watch: current } as const;
  if (current.status === "expired") return { outcome: "expired", watch: current } as const;
  const settled = yield* isOwnerSettled(current.ownerTaskId);
  if (settled === null) return { outcome: "damaged" } as const;
  const expiredReason = watchExpiryReason(current, at, settled);
  if (expiredReason !== null) {
    const stopped: Watch = {
      ...current,
      status: "expired",
      statusReason: expiredReason,
      stoppedAt: at,
    };
    yield* store.entry(key, Watch).set(stopped);
    return { outcome: "expired", watch: stopped } as const;
  }
  // Stop conditions come first, so a removed or damaged feed cannot keep an expired watch selectable.
  if (current.feedId !== null) {
    const gate = yield* linkedFeedGate(current.feedId);
    if (gate.outcome === "removed") return { outcome: "removed" } as const;
    if (gate.outcome === "damaged") return { outcome: "damaged" } as const;
  }
  if (!isWatchDue(current, at)) return { outcome: "not-due", watch: current } as const;
  const reserved: Watch = {
    ...current,
    polls: current.polls + 1,
    lastPullAt: at,
  };
  yield* store.entry(key, Watch).set(reserved);
  return { outcome: "reserved", watch: reserved } as const;
});

const pullWatch = Effect.fn("factorySignals.pullWatch")(function* (selected: Watch) {
  const at = yield* now;
  const reservation = yield* store.transaction(reserveWatch(selected, at));
  if (reservation.outcome === "damaged") return watchResult(selected.id, "failed", null, "store");
  if (reservation.outcome === "removed") return watchResult(selected.id, "removed", null);
  if (reservation.outcome !== "reserved") {
    return watchResult(selected.id, reservation.outcome, reservation.watch);
  }
  const reserved = reservation.watch;
  const fetched = yield* Effect.promise(async () => {
    const response = await fetchFeed(
      reserved.url,
      { etag: reserved.etag, lastModified: reserved.lastModified },
      transportFor(),
      {
        timeoutMs: SIGNAL_FETCH_TIMEOUT_MS,
        maxBytes: SIGNAL_RESPONSE_BYTES_MAX,
      },
    );
    if (response.kind !== "ok") return response;
    const parsed = parseFeed(response.text);
    return parsed.ok
      ? ({ kind: "ok", parsed, etag: response.etag, lastModified: response.lastModified } as const)
      : ({ kind: "failed", failure: parsed.reason, httpStatus: null } as const);
  });
  const after = yield* now;
  return yield* store.transaction(
    Effect.gen(function* () {
      const key = watchPrefix + selected.id;
      const rawWatch = yield* store.entry(key, Schema.Json).get;
      if (Option.isNone(rawWatch)) return watchResult(selected.id, "removed", null);
      const stored = watchAt(selected.id, rawWatch.value, after);
      if (!stored || (yield* collidesWithFeed(selected.id))) {
        return watchResult(selected.id, "failed", null, "store");
      }
      if (stored.url !== selected.url) return watchResult(selected.id, "removed", null);
      if (stored.status === "cancelled") return watchResult(selected.id, "cancelled", stored);
      // A sweep that hit the poll cap while this final poll was in flight must not drop its candidates.
      const finalPoll =
        stored.status === "expired" &&
        stored.statusReason === "poll-cap-reached" &&
        stored.polls === reserved.polls;
      if (stored.status === "expired" && !finalPoll) {
        return watchResult(selected.id, "expired", stored);
      }
      const current: Watch = finalPoll
        ? { ...stored, status: "active", statusReason: null, stoppedAt: null }
        : stored;
      const settled = yield* isOwnerSettled(current.ownerTaskId);
      if (settled === null) return watchResult(selected.id, "failed", null, "store");
      const finalize = Effect.fn("factorySignals.finalizeWatch")(function* (updated: Watch) {
        const reason = watchExpiryReason(updated, after, settled);
        const finalWatch: Watch =
          reason === null
            ? updated
            : { ...updated, status: "expired", statusReason: reason, stoppedAt: after };
        yield* store.entry(key, Watch).set(finalWatch);
        return finalWatch;
      });
      // The fetch can outlast the TTL or the owner task; a stopped watch must not write candidates.
      const afterMs = Date.parse(after);
      const expiresMs = Date.parse(current.expiresAt);
      const stopReason: WatchStopReason | null =
        Number.isNaN(afterMs) || Number.isNaN(expiresMs) || afterMs >= expiresMs
          ? "ttl-expired"
          : settled
            ? "owner-settled"
            : null;
      if (stopReason !== null) {
        const stopped: Watch = {
          ...current,
          polls: reserved.polls,
          lastPullAt: reserved.lastPullAt,
          status: "expired",
          statusReason: stopReason,
          stoppedAt: after,
        };
        yield* store.entry(key, Watch).set(stopped);
        return watchResult(selected.id, "expired", stopped);
      }

      let linkedFilter: SignalFilter | null = null;
      if (current.feedId !== null) {
        const gate = yield* linkedFeedGate(current.feedId);
        if (gate.outcome === "removed") return watchResult(selected.id, "removed", null);
        if (gate.outcome === "damaged") return watchResult(selected.id, "failed", null, "store");
        linkedFilter = gate.filter;
      }

      if (fetched.kind === "failed") {
        const saved = yield* finalize({
          ...current,
          polls: reserved.polls,
          lastPullAt: reserved.lastPullAt,
          failures: reserved.failures + 1,
          failure: fetched.failure,
          httpStatus: fetched.httpStatus,
        });
        return watchResult(selected.id, "failed", saved, fetched.failure, fetched.httpStatus);
      }
      if (fetched.kind === "not-modified") {
        const saved = yield* finalize({
          ...current,
          polls: reserved.polls,
          lastPullAt: reserved.lastPullAt,
          lastOkAt: after,
          failures: 0,
          failure: null,
          httpStatus: 304,
          etag: fetched.etag ?? reserved.etag,
          lastModified: fetched.lastModified ?? reserved.lastModified,
        });
        return watchResult(selected.id, "not-modified", saved, null, 304);
      }

      const { parsed } = fetched;
      const applied = applySignalFilters(
        parsed.items,
        [linkedFilter, current.filter].filter((filter) => filter !== null),
      );
      // Each watch keeps its own candidates, so a linked feed's rows are never shared or overwritten.
      const sourceId = current.id;
      const prefix = `${candidatePrefix}${sourceId}/`;
      const rows = yield* store.entries(prefix, Schema.Json);
      const heads: Array<typeof Candidate.Type> = [],
        damagedIds: string[] = [];
      for (const row of rows) {
        const id = row.key.slice(prefix.length);
        const candidate = decodeCandidate(row.value);
        if (
          Option.isSome(candidate) &&
          candidate.value.feedId === sourceId &&
          candidate.value.id === id
        )
          heads.push(candidate.value);
        else damagedIds.push(id);
      }
      const { writes, deletes, counts } = planPull({
        feedId: sourceId,
        projectId: current.projectId,
        at: after,
        items: applied.items,
        heads,
        damagedIds,
      });
      for (const candidate of writes)
        yield* store.entry(prefix + candidate.id, Candidate).set(candidate);
      for (const id of deletes) yield* store.entry(prefix + id, Candidate).delete;
      const saved = yield* finalize({
        ...current,
        polls: reserved.polls,
        lastPullAt: reserved.lastPullAt,
        lastOkAt: after,
        failures: 0,
        failure: null,
        httpStatus: 200,
        etag: fetched.etag,
        lastModified: fetched.lastModified,
        items: applied.items.length,
      });
      return {
        ...watchResult(selected.id, "ok", saved, null, 200),
        ...counts,
        filtered: applied.filtered,
        capped: counts.capped + applied.capped,
        skipped: counts.skipped + parsed.skipped,
        overflow: parsed.overflow,
      };
    }),
  );
});

export default workflow(
  "factory-signals",
  { version: 1, payload: Tick, concurrency: 1, triggers: [every("15 minutes")], returns },
  Effect.fn(function* () {
    const selection = yield* step("feeds", { returns: Selection }, selectFeeds());
    // Runs recorded before watches existed have neither field, so version 1 stays readable.
    const { due, blocked, damaged } = selection;
    const watchesDue = selection.watchesDue ?? [];
    const blockedWatches = selection.blockedWatches ?? [];
    if (!due.length && !blocked.length && !watchesDue.length && !blockedWatches.length)
      return yield* skip("no feeds due");
    const feeds = blocked.map((id) => result(id, "failed", "store"));
    for (const feed of due) {
      const pulled = yield* step.try(`pull/${feed.id}`, { returns: FeedPull }, pull(feed));
      feeds.push(pulled.outcome === "done" ? pulled.value : result(feed.id, "failed", "store"));
    }
    const watches = blockedWatches.map((id) => watchResult(id, "failed", null, "store"));
    for (const watch of watchesDue) {
      const pulled = yield* step.try(`watch/${watch.id}`, { returns: WatchPull }, pullWatch(watch));
      watches.push(
        pulled.outcome === "done" ? pulled.value : watchResult(watch.id, "failed", null, "store"),
      );
    }
    return { feeds, watches, damaged };
  }),
);
