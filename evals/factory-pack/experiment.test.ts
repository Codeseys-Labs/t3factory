// oxlint-disable effecttsgo/node-builtin-import -- The evaluation uses real files and subprocesses in a temporary workspace.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { FactoryArtifact, FactoryReceipt, FactoryTask } from "@t3tools/contracts/factory";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";

import type { AgentResult } from "../../apps/server/src/workflows/WorkflowAgents.ts";
import type * as Workflows from "../../apps/server/src/workflows/Workflows.ts";
import { type AgentTurnInput, type World, withWorld } from "./world.ts";

type Service = Workflows.Workflows["Service"];
const TASK_ID = "20000000-0000-4000-8000-000000000001";
const PROJECT = "project-1";
const SCRATCH_PROJECT = "scratch-proj-1";
const AT = "2026-01-01T00:00:00.000Z";
const decodeStarted = Schema.decodeUnknownEffect(Schema.Struct({ runId: Schema.String }));
const SHA256 = /^[0-9a-f]{64}$/;
const MODEL = { instanceId: "codex", model: "test-worker" };
const PERSON = Effect.succeed({ label: "Test person", sessionId: "session-1" });
const TASK = {
  v: 1,
  id: TASK_ID,
  number: 7,
  rev: 1,
  projectId: PROJECT,
  kind: "research",
  title: "Lower the loss",
  description: "Find a model setting with a lower loss.",
  lane: "ready",
  laneSetAt: AT,
  parentId: null,
  blockedBy: [],
  assignee: null,
  model: MODEL,
  source: { _tag: "local" },
  createdAt: AT,
  updatedAt: AT,
};
const PROTOCOL = {
  hypothesis: "A smaller learning rate lowers the loss.",
  metric: { name: "loss", direction: "min", minImprovement: 0.1 },
  evaluator: { path: "eval.mjs", command: ["node", "eval.mjs"] },
  editGlobs: ["model.txt"],
  sealedPaths: ["sealed.txt"],
  budget: {
    iterations: 3,
    wallClock: "1 hour",
    measureTimeout: "1 minute",
    maxCostUsdMicros: 0,
    maxMeasurementCostUsdMicros: 0,
  },
};
const PROMOTE_CHOICES = ["Promote to task", "Promote to brief", "Keep as result"];
const RESULTS_HEADER = [
  "iter",
  "node",
  "parent",
  "commit",
  "status",
  "metric",
  "delta",
  "evaluator_sha256",
  "idea",
  "charged_usd_micros",
  "cost_source",
  "evaluator_millis",
  "usage",
  "log_sha256",
  "orx_run",
  "orx_parent",
  "stop_reason",
];
const EVALUATOR = [
  'import * as NodeFS from "node:fs";',
  'const loss = Number(NodeFS.readFileSync("model.txt", "utf8").trim());',
  'console.log("scoring model.txt");',
  "console.log('{\"metric\": ' + loss + '}');",
  "",
].join("\n");
const sha256 = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");
const EVALUATOR_SHA = sha256(EVALUATOR);
const CANDIDATES = new Map([
  ["candidate/1", { file: "model.txt", text: "0.7\n", idea: "Halve the learning rate" }],
  ["candidate/2", { file: "model.txt", text: "0.8\n", idea: "Double the batch size" }],
  ["candidate/3", { file: "outside.txt", text: "cache\n", idea: "Cache the dataset outside" }],
]);
const IDEAS = [...CANDIDATES.values()].map((candidate) => candidate.idea);
const STANDING = {
  state: "open",
  checks: "none",
  mergeability: "unknown",
  url: "https://github.com/factory/pack/pull/1",
} as const;

const ExperimentRow = Schema.Struct({
  v: Schema.Literal(1),
  taskId: Schema.String,
  attempt: Schema.Number,
  iter: Schema.Number,
  node: Schema.String,
  parent: Schema.NullOr(Schema.String),
  commit: Schema.String,
  status: Schema.Literals(["baseline", "keep", "discard", "invalid", "crash", "budget"]),
  metric: Schema.NullOr(Schema.Number),
  delta: Schema.NullOr(Schema.Number),
  evaluatorSha256: Schema.String,
  idea: Schema.String,
  logSha256: Schema.NullOr(Schema.String),
  logTail: Schema.String,
  accounting: Schema.Struct({
    source: Schema.String,
    chargedUsdMicros: Schema.Number,
    evaluatorMillis: Schema.NullOr(Schema.Number),
    usage: Schema.NullOr(Schema.Json),
  }),
  budgetStop: Schema.NullOr(Schema.String),
  orxRun: Schema.optionalKey(Schema.String),
  orxParent: Schema.optionalKey(Schema.NullOr(Schema.String)),
  at: Schema.String,
});
const decodeRow = Schema.decodeUnknownEffect(ExperimentRow);
const decodeArtifact = Schema.decodeUnknownEffect(FactoryArtifact);
const decodeReceipt = Schema.decodeUnknownEffect(FactoryReceipt);
const decodeTask = Schema.decodeUnknownEffect(FactoryTask);
const decodeJsonText = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

const git = (cwd: string, ...args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

interface Repo {
  readonly project: string;
  readonly worktree: string;
  readonly baseline: string;
}

const withTempDirectory = async (use: (directory: string) => Promise<unknown>) => {
  // Git prints long paths, which a short (8.3) temp path would not compare equal to.
  const directory = NodeFS.realpathSync.native(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "factory-experiment-")),
  );
  try {
    await use(directory);
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
  }
};

const withRepo = (use: (repo: Repo) => Promise<unknown>, evaluator = EVALUATOR) =>
  withTempDirectory((directory) => {
    const project = NodePath.join(directory, "project");
    NodeFS.mkdirSync(project);
    git(project, "init", "-b", "main");
    git(project, "config", "user.name", "Factory Test");
    git(project, "config", "user.email", "factory-test@example.com");
    git(project, "config", "commit.gpgsign", "false");
    git(project, "config", "core.autocrlf", "false");
    NodeFS.writeFileSync(NodePath.join(project, "eval.mjs"), evaluator);
    NodeFS.writeFileSync(NodePath.join(project, "model.txt"), "1.0\n");
    NodeFS.writeFileSync(NodePath.join(project, "sealed.txt"), "held-out data\n");
    git(project, "add", "-A");
    git(project, "commit", "-m", "Baseline");
    const worktree = NodePath.join(directory, "experiment");
    git(project, "worktree", "add", "-b", "experiment", worktree);
    return use({ project, worktree, baseline: git(worktree, "rev-parse", "HEAD") });
  });

// Commits once per step, so a replayed result never adds a second commit.
const experiment = (
  repo: Repo | null,
  commits = new Map<string, string>(),
  protocol: typeof PROTOCOL & { orx?: boolean } = PROTOCOL,
  candidates = CANDIDATES,
) => ({
  standing: () => STANDING,
  agent: (turn: AgentTurnInput): Partial<AgentResult> => {
    const step = turn.origin.step;
    if (step === "protocol") return { output: protocol };
    if (repo !== null && step === "baseline") return { output: { root: repo.worktree } };
    const candidate = candidates.get(step);
    if (repo === null || candidate === undefined) throw new Error(`Unexpected agent step ${step}`);
    if (!commits.has(step)) {
      NodeFS.writeFileSync(NodePath.join(repo.worktree, candidate.file), candidate.text);
      git(repo.worktree, "add", "-A");
      git(repo.worktree, "commit", "-m", candidate.idea);
      commits.set(step, git(repo.worktree, "rev-parse", "HEAD"));
    }
    return { output: { idea: candidate.idea } };
  },
});

const seedTarget = (
  workflows: Service,
  key: string,
  target: {
    readonly projectId: string | null;
    readonly workspace: "worktree" | "root" | "scratch";
    readonly workspaceRoot: string | null;
  },
) =>
  workflows.storeSet(`factory/v1/target/${key}`, {
    v: 1,
    ...target,
    problem: null,
    checkedAt: AT,
  });

const startExperiment = Effect.fn("factoryExperiment.test.start")(function* (
  workflows: Service,
  projectId: string | null = PROJECT,
) {
  yield* workflows.storeSet("factory/v1/seq", TASK.number);
  yield* workflows.storeSet(`factory/v1/task/${TASK_ID}`, { ...TASK, projectId });
  return yield* workflows.start(
    "factory-experiment",
    {
      taskId: TASK_ID,
      number: TASK.number,
      attempt: 1,
      title: TASK.title,
      description: TASK.description,
      projectId,
      model: MODEL,
      issueUrl: null,
    },
    { idempotencyKey: `task/${TASK_ID}/a1` },
  );
});

const ask = Effect.fn("factoryExperiment.test.ask")(function* (
  world: World,
  workflows: Service,
  runId: string,
  name: string,
  choices: ReadonlyArray<string>,
) {
  const question = yield* world.question(workflows, runId);
  expect(question.name).toBe(name);
  expect(question.request).toMatchObject({ choices });
  return question;
});

const storedArtifacts = Effect.fn("factoryExperiment.test.artifacts")(function* (
  workflows: Service,
) {
  return yield* Effect.forEach(yield* workflows.stored(`factory/v1/artifact/${TASK_ID}/`), (row) =>
    decodeArtifact(row.value).pipe(
      Effect.map((artifact) => ({ key: row.key, artifact })),
      Effect.orDie,
    ),
  );
});

const storedReceipts = Effect.fn("factoryExperiment.test.receipts")(function* (workflows: Service) {
  return yield* Effect.forEach(yield* workflows.stored(`factory/v1/receipt/${TASK_ID}/`), (row) =>
    decodeReceipt(row.value).pipe(
      Effect.map((receipt) => ({ key: row.key, receipt })),
      Effect.orDie,
    ),
  );
});

const inlineText = (artifact: FactoryArtifact | undefined) => {
  expect(artifact?.location).toMatchObject({ _tag: "inline" });
  return artifact?.location._tag === "inline" ? artifact.location.text : "";
};

effectIt.effect.each([
  {
    label: "a project folder without Git",
    key: PROJECT,
    projectId: PROJECT,
    targetProject: PROJECT,
    workspace: "root",
  },
  {
    label: "the scratch folder",
    key: "scratch",
    projectId: null,
    targetProject: SCRATCH_PROJECT,
    workspace: "scratch",
  },
] as const)("an experiment on $label stops before any agent launches", (entry) =>
  Effect.promise(() =>
    withTempDirectory((directory) =>
      withWorld(experiment(null), (world) =>
        world.server(
          Effect.fn("factoryExperiment.test.notGit")(function* (workflows) {
            yield* seedTarget(workflows, entry.key, {
              projectId: entry.targetProject,
              workspace: entry.workspace,
              workspaceRoot: directory,
            });
            const { runId } = yield* startExperiment(workflows, entry.projectId);
            const done = yield* world.ended(workflows, runId, true);
            expect(done).toMatchObject({
              status: "stopped",
              detail: "an experiment needs a Git project",
              result: null,
            });
            expect(world.startAttempts).toEqual([]);
            expect(yield* workflows.stored(`factory/v1/result/${TASK_ID}/`)).toEqual([]);
            expect(yield* workflows.stored(`factory/v1/receipt/${TASK_ID}/`)).toEqual([]);
          }),
        ),
      ),
    ),
  ),
);

it("a dropped protocol stops before the baseline and seals nothing", () =>
  withRepo((repo) =>
    withWorld(experiment(repo), (world) =>
      world.server(
        Effect.fn("factoryExperiment.test.drop")(function* (workflows) {
          yield* seedTarget(workflows, PROJECT, {
            projectId: PROJECT,
            workspace: "worktree",
            workspaceRoot: repo.project,
          });
          const { runId } = yield* startExperiment(workflows);
          yield* ask(world, workflows, runId, "approve-protocol", ["Seal", "Drop"]);
          yield* workflows.answer(runId, "approve-protocol", { choice: "Drop" }, PERSON);
          const done = yield* world.ended(workflows, runId);
          expect(done).toMatchObject({
            status: "stopped",
            detail: "protocol not approved",
            result: null,
          });
          expect(world.turns.map((turn) => turn.origin.step)).toEqual(["protocol"]);
          expect(world.turns[0]?.launch?.interactionMode).toBe("plan");
          expect(yield* workflows.stored(`factory/v1/result/${TASK_ID}/`)).toEqual([]);
          expect(
            (yield* storedReceipts(workflows)).filter((entry) => entry.receipt.kind === "sealed"),
          ).toEqual([]);
          expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
          expect(git(repo.project, "for-each-ref", "refs/t3factory/")).toBe("");
        }),
      ),
    ),
  ));

effectIt.effect.each([
  { choice: "Promote to task", outcome: "promoted" },
  { choice: "Keep as result", outcome: "kept" },
] as const)("three candidates keep, discard and break scope, then $choice", (entry) =>
  Effect.promise(() =>
    withRepo((repo) => {
      const commits = new Map<string, string>();
      return withWorld(experiment(repo, commits), (world) =>
        world.server(
          Effect.fn("factoryExperiment.test.loop")(function* (workflows) {
            const roles = {
              plan: "Name the independent variable.",
              worker: "Record the measured score.",
            };
            yield* workflows.storeSet("factory/v1/config", { v: 1, roleInstructions: roles });
            yield* seedTarget(workflows, PROJECT, {
              projectId: PROJECT,
              workspace: "worktree",
              workspaceRoot: repo.project,
            });
            yield* workflows.storeSet("factory/v1/seq", TASK.number);
            yield* workflows.storeSet(`factory/v1/task/${TASK_ID}`, TASK);
            const opened = yield* workflows.start(
              "factory-start",
              { taskId: TASK_ID },
              { idempotencyKey: "open-experiment" },
            );
            const started = yield* world.ended(workflows, opened.runId);
            const { runId } = yield* decodeStarted(started.result).pipe(Effect.orDie);
            yield* ask(world, workflows, runId, "approve-protocol", ["Seal", "Drop"]);
            yield* workflows.answer(runId, "approve-protocol", { choice: "Seal" }, PERSON);
            yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
            expect(yield* workflows.stored("factory/v1/task/")).toHaveLength(1);
            expect((yield* storedReceipts(workflows)).map(({ receipt }) => receipt.kind)).toEqual([
              "sealed",
            ]);
            yield* workflows.answer(runId, "promote", { choice: entry.choice }, PERSON);
            const done = yield* world.ended(workflows, runId);

            expect(world.turns.map((turn) => turn.origin.step)).toEqual([
              "protocol",
              "baseline",
              "candidate/1",
              "candidate/2",
              "candidate/3",
            ]);
            const [protocolTurn, baselineTurn, ...candidateTurns] = world.turns;
            expect(protocolTurn?.prompt).toContain(roles.plan);
            expect(protocolTurn?.prompt).not.toContain(roles.worker);
            for (const turn of [baselineTurn, ...candidateTurns]) {
              expect(turn?.prompt).toContain(roles.worker);
              expect(turn?.prompt).not.toContain(roles.plan);
            }
            expect(protocolTurn?.launch?.interactionMode).toBe("plan");
            expect(baselineTurn?.project).toBe(PROJECT);
            expect(baselineTurn?.launch?.workspace?.type).toBe("worktree");
            const baselineThread = baselineTurn?.thread ?? `thread-${baselineTurn?.key ?? ""}`;
            for (const turn of candidateTurns) expect(turn.thread).toBe(baselineThread);
            const lastBrief = candidateTurns.at(-1)?.prompt ?? "";
            for (const text of [PROTOCOL.hypothesis, "model.txt", IDEAS[0], IDEAS[1], "discard"]) {
              expect(lastBrief).toContain(text);
            }

            expect(commits.size).toBe(3);
            const [first = "", second = "", third = ""] = [...CANDIDATES.keys()].map((step) =>
              commits.get(step),
            );
            const resultRows = yield* workflows.stored(`factory/v1/result/${TASK_ID}/`);
            expect(resultRows.map((row) => row.key)).toEqual(
              [0, 1, 2, 3].map(
                (iter) => `factory/v1/result/${TASK_ID}/0001/${String(iter).padStart(4, "0")}`,
              ),
            );
            const rows = yield* Effect.forEach(resultRows, (row) =>
              decodeRow(row.value).pipe(Effect.orDie),
            );
            expect(
              rows.map(({ iter, node, parent, commit, status }) => ({
                iter,
                node,
                parent,
                commit,
                status,
              })),
            ).toEqual([
              { iter: 0, node: "e0", parent: null, commit: repo.baseline, status: "baseline" },
              { iter: 1, node: "e1", parent: "e0", commit: first, status: "keep" },
              { iter: 2, node: "e2", parent: "e1", commit: second, status: "discard" },
              { iter: 3, node: "e3", parent: "e1", commit: third, status: "invalid" },
            ]);
            for (const row of rows) {
              expect(row).toMatchObject({
                v: 1,
                taskId: TASK_ID,
                attempt: 1,
                evaluatorSha256: EVALUATOR_SHA,
              });
            }
            expect(rows.slice(0, 3).map((row) => row.metric)).toEqual([1, 0.7, 0.8]);
            expect(rows.map((row) => row.accounting.source)).toEqual([
              "allowance",
              "allowance",
              "allowance",
              "not-run",
            ]);
            expect(rows[0]?.delta).toBeNull();
            expect(Math.abs(rows[1]?.delta ?? 0)).toBeCloseTo(0.3);
            expect(rows.slice(1).map((row) => row.idea)).toEqual(IDEAS);
            for (const row of rows.slice(0, 3)) {
              expect(row.logSha256).toMatch(SHA256);
              expect(row.logTail).toContain('"metric"');
            }

            expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(first);
            expect(git(repo.worktree, "status", "--porcelain")).toBe("");
            expect(NodeFS.readFileSync(NodePath.join(repo.worktree, "model.txt"), "utf8")).toBe(
              "0.7\n",
            );
            expect(NodeFS.existsSync(NodePath.join(repo.worktree, "outside.txt"))).toBe(false);
            expect(git(repo.project, "rev-parse", "main")).toBe(repo.baseline);
            const refs = git(
              repo.project,
              "for-each-ref",
              "--format=%(refname) %(objectname)",
              "refs/t3factory/exp/",
            )
              .split("\n")
              .map((line) => {
                const [name = "", object = ""] = line.split(" ");
                const segments = name.split("/");
                return {
                  prefix: segments.slice(0, 4).join("/"),
                  attempt: Number(segments[4]),
                  iter: Number(segments[5]),
                  object,
                };
              });
            const prefix = `refs/t3factory/exp/${TASK_ID}`;
            expect(refs).toEqual([
              { prefix, attempt: 1, iter: 1, object: first },
              { prefix, attempt: 1, iter: 2, object: second },
              { prefix, attempt: 1, iter: 3, object: third },
            ]);
            for (const dropped of [second, third]) {
              expect(git(repo.project, "cat-file", "-t", dropped)).toBe("commit");
              expect(
                NodeChildProcess.spawnSync(
                  "git",
                  ["merge-base", "--is-ancestor", dropped, "HEAD"],
                  { cwd: repo.worktree },
                ).status,
              ).toBe(1);
            }

            const artifacts = yield* storedArtifacts(workflows);
            const ofKind = (kind: FactoryArtifact["kind"]) =>
              artifacts.filter((stored) => stored.artifact.kind === kind);
            const [protocol] = ofKind("protocol");
            expect(ofKind("protocol")).toHaveLength(1);
            const protocolText = inlineText(protocol?.artifact);
            expect(decodeJsonText(protocolText)).toMatchObject(PROTOCOL);
            expect(protocol?.artifact.sha256).toBe(sha256(protocolText));
            expect(ofKind("evaluator").map((stored) => stored.artifact.sha256)).toEqual([
              EVALUATOR_SHA,
            ]);
            const resultsArtifacts = ofKind("results");
            expect(resultsArtifacts).toHaveLength(1);
            const [results] = resultsArtifacts;
            const resultsText = inlineText(results?.artifact);
            const resultsSha = sha256(resultsText);
            expect(results).toMatchObject({
              key: `factory/v1/artifact/${TASK_ID}/0001/${resultsSha}`,
              artifact: { taskId: TASK_ID, attempt: 1, sha256: resultsSha, runId },
            });
            const [header, ...lines] = resultsText.trimEnd().split("\n");
            expect(header).toBe(RESULTS_HEADER.join("\t"));
            const cells = lines.map((line) => line.split("\t"));
            expect(cells.at(-1)?.at(-1)).toBe("iteration-limit");
            expect(cells.map((cell) => [cell[0], cell[1], cell[3], cell[4], cell[7]])).toEqual(
              rows.map((row) => [
                String(row.iter),
                row.node,
                row.commit,
                row.status,
                EVALUATOR_SHA,
              ]),
            );
            expect(cells.slice(1).map((cell) => [cell[2], cell[8]])).toEqual([
              ["e0", IDEAS[0]],
              ["e1", IDEAS[1]],
              ["e1", IDEAS[2]],
            ]);

            const receipts = yield* storedReceipts(workflows);
            const sealed = receipts.filter((stored) => stored.receipt.kind === "sealed");
            expect(sealed).toHaveLength(1);
            const [seal] = sealed;
            expect(seal?.receipt).toMatchObject({ taskId: TASK_ID, attempt: 1, runId });
            expect(seal?.key).toBe(
              `factory/v1/receipt/${TASK_ID}/0001/sealed-${seal?.receipt.sha256.slice(0, 16) ?? ""}`,
            );
            const promoted = receipts.filter((stored) => stored.receipt.kind === "promoted");
            const otherTasks = (yield* workflows.stored("factory/v1/task/")).filter(
              (row) => row.key !== `factory/v1/task/${TASK_ID}`,
            );
            if (entry.outcome === "promoted") {
              expect(otherTasks).toHaveLength(1);
              const task = yield* decodeTask(otherTasks[0]?.value).pipe(Effect.orDie);
              expect(task).toMatchObject({
                lane: "backlog",
                source: { _tag: "promoted", fromTaskId: TASK_ID, artifactSha256: resultsSha },
              });
              expect(promoted).toHaveLength(1);
              // AMBIGUOUS: the receipt names the results it promoted and the task it created.
              expect(promoted[0]?.receipt).toMatchObject({
                taskId: TASK_ID,
                attempt: 1,
                sha256: resultsSha,
                by: "person",
                detail: { taskId: task.id },
              });
              expect(promoted[0]?.key).toBe(
                `factory/v1/receipt/${TASK_ID}/0001/promoted-${resultsSha.slice(0, 16)}`,
              );
              expect(done).toMatchObject({
                status: "completed",
                result: { outcome: "promoted", bestMetric: 0.7 },
              });
            } else {
              expect(
                receipts
                  .filter(({ receipt }) => receipt.kind === "accepted")
                  .map(({ receipt }) => receipt),
              ).toMatchObject([
                { taskId: TASK_ID, attempt: 1, runId, sha256: resultsSha, by: "person" },
              ]);
              expect(otherTasks).toEqual([]);
              expect(promoted).toEqual([]);
              expect(done).toMatchObject({ status: "completed", result: { outcome: "kept" } });
            }
            expect(
              (yield* workflows.list()).filter(
                (run) =>
                  run.runId !== runId &&
                  ["factory-task", "factory-brief", "factory-experiment"].includes(run.workflow),
              ),
            ).toEqual([]);
            const fanout = yield* workflows.start(
              "factory-capture",
              { title: "Use the finding", projectId: PROJECT, blockedBy: [TASK_ID], start: true },
              { idempotencyKey: "use-result" },
            );
            const admitted = yield* world.ended(workflows, fanout.runId);
            expect(admitted.result).toMatchObject({
              taskId: expect.any(String),
              runId: expect.any(String),
            });
          }),
        ),
      );
    }),
  ),
);

const COSTED_PROTOCOL = {
  ...PROTOCOL,
  orx: true,
  budget: {
    ...PROTOCOL.budget,
    maxCostUsdMicros: 160,
    maxMeasurementCostUsdMicros: 75,
  },
};
const COSTED_EVALUATOR = `
import * as fs from "node:fs";
const metric = Number(fs.readFileSync("model.txt", "utf8"));
if (process.env.T3_EXPERIMENT_MAX_COST_USD_MICROS !== "75") throw Error("wrong allowance");
const baseline = metric === 1;
const receipt = { costUsdMicros: baseline ? 40 : metric === 0.7 ? 30 : 20, usage: { gpuMillis: 10 } };
console.log(JSON.stringify({ metric, receipt, orx: { run: "run-" + metric, parent: baseline ? null : "run-1" } }));
if (metric === 0.8) process.exitCode = 1;
`;
const fixture = <E>(
  check: (run: {
    world: World;
    workflows: Service;
    runId: string;
    repo: Repo;
    commits: Map<string, string>;
  }) => Effect.Effect<void, E>,
  options: {
    protocol?: typeof COSTED_PROTOCOL;
    firstProposal?: typeof COSTED_PROTOCOL;
    evaluator?: string;
    candidates?: typeof CANDIDATES;
  } = {},
) =>
  withRepo((repo) => {
    const commits = new Map<string, string>();
    const script = experiment(
      repo,
      commits,
      options.protocol ?? COSTED_PROTOCOL,
      options.candidates,
    );
    let firstProposal = options.firstProposal;
    return withWorld(
      {
        ...script,
        agent: (turn) => {
          if (turn.origin.step !== "protocol" || firstProposal === undefined)
            return script.agent(turn);
          const output = firstProposal;
          firstProposal = undefined;
          return { output };
        },
      },
      (world) =>
        world.server(
          Effect.fn("factoryExperiment.test.fixture")(function* (workflows) {
            yield* workflows.storeSet("factory/v1/config", { v: 1, mergeNeedsPerson: false });
            yield* seedTarget(workflows, PROJECT, {
              projectId: PROJECT,
              workspace: "worktree",
              workspaceRoot: repo.project,
            });
            const { runId } = yield* startExperiment(workflows);
            yield* ask(world, workflows, runId, "approve-protocol", ["Seal", "Drop"]);
            yield* check({ world, workflows, runId, repo, commits });
          }),
        ),
    );
  }, options.evaluator ?? COSTED_EVALUATOR);

const seal = (workflows: Service, runId: string) =>
  workflows.answer(runId, "approve-protocol", { choice: "Seal" }, PERSON);
const readRows = Effect.fn("factoryExperiment.test.rows")(function* (workflows: Service) {
  const results = yield* workflows.stored(`factory/v1/result/${TASK_ID}/`);
  return yield* Effect.forEach(results, (row) => decodeRow(row.value).pipe(Effect.orDie));
});

it("charges actual evaluator receipts and keeps a failed run before the next allowance is refused", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo, commits }) {
      yield* seal(workflows, runId);
      const promotion = yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(promotion.request).toMatchObject({
        data: { stopReason: "cost-limit", chargedUsdMicros: 90, maxCostUsdMicros: 160 },
      });
      const rows = yield* readRows(workflows);
      expect(
        rows.map(({ status, metric, accounting, orxRun, orxParent }) => ({
          status,
          metric,
          ...accounting,
          orxRun,
          orxParent,
        })),
      ).toEqual([
        {
          status: "baseline",
          metric: 1,
          source: "receipt",
          chargedUsdMicros: 40,
          evaluatorMillis: expect.any(Number),
          usage: { gpuMillis: 10 },
          orxRun: "run-1",
          orxParent: null,
        },
        {
          status: "keep",
          metric: 0.7,
          source: "receipt",
          chargedUsdMicros: 30,
          evaluatorMillis: expect.any(Number),
          usage: { gpuMillis: 10 },
          orxRun: "run-0.7",
          orxParent: "run-1",
        },
        {
          status: "crash",
          metric: null,
          source: "receipt",
          chargedUsdMicros: 20,
          evaluatorMillis: expect.any(Number),
          usage: { gpuMillis: 10 },
          orxRun: "run-0.8",
          orxParent: "run-1",
        },
      ]);
      expect(rows[2]).toMatchObject({
        parent: "e1",
        commit: commits.get("candidate/2"),
        logSha256: expect.stringMatching(SHA256),
      });
      expect(rows[2]?.logTail).toContain("Evaluator exited with 1.");
      expect(commits.has("candidate/3")).toBe(false);
      expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(commits.get("candidate/1"));
      expect(git(repo.project, "rev-parse", `refs/t3factory/exp/${TASK_ID}/1/2`)).toBe(
        commits.get("candidate/2"),
      );
      const artifacts = yield* storedArtifacts(workflows);
      const tsv = inlineText(
        artifacts.find(({ artifact }) => artifact.kind === "results")?.artifact,
      );
      expect(tsv.trimEnd().split("\n").at(-1)?.split("\t").slice(9)).toEqual([
        "20",
        "receipt",
        expect.stringMatching(/^\d+$/),
        '{"gpuMillis":10}',
        rows[2]?.logSha256,
        "run-0.8",
        "run-1",
        "cost-limit",
      ]);
      expect(yield* workflows.stored("factory/v1/task/")).toHaveLength(1);
      yield* workflows.answer(
        runId,
        "promote",
        { choice: "Promote to task" },
        Effect.succeed({ label: "Agent" }),
      );
      yield* ask(world, workflows, runId, "promote/person", PROMOTE_CHOICES);
      yield* workflows.answer(
        runId,
        "promote/person",
        { choice: "Promote to brief" },
        Effect.succeed({ label: "Agent" }),
      );
      const done = yield* world.ended(workflows, runId);
      expect(done.result).toMatchObject({
        outcome: "kept",
        iterations: 2,
        stopReason: "cost-limit",
        chargedUsdMicros: 90,
        promotedTaskId: null,
      });
      expect(yield* workflows.stored("factory/v1/task/")).toHaveLength(1);
      expect((yield* storedReceipts(workflows)).map(({ receipt }) => receipt.kind)).toEqual([
        "sealed",
      ]);
    }),
  ));

it("reports the iteration limit when the final planned trial uses the last allowance", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId }) {
      yield* seal(workflows, runId);
      const promotion = yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(promotion.request).toMatchObject({
        data: { stopReason: "iteration-limit", chargedUsdMicros: 225, maxCostUsdMicros: 225 },
      });
      const rows = yield* readRows(workflows);
      expect(rows.map(({ status, accounting }) => [status, accounting.chargedUsdMicros])).toEqual([
        ["baseline", 75],
        ["keep", 75],
        ["discard", 75],
      ]);
      const results = (yield* storedArtifacts(workflows)).find(
        ({ artifact }) => artifact.kind === "results",
      );
      expect(inlineText(results?.artifact).trimEnd().split("\n").at(-1)?.split("\t").at(-1)).toBe(
        "iteration-limit",
      );
      yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
      const done = yield* world.ended(workflows, runId);
      expect(done.result).toMatchObject({
        stopReason: "iteration-limit",
        iterations: 2,
        chargedUsdMicros: 225,
      });
    }),
    {
      protocol: {
        ...COSTED_PROTOCOL,
        budget: { ...COSTED_PROTOCOL.budget, iterations: 2, maxCostUsdMicros: 225 },
      },
      evaluator: EVALUATOR,
    },
  ));

it("finishes when an agent keeps the result without asking for promotion again", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId }) {
      yield* seal(workflows, runId);
      yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      yield* workflows.answer(
        runId,
        "promote",
        { choice: "Keep as result" },
        Effect.succeed({ label: "Agent" }),
      );
      const done = yield* world.ended(workflows, runId, true);
      expect(done.result).toMatchObject({ outcome: "kept", promotedTaskId: null });
      expect(yield* workflows.stored("factory/v1/task/")).toHaveLength(1);
      expect((yield* storedReceipts(workflows)).map(({ receipt }) => receipt.kind)).toEqual([
        "sealed",
      ]);
    }),
    { protocol: { ...COSTED_PROTOCOL, budget: { ...COSTED_PROTOCOL.budget, iterations: 1 } } },
  ));

it("rejects an oversized measurement allowance before asking to seal the protocol", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId }) {
      expect(world.turns.map((turn) => turn.origin.step)).toEqual(["protocol", "protocol"]);
      expect(world.turns.at(-1)?.prompt).toContain(
        "the per-measurement allowance to be at most the experiment cost cap",
      );
      const approval = yield* ask(world, workflows, runId, "approve-protocol", ["Seal", "Drop"]);
      expect(approval.request).toMatchObject({ data: { budget: COSTED_PROTOCOL.budget } });
      expect(yield* readRows(workflows)).toEqual([]);
      expect(yield* storedReceipts(workflows)).toEqual([]);
      yield* workflows.answer(runId, "approve-protocol", { choice: "Drop" }, PERSON);
      yield* world.ended(workflows, runId);
    }),
    {
      firstProposal: {
        ...COSTED_PROTOCOL,
        budget: { ...COSTED_PROTOCOL.budget, maxCostUsdMicros: 74 },
      },
    },
  ));

it("records a baseline blocked by the wall clock without running it or offering promotion", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo }) {
      yield* seal(workflows, runId);
      expect(yield* world.ended(workflows, runId, true)).toMatchObject({
        status: "stopped",
        detail: "wall-clock-limit",
      });
      expect(yield* readRows(workflows)).toMatchObject([
        {
          status: "budget",
          budgetStop: "wall-clock-limit",
          metric: null,
          accounting: { source: "not-run", chargedUsdMicros: 0 },
          logSha256: null,
        },
      ]);
      expect(world.turns.map((turn) => turn.origin.step)).toEqual(["protocol", "baseline"]);
      const results = (yield* storedArtifacts(workflows)).find(
        ({ artifact }) => artifact.kind === "results",
      );
      expect(inlineText(results?.artifact)).toContain("wall-clock-limit");
      expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
    }),
    {
      protocol: {
        ...COSTED_PROTOCOL,
        budget: { ...COSTED_PROTOCOL.budget, wallClock: "0 millis" },
      },
    },
  ));

it.each([
  {
    label: "an interrupted measurement",
    reservation: true,
    evaluator: COSTED_EVALUATOR,
    totalCost: 115,
    reason: "cost-limit",
    trial: {
      status: "crash",
      metric: null,
      accounting: { source: "allowance", chargedUsdMicros: 75, evaluatorMillis: null },
    },
  },
  {
    label: "a receipt over the allowance",
    reservation: false,
    evaluator: COSTED_EVALUATOR.replace("metric === 0.7 ? 30", "metric === 0.7 ? 80"),
    totalCost: 120,
    reason: "cost-overrun",
    trial: {
      status: "budget",
      metric: null,
      accounting: { source: "receipt", chargedUsdMicros: 80 },
    },
  },
  {
    label: "a receipt larger than the protocol cost bound",
    reservation: false,
    evaluator: COSTED_EVALUATOR.replace(
      "metric === 0.7 ? 30",
      "metric === 0.7 ? Number.MAX_SAFE_INTEGER",
    ),
    totalCost: "9007199254741031",
    reason: "cost-overrun",
    trial: {
      status: "budget",
      metric: null,
      accounting: { source: "receipt", chargedUsdMicros: Number.MAX_SAFE_INTEGER },
    },
  },
  {
    label: "an invalid cost receipt",
    reservation: false,
    evaluator: COSTED_EVALUATOR.replace("metric === 0.7 ? 30", "metric === 0.7 ? -1"),
    totalCost: 115,
    reason: "cost-limit",
    trial: {
      status: "crash",
      metric: null,
      accounting: { source: "allowance", chargedUsdMicros: 75 },
    },
  },
])(
  "records $label and preserves the prior best",
  ({ reservation, evaluator, totalCost, reason, trial }) =>
    fixture(
      Effect.fn(function* ({ world, workflows, runId, repo, commits }) {
        if (reservation) yield* workflows.storeSet(`factory/v1/measurement/${runId}/0001`, null);
        yield* seal(workflows, runId);
        yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
        const rows = yield* readRows(workflows);
        expect(rows).toHaveLength(2);
        expect(rows[1]).toMatchObject({
          ...trial,
          commit: commits.get("candidate/1"),
          parent: "e0",
        });
        expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
        yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
        const done = yield* world.ended(workflows, runId);
        expect(done.result).toMatchObject({
          bestMetric: 1,
          iterations: 1,
          stopReason: reason,
          chargedUsdMicros: totalCost,
        });
      }),
      { evaluator },
    ),
);

it("refuses evaluator and sealed-path edits even when both match the allowed glob", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo, commits }) {
      yield* seal(workflows, runId);
      yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(yield* readRows(workflows)).toMatchObject([
        { status: "baseline" },
        {
          status: "invalid",
          commit: commits.get("candidate/1"),
          logTail: "Out-of-scope change: eval.mjs",
          logSha256: null,
          accounting: { source: "not-run" },
        },
        {
          status: "invalid",
          commit: commits.get("candidate/2"),
          logTail: "Out-of-scope change: sealed.txt",
          logSha256: null,
          accounting: { source: "not-run" },
        },
      ]);
      expect(NodeFS.readFileSync(NodePath.join(repo.worktree, "eval.mjs"), "utf8")).toBe(
        COSTED_EVALUATOR,
      );
      expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
      yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
      yield* world.ended(workflows, runId);
    }),
    {
      protocol: {
        ...COSTED_PROTOCOL,
        budget: { ...COSTED_PROTOCOL.budget, iterations: 2 },
        editGlobs: ["**"],
      },
      candidates: new Map([
        [
          "candidate/1",
          {
            file: "eval.mjs",
            text: "console.log(JSON.stringify({ metric: 0 }));",
            idea: "Replace evaluator",
          },
        ],
        [
          "candidate/2",
          { file: "sealed.txt", text: "changed data\n", idea: "Replace sealed data" },
        ],
      ]),
    },
  ));

it("rejects a measurement that rewrites its own evaluator and preserves its candidate commit", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo, commits }) {
      yield* seal(workflows, runId);
      yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(yield* readRows(workflows)).toMatchObject([
        { status: "baseline" },
        {
          status: "invalid",
          commit: commits.get("candidate/1"),
          metric: null,
          accounting: { source: "allowance", chargedUsdMicros: 75 },
        },
      ]);
      expect(git(repo.project, "rev-parse", `refs/t3factory/exp/${TASK_ID}/1/1`)).toBe(
        commits.get("candidate/1"),
      );
      expect(git(repo.worktree, "status", "--porcelain")).toBe("");
      expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
      yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
      yield* world.ended(workflows, runId);
    }),
    {
      evaluator:
        COSTED_EVALUATOR + '\nif (!baseline) fs.appendFileSync("eval.mjs", "// changed\\n");\n',
    },
  ));

it("accepts transient evaluator output and removes it after the baseline and candidate", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo }) {
      NodeFS.appendFileSync(
        NodePath.join(repo.project, ".git", "info", "exclude"),
        "\n__pycache__/\n",
      );
      yield* seal(workflows, runId);
      yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(yield* readRows(workflows)).toMatchObject([
        { status: "baseline", metric: 1, accounting: { source: "receipt", chargedUsdMicros: 40 } },
        { status: "keep", metric: 0.7, accounting: { source: "receipt", chargedUsdMicros: 30 } },
      ]);
      expect(git(repo.worktree, "status", "--porcelain", "--ignored")).toBe("");
      yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
      yield* world.ended(workflows, runId);
    }),
    {
      protocol: { ...COSTED_PROTOCOL, budget: { ...COSTED_PROTOCOL.budget, iterations: 1 } },
      evaluator:
        COSTED_EVALUATOR +
        `
fs.mkdirSync("__pycache__", { recursive: true });
fs.writeFileSync("__pycache__/evaluator.pyc", "cache");
fs.writeFileSync("checkpoint.log", "checkpoint");
`,
    },
  ));

it.each(["eval.mjs", "sealed.txt"])("records an overrun despite evaluator writes to %s", (file) =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo, commits }) {
      yield* seal(workflows, runId);
      const promotion = yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(promotion.request).toMatchObject({
        data: { stopReason: "cost-overrun", chargedUsdMicros: 540 },
      });
      expect(yield* readRows(workflows)).toMatchObject([
        { status: "baseline" },
        {
          status: "budget",
          budgetStop: "cost-overrun",
          commit: commits.get("candidate/1"),
          metric: null,
          logTail: expect.stringContaining("Evaluator receipt exceeds the sealed allowance."),
          accounting: { source: "receipt", chargedUsdMicros: 500, usage: { gpuMillis: 10 } },
        },
      ]);
      expect(commits.has("candidate/2")).toBe(false);
      expect(git(repo.project, "rev-parse", `refs/t3factory/exp/${TASK_ID}/1/1`)).toBe(
        commits.get("candidate/1"),
      );
      expect(git(repo.worktree, "status", "--porcelain")).toBe("");
      expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
      yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
      yield* world.ended(workflows, runId);
    }),
    {
      protocol: {
        ...COSTED_PROTOCOL,
        budget: { ...COSTED_PROTOCOL.budget, maxCostUsdMicros: 1000 },
      },
      evaluator:
        COSTED_EVALUATOR.replace("metric === 0.7 ? 30", "metric === 0.7 ? 500") +
        `\nif (!baseline) fs.appendFileSync(${JSON.stringify(file)}, "\\nchanged");\n`,
    },
  ),
);

it.each([
  { file: "eval.mjs", problem: "The evaluator changed during measurement." },
  { file: "sealed.txt", problem: "The evaluator changed tracked files during measurement." },
])("records writes to $file as invalid after a log-write failure", ({ file, problem }) =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo }) {
      const trialLog = NodePath.join(NodeOS.tmpdir(), "t3factory", runId, "1.log");
      const write = NodeFS.WriteStream.prototype._write;
      const writes = vi.spyOn(NodeFS.WriteStream.prototype, "_write").mockImplementation(function (
        this: NodeFS.WriteStream,
        chunk,
        encoding,
        callback,
      ) {
        if (this.path === trialLog) {
          callback(new Error("Injected evaluator log-write failure."));
        } else {
          write.call(this, chunk, encoding, callback);
        }
      });
      yield* Effect.gen(function* () {
        yield* seal(workflows, runId);
        yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
        const [baseline, trial] = yield* readRows(workflows);
        expect(baseline?.status).toBe("baseline");
        expect(trial).toMatchObject({
          status: "invalid",
          metric: null,
          logSha256: null,
          accounting: { source: "allowance", chargedUsdMicros: 75 },
        });
        expect(trial?.logTail).toContain("Injected evaluator log-write failure.");
        expect(trial?.logTail).toContain(problem);
        expect(git(repo.worktree, "status", "--porcelain")).toBe("");
        yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
        yield* world.ended(workflows, runId);
      }).pipe(Effect.ensuring(Effect.sync(() => writes.mockRestore())));
    }),
    {
      evaluator: COSTED_EVALUATOR.replace(
        "console.log(JSON.stringify",
        `if (!baseline) fs.appendFileSync(${JSON.stringify(file)}, "// changed\\n");\nconsole.log(JSON.stringify`,
      ),
    },
  ),
);

it("cuts off a running evaluator at the wall-clock deadline and retains the attempted candidate", () =>
  fixture(
    Effect.fn(function* ({ world, workflows, runId, repo, commits }) {
      yield* seal(workflows, runId);
      const promotion = yield* ask(world, workflows, runId, "promote", PROMOTE_CHOICES);
      expect(promotion.request).toMatchObject({
        data: { stopReason: "wall-clock-limit", chargedUsdMicros: 115 },
      });
      const rows = yield* readRows(workflows);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({
        status: "budget",
        budgetStop: "wall-clock-limit",
        commit: commits.get("candidate/1"),
        logSha256: expect.stringMatching(SHA256),
        accounting: { source: "allowance", chargedUsdMicros: 75 },
      });
      expect(rows[1]?.logTail).toContain("waiting for deadline");
      expect(git(repo.worktree, "rev-parse", "HEAD")).toBe(repo.baseline);
      yield* workflows.answer(runId, "promote", { choice: "Keep as result" }, PERSON);
      yield* world.ended(workflows, runId);
    }),
    {
      protocol: {
        ...COSTED_PROTOCOL,
        budget: { ...COSTED_PROTOCOL.budget, wallClock: "5 seconds", iterations: 1 },
      },
      evaluator: COSTED_EVALUATOR.replace(
        "console.log(JSON.stringify",
        'if (!baseline) { console.log("waiting for deadline"); setInterval(() => {}, 1000); } else console.log(JSON.stringify',
      ),
    },
  ));
