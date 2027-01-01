// oxlint-disable effecttsgo/node-builtin-import -- Signal digests use the synchronous Node crypto API.
import * as NodeCrypto from "node:crypto";

import {
  FACTORY_SIGNAL_LIST_LIMIT,
  FactorySignalCandidate,
  FactorySignalFailure,
  FactorySignalFeed,
  FactorySignalFeedState,
  type FactorySignalFeedView,
  type FactorySignalsList,
  FactoryTaskError,
} from "@t3tools/contracts/factory";
import { IsoDateTime, NonNegativeInt, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { KeyValues, layerKeyValues } from "../workflows/stepServices.ts";

const PREFIX = "factory/v1/";
const FEED_PREFIX = `${PREFIX}signal-feed/`;
const STATE_PREFIX = `${PREFIX}signal-state/`;
const FILTER_PREFIX = `${PREFIX}signal-filter/`;
const WATCH_PREFIX = `${PREFIX}signal-watch/`;
const CANDIDATE_PREFIX = `${PREFIX}signal-candidate/`;
const TASK_PREFIX = `${PREFIX}task/`;
const PAGE = 200;
const URL_MAX = 2_048;
const DOTTED_DECIMAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const ASCII_HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

export const SIGNAL_FILTER_TERMS_MAX = 16;
const SIGNAL_FILTER_TOTAL_TERMS_MAX = 32;
export const SIGNAL_FILTER_TERM_LENGTH_MAX = 100;
export const SIGNAL_FILTER_HOSTS_MAX = 8;
const SIGNAL_FILTER_HOST_LENGTH_MAX = 253;
export const SIGNAL_FILTER_MAX_CANDIDATES_MAX = 50;
const SIGNAL_FILTER_JSON_BYTES_MAX = 4_096;

export const FACTORY_SIGNAL_WATCHES_MAX = 20;
export const FACTORY_SIGNAL_WATCHES_RETAINED_MAX = 100;
const FACTORY_SIGNAL_WATCH_CLOCK_SKEW_MS = 5 * 60_000;
export const FACTORY_SIGNAL_WATCH_MIN_TTL_MS = 60_000;
export const FACTORY_SIGNAL_WATCH_DEFAULT_TTL_MS = 86_400_000;
export const FACTORY_SIGNAL_WATCH_MAX_TTL_MS = 7 * 86_400_000;
const FACTORY_SIGNAL_WATCH_MIN_INTERVAL_MINUTES = 15;
const FACTORY_SIGNAL_WATCH_DEFAULT_INTERVAL_MINUTES = 60;
const FACTORY_SIGNAL_WATCH_MAX_INTERVAL_MINUTES = 1_440;
export const FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP = 96;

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
type SignalFilterField = (typeof FILTER_ALLOWED_FIELDS)[number];

export const FactorySignalFilter = Schema.Struct({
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
export type FactorySignalFilter = typeof FactorySignalFilter.Type;

export const FactorySignalWatchStatus = Schema.Literals(["active", "expired", "cancelled"]);
export type FactorySignalWatchStatus = typeof FactorySignalWatchStatus.Type;

export const FactorySignalWatchStopReason = Schema.Literals([
  "ttl-expired",
  "poll-cap-reached",
  "owner-settled",
  "cancelled-by-user",
]);
export type FactorySignalWatchStopReason = typeof FactorySignalWatchStopReason.Type;

export const FactorySignalWatch = Schema.Struct({
  v: Schema.Literal(1),
  id: Schema.String,
  url: Schema.String.check(Schema.isMaxLength(URL_MAX)),
  label: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  projectId: Schema.NullOr(ProjectId),
  feedId: Schema.NullOr(Schema.String),
  ownerTaskId: Schema.NullOr(Schema.String),
  filter: Schema.NullOr(FactorySignalFilter),
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  pollIntervalMinutes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(FACTORY_SIGNAL_WATCH_MIN_INTERVAL_MINUTES),
    Schema.isLessThanOrEqualTo(FACTORY_SIGNAL_WATCH_MAX_INTERVAL_MINUTES),
  ),
  maxPolls: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP),
  ),
  status: FactorySignalWatchStatus,
  statusReason: Schema.NullOr(FactorySignalWatchStopReason),
  stoppedAt: Schema.NullOr(IsoDateTime),
  polls: NonNegativeInt,
  lastPullAt: Schema.NullOr(IsoDateTime),
  lastOkAt: Schema.NullOr(IsoDateTime),
  etag: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  lastModified: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  failures: NonNegativeInt,
  failure: Schema.NullOr(FactorySignalFailure),
  httpStatus: Schema.NullOr(Schema.Int),
  items: NonNegativeInt,
});
export type FactorySignalWatch = typeof FactorySignalWatch.Type;

export interface FactorySignalWatchEffectiveStatus {
  readonly watchId: string;
  readonly status: FactorySignalWatchStatus;
  readonly active: boolean;
  readonly expired: boolean;
  readonly cancelled: boolean;
  readonly statusReason: FactorySignalWatchStopReason | null;
  readonly expiresAt: string;
  readonly stoppedAt: string | null;
  readonly remainingMs: number;
  readonly polls: number;
  readonly maxPolls: number;
  readonly pollsRemaining: number;
  readonly due: boolean;
}

export interface FactorySignalWatchView {
  readonly watch: FactorySignalWatch;
  readonly effective: FactorySignalWatchEffectiveStatus;
}

export type SignalFilterRefusal =
  | "invalid-shape"
  | "unknown-field"
  | "too-large"
  | "invalid-match"
  | "invalid-fields"
  | "invalid-terms"
  | "empty-term"
  | "term-too-long"
  | "too-many-terms"
  | "invalid-host"
  | "too-many-hosts"
  | "invalid-max-candidates";

export type SignalFilterCheck =
  | { readonly ok: true; readonly filter: FactorySignalFilter }
  | { readonly ok: false; readonly reason: SignalFilterRefusal; readonly message: string };

export type SignalWatchCreateRefusal =
  | "invalid-url"
  | "invalid-label"
  | "invalid-ttl"
  | "invalid-interval"
  | "invalid-max-polls"
  | "invalid-filter"
  | "invalid-id";

export interface FactorySignalWatchCreateInput {
  readonly url: string;
  readonly label: string;
  readonly projectId: ProjectId | null;
  readonly feedId?: string | null;
  readonly ownerTaskId?: string | null;
  readonly filter?: unknown;
  readonly ttlMs?: number;
  readonly expiresAt?: string;
  readonly pollIntervalMinutes?: number;
  readonly maxPolls?: number;
}

export type SignalWatchCreateCheck =
  | {
      readonly ok: true;
      readonly spec: {
        readonly url: string;
        readonly label: string;
        readonly projectId: ProjectId | null;
        readonly feedId: string | null;
        readonly ownerTaskId: string | null;
        readonly filter: FactorySignalFilter | null;
        readonly createdAt: IsoDateTime;
        readonly expiresAt: IsoDateTime;
        readonly pollIntervalMinutes: number;
        readonly maxPolls: number;
      };
    }
  | { readonly ok: false; readonly reason: SignalWatchCreateRefusal; readonly message: string };

const textEncoder = new TextEncoder();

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

/** Validates and canonicalizes a capped signal filter; fails closed on any malformed or over-cap input. */
export function validateSignalFilter(raw: unknown): SignalFilterCheck {
  if (!Predicate.isObject(raw) || Array.isArray(raw) || typeof raw === "function") {
    return {
      ok: false,
      reason: "invalid-shape",
      message: "A signal filter must be a JSON object.",
    };
  }
  for (const key of Object.keys(raw)) {
    if (!FILTER_ALLOWED_KEYS.has(key)) {
      return {
        ok: false,
        reason: "unknown-field",
        message: `Unknown signal filter field: ${key}.`,
      };
    }
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(raw);
  } catch {
    return {
      ok: false,
      reason: "invalid-shape",
      message: "A signal filter must be JSON serializable.",
    };
  }
  if (textEncoder.encode(encoded).byteLength > SIGNAL_FILTER_JSON_BYTES_MAX) {
    return {
      ok: false,
      reason: "too-large",
      message: `A signal filter is at most ${SIGNAL_FILTER_JSON_BYTES_MAX} bytes.`,
    };
  }

  if (raw.v !== undefined && raw.v !== 1) {
    return { ok: false, reason: "invalid-shape", message: "Signal filter version must be 1." };
  }

  const rawMatch = raw.match === undefined ? "any" : raw.match;
  if (rawMatch !== "any" && rawMatch !== "all") {
    return {
      ok: false,
      reason: "invalid-match",
      message: 'Signal filter match must be "any" or "all".',
    };
  }

  let fields: Array<SignalFilterField>;
  if (raw.fields === undefined) {
    fields = ["title", "summary"];
  } else {
    if (
      !Array.isArray(raw.fields) ||
      raw.fields.length === 0 ||
      raw.fields.length > FILTER_ALLOWED_FIELDS.length
    ) {
      return {
        ok: false,
        reason: "invalid-fields",
        message: "Signal filter fields must list 1 to 3 distinct fields.",
      };
    }
    const seenFields = new Set<SignalFilterField>();
    fields = [];
    for (const entry of raw.fields) {
      if (entry !== "title" && entry !== "summary" && entry !== "link") {
        return {
          ok: false,
          reason: "invalid-fields",
          message: 'Signal filter fields must be drawn from "title", "summary", and "link".',
        };
      }
      if (seenFields.has(entry)) {
        return {
          ok: false,
          reason: "invalid-fields",
          message: "Signal filter fields cannot contain duplicates.",
        };
      }
      seenFields.add(entry);
      fields.push(entry);
    }
  }

  const parseTerms = (
    value: unknown,
    name: "include" | "exclude",
  ):
    | { readonly ok: true; readonly terms: Array<string>; readonly rawCount: number }
    | { readonly ok: false; readonly reason: SignalFilterRefusal; readonly message: string } => {
    if (value === undefined) return { ok: true, terms: [], rawCount: 0 };
    if (!Array.isArray(value)) {
      return {
        ok: false,
        reason: "invalid-terms",
        message: `Signal filter ${name} must be a list of strings.`,
      };
    }
    if (value.length > SIGNAL_FILTER_TERMS_MAX) {
      return {
        ok: false,
        reason: "too-many-terms",
        message: `Signal filter ${name} allows at most ${SIGNAL_FILTER_TERMS_MAX} terms.`,
      };
    }
    const terms: Array<string> = [];
    const seen = new Set<string>();
    for (const item of value) {
      if (typeof item !== "string") {
        return {
          ok: false,
          reason: "invalid-terms",
          message: `Signal filter ${name} entries must be strings.`,
        };
      }
      const cleaned = normalizeText(item);
      if (cleaned.length === 0) {
        return {
          ok: false,
          reason: "empty-term",
          message: `Signal filter ${name} terms must not be empty.`,
        };
      }
      if (cleaned.length > SIGNAL_FILTER_TERM_LENGTH_MAX) {
        return {
          ok: false,
          reason: "term-too-long",
          message: `Signal filter ${name} terms are at most ${SIGNAL_FILTER_TERM_LENGTH_MAX} characters.`,
        };
      }
      const folded = cleaned.toLowerCase();
      if (!seen.has(folded)) {
        seen.add(folded);
        terms.push(cleaned);
      }
    }
    return { ok: true, terms, rawCount: value.length };
  };

  const include = parseTerms(raw.include, "include");
  if (!include.ok) return include;
  const exclude = parseTerms(raw.exclude, "exclude");
  if (!exclude.ok) return exclude;
  if (include.rawCount + exclude.rawCount > SIGNAL_FILTER_TOTAL_TERMS_MAX) {
    return {
      ok: false,
      reason: "too-many-terms",
      message: `A signal filter allows at most ${SIGNAL_FILTER_TOTAL_TERMS_MAX} total terms.`,
    };
  }

  const hosts: Array<string> = [];
  if (raw.hosts !== undefined) {
    if (!Array.isArray(raw.hosts)) {
      return {
        ok: false,
        reason: "invalid-host",
        message: "Signal filter hosts must be a list of public hostnames.",
      };
    }
    if (raw.hosts.length > SIGNAL_FILTER_HOSTS_MAX) {
      return {
        ok: false,
        reason: "too-many-hosts",
        message: `A signal filter allows at most ${SIGNAL_FILTER_HOSTS_MAX} hosts.`,
      };
    }
    const seenHosts = new Set<string>();
    for (const entry of raw.hosts) {
      if (typeof entry !== "string") {
        return {
          ok: false,
          reason: "invalid-host",
          message: "Signal filter hosts must be strings.",
        };
      }
      const host = isAsciiHost(entry);
      if (host === null) {
        return {
          ok: false,
          reason: "invalid-host",
          message: "Signal filter hosts must be public ASCII domain names.",
        };
      }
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
      return {
        ok: false,
        reason: "invalid-max-candidates",
        message: `Signal filter maxCandidates must be an integer from 1 to ${SIGNAL_FILTER_MAX_CANDIDATES_MAX}.`,
      };
    }
    maxCandidates = raw.maxCandidates;
  }

  const canonical: FactorySignalFilter = {
    v: 1,
    match: rawMatch,
    fields,
    include: include.terms,
    exclude: exclude.terms,
    hosts,
    maxCandidates,
  };
  if (textEncoder.encode(JSON.stringify(canonical)).byteLength > SIGNAL_FILTER_JSON_BYTES_MAX) {
    return {
      ok: false,
      reason: "too-large",
      message: `A signal filter is at most ${SIGNAL_FILTER_JSON_BYTES_MAX} bytes.`,
    };
  }
  return { ok: true, filter: canonical };
}

export interface FilterableSignalItem {
  readonly title: string;
  readonly summary: string;
  readonly link: string | null;
}

function matchesSignalFilter(item: FilterableSignalItem, filter: FactorySignalFilter): boolean {
  if (filter.hosts.length > 0) {
    const parsed = item.link === null ? null : URL.parse(item.link);
    if (
      parsed === null ||
      !filter.hosts.includes(parsed.hostname.toLowerCase().replace(/\.$/, ""))
    ) {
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
  for (const term of filter.exclude) {
    const needle = term.toLowerCase();
    if (haystacks.some((text) => text.includes(needle))) return false;
  }
  if (filter.include.length === 0) return true;
  if (filter.match === "all") {
    return filter.include.every((term) => {
      const needle = term.toLowerCase();
      return haystacks.some((text) => text.includes(needle));
    });
  }
  return filter.include.some((term) => {
    const needle = term.toLowerCase();
    return haystacks.some((text) => text.includes(needle));
  });
}

/** Applies a capped filter in item order; fails closed if the filter itself is malformed or over-cap. */
export function applySignalFilter<T extends FilterableSignalItem>(
  items: ReadonlyArray<T>,
  rawFilter: unknown,
):
  | {
      readonly ok: true;
      readonly items: ReadonlyArray<T>;
      readonly filtered: number;
      readonly capped: number;
    }
  | { readonly ok: false; readonly reason: SignalFilterRefusal; readonly message: string } {
  const checked = validateSignalFilter(rawFilter);
  if (!checked.ok) return checked;
  const { filter } = checked;
  const kept: Array<T> = [];
  let filtered = 0;
  let capped = 0;
  for (const item of items) {
    if (!matchesSignalFilter(item, filter)) {
      filtered++;
      continue;
    }
    if (filter.maxCandidates !== null && kept.length >= filter.maxCandidates) {
      capped++;
      continue;
    }
    kept.push(item);
  }
  return { ok: true, items: kept, filtered, capped };
}

const isIsoTimestamp = Schema.is(IsoDateTime);

/** Validates a bounded TTL watch specification; fails closed on invalid URL, TTL, caps, or filter. */
export function validateSignalWatchCreate(
  input: FactorySignalWatchCreateInput,
  nowIso: IsoDateTime,
): SignalWatchCreateCheck {
  const checkedUrl = checkFeedUrl(input.url);
  if (!checkedUrl.ok) {
    return {
      ok: false,
      reason: "invalid-url",
      message: `Invalid watch feed URL (${checkedUrl.reason}).`,
    };
  }
  const label = normalizeText(input.label);
  if (label.length < 1 || label.length > 100) {
    return {
      ok: false,
      reason: "invalid-label",
      message: "A watch's name is 1 to 100 characters.",
    };
  }
  const feedId = input.feedId ?? null;
  if (feedId !== null && !isSegment(feedId)) {
    return { ok: false, reason: "invalid-id", message: "Watch feedId is invalid." };
  }
  const ownerTaskId = input.ownerTaskId ?? null;
  if (ownerTaskId !== null && !isSegment(ownerTaskId)) {
    return { ok: false, reason: "invalid-id", message: "Watch ownerTaskId is invalid." };
  }
  if (input.ttlMs !== undefined && input.expiresAt !== undefined) {
    return {
      ok: false,
      reason: "invalid-ttl",
      message: "Specify either ttlMs or expiresAt, not both.",
    };
  }
  const nowMs = Date.parse(nowIso);
  if (Number.isNaN(nowMs)) {
    return { ok: false, reason: "invalid-ttl", message: "Current timestamp is invalid." };
  }
  let expiresAt: IsoDateTime;
  let ttlMs: number;
  if (input.expiresAt !== undefined) {
    const parsedExpires = Date.parse(input.expiresAt);
    if (!isIsoTimestamp(input.expiresAt) || Number.isNaN(parsedExpires)) {
      return {
        ok: false,
        reason: "invalid-ttl",
        message: "Watch expiresAt must be a valid ISO timestamp.",
      };
    }
    ttlMs = parsedExpires - nowMs;
    if (ttlMs < FACTORY_SIGNAL_WATCH_MIN_TTL_MS || ttlMs > FACTORY_SIGNAL_WATCH_MAX_TTL_MS) {
      return {
        ok: false,
        reason: "invalid-ttl",
        message: "Watch expiry must be between 1 minute and 7 days from creation.",
      };
    }
    expiresAt = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(parsedExpires)));
  } else {
    ttlMs = input.ttlMs ?? FACTORY_SIGNAL_WATCH_DEFAULT_TTL_MS;
    if (
      typeof ttlMs !== "number" ||
      !Number.isSafeInteger(ttlMs) ||
      ttlMs < FACTORY_SIGNAL_WATCH_MIN_TTL_MS ||
      ttlMs > FACTORY_SIGNAL_WATCH_MAX_TTL_MS
    ) {
      return {
        ok: false,
        reason: "invalid-ttl",
        message: "Watch ttlMs must be an integer between 1 minute and 7 days.",
      };
    }
    expiresAt = IsoDateTime.make(DateTime.formatIso(DateTime.makeUnsafe(nowMs + ttlMs)));
  }

  const pollIntervalMinutes =
    input.pollIntervalMinutes ?? FACTORY_SIGNAL_WATCH_DEFAULT_INTERVAL_MINUTES;
  if (
    typeof pollIntervalMinutes !== "number" ||
    !Number.isSafeInteger(pollIntervalMinutes) ||
    pollIntervalMinutes < FACTORY_SIGNAL_WATCH_MIN_INTERVAL_MINUTES ||
    pollIntervalMinutes > FACTORY_SIGNAL_WATCH_MAX_INTERVAL_MINUTES
  ) {
    return {
      ok: false,
      reason: "invalid-interval",
      message: `Watch pollIntervalMinutes must be an integer from ${FACTORY_SIGNAL_WATCH_MIN_INTERVAL_MINUTES} to ${FACTORY_SIGNAL_WATCH_MAX_INTERVAL_MINUTES}.`,
    };
  }

  const defaultMaxPolls = Math.min(
    FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP,
    Math.max(1, Math.ceil(ttlMs / (pollIntervalMinutes * 60_000))),
  );
  const maxPolls = input.maxPolls ?? defaultMaxPolls;
  if (
    typeof maxPolls !== "number" ||
    !Number.isSafeInteger(maxPolls) ||
    maxPolls < 1 ||
    maxPolls > FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP
  ) {
    return {
      ok: false,
      reason: "invalid-max-polls",
      message: `Watch maxPolls must be an integer from 1 to ${FACTORY_SIGNAL_WATCH_MAX_POLLS_CAP}.`,
    };
  }

  let filter: FactorySignalFilter | null = null;
  if (input.filter !== undefined && input.filter !== null) {
    const checkedFilter = validateSignalFilter(input.filter);
    if (!checkedFilter.ok) {
      return { ok: false, reason: "invalid-filter", message: checkedFilter.message };
    }
    filter = checkedFilter.filter;
  }

  return {
    ok: true,
    spec: {
      url: checkedUrl.url,
      label,
      projectId: input.projectId,
      feedId,
      ownerTaskId,
      filter,
      createdAt: nowIso,
      expiresAt,
      pollIntervalMinutes,
      maxPolls,
    },
  };
}

/** Computes a watch's deterministic effective status at `nowIso` without mutating state. */
export function evaluateWatchStatus(
  watch: FactorySignalWatch,
  nowIso: string,
  ownerSettled = false,
): FactorySignalWatchEffectiveStatus {
  const nowMs = Date.parse(nowIso);
  const expiresMs = Date.parse(watch.expiresAt);
  const pollsRemaining = Math.max(0, watch.maxPolls - watch.polls);

  if (watch.status === "cancelled") {
    return {
      watchId: watch.id,
      status: "cancelled",
      active: false,
      expired: false,
      cancelled: true,
      statusReason: watch.statusReason ?? "cancelled-by-user",
      expiresAt: watch.expiresAt,
      stoppedAt: watch.stoppedAt,
      remainingMs: 0,
      polls: watch.polls,
      maxPolls: watch.maxPolls,
      pollsRemaining: 0,
      due: false,
    };
  }

  if (watch.status === "expired") {
    return {
      watchId: watch.id,
      status: "expired",
      active: false,
      expired: true,
      cancelled: false,
      statusReason: watch.statusReason ?? "ttl-expired",
      expiresAt: watch.expiresAt,
      stoppedAt: watch.stoppedAt ?? watch.expiresAt,
      remainingMs: 0,
      polls: watch.polls,
      maxPolls: watch.maxPolls,
      pollsRemaining: 0,
      due: false,
    };
  }

  if (Number.isNaN(nowMs) || Number.isNaN(expiresMs) || nowMs >= expiresMs) {
    return {
      watchId: watch.id,
      status: "expired",
      active: false,
      expired: true,
      cancelled: false,
      statusReason: "ttl-expired",
      expiresAt: watch.expiresAt,
      stoppedAt: watch.stoppedAt ?? (Number.isNaN(nowMs) ? watch.expiresAt : nowIso),
      remainingMs: 0,
      polls: watch.polls,
      maxPolls: watch.maxPolls,
      pollsRemaining: 0,
      due: false,
    };
  }

  if (watch.polls >= watch.maxPolls) {
    return {
      watchId: watch.id,
      status: "expired",
      active: false,
      expired: true,
      cancelled: false,
      statusReason: "poll-cap-reached",
      expiresAt: watch.expiresAt,
      stoppedAt: watch.stoppedAt ?? nowIso,
      remainingMs: Math.max(0, expiresMs - nowMs),
      polls: watch.polls,
      maxPolls: watch.maxPolls,
      pollsRemaining: 0,
      due: false,
    };
  }

  if (ownerSettled) {
    return {
      watchId: watch.id,
      status: "expired",
      active: false,
      expired: true,
      cancelled: false,
      statusReason: "owner-settled",
      expiresAt: watch.expiresAt,
      stoppedAt: watch.stoppedAt ?? nowIso,
      remainingMs: Math.max(0, expiresMs - nowMs),
      polls: watch.polls,
      maxPolls: watch.maxPolls,
      pollsRemaining: 0,
      due: false,
    };
  }

  const elapsed = watch.lastPullAt === null ? Infinity : nowMs - Date.parse(watch.lastPullAt);
  const due =
    watch.lastPullAt === null ||
    Number.isNaN(elapsed) ||
    elapsed < 0 ||
    elapsed >= watch.pollIntervalMinutes * 60_000;

  return {
    watchId: watch.id,
    status: "active",
    active: true,
    expired: false,
    cancelled: false,
    statusReason: null,
    expiresAt: watch.expiresAt,
    stoppedAt: null,
    remainingMs: Math.max(0, expiresMs - nowMs),
    polls: watch.polls,
    maxPolls: watch.maxPolls,
    pollsRemaining,
    due,
  };
}

/** Transitions an active watch to `expired` when its TTL, poll cap, or owner settlement triggers. */
function expireWatchIfNeeded(
  watch: FactorySignalWatch,
  nowIso: IsoDateTime,
  ownerSettled = false,
): {
  readonly changed: boolean;
  readonly watch: FactorySignalWatch;
  readonly effective: FactorySignalWatchEffectiveStatus;
} {
  const effective = evaluateWatchStatus(watch, nowIso, ownerSettled);
  if (watch.status === "active" && effective.status === "expired") {
    const next: FactorySignalWatch = {
      ...watch,
      status: "expired",
      statusReason: effective.statusReason ?? "ttl-expired",
      stoppedAt: nowIso,
    };
    return { changed: true, watch: next, effective: evaluateWatchStatus(next, nowIso) };
  }
  return { changed: false, watch, effective };
}

type FeedUrlCheck =
  | { readonly ok: true; readonly url: string; readonly hostname: string }
  | {
      readonly ok: false;
      readonly reason: "not-a-url" | "scheme" | "credentials" | "port" | "address" | "hostname";
    };

/** The first failing rule of the feed address check wins; an address that passes is canonical. */
export function checkFeedUrl(text: string): FeedUrlCheck {
  const trimmed = text.trim();
  const parsed = trimmed.length > URL_MAX || trimmed.includes("#") ? null : URL.parse(trimmed);
  if (parsed === null || parsed.href.length > URL_MAX) return { ok: false, reason: "not-a-url" };
  if (parsed.protocol !== "https:") return { ok: false, reason: "scheme" };
  if (parsed.username !== "" || parsed.password !== "") {
    return { ok: false, reason: "credentials" };
  }
  if (parsed.port !== "") return { ok: false, reason: "port" };
  const { hostname } = parsed;
  if (DOTTED_DECIMAL.test(hostname) || hostname.startsWith("[")) {
    return { ok: false, reason: "address" };
  }
  const host = hostname.endsWith(".") ? hostname.slice(0, -1) : hostname;
  if (!host.includes(".") || LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, reason: "hostname" };
  }
  return { ok: true, url: parsed.href, hostname };
}

export const signalCandidateId = (feedId: string, itemKey: string) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([1, "feed", feedId, itemKey]), "utf8")
    .digest("hex");

export const signalDigest = ({
  feedId,
  itemKey,
  title,
  summary,
  link,
}: {
  readonly feedId: string;
  readonly itemKey: string;
  readonly title: string;
  readonly summary: string;
  readonly link: string | null;
}) =>
  NodeCrypto.createHash("sha256")
    .update(JSON.stringify([1, "feed", feedId, itemKey, title, summary, link]), "utf8")
    .digest("hex");

const MARK_RUN = /(\p{M}{30})\p{M}+/gu;
const INVISIBLE =
  /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Variation_Selector}\u115F\u1160\u3164\uFFA0]/gu;
const JOINER_RUN = /([\u200C\u200D])[\u200C\u200D]+/g;

/** The contract's text rule: white space (not U+FEFF) to spaces, invisible characters removed except the joiners U+200C and U+200D, joiner runs cut to their first, combining-mark runs capped at 30, NFC, the cap again, spaces collapsed, trimmed. */
export const normalizeText = (raw: string) =>
  raw
    .replace(/[^\S\uFEFF]/g, " ")
    .replace(INVISIBLE, "")
    .replace(JOINER_RUN, "$1")
    .replace(MARK_RUN, "$1")
    .normalize("NFC")
    .replace(MARK_RUN, "$1")
    .replace(/ +/g, " ")
    .trim();

/** One normalized line of 1 to 200 characters; the digest binds the title, so it is never rewritten. */
export const isNormalizedLine = (title: string) =>
  title.length >= 1 && title.length <= 200 && normalizeText(title) === title;

const compareText = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
// The exclusive successor of a prefix that ends in "/": no key under the prefix is missed.
const prefixEnd = (prefix: string) => `${prefix.slice(0, -1)}0`;
const isSegment = (value: string) => value.length > 0 && !value.includes("/");
const candidateKey = (candidate: FactorySignalCandidate) => `${candidate.feedId}/${candidate.id}`;

const jsonRow = <A, I>(schema: Schema.Codec<A, I>) => {
  const codec = Schema.fromJsonString(Schema.toCodecJson(schema));
  return { decode: Schema.decodeOption(codec), encode: Schema.encodeEffect(codec) };
};
const feedRow = jsonRow(FactorySignalFeed);
const stateRow = jsonRow(FactorySignalFeedState);
const filterRow = jsonRow(FactorySignalFilter);
const watchRow = jsonRow(FactorySignalWatch);
const candidateRow = jsonRow(FactorySignalCandidate);
const decodeUnknownJson = Schema.decodeOption(Schema.fromJsonString(Schema.Unknown));

const decodeStoredWatch = (
  id: string,
  valueJson: string,
  nowIso: string,
  // Reclaim decisions skip the checks that depend on the caller's clock, which can move backward.
  ignoreClock = false,
): FactorySignalWatch | undefined => {
  if (!isSegment(id)) return undefined;
  const watch = Option.getOrUndefined(watchRow.decode(valueJson));
  if (watch === undefined || watch.id !== id || !checkFeedUrl(watch.url).ok) return undefined;
  const nowMs = Date.parse(nowIso);
  const createdMs = Date.parse(watch.createdAt);
  const expiresMs = Date.parse(watch.expiresAt);
  const ttlMs = expiresMs - createdMs;
  if (
    (!ignoreClock && Number.isNaN(nowMs)) ||
    Number.isNaN(createdMs) ||
    Number.isNaN(expiresMs) ||
    ttlMs < FACTORY_SIGNAL_WATCH_MIN_TTL_MS ||
    ttlMs > FACTORY_SIGNAL_WATCH_MAX_TTL_MS ||
    (!ignoreClock &&
      (createdMs > nowMs + FACTORY_SIGNAL_WATCH_CLOCK_SKEW_MS ||
        expiresMs > nowMs + FACTORY_SIGNAL_WATCH_MAX_TTL_MS + FACTORY_SIGNAL_WATCH_CLOCK_SKEW_MS))
  ) {
    return undefined;
  }
  if (watch.feedId !== null && !isSegment(watch.feedId)) return undefined;
  if (watch.ownerTaskId !== null && !isSegment(watch.ownerTaskId)) return undefined;
  if (watch.filter === null) return watch;
  // Schema decoding drops unknown keys, so re-validate the raw stored filter instead of the decoded copy.
  const rawFilter: unknown = Option.getOrUndefined(decodeUnknownJson(valueJson));
  const stored = Predicate.isObject(rawFilter) ? rawFilter.filter : undefined;
  const checked = validateSignalFilter(stored);
  return checked.ok ? { ...watch, filter: checked.filter } : undefined;
};

export const make = Effect.gen(function* () {
  const keyValues = yield* KeyValues;
  const sql = yield* SqlClient.SqlClient;

  const getFeed = Effect.fn("FactorySignals.getFeed")(function* (feedId: string) {
    if (!isSegment(feedId)) return undefined;
    const text = yield* keyValues.get(`${FEED_PREFIX}${feedId}`);
    const feed = text === undefined ? undefined : Option.getOrUndefined(feedRow.decode(text));
    return feed?.id === feedId ? feed : undefined;
  });

  const setFeed = Effect.fn("FactorySignals.setFeed")(function* (feed: FactorySignalFeed) {
    const text = yield* feedRow.encode(feed).pipe(Effect.orDie);
    yield* keyValues.set(`${FEED_PREFIX}${feed.id}`, text);
  });

  const scan = Effect.fn("FactorySignals.scan")(function* (
    prefix: string,
    visit: (id: string, valueJson: string) => void,
  ) {
    const end = prefixEnd(prefix);
    for (let offset = 0; ; offset += PAGE) {
      const rows = yield* sql<{ readonly key: string; readonly value_json: string }>`
        SELECT key, value_json FROM workflow_store
        WHERE key >= ${prefix} AND key < ${end}
        ORDER BY key LIMIT ${PAGE} OFFSET ${offset}
      `.pipe(Effect.orDie);
      for (const row of rows) visit(row.key.slice(prefix.length), row.value_json);
      if (rows.length < PAGE) break;
    }
  });

  const countFeeds = Effect.fn("FactorySignals.countFeeds")(function* () {
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM workflow_store
      WHERE key >= ${FEED_PREFIX} AND key < ${prefixEnd(FEED_PREFIX)}
    `.pipe(Effect.orDie);
    return rows[0]?.count ?? 0;
  });

  // The caller has bounded the row count; this reads them whole.
  const listFeeds = Effect.fn("FactorySignals.listFeeds")(function* () {
    const feeds: Array<FactorySignalFeed> = [];
    yield* scan(FEED_PREFIX, (id, valueJson) => {
      const feed = Option.getOrUndefined(feedRow.decode(valueJson));
      if (feed !== undefined && isSegment(id) && feed.id === id) feeds.push(feed);
    });
    return feeds;
  });

  const removeFeed = Effect.fn("FactorySignals.removeFeed")(function* (feedId: string) {
    const prefix = `${CANDIDATE_PREFIX}${feedId}/`;
    yield* keyValues.delete(`${FEED_PREFIX}${feedId}`);
    yield* keyValues.delete(`${STATE_PREFIX}${feedId}`);
    yield* keyValues.delete(`${FILTER_PREFIX}${feedId}`);
    yield* sql`
      DELETE FROM workflow_store WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}
    `.pipe(Effect.orDie);
  });

  const getFeedFilter = Effect.fn("FactorySignals.getFeedFilter")(function* (feedId: string) {
    if (!isSegment(feedId)) return { status: "none" } as const;
    const text = yield* keyValues.get(`${FILTER_PREFIX}${feedId}`);
    if (text === undefined) return { status: "none" } as const;
    // The stored row must be complete: the validator below fills in defaults, so decode it
    // strictly first, then validate the raw value so unknown keys are not dropped.
    const parsed = decodeUnknownJson(text);
    if (Option.isNone(parsed) || Option.isNone(filterRow.decode(text))) {
      return { status: "damaged" } as const;
    }
    const checked = validateSignalFilter(parsed.value);
    return checked.ok
      ? ({ status: "ok", filter: checked.filter } as const)
      : ({ status: "damaged" } as const);
  });

  const setFeedFilter = Effect.fn("FactorySignals.setFeedFilter")(function* (
    feedId: string,
    rawFilter: unknown,
  ) {
    if ((yield* getFeed(feedId)) === undefined) {
      return yield* new FactoryTaskError({
        reason: "not-found",
        message: "This feed is no longer followed.",
      });
    }
    const checked = validateSignalFilter(rawFilter);
    if (!checked.ok) {
      return yield* new FactoryTaskError({ reason: "invalid", message: checked.message });
    }
    const text = yield* filterRow.encode(checked.filter).pipe(Effect.orDie);
    yield* keyValues.set(`${FILTER_PREFIX}${feedId}`, text);
    return checked.filter;
  });

  const removeFeedFilter = Effect.fn("FactorySignals.removeFeedFilter")(function* (feedId: string) {
    if (!isSegment(feedId)) return;
    yield* keyValues.delete(`${FILTER_PREFIX}${feedId}`);
  });

  const isTaskSettled = Effect.fn("FactorySignals.isTaskSettled")(function* (
    taskId: string | null,
  ) {
    if (taskId === null || !isSegment(taskId)) return false;
    const text = yield* keyValues.get(`${TASK_PREFIX}${taskId}`);
    if (text === undefined) return false;
    const parsed = decodeUnknownJson(text);
    if (Option.isNone(parsed) || typeof parsed.value !== "object" || parsed.value === null) {
      return false;
    }
    const id = Reflect.get(parsed.value, "id");
    const lane = Reflect.get(parsed.value, "lane");
    return id === taskId && (lane === "done" || lane === "dropped");
  });

  const countWatches = Effect.fn("FactorySignals.countWatches")(function* () {
    const rows = yield* sql<{ readonly count: number }>`
      SELECT COUNT(*) AS count FROM workflow_store
      WHERE key >= ${WATCH_PREFIX} AND key < ${prefixEnd(WATCH_PREFIX)}
    `.pipe(Effect.orDie);
    return rows[0]?.count ?? 0;
  });

  const setWatch = Effect.fn("FactorySignals.setWatch")(function* (watch: FactorySignalWatch) {
    const text = yield* watchRow.encode(watch).pipe(Effect.orDie);
    yield* keyValues.set(`${WATCH_PREFIX}${watch.id}`, text);
  });

  // Watch candidates live under the watch id, so they go with the row even when the row is damaged.
  // Without a stored row the id names nothing, and a followed feed's candidates are never touched.
  const removeWatch = Effect.fn("FactorySignals.removeWatch")(function* (watchId: string) {
    if (!isSegment(watchId)) return;
    const prefix = `${CANDIDATE_PREFIX}${watchId}/`;
    const existed = (yield* keyValues.get(`${WATCH_PREFIX}${watchId}`)) !== undefined;
    if (!existed) return;
    yield* keyValues.delete(`${WATCH_PREFIX}${watchId}`);
    if ((yield* keyValues.get(`${FEED_PREFIX}${watchId}`)) !== undefined) return;
    yield* sql`
      DELETE FROM workflow_store WHERE key >= ${prefix} AND key < ${prefixEnd(prefix)}
    `.pipe(Effect.orDie);
  });

  // Only active watches count against the cap; stopped rows are kept for their candidates but
  // reclaimed oldest-first once the retained total reaches its own bound.
  const makeRoomForWatch = Effect.fn("FactorySignals.makeRoomForWatch")(function* (nowIso: string) {
    let total = 0;
    let active = 0;
    const stopped: Array<{ readonly id: string; readonly at: number }> = [];
    const damagedIds: Array<string> = [];
    const rows: Array<{ readonly id: string; readonly valueJson: string }> = [];
    yield* scan(WATCH_PREFIX, (id, valueJson) => {
      total++;
      rows.push({ id, valueJson });
    });
    for (const row of rows) {
      const watch = decodeStoredWatch(row.id, row.valueJson, nowIso);
      if (watch === undefined) {
        // A row that only fails the clock checks is valid; the clock may have moved backward.
        // It is never reclaimed here: an active row keeps its slot, a stopped row is simply kept.
        const loose = decodeStoredWatch(row.id, row.valueJson, nowIso, true);
        if (loose === undefined) damagedIds.push(row.id);
        else if (loose.status === "active") active++;
        continue;
      }
      const settled = yield* isTaskSettled(watch.ownerTaskId);
      // A watch counted as stopped is saved as stopped here, so reopening its owner task cannot
      // bring it back past the cap.
      const checked = expireWatchIfNeeded(watch, IsoDateTime.make(nowIso), settled);
      if (checked.changed) yield* setWatch(checked.watch);
      if (checked.effective.active) active++;
      else {
        stopped.push({
          id: watch.id,
          at: Date.parse(checked.watch.stoppedAt ?? checked.watch.expiresAt),
        });
      }
    }
    if (active >= FACTORY_SIGNAL_WATCHES_MAX) {
      return `This server tracks at most ${FACTORY_SIGNAL_WATCHES_MAX} signal watches.`;
    }
    stopped.sort((left, right) =>
      left.at === right.at ? compareText(left.id, right.id) : left.at - right.at,
    );
    // Damaged rows go first, so they can never keep the table full on their own.
    for (const id of damagedIds) {
      if (total < FACTORY_SIGNAL_WATCHES_RETAINED_MAX) break;
      yield* isSegment(id) ? removeWatch(id) : keyValues.delete(`${WATCH_PREFIX}${id}`);
      total--;
    }
    for (const oldest of stopped) {
      if (total < FACTORY_SIGNAL_WATCHES_RETAINED_MAX) break;
      yield* removeWatch(oldest.id);
      total--;
    }
    return total < FACTORY_SIGNAL_WATCHES_RETAINED_MAX
      ? undefined
      : `This server retains at most ${FACTORY_SIGNAL_WATCHES_RETAINED_MAX} signal watch records.`;
  });

  const createWatch = Effect.fn("FactorySignals.createWatch")(function* (
    input: FactorySignalWatchCreateInput,
    nowOverride?: IsoDateTime,
    idOverride?: string,
  ) {
    const nowIso = nowOverride ?? IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const checked = validateSignalWatchCreate(input, nowIso);
    if (!checked.ok) {
      return yield* new FactoryTaskError({ reason: "invalid", message: checked.message });
    }
    if (checked.spec.feedId !== null && (yield* getFeed(checked.spec.feedId)) === undefined) {
      return yield* new FactoryTaskError({
        reason: "not-found",
        message: "This feed is no longer followed.",
      });
    }
    const watch: FactorySignalWatch = {
      v: 1,
      id: idOverride ?? NodeCrypto.randomUUID(),
      ...checked.spec,
      status: "active",
      statusReason: null,
      stoppedAt: null,
      polls: 0,
      lastPullAt: null,
      lastOkAt: null,
      etag: null,
      lastModified: null,
      failures: 0,
      failure: null,
      httpStatus: null,
      items: 0,
    };
    // The cap check, the reclaim of stopped rows, and the insert share one transaction, so
    // concurrent creates cannot exceed the cap.
    const admitted = yield* keyValues.transaction(
      Effect.gen(function* () {
        // Watch candidates and feed candidates share one id space, so an id that is already a
        // followed feed or a stored watch must never be reused.
        const taken =
          (yield* keyValues.get(`${FEED_PREFIX}${watch.id}`)) !== undefined ||
          (yield* keyValues.get(`${WATCH_PREFIX}${watch.id}`)) !== undefined;
        if (taken) return "This watch id is already in use.";
        const roomy = yield* makeRoomForWatch(nowIso);
        if (roomy !== undefined) return roomy;
        yield* setWatch(watch);
        return undefined;
      }),
    );
    if (admitted !== undefined) {
      return yield* new FactoryTaskError({ reason: "invalid", message: admitted });
    }
    return watch;
  });

  const getWatch = Effect.fn("FactorySignals.getWatch")(function* (
    watchId: string,
    nowOverride?: string,
  ) {
    if (!isSegment(watchId)) return undefined;
    const text = yield* keyValues.get(`${WATCH_PREFIX}${watchId}`);
    if (text === undefined) return undefined;
    const at = nowOverride ?? DateTime.formatIso(yield* DateTime.now);
    const watch = decodeStoredWatch(watchId, text, at);
    if (watch === undefined) return undefined;
    const settled = yield* isTaskSettled(watch.ownerTaskId);
    return {
      watch,
      effective: evaluateWatchStatus(watch, at, settled),
    } satisfies FactorySignalWatchView;
  });

  const listWatches = Effect.fn("FactorySignals.listWatches")(function* (nowOverride?: string) {
    const at = nowOverride ?? DateTime.formatIso(yield* DateTime.now);
    let damaged = 0;
    const decoded: Array<FactorySignalWatch> = [];
    yield* scan(WATCH_PREFIX, (id, valueJson) => {
      const watch = decodeStoredWatch(id, valueJson, at);
      if (watch === undefined) damaged++;
      else decoded.push(watch);
    });
    decoded.sort((left, right) => compareText(left.id, right.id));
    const watches: Array<FactorySignalWatchView> = [];
    for (const watch of decoded) {
      const settled = yield* isTaskSettled(watch.ownerTaskId);
      watches.push({ watch, effective: evaluateWatchStatus(watch, at, settled) });
    }
    return { watches, damaged };
  });

  const cancelWatch = Effect.fn("FactorySignals.cancelWatch")(function* (
    watchId: string,
    nowOverride?: IsoDateTime,
  ) {
    if (!isSegment(watchId)) {
      return yield* new FactoryTaskError({
        reason: "not-found",
        message: "This watch is no longer tracked.",
      });
    }
    const text = yield* keyValues.get(`${WATCH_PREFIX}${watchId}`);
    const at = nowOverride ?? IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    const watch = text === undefined ? undefined : decodeStoredWatch(watchId, text, at);
    if (watch === undefined) {
      return yield* new FactoryTaskError({
        reason: "not-found",
        message: "This watch is no longer tracked.",
      });
    }
    const settled = yield* isTaskSettled(watch.ownerTaskId);
    const expired = expireWatchIfNeeded(watch, at, settled);
    // An explicit cancel while the final allowed poll may be fetching stays a cancel: the poller
    // treats a poll-cap expiry as a sweep and still writes that poll's candidates.
    const capReachedOnly =
      watch.status === "active" && expired.effective.statusReason === "poll-cap-reached";
    if (expired.effective.status === "expired" && !capReachedOnly) {
      if (expired.changed) yield* setWatch(expired.watch);
      return {
        watch: expired.watch,
        effective: expired.effective,
      } satisfies FactorySignalWatchView;
    }
    if (watch.status === "cancelled") {
      return {
        watch,
        effective: evaluateWatchStatus(watch, at),
      } satisfies FactorySignalWatchView;
    }
    const cancelled: FactorySignalWatch = {
      ...watch,
      status: "cancelled",
      statusReason: "cancelled-by-user",
      stoppedAt: at,
    };
    yield* setWatch(cancelled);
    return {
      watch: cancelled,
      effective: evaluateWatchStatus(cancelled, at),
    } satisfies FactorySignalWatchView;
  }, keyValues.transaction);

  const sweepWatches = Effect.fn("FactorySignals.sweepWatches")(function* (
    nowOverride?: IsoDateTime,
  ) {
    const at = nowOverride ?? IsoDateTime.make(DateTime.formatIso(yield* DateTime.now));
    let damaged = 0;
    const decoded: Array<FactorySignalWatch> = [];
    yield* scan(WATCH_PREFIX, (id, valueJson) => {
      const watch = decodeStoredWatch(id, valueJson, at);
      if (watch === undefined) damaged++;
      else decoded.push(watch);
    });
    decoded.sort((left, right) => compareText(left.id, right.id));
    const expired: Array<FactorySignalWatchView> = [];
    let active = 0;
    for (const watch of decoded) {
      const settled = yield* isTaskSettled(watch.ownerTaskId);
      const result = expireWatchIfNeeded(watch, at, settled);
      if (result.changed) {
        yield* setWatch(result.watch);
        expired.push({ watch: result.watch, effective: result.effective });
      } else if (result.effective.active) {
        active++;
      }
    }
    return { expired, active, damaged };
  });

  const expireWatches = Effect.fn("FactorySignals.expireWatches")(function* (
    nowOverride?: IsoDateTime,
  ) {
    return yield* keyValues.transaction(sweepWatches(nowOverride));
  });

  const getCandidate = Effect.fn("FactorySignals.getCandidate")(function* (
    feedId: string,
    candidateId: string,
  ) {
    if (!isSegment(feedId) || !isSegment(candidateId)) return undefined;
    const text = yield* keyValues.get(`${CANDIDATE_PREFIX}${feedId}/${candidateId}`);
    const candidate =
      text === undefined ? undefined : Option.getOrUndefined(candidateRow.decode(text));
    return candidate?.feedId === feedId && candidate.id === candidateId ? candidate : undefined;
  });

  const setCandidate = Effect.fn("FactorySignals.setCandidate")(function* (
    candidate: FactorySignalCandidate,
  ) {
    const text = yield* candidateRow.encode(candidate).pipe(Effect.orDie);
    yield* keyValues.set(`${CANDIDATE_PREFIX}${candidateKey(candidate)}`, text);
  });

  const list = Effect.fn("FactorySignals.list")(function* (view: "pending" | "decided") {
    let damaged = 0;
    const feeds = new Map<string, FactorySignalFeed>();
    yield* scan(FEED_PREFIX, (id, valueJson) => {
      const feed = Option.getOrUndefined(feedRow.decode(valueJson));
      if (feed === undefined || !isSegment(id) || feed.id !== id) damaged++;
      else feeds.set(id, feed);
    });
    const states = new Map<string, FactorySignalFeedState>();
    yield* scan(STATE_PREFIX, (id, valueJson) => {
      const state = Option.getOrUndefined(stateRow.decode(valueJson));
      if (state === undefined || !isSegment(id) || state.feedId !== id) damaged++;
      else states.set(id, state);
    });

    const pending = new Map<string, number>();
    // A timestamp is read as an instant; an unset decision time sorts last.
    const newest = (
      left: { readonly candidate: FactorySignalCandidate; readonly at: number },
      right: { readonly candidate: FactorySignalCandidate; readonly at: number },
    ) =>
      left.at === right.at
        ? compareText(candidateKey(left.candidate), candidateKey(right.candidate))
        : left.at > right.at
          ? -1
          : 1;
    let eligible = 0;
    let kept: Array<{ readonly candidate: FactorySignalCandidate; readonly at: number }> = [];
    yield* scan(CANDIDATE_PREFIX, (id, valueJson) => {
      const candidate = Option.getOrUndefined(candidateRow.decode(valueJson));
      const [feedId, candidateId, ...rest] = id.split("/");
      const changed = candidate === undefined ? NaN : Date.parse(candidate.changedAt);
      const decidedAt = candidate?.decidedAt ?? null;
      const decided = decidedAt === null ? Number.NEGATIVE_INFINITY : Date.parse(decidedAt);
      if (
        candidate === undefined ||
        rest.length > 0 ||
        candidate.feedId !== feedId ||
        candidate.id !== candidateId ||
        Number.isNaN(changed) ||
        Number.isNaN(decided)
      ) {
        damaged++;
        return;
      }
      if (candidate.state === "pending") {
        pending.set(candidate.feedId, (pending.get(candidate.feedId) ?? 0) + 1);
      }
      if ((view === "pending") !== (candidate.state === "pending")) return;
      eligible++;
      kept.push({ candidate, at: view === "pending" ? changed : decided });
      // Only the newest rows can still be listed, so the buffer stays small however many exist.
      if (kept.length > FACTORY_SIGNAL_LIST_LIMIT * 2) {
        kept = kept.sort(newest).slice(0, FACTORY_SIGNAL_LIST_LIMIT);
      }
    });

    const views: Array<FactorySignalFeedView> = [...feeds.values()]
      .sort((left, right) => compareText(left.id, right.id))
      .map((feed) => ({
        feed,
        state: states.get(feed.id) ?? null,
        pending: pending.get(feed.id) ?? 0,
      }));
    return {
      feeds: views,
      candidates: kept
        .sort(newest)
        .slice(0, FACTORY_SIGNAL_LIST_LIMIT)
        .map(({ candidate }) => candidate),
      damaged,
      truncated: eligible > FACTORY_SIGNAL_LIST_LIMIT,
    } satisfies FactorySignalsList;
  });

  return {
    getFeed,
    setFeed,
    countFeeds,
    listFeeds,
    removeFeed,
    getFeedFilter,
    setFeedFilter,
    removeFeedFilter,
    countWatches,
    createWatch,
    getWatch,
    listWatches,
    cancelWatch,
    expireWatches,
    removeWatch,
    getCandidate,
    setCandidate,
    list,
  };
}).pipe(Effect.provide(layerKeyValues));
