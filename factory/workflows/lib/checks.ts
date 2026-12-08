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
      return JSON.parse(stdout) as unknown;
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
): Effect.fn.Return<typeof CheckComparison.Type> {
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
