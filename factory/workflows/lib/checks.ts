// oxlint-disable effecttsgo/node-builtin-import -- Installed workflows run their checks without platform services.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import { isFullSha } from "./placement.ts";

const Check = Schema.Struct({ name: Schema.String, status: Schema.String });
const IdentifiedCheck = Schema.Struct({ ...Check.fields, key: Schema.String });
const CheckSnapshot = Schema.Struct({ sha: Schema.String, checks: Schema.Array(IdentifiedCheck) });
export const CheckComparison = Schema.Struct({
  candidateHead: Schema.NullOr(Schema.String),
  baseBranch: Schema.NullOr(Schema.String),
  baseSha: Schema.NullOr(Schema.String),
  baseReason: Schema.NullOr(Schema.String),
  baseChecks: Schema.Array(IdentifiedCheck),
  checks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      candidate: Schema.String,
      base: Schema.String,
      key: Schema.NullOr(Schema.String),
    }),
  ),
});

const WorkflowRun = Schema.Struct({
  event: Schema.String,
  runNumber: Schema.Number,
  workflow: Schema.Struct({ id: Schema.String, name: Schema.String }),
});
const Contexts = Schema.Struct({
  nodes: Schema.Array(
    Schema.Union([
      Schema.Struct({
        __typename: Schema.Literal("CheckRun"),
        name: Schema.String,
        status: Schema.String,
        conclusion: Schema.NullOr(Schema.String),
        startedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
        completedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
        checkSuite: Schema.optionalKey(Schema.Struct({ workflowRun: Schema.NullOr(WorkflowRun) })),
        isRequired: Schema.optionalKey(Schema.Boolean),
      }),
      Schema.Struct({
        __typename: Schema.Literal("StatusContext"),
        context: Schema.String,
        state: Schema.String,
        createdAt: Schema.optionalKey(Schema.String),
        isRequired: Schema.optionalKey(Schema.Boolean),
      }),
    ]),
  ),
  pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
});
const Commit = Schema.Struct({
  oid: Schema.String,
  statusCheckRollup: Schema.NullOr(Schema.Struct({ contexts: Contexts })),
});
const commitFields = (required = false) => `oid statusCheckRollup { contexts(first: 100) {
  pageInfo { hasNextPage } nodes { __typename
    ... on CheckRun { name status conclusion startedAt completedAt ${required ? "isRequired(pullRequestNumber: $number)" : ""} checkSuite { workflowRun { event runNumber workflow { id name } } } }
    ... on StatusContext { context state createdAt ${required ? "isRequired(pullRequestNumber: $number)" : ""} }
  }
} }`;
const BaseResult = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            headRefOid: Schema.String,
            baseRefName: Schema.String,
            baseRef: Schema.NullOr(Schema.Struct({ target: Schema.NullOr(Commit) })),
            commits: Schema.optionalKey(
              Schema.Struct({ nodes: Schema.Array(Schema.Struct({ commit: Commit })) }),
            ),
          }),
        ),
      }),
    ),
  }),
});
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const decodeBase = Schema.decodeUnknownOption(BaseResult);
const childProcess = (
  NodeChildProcess as typeof NodeChildProcess & { default: typeof NodeChildProcess }
).default;

const githubFailure = (error: NodeChildProcess.ExecFileException, stderr: string) => {
  if (error.code === "ENOENT") return "GitHub CLI (gh) is not installed on the server";
  const text = `${error.message} ${stderr}`;
  if (/gh auth login|authentication|not logged in|HTTP 401/i.test(text))
    return "GitHub CLI is not signed in on the server";
  if (/rate limit|HTTP 429/i.test(text)) return "GitHub CLI check read was rate limited";
  return "GitHub CLI check read failed (check gh sign-in and connectivity)";
};
const githubRead = (query: string, variables: ReadonlyArray<string>) =>
  Effect.tryPromise({
    try: async (signal) => {
      const stdout = await new Promise<string>((resolve, reject) =>
        childProcess.execFile(
          "gh",
          ["api", "graphql", "--hostname", "github.com", "-f", `query=${query}`, ...variables],
          {
            encoding: "utf8",
            signal,
            timeout: 15_000,
            env: { ...NodeProcess.env, GH_PROMPT_DISABLED: "1" },
          },
          (error, stdout, stderr) =>
            error ? reject(githubFailure(error, stderr)) : resolve(stdout),
        ),
      );
      const decoded = decodeJson(stdout);
      return Option.isSome(decoded)
        ? { outcome: "read" as const, value: decoded.value }
        : { outcome: "unavailable" as const, reason: "GitHub CLI returned invalid check data" };
    },
    catch: (cause) => (typeof cause === "string" ? cause : "GitHub CLI check read failed"),
  }).pipe(Effect.catch((reason) => Effect.succeed({ outcome: "unavailable" as const, reason })));

const githubAddress = (url: string) => {
  const parsed = URL.parse(url);
  const match = parsed?.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)\/?$/);
  if (parsed?.origin !== "https://github.com" || match == null) return null;
  return ["-f", `owner=${match[1]}`, "-f", `repo=${match[2]}`, "-F", `number=${match[3]}`];
};

// Match the GitHub adapter's CheckStatus vocabulary and workflow/job presentation.
const checkStatus = (state: string | null) => {
  switch (state?.trim().toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "ACTION_REQUIRED":
      return "action-required";
    case "FAILURE":
    case "ERROR":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
      return "failure";
    case "CANCELLED":
      return "cancelled";
    case "SKIPPED":
      return "skipped";
    case "PENDING":
    case "EXPECTED":
      return "pending";
    default:
      return "neutral";
  }
};
const checkKey = (workflow: string, name: string) => `${workflow.length}:${workflow}${name}`;
const stamp = (value: string | null | undefined) =>
  value == null || value === "0001-01-01T00:00:00Z" ? "" : value;
const atLeastAsNew = (candidate: string, previous: string) => {
  const a = Date.parse(candidate),
    b = Date.parse(previous);
  if (Number.isNaN(a) || Number.isNaN(b)) return candidate >= previous;
  if (a !== b) return a >= b;
  const fraction = (time: string) => /\.(\d+)(?=Z$|[+-]\d{2}:\d{2}$)/i.exec(time)?.[1] ?? "";
  const left = fraction(candidate),
    right = fraction(previous);
  const precision = Math.max(left.length, right.length);
  return left.padEnd(precision, "0") >= right.padEnd(precision, "0");
};
const observedCommit = (commit: typeof Commit.Type) => {
  if (!isFullSha(commit.oid)) return { reason: "GitHub did not report a full commit SHA" };
  if (commit.statusCheckRollup?.contexts.pageInfo.hasNextPage)
    return { reason: "GitHub returned an incomplete check list (more than 100 contexts)" };
  const nodes = commit.statusCheckRollup?.contexts.nodes ?? [];
  const entries = nodes.map((node) => {
    if (node.__typename === "StatusContext") {
      const status = checkStatus(node.state);
      return {
        name: node.context.trim(),
        workflow: "",
        status,
        at: status === "pending" ? "9999-12-31T23:59:59Z" : stamp(node.createdAt),
        run: null,
        required: node.isRequired === true,
      };
    }
    const status =
      node.status.trim().toUpperCase() === "COMPLETED" ? checkStatus(node.conclusion) : "pending";
    const run = node.checkSuite?.workflowRun ?? null;
    return {
      name: node.name.trim(),
      workflow: run?.workflow.name.trim() ?? "",
      status,
      at:
        status === "pending"
          ? "9999-12-31T23:59:59Z"
          : stamp(node.completedAt) || stamp(node.startedAt),
      run,
      required: node.isRequired === true,
    };
  });
  const prLineage = (run: typeof WorkflowRun.Type | null) =>
    run !== null && ["pull_request", "pull_request_target"].includes(run.event)
      ? `${run.workflow.id} ${run.event}`
      : null;
  const newestRun = new Map<string, number>();
  for (const entry of entries) {
    const lineage = prLineage(entry.run);
    if (lineage !== null && entry.run !== null) {
      for (const key of [lineage, `${lineage} ${entry.name}`])
        newestRun.set(key, Math.max(newestRun.get(key) ?? 0, entry.run.runNumber));
    }
  }
  const newest = new Map<string, (typeof entries)[number]>();
  for (const entry of entries) {
    const lineage = prLineage(entry.run);
    if (
      entry.name === "" ||
      (entry.status === "cancelled" &&
        lineage !== null &&
        entry.run !== null &&
        entry.run.runNumber <
          (newestRun.get(entry.required ? `${lineage} ${entry.name}` : lineage) ?? 0))
    )
      continue;
    const key = checkKey(entry.workflow, entry.name);
    const kept = newest.get(key);
    if (kept === undefined || atLeastAsNew(entry.at, kept.at)) newest.set(key, entry);
  }
  const survivors = [...newest.entries()];
  const checks = survivors.map(([key, entry]) => ({
    key,
    status: entry.status,
    name:
      entry.workflow !== "" && survivors.filter(([, other]) => other.name === entry.name).length > 1
        ? `${entry.workflow} / ${entry.name}`
        : entry.name,
  }));
  return { snapshot: { sha: commit.oid, checks } satisfies typeof CheckSnapshot.Type };
};

const readBase = Effect.fnUntraced(function* (url: string, head: string, branch: string) {
  const address = githubAddress(url);
  if (address === null || !isFullSha(head))
    return { reason: "GitHub commit checks are unavailable for this pull request" };
  const result = yield* githubRead(
    `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
      headRefOid baseRefName baseRef { target { ... on Commit { ${commitFields()} } } }
      commits(last: 1) { nodes { commit { ${commitFields(true)} } } }
    } }
  }`,
    address,
  );
  if (result.outcome === "unavailable") return { reason: result.reason };
  const decoded = decodeBase(result.value);
  if (Option.isNone(decoded)) return { reason: "GitHub returned incomplete base check data" };
  const pr = decoded.value.data.repository?.pullRequest;
  if (pr?.headRefOid !== head || pr.baseRefName !== branch || pr.baseRef?.target == null)
    return {
      reason: "GitHub could not bind the base observation to the candidate head and branch",
    };
  const base = observedCommit(pr.baseRef.target);
  if ("reason" in base) return base;
  const candidateCommit = pr.commits?.nodes[0]?.commit;
  const candidate = candidateCommit?.oid === head ? observedCommit(candidateCommit) : null;
  return {
    base: base.snapshot,
    candidate: candidate !== null && "snapshot" in candidate ? candidate.snapshot : null,
  };
});

const NOT_RUN = "not run on the target branch";
export const compareChecks = Effect.fnUntraced(function* (
  pr: Parameters<typeof T3.pullRequests.read>[0],
  url: string,
  expectedHead: string | null,
) {
  const detail = yield* Effect.option(T3.pullRequests.read(pr));
  const unknown = {
    candidateHead: null,
    baseBranch: null,
    baseSha: null,
    baseReason: "Candidate check evidence is unavailable",
    baseChecks: [],
    checks: [],
  };
  if (Option.isNone(detail)) return unknown;
  const { headSha, baseBranch, checks, provider } = detail.value;
  if (headSha === undefined || headSha !== expectedHead)
    return { ...unknown, baseBranch, baseReason: "Candidate head changed before the comparison" };
  const observed =
    provider === "github"
      ? yield* readBase(url, headSha, baseBranch)
      : { reason: "Commit-level base checks are not supported for this host" };
  const base = "base" in observed ? observed.base : null;
  const candidate = "candidate" in observed ? observed.candidate : null;
  const real = checks.filter((check) => check.placeholder !== true);
  return {
    candidateHead: headSha,
    baseBranch,
    baseSha: base?.sha ?? null,
    baseReason:
      "reason" in observed
        ? observed.reason
        : candidate === null
          ? "Candidate check identities could not be observed"
          : null,
    baseChecks: base?.checks ?? [],
    checks: real.map(({ name, status }) => {
      const matches = candidate?.checks.filter((check) => check.name === name) ?? [];
      const key =
        matches.length === 1 && real.filter((check) => check.name === name).length === 1
          ? (matches[0]?.key ?? null)
          : null;
      const match = base?.checks.find((check) => check.key === key);
      return {
        name,
        candidate: status,
        key,
        base: key === null || base === null ? "unknown" : (match?.status ?? NOT_RUN),
      };
    }),
  };
});

const MergedCommit = Schema.Struct({
  ...Commit.fields,
  parents: Schema.Struct({ nodes: Schema.Array(Schema.Struct({ oid: Schema.String })) }),
});
const MergeResult = Schema.Struct({
  data: Schema.Struct({
    repository: Schema.NullOr(
      Schema.Struct({
        pullRequest: Schema.NullOr(
          Schema.Struct({
            merged: Schema.Boolean,
            headRefOid: Schema.String,
            baseRefName: Schema.String,
            mergeCommit: Schema.NullOr(MergedCommit),
          }),
        ),
      }),
    ),
  }),
});
const decodeMerge = Schema.decodeUnknownOption(MergeResult);
const MergedChecks = Schema.Struct({
  ...CheckSnapshot.fields,
  parent: Schema.NullOr(Schema.String),
});
const MergeRead = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("observed"), snapshot: MergedChecks }),
  Schema.Struct({ outcome: Schema.Literals(["retry", "stop"]), reason: Schema.String }),
]);
export const PostMergeVerification = Schema.Struct({
  status: Schema.Literals(["verified", "failed", "regression", "unknown"]),
  mergeSha: Schema.NullOr(Schema.String),
  checks: Schema.Array(Check),
  regressions: Schema.Array(Schema.String),
  followUpTaskId: Schema.NullOr(Schema.String),
  reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  notRun: Schema.optionalKey(Schema.Array(Schema.String)),
});

const readMerged = Effect.fnUntraced(function* (
  url: string,
  comparison: typeof CheckComparison.Type,
) {
  const address = githubAddress(url);
  const stop = (reason: string) => ({ outcome: "stop" as const, reason });
  const retry = (reason: string) => ({ outcome: "retry" as const, reason });
  if (
    address === null ||
    comparison.candidateHead === null ||
    !isFullSha(comparison.candidateHead) ||
    comparison.baseBranch === null
  )
    return stop("The exact GitHub candidate head and target branch are unavailable");
  const result = yield* githubRead(
    `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
      merged headRefOid baseRefName mergeCommit { ${commitFields()} parents(first: 1) { nodes { oid } } }
    } }
  }`,
    address,
  );
  if (result.outcome === "unavailable") return retry(result.reason);
  const decoded = decodeMerge(result.value);
  if (Option.isNone(decoded)) return retry("GitHub returned incomplete merge check data");
  const pr = decoded.value.data.repository?.pullRequest;
  if (pr == null) return retry("GitHub did not return the pull request");
  if (pr.headRefOid !== comparison.candidateHead || pr.baseRefName !== comparison.baseBranch)
    return stop("The reported pull request head or target changed");
  if (!pr.merged || pr.mergeCommit === null)
    return retry("GitHub has not confirmed the merge commit yet");
  const observed = observedCommit(pr.mergeCommit);
  if ("reason" in observed) return retry(observed.reason);
  return {
    outcome: "observed" as const,
    snapshot: { ...observed.snapshot, parent: pr.mergeCommit.parents.nodes[0]?.oid ?? null },
  };
});
const LATE_CHECK_GRACE_MS = 300_000;
const failing = (status: string) => ["failure", "cancelled", "action-required"].includes(status);
const passing = (status: string) => ["success", "neutral", "skipped"].includes(status);

export const verifyMergedChecks = Effect.fnUntraced(function* (
  url: string,
  comparison: typeof CheckComparison.Type | null,
  checksTimeout: string,
) {
  let latest: typeof MergedChecks.Type | null = null;
  const worst = new Map<string, typeof IdentifiedCheck.Type>();
  const regressions = new Map<string, string>();
  let reason: string | null = "No pre-merge comparison was observed";
  let settled = false;
  let notRun: string[] = [];
  let graceFrom: number | null = null;
  if (comparison !== null) {
    const duration = Duration.fromInput(checksTimeout as Parameters<typeof Duration.fromInput>[0]);
    const timeout = Option.isSome(duration) ? Duration.toMillis(duration.value) : 0;
    const budget = Number.isFinite(timeout) ? timeout : 3_600_000;
    let waited = 0;
    for (let index = 0; ; index++) {
      const read = yield* T3.step(
        `post-merge/checks/${index}`,
        { returns: MergeRead },
        readMerged(url, comparison),
      );
      if (read.outcome !== "observed") {
        reason = read.reason;
        if (read.outcome === "stop") break;
      } else {
        const seen = read.snapshot;
        if (latest !== null && seen.sha !== latest.sha) {
          reason = "The reported merge commit changed";
          break;
        }
        latest = seen;
        for (const check of seen.checks) {
          const kept = worst.get(check.key);
          if (kept === undefined || !failing(kept.status) || failing(check.status))
            worst.set(check.key, check);
          if (
            comparison.baseSha !== null &&
            comparison.baseSha === seen.parent &&
            failing(check.status) &&
            comparison.baseChecks.some(
              (base) => base.key === check.key && base.status === "success",
            )
          )
            regressions.set(check.key, check.name);
        }
        const finished =
          seen.checks.length > 0 &&
          seen.checks.every((check) => passing(check.status) || failing(check.status));
        // A check that passed on the base can start late on the merge commit; give it a bounded grace.
        const late =
          comparison.baseSha !== null && comparison.baseSha === seen.parent
            ? comparison.baseChecks.filter(
                (base) =>
                  base.key !== null &&
                  base.status === "success" &&
                  !seen.checks.some((target) => target.key === base.key),
              )
            : [];
        if (finished && late.length > 0 && graceFrom === null) graceFrom = waited;
        settled =
          finished &&
          (late.length === 0 ||
            (graceFrom !== null && waited - graceFrom >= Math.min(LATE_CHECK_GRACE_MS, budget)));
        if (settled) {
          reason = null;
          notRun = comparison.checks
            .filter(
              (check) =>
                check.key !== null && !seen.checks.some((target) => target.key === check.key),
            )
            .map((check) => check.name);
          break;
        }
        reason =
          seen.checks.length === 0
            ? "No target-commit checks were observed"
            : finished
              ? "Checks that passed on the base have not started on the target commit"
              : "Target-commit checks are still pending";
      }
      if (waited >= budget) {
        reason = `Check observation timed out: ${reason}`;
        break;
      }
      const delay = Math.min(60_000, budget - waited);
      yield* T3.sleep(`post-merge/wait/${index}`, delay);
      waited += delay;
    }
  }
  const status =
    regressions.size > 0
      ? "regression"
      : [...worst.values()].some((check) => failing(check.status))
        ? "failed"
        : settled
          ? "verified"
          : "unknown";
  return {
    status,
    mergeSha: latest?.sha ?? null,
    checks: [...worst.values()].map(({ name, status }) => ({ name, status })),
    regressions: [...regressions.values()],
    followUpTaskId: null,
    reason,
    notRun,
  } satisfies typeof PostMergeVerification.Type;
});
