// @effect-diagnostics nodeBuiltinImport:off -- installed workflows have no platform services.
import * as NodeChildProcess from "node:child_process";
import * as NodeProcess from "node:process";
import { isFullSha } from "./placement.ts";

const Check = Schema.Struct({ name: Schema.String, status: Schema.String });
const CheckSnapshot = Schema.Struct({ sha: Schema.String, checks: Schema.Array(Check) });
export const CheckComparison = Schema.Struct({
  candidateHead: Schema.NullOr(Schema.String),
  baseBranch: Schema.NullOr(Schema.String),
  baseSha: Schema.NullOr(Schema.String),
  checks: Schema.Array(
    Schema.Struct({ name: Schema.String, candidate: Schema.String, base: Schema.String }),
  ),
});

const Contexts = Schema.Struct({
  nodes: Schema.Array(
    Schema.Union([
      Schema.Struct({
        __typename: Schema.Literal("CheckRun"),
        name: Schema.String,
        status: Schema.String,
        conclusion: Schema.NullOr(Schema.String),
      }),
      Schema.Struct({
        __typename: Schema.Literal("StatusContext"),
        context: Schema.String,
        state: Schema.String,
      }),
    ]),
  ),
  pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean }),
});
const Commit = Schema.Struct({
  oid: Schema.String,
  statusCheckRollup: Schema.NullOr(Schema.Struct({ contexts: Contexts })),
});
const commitFields = `oid statusCheckRollup { contexts(first: 100) {
  pageInfo { hasNextPage } nodes { __typename
    ... on CheckRun { name status conclusion } ... on StatusContext { context state }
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
          (error, stdout) => (error ? reject(error) : resolve(stdout)),
        ),
      );
      const decoded = decodeJson(stdout);
      return Option.isSome(decoded) ? decoded.value : null;
    },
    catch: () => null,
  }).pipe(Effect.orElseSucceed(() => null));

const githubAddress = (url: string) => {
  const parsed = URL.parse(url);
  const match = parsed?.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/([1-9]\d*)\/?$/);
  if (parsed?.origin !== "https://github.com" || match === undefined || match === null) return null;
  return ["-f", `owner=${match[1]}`, "-f", `repo=${match[2]}`, "-F", `number=${match[3]}`];
};

const observedCommit = (commit: typeof Commit.Type): typeof CheckSnapshot.Type | null => {
  if (!isFullSha(commit.oid) || commit.statusCheckRollup?.contexts.pageInfo.hasNextPage)
    return null;
  const checks = (commit.statusCheckRollup?.contexts.nodes ?? []).map((node) => {
    if (node.__typename === "StatusContext")
      return { name: node.context, status: node.state.toLowerCase() };
    const status =
      node.status !== "COMPLETED"
        ? "pending"
        : (node.conclusion ?? "unknown").toLowerCase().replaceAll("_", "-");
    return { name: node.name, status };
  });
  return { sha: commit.oid, checks };
};

const readBase = Effect.fnUntraced(function* (url: string, head: string, branch: string) {
  const address = githubAddress(url);
  if (address === null || !isFullSha(head)) return null;
  const result = yield* githubRead(
    `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
      headRefOid baseRefName baseRef { target { ... on Commit { ${commitFields} } } }
    } }
  }`,
    address,
  );
  const decoded = decodeBase(result);
  if (Option.isNone(decoded)) return null;
  const pr = decoded.value.data.repository?.pullRequest;
  if (pr?.headRefOid !== head || pr.baseRefName !== branch || pr.baseRef?.target == null)
    return null;
  return observedCommit(pr.baseRef.target);
});

export const compareChecks = Effect.fnUntraced(function* (
  pr: Parameters<typeof T3.pullRequests.read>[0],
  url: string,
  expectedHead: string | null,
) {
  const detail = yield* Effect.option(T3.pullRequests.read(pr));
  if (Option.isNone(detail))
    return { candidateHead: null, baseBranch: null, baseSha: null, checks: [] };
  const { headSha, baseBranch, checks, provider } = detail.value;
  if (headSha === undefined || headSha !== expectedHead)
    return { candidateHead: null, baseBranch, baseSha: null, checks: [] };
  const base = provider === "github" ? yield* readBase(url, headSha, baseBranch) : null;
  const real = checks.filter((check) => check.placeholder !== true);
  return {
    candidateHead: headSha,
    baseBranch,
    baseSha: base?.sha ?? null,
    checks: real.map(({ name, status }) => {
      const matches = base?.checks.filter((check) => check.name === name) ?? [];
      return {
        name,
        candidate: status,
        base:
          matches.length === 1 && real.filter((check) => check.name === name).length === 1
            ? (matches[0]?.status ?? "unknown")
            : "unknown",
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

export const PostMergeVerification = Schema.Struct({
  status: Schema.Literals(["verified", "failed", "regression", "unknown"]),
  mergeSha: Schema.NullOr(Schema.String),
  checks: Schema.Array(Check),
  regressions: Schema.Array(Schema.String),
  followUpTaskId: Schema.NullOr(Schema.String),
});

const readMerged = Effect.fnUntraced(function* (
  url: string,
  comparison: typeof CheckComparison.Type,
) {
  const address = githubAddress(url);
  if (
    address === null ||
    comparison.candidateHead === null ||
    !isFullSha(comparison.candidateHead) ||
    comparison.baseBranch === null
  )
    return null;
  const result = yield* githubRead(
    `query($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) { pullRequest(number: $number) {
      merged headRefOid baseRefName mergeCommit { ${commitFields} parents(first: 1) { nodes { oid } } }
    } }
  }`,
    address,
  );
  const decoded = decodeMerge(result);
  if (Option.isNone(decoded)) return null;
  const pr = decoded.value.data.repository?.pullRequest;
  if (
    pr?.merged !== true ||
    pr.headRefOid !== comparison.candidateHead ||
    pr.baseRefName !== comparison.baseBranch ||
    pr.mergeCommit === null
  )
    return null;
  const snapshot = observedCommit(pr.mergeCommit);
  return snapshot === null
    ? null
    : { ...snapshot, parent: pr.mergeCommit.parents.nodes[0]?.oid ?? null };
});

const failing = (status: string) =>
  [
    "failure",
    "error",
    "cancelled",
    "timed-out",
    "action-required",
    "startup-failure",
    "stale",
  ].includes(status);
const passing = (status: string) => ["success", "neutral", "skipped"].includes(status);

export const verifyMergedChecks = Effect.fnUntraced(function* (
  url: string,
  comparison: typeof CheckComparison.Type | null,
  checksTimeout: string,
) {
  let latest: typeof MergedChecks.Type | null = null;
  let status: typeof PostMergeVerification.Type.status = "unknown";
  let regressions: string[] = [];
  if (comparison !== null) {
    const duration = Duration.fromInput(checksTimeout as Parameters<typeof Duration.fromInput>[0]);
    const timeout = Option.isSome(duration) ? Duration.toMillis(duration.value) : 0;
    const budget = Number.isFinite(timeout) ? timeout : 3_600_000;
    let waited = 0;
    for (let index = 0; ; index++) {
      const seen = yield* T3.step(
        `post-merge/checks/${index}`,
        { returns: Schema.NullOr(MergedChecks) },
        readMerged(url, comparison),
      );
      if (seen === null || (latest !== null && seen.sha !== latest.sha)) break;
      latest = seen;
      // A failure is only a regression against the observed base when it is the merge's first parent.
      if (comparison.baseSha !== null && comparison.baseSha === seen.parent) {
        regressions = comparison.checks
          .filter(
            (check) =>
              check.base === "success" &&
              seen.checks.filter((entry) => entry.name === check.name).length === 1 &&
              seen.checks.some((entry) => entry.name === check.name && failing(entry.status)),
          )
          .map((check) => check.name);
      }
      if (regressions.length > 0) {
        status = "regression";
        break;
      }
      const hasFailure = seen.checks.some((check) => failing(check.status));
      const settled =
        comparison.checks.length > 0 &&
        comparison.checks.every(
          (check) => seen.checks.filter((entry) => entry.name === check.name).length === 1,
        ) &&
        seen.checks.every((check) => passing(check.status) || failing(check.status));
      if (settled || waited >= budget) {
        status = hasFailure ? "failed" : settled ? "verified" : "unknown";
        break;
      }
      const delay = Math.min(60_000, budget - waited);
      yield* T3.sleep(`post-merge/wait/${index}`, delay);
      waited += delay;
    }
  }
  return {
    status,
    mergeSha: latest?.sha ?? null,
    checks: latest?.checks ?? [],
    regressions,
    followUpTaskId: null,
  } satisfies typeof PostMergeVerification.Type;
});
