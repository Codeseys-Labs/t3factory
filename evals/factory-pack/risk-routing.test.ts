import { it } from "@effect/vitest";
import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import type { AgentResult } from "../../apps/server/src/workflows/WorkflowAgents.ts";
import * as WorkflowForge from "../../apps/server/src/workflows/WorkflowForge.ts";
import type * as Workflows from "../../apps/server/src/workflows/Workflows.ts";
import { type AgentTurnInput, type World, withWorld } from "./world.ts";

type Service = Workflows.Workflows["Service"];
const AT = "2026-01-01T00:00:00.000Z";
const PROJECT = "project-1";
const TASK_ID = "90000000-0000-4000-8000-000000000001";
const PR_URL = "https://github.com/factory/pack/pull/30";
const OPEN_URL = "https://github.com/factory/pack/pull/21";
const CLOSED_URL = "https://github.com/factory/pack/pull/22";
const MERGED_URL = "https://github.com/factory/pack/pull/23";
const CURRENT_URL = "https://github.com/factory/pack/pull/24";
const HEAD = "aaa111";
const FIXED_HEAD = "bbb222";
const PROTECTED = "apps/server/src/ws.ts";
const PART = { title: "Implement the change", brief: "Handle the requested input." };
const MERGE_ACT = [{ project: PROJECT, url: PR_URL }, "merge", { mergeMethod: "squash" }];
const decodePullRequest = Schema.decodeSync(WorkflowForge.PullRequest);
const pullRequest = decodePullRequest({
  provider: "github",
  host: "github.com",
  repository: "factory/pack",
  projectId: PROJECT,
  projectTitle: "Factory",
  number: 30,
  title: PART.title,
  url: PR_URL,
  author: null,
  headBranch: "factory-part",
  baseBranch: "main",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  createdAt: AT,
  updatedAt: AT,
  viewerReviewRequested: false,
  labels: [],
});

const script = ({
  file = "src/part.ts",
  reportedHead = HEAD,
  changedFiles = 1,
  fix = false,
  initialHead = HEAD,
} = {}) => {
  let headSha = initialHead;
  return {
    pullRequests: [pullRequest],
    standing: (address: WorkflowForge.PullRequestAddress): WorkflowForge.PullRequestStanding => {
      if (!("url" in address)) throw new Error("Expected the pull request URL");
      const { url } = address;
      return {
        url,
        state: url === CLOSED_URL ? "closed" : url === MERGED_URL ? "merged" : "open",
        checks: "passing",
        mergeability: "mergeable",
      };
    },
    readPullRequest: (_address: WorkflowForge.PullRequestAddress, detail: PullRequestDetail) =>
      Effect.succeed({ ...detail, headSha, changedFiles }),
    agent: ({ origin }: AgentTurnInput): Partial<AgentResult> => {
      switch (origin.step) {
        case "plan":
          return { output: { summary: PART.title, parts: [PART] } };
        case "do":
          return { output: { summary: PART.title, prUrl: PR_URL } };
        case "scope/0":
          return { output: { report: { headSha: reportedHead, files: [file] } } };
        // r9 L1: a reviewer reports its head and findings; an open major blocks (L3).
        case "review/0":
          return {
            output: {
              reviewedHead: headSha,
              findings: fix
                ? [
                    {
                      severity: "major",
                      category: "correctness",
                      path: file,
                      line: 1,
                      claim: "Check the example.",
                      evidence: "",
                    },
                  ]
                : [],
            },
          };
        // r9 L4: a high tier adds the defects lens.
        case "review/0/defects":
        case "review/1/defects":
          return { output: { reviewedHead: headSha, findings: [] } };
        // r9 L4: the blocking finding is not refuted, so it still blocks.
        case "disprove/0":
          return { output: { results: [] } };
        case "fix/0":
          headSha = FIXED_HEAD;
          return { reply: "Replaced the implementation with a documentation change." };
        case "scope/1":
          return { output: { report: { headSha: FIXED_HEAD, files: ["README.md"] } } };
        case "review/1":
          return { output: { reviewedHead: headSha, findings: [] } };
        default:
          throw new Error(`Unexpected agent step ${origin.step}`);
      }
    },
  };
};

const start = Effect.fn("factoryPack.riskRouting.start")(function* (
  workflows: Service,
  attempt = 1,
  config: Schema.JsonObject = {},
) {
  const task = {
    number: 1,
    title: PART.title,
    description: PART.brief,
    projectId: PROJECT,
    model: null,
  };
  yield* workflows.storeSet(`factory/v1/task/${TASK_ID}`, {
    v: 1,
    id: TASK_ID,
    ...task,
    rev: 1,
    lane: "ready",
    laneSetAt: AT,
    parentId: null,
    blockedBy: [],
    assignee: null,
    source: { _tag: "local" },
    createdAt: AT,
    updatedAt: AT,
  });
  yield* workflows.storeSet("factory/v1/config", {
    v: 1,
    askPlan: false,
    askMerge: false,
    mergeNeedsPerson: false,
    ...config,
  });
  return yield* workflows.start(
    "factory-task",
    { ...task, taskId: TASK_ID, attempt, issueUrl: null },
    { idempotencyKey: `task/${TASK_ID}/a${attempt}` },
  );
});

const approveHighRisk = Effect.fn("factoryPack.riskRouting.approveHighRisk")(function* (
  world: World,
  workflows: Service,
  runId: string,
) {
  const child = yield* world.child(workflows, runId, 0);
  const first = yield* world.question(workflows, child.runId);
  expect(first).toMatchObject({
    name: "approve-merge",
    request: {
      data: { riskTier: "high", riskReasons: expect.arrayContaining([expect.any(String)]) },
    },
  });
  expect(world.acts).toEqual([]);
  yield* workflows.answer(child.runId, first.name, { choice: "Merge" });
  const person = yield* world.question(workflows, child.runId);
  expect(person.name).toBe("approve-merge/person");
  expect(world.acts).toEqual([]);
  yield* workflows.answer(
    child.runId,
    person.name,
    { choice: "Merge" },
    Effect.succeed({ label: "Reviewer", sessionId: "trusted-session" }),
  );
  expect(yield* world.ended(workflows, runId, true)).toMatchObject({
    status: "completed",
    result: { parts: [{ outcome: "merged", prUrl: PR_URL }] },
  });
  expect(world.acts).toEqual([MERGE_ACT]);
  return child.runId;
});

it.effect.each([
  { reason: "a built-in protected path", file: PROTECTED },
  { reason: "a configured protected path", file: "private/a.ts" },
  { reason: "a scope SHA mismatch", file: "src/a.ts", reportedHead: "wrong-head" },
  { reason: "a scope count mismatch", file: "src/a.ts", changedFiles: 2 },
])("$reason requires a person even with automatic merge enabled", (scenario) =>
  Effect.promise(() =>
    withWorld(script(scenario), (world) =>
      world.server(
        Effect.fn("factoryPack.riskRouting.high")(function* (workflows) {
          const { runId } = yield* start(workflows, 1, { protectedPaths: ["private/**"] });
          yield* approveHighRisk(world, workflows, runId);
        }),
      ),
    ),
  ),
);

it.effect(
  "a protected change still requires a person after a fix touches only a low-risk path",
  () =>
    Effect.promise(() =>
      withWorld(script({ file: PROTECTED, fix: true }), (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.ratchet")(function* (workflows) {
            const { runId } = yield* start(workflows, 1, {
              lowRiskPaths: ["README.md"],
              fixRounds: 2,
            });
            const childId = yield* approveHighRisk(world, workflows, runId);
            const turns = world.turns.filter((turn) => turn.origin.runId === childId);
            // r9 L4: the high tier runs the defects lens each round, and the blocking
            // finding of round 0 is put to the disprove step.
            expect(turns.map((turn) => turn.origin.step)).toEqual([
              "do",
              "scope/0",
              "review/0",
              "review/0/defects",
              "disprove/0",
              "fix/0",
              "scope/1",
              "review/1",
              "review/1/defects",
            ]);
          }),
        ),
      ),
    ),
);

it.effect("a standard change with passing checks merges without questions", () =>
  Effect.promise(() =>
    withWorld(script(), (world) =>
      world.server(
        Effect.fn("factoryPack.riskRouting.standard")(function* (workflows) {
          const { runId } = yield* start(workflows);
          expect(yield* world.ended(workflows, runId, true)).toMatchObject({
            status: "completed",
            result: { parts: [{ outcome: "merged", prUrl: PR_URL }] },
          });
          expect(world.questions).toEqual([]);
          expect(world.acts).toEqual([MERGE_ACT]);
        }),
      ),
    ),
  ),
);

it.effect(
  "a second attempt's worker brief names only open pull requests from earlier attempts",
  () =>
    Effect.promise(() =>
      withWorld(script(), (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.prContinuity")(function* (workflows) {
            for (const { n, runId, prUrls } of [
              { n: 1, runId: "previous-run", prUrls: [OPEN_URL, CLOSED_URL, MERGED_URL] },
              { n: 2, runId: null, prUrls: [CURRENT_URL] },
            ]) {
              const attemptKey = `factory/v1/attempt/${TASK_ID}/${String(n).padStart(4, "0")}`;
              yield* workflows.storeSet(attemptKey, {
                v: 1,
                taskId: TASK_ID,
                n,
                key: `task/${TASK_ID}/a${n}`,
                workflow: "factory-task",
                runId,
                requestedBy: "test",
                startedAt: AT,
                prUrls,
              });
            }
            const { runId } = yield* start(workflows, 2);
            yield* world.ended(workflows, runId, true);
            const child = yield* world.child(workflows, runId, 0);
            const work = world.turns.find(
              ({ origin }) => origin.runId === child.runId && origin.step === "do",
            );
            expect(work?.prompt).toContain(OPEN_URL);
            expect(work?.prompt).not.toContain(CLOSED_URL);
            expect(work?.prompt).not.toContain(MERGED_URL);
            expect(work?.prompt).not.toContain(CURRENT_URL);
            const [current] = yield* workflows.stored(`factory/v1/attempt/${TASK_ID}/0002`);
            expect(current?.value).toMatchObject({
              prUrls: expect.arrayContaining([CURRENT_URL, PR_URL]),
            });
          }),
        ),
      ),
    ),
);

it.effect("merge approval carries observed candidate checks and unknown base when unobserved", () =>
  Effect.promise(() =>
    withWorld(script(), (world) =>
      world.server(
        Effect.fn("factoryPack.riskRouting.checkComparison")(function* (workflows) {
          const { runId } = yield* start(workflows, 1, { askMerge: true });
          const child = yield* world.child(workflows, runId, 0);
          const question = yield* world.question(workflows, child.runId);
          expect(question.request).toMatchObject({
            data: {
              body: expect.stringContaining("candidate: success; base: unknown"),
              checkComparison: {
                candidateHead: HEAD,
                baseBranch: "main",
                baseSha: null,
                checks: [{ name: "test", candidate: "success", base: "unknown" }],
              },
            },
          });
          yield* workflows.answer(child.runId, question.name, { choice: "Merge" });
          expect(yield* world.ended(workflows, runId, true)).toMatchObject({ status: "completed" });
        }),
      ),
    ),
  ),
);

it.effect("merge approval compares matching checks at the observed exact base", () =>
  Effect.promise(() => {
    const head = "a".repeat(40);
    const base = "b".repeat(40);
    return withWorld(
      {
        ...script({ initialHead: head, reportedHead: head }),
        githubRead: () => ({
          data: {
            repository: {
              pullRequest: {
                headRefOid: head,
                baseRefName: "main",
                commits: {
                  nodes: [{ commit: observedCommit(head, [checkRun("test", "SUCCESS")]) }],
                },
                baseRef: {
                  target: {
                    oid: base,
                    statusCheckRollup: {
                      contexts: {
                        pageInfo: { hasNextPage: false },
                        nodes: [
                          {
                            __typename: "CheckRun",
                            name: "test",
                            status: "COMPLETED",
                            conclusion: "FAILURE",
                          },
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
        }),
      },
      (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.observedBase")(function* (workflows) {
            const { runId } = yield* start(workflows, 1, { askMerge: true });
            const child = yield* world.child(workflows, runId, 0);
            const question = yield* world.question(workflows, child.runId);
            expect(question.request).toMatchObject({
              data: {
                body: expect.stringContaining("candidate: success; base: failure"),
                checkComparison: {
                  candidateHead: head,
                  baseBranch: "main",
                  baseSha: base,
                  checks: [{ name: "test", candidate: "success", base: "failure" }],
                },
              },
            });
            yield* workflows.answer(child.runId, question.name, { choice: "Merge" });
            expect(yield* world.ended(workflows, runId, true)).toMatchObject({
              status: "completed",
            });
          }),
        ),
    );
  }),
);

it.effect.each([
  {
    baseStatus: "SUCCESS",
    mergedStatus: "FAILURE",
    expected: "regression",
    followUp: true,
    moved: false,
    headMoved: false,
  },
  {
    baseStatus: "FAILURE",
    mergedStatus: "FAILURE",
    expected: "failed",
    followUp: false,
    moved: false,
    headMoved: false,
  },
  {
    baseStatus: "SUCCESS",
    mergedStatus: "FAILURE",
    expected: "failed",
    followUp: false,
    moved: true,
    headMoved: false,
  },
  {
    baseStatus: "SUCCESS",
    mergedStatus: "FAILURE",
    expected: "unknown",
    followUp: false,
    moved: false,
    headMoved: true,
  },
  {
    baseStatus: "SUCCESS",
    mergedStatus: "SUCCESS",
    expected: "verified",
    followUp: false,
    moved: false,
    headMoved: false,
  },
])("post-merge verification records $expected without reopening the original", (scenario) =>
  Effect.promise(() => {
    const head = "a".repeat(40);
    const base = "b".repeat(40);
    const merge = "c".repeat(40);
    const commit = (oid: string, conclusion: string) => ({
      oid,
      statusCheckRollup: {
        contexts: {
          pageInfo: { hasNextPage: false },
          nodes: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion }],
        },
      },
    });
    return withWorld(
      {
        ...script({ initialHead: head, reportedHead: head }),
        githubRead: (args) => ({
          data: {
            repository: {
              pullRequest: {
                headRefOid: head,
                baseRefName: "main",
                commits: { nodes: [{ commit: commit(head, "SUCCESS") }] },
                ...(args.some((arg) => arg.includes("mergeCommit"))
                  ? {
                      merged: true,
                      headRefOid: scenario.headMoved ? "d".repeat(40) : head,
                      mergeCommit: {
                        ...commit(merge, scenario.mergedStatus),
                        parents: { nodes: [{ oid: scenario.moved ? "e".repeat(40) : base }] },
                      },
                    }
                  : { baseRef: { target: commit(base, scenario.baseStatus) } }),
              },
            },
          },
        }),
      },
      (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.postMerge")(function* (workflows) {
            const { runId } = yield* start(workflows, 1, { verifyAfterMerge: true });
            expect(yield* world.ended(workflows, runId, true)).toMatchObject({
              status: "completed",
              result: {
                parts: [
                  {
                    outcome: "merged",
                    prUrl: PR_URL,
                    postMergeVerification: {
                      status: scenario.expected,
                      mergeSha: scenario.headMoved ? null : merge,
                    },
                  },
                ],
              },
            });
            expect(yield* workflows.stored(`factory/v1/note/${TASK_ID}/`)).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  value: expect.objectContaining({
                    text: expect.stringContaining(
                      `Post-merge verification for ${PR_URL}: ${scenario.expected} at ${scenario.headMoved ? "unknown commit" : merge}.`,
                    ),
                  }),
                }),
              ]),
            );
            const tasks = yield* workflows.stored("factory/v1/task/");
            const followUps = tasks.filter((entry) => entry.key !== `factory/v1/task/${TASK_ID}`);
            expect(followUps).toHaveLength(scenario.followUp ? 1 : 0);
            if (scenario.followUp) {
              expect(followUps[0]?.value).toMatchObject({
                lane: "backlog",
                blockedBy: [TASK_ID],
                description: expect.stringContaining(PR_URL),
              });
            }
            expect(world.acts).toEqual([MERGE_ACT]);
            expect(world.questions).toEqual([]);
          }),
        ),
    );
  }),
);

it.effect.each([true, false])(
  "configured plan critique appears before approval (askPlan: %s)",
  (askPlan) =>
    Effect.promise(() => {
      const planModel = { instanceId: "codex", model: "planner-model" };
      const planCritiqueModel = {
        instanceId: "claude",
        model: askPlan ? "critic-model" : "planner-model",
      };
      const critique = {
        challenge: "The input can be empty.",
        evidence: "The parser permits an empty string.",
        recommendation: "Cover that case in the validation.",
      };
      const base = script();
      return withWorld(
        {
          ...base,
          agent: (turn) =>
            turn.origin.step === "plan-critique" ? { output: critique } : base.agent(turn),
        },
        (world) =>
          world.server(
            Effect.fn("factoryPack.riskRouting.planCritique")(function* (workflows) {
              const { runId } = yield* start(workflows, 1, {
                askPlan,
                planModel,
                planCritiqueModel,
              });
              const question = yield* world.question(workflows, runId);
              expect(question).toMatchObject({
                name: "approve-plan",
                request: {
                  data: {
                    summary: PART.title,
                    parts: [PART],
                    critique,
                    body: expect.stringContaining(critique.challenge),
                  },
                },
              });
              expect(
                world.turns.map((turn) => ({ step: turn.origin.step, model: turn.model })),
              ).toEqual([
                { step: "plan", model: planModel },
                { step: "plan-critique", model: planCritiqueModel },
              ]);
              expect(world.turns[1]?.launch).toMatchObject({
                interactionMode: "plan",
                runtimeMode: "approval-required",
              });
              expect(world.turns[1]?.prompt).toContain(PART.brief);
              yield* workflows.answer(runId, question.name, { choice: "Drop" });
              expect(yield* world.ended(workflows, runId)).toMatchObject({ status: "stopped" });
              expect(world.acts).toEqual([]);
            }),
          ),
      );
    }),
);

it.effect.each([null, { instanceId: "other", model: "critic-model" }])(
  "configured critique refuses an unknown or identical planner (%#)",
  (planModel) =>
    Effect.promise(() =>
      withWorld(script(), (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.critiqueModelGuard")(function* (workflows) {
            const { runId } = yield* start(workflows, 1, {
              planModel,
              planCritiqueModel: { instanceId: "other", model: "critic-model" },
            });
            expect(yield* world.ended(workflows, runId, true)).toMatchObject({
              status: "stopped",
              detail: "planCritiqueModel needs an explicitly named, different plan model",
            });
            expect(world.turns).toEqual([]);
          }),
        ),
      ),
    ),
);

it.effect.each([
  { withCritique: false, status: "reproduced", withRoles: false, withGlobalRoles: false },
  { withCritique: true, status: "unavailable", withRoles: false, withGlobalRoles: false },
  { withCritique: true, status: "reproduced", withRoles: true, withGlobalRoles: true },
  { withCritique: true, status: "reproduced", withRoles: false, withGlobalRoles: true },
])("reproduce-first records $status before planning and shows the observation", (scenario) =>
  Effect.promise(() => {
    const reproduction = {
      status: scenario.status,
      attempted: "Read existing fixture output.",
      evidence: "Observed an empty input in the fixture.",
    };
    const critique = {
      challenge: "The input can be empty.",
      evidence: "The parser permits an empty string.",
      recommendation: "Cover that case.",
    };
    const base = script();
    return withWorld(
      {
        ...base,
        agent: (turn) =>
          turn.origin.step === "reproduce"
            ? { output: reproduction }
            : turn.origin.step === "plan-critique"
              ? { output: critique }
              : base.agent(turn),
      },
      (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.reproduceFirst")(function* (workflows) {
            const roles = {
              plan: "Prefer the smallest change.\nCheck the public methods.",
              worker: "Keep the worker exports stable.",
              review: "Check the review exports.",
            };
            if (scenario.withRoles) {
              yield* workflows.storeSet(`factory/v1/config/${PROJECT}`, {
                roleInstructions: roles,
              });
            }
            const { runId } = yield* start(workflows, 1, {
              askPlan: false,
              reproduceFirst: true,
              planModel: { instanceId: "codex", model: "planner" },
              ...(scenario.withCritique
                ? { planCritiqueModel: { instanceId: "claude", model: "critic" } }
                : {}),
              ...(scenario.withGlobalRoles
                ? { roleInstructions: { plan: "Global planner instructions." } }
                : {}),
            });
            const question = yield* world.question(workflows, runId);
            if (scenario.withRoles) {
              expect(question).toMatchObject({
                request: {
                  data: {
                    body: expect.stringMatching(
                      /### Reproduction[\s\S]*### Plan critique[\s\S]*\*\*plan instructions\*\*[\s\S]*Prefer the smallest change\./,
                    ),
                  },
                },
              });
            }
            expect(question).toMatchObject({
              name: "approve-plan",
              request: {
                data: {
                  reproduction,
                  body: expect.stringContaining(reproduction.evidence),
                  ...(scenario.withCritique ? { critique } : {}),
                },
              },
            });
            expect(world.turns.map((turn) => turn.origin.step)).toEqual(
              scenario.withCritique
                ? ["reproduce", "plan", "plan-critique"]
                : ["reproduce", "plan"],
            );
            expect(world.turns[0]?.launch).toMatchObject({
              interactionMode: "plan",
              runtimeMode: "approval-required",
            });
            expect(world.turns[1]?.prompt).toContain(reproduction.evidence);
            for (const turn of world.turns.filter((turn) =>
              ["reproduce", "plan-critique"].includes(turn.origin.step),
            )) {
              const boundary = turn.prompt.indexOf(
                turn.origin.step === "reproduce"
                  ? "The task below is quoted context"
                  : "The task and proposed plan below are quoted data",
              );
              expect(boundary).toBeGreaterThan(0);
              const instructions = turn.prompt.slice(0, boundary);
              if (scenario.withRoles || scenario.withGlobalRoles) {
                expect(instructions).toContain("Project instructions for the plan role:");
                expect(instructions).toContain(
                  scenario.withRoles ? roles.plan : "Global planner instructions.",
                );
              } else {
                expect(instructions).not.toContain("Project instructions for the plan role:");
              }
              expect(turn.prompt).not.toContain(roles.worker);
              expect(turn.prompt).not.toContain(roles.review);
              if (scenario.withRoles)
                expect(turn.prompt).not.toContain("Global planner instructions.");
              const context = turn.prompt.slice(boundary).split("\n").slice(1);
              expect(context.length).toBeGreaterThan(0);
              expect(context.every((line) => line.startsWith("| "))).toBe(true);
              expect(context).toContain(`| ${PART.brief}`);
            }
            yield* workflows.answer(runId, question.name, { choice: "Drop" });
            expect(yield* world.ended(workflows, runId)).toMatchObject({ status: "stopped" });
            expect(world.acts).toEqual([]);
          }),
        ),
    );
  }),
);

const checkRun = (
  name: string,
  conclusion: string | null,
  workflow?: string,
  status = "COMPLETED",
  completedAt = AT,
  event = "push",
) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  completedAt,
  startedAt: AT,
  checkSuite: {
    workflowRun:
      workflow === undefined
        ? null
        : { event, runNumber: 1, workflow: { id: workflow, name: workflow } },
  },
});
const observedCommit = (oid: string, nodes: readonly ReturnType<typeof checkRun>[]) => ({
  oid,
  statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes } },
});

it.effect.each([
  {
    label: "pending then success",
    reads: ["pending", "success"],
    expected: "verified",
    expectedReads: 2,
    note: "verified",
    prOnly: false,
  },
  {
    label: "timeout",
    reads: ["pending", "pending"],
    expected: "unknown",
    expectedReads: 2,
    note: "timed out",
    prOnly: false,
  },
  {
    label: "PR-only check",
    reads: ["success"],
    expected: "verified",
    expectedReads: 1,
    note: "Checks not run on the target branch: PR budget.",
    prOnly: true,
  },
  {
    label: "failed read then success",
    reads: ["error", "success"],
    expected: "verified",
    expectedReads: 2,
    note: "verified",
    prOnly: false,
  },
  {
    label: "merge queue then success",
    reads: ["queued", "success"],
    expected: "verified",
    expectedReads: 2,
    note: "verified",
    prOnly: false,
  },
  {
    label: "failure survives unavailable read",
    reads: ["failing-pending", "error"],
    expected: "failed",
    expectedReads: 2,
    note: "GitHub CLI",
    prOnly: false,
  },
  {
    label: "incomplete read then success",
    reads: ["partial", "success"],
    expected: "verified",
    expectedReads: 2,
    note: "verified",
    prOnly: false,
  },
  {
    label: "no CLI sign-in",
    reads: ["error", "error"],
    expected: "unknown",
    expectedReads: 2,
    note: "GitHub CLI is not signed in",
    prOnly: false,
  },
  {
    label: "failure survives later success",
    reads: ["failing-pending", "success"],
    expected: "failed",
    expectedReads: 2,
    note: "failed",
    prOnly: false,
  },
  {
    label: "late base check that then fails",
    reads: ["early", "late-failing"],
    expected: "regression",
    expectedReads: 2,
    note: "regression at",
    prOnly: false,
  },
  {
    label: "base check that never starts",
    reads: ["early", "early"],
    expected: "verified",
    expectedReads: 2,
    note: "Checks not run on the target branch: test.",
    prOnly: false,
  },
])("post-merge polls $label and records the note", (scenario) =>
  Effect.promise(() => {
    const head = "a".repeat(40),
      base = "b".repeat(40),
      merge = "c".repeat(40);
    let count = 0;
    const scripted = script({ initialHead: head, reportedHead: head });
    const candidate = [
      checkRun("test", "SUCCESS"),
      ...(scenario.prOnly
        ? [checkRun("PR budget", "SUCCESS", "PR budget", "COMPLETED", AT, "pull_request")]
        : []),
    ];
    const baseChecks = [
      checkRun("test", scenario.label.startsWith("failure survives") ? "FAILURE" : "SUCCESS"),
    ];
    return withWorld(
      {
        ...scripted,
        readPullRequest: (address, detail) =>
          Effect.map(scripted.readPullRequest(address, detail), (pr) => ({
            ...pr,
            checks: candidate.map(({ name }) => ({
              name,
              status: "success" as const,
              description: null,
              url: null,
            })),
          })),
        githubRead: (args) => {
          const merging = args.some((arg) => arg.includes("mergeCommit"));
          const read = merging ? scenario.reads[count++] : undefined;
          if (read === "error") return new Error("gh auth login");
          const nodes =
            read === "pending"
              ? [checkRun("test", null, undefined, "IN_PROGRESS")]
              : read === "failing-pending"
                ? [checkRun("test", "FAILURE"), checkRun("other", null, undefined, "IN_PROGRESS")]
                : read === "early"
                  ? [checkRun("other", "SUCCESS")]
                  : read === "late-failing"
                    ? [checkRun("other", "SUCCESS"), checkRun("test", "FAILURE")]
                    : [checkRun("test", "SUCCESS")];
          return {
            data: {
              repository: {
                pullRequest: {
                  headRefOid: head,
                  baseRefName: "main",
                  commits: { nodes: [{ commit: observedCommit(head, candidate) }] },
                  ...(merging
                    ? {
                        merged: read !== "queued",
                        mergeCommit:
                          read === "queued"
                            ? null
                            : {
                                ...observedCommit(merge, nodes),
                                ...(read === "partial"
                                  ? {
                                      statusCheckRollup: {
                                        contexts: { nodes, pageInfo: { hasNextPage: true } },
                                      },
                                    }
                                  : {}),
                                parents: { nodes: [{ oid: base }] },
                              },
                      }
                    : { baseRef: { target: observedCommit(base, baseChecks) } }),
                },
              },
            },
          };
        },
      },
      (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.pollChecks")(function* (workflows) {
            const { runId } = yield* start(workflows, 1, {
              verifyAfterMerge: true,
              checksTimeout: "2 seconds",
            });
            expect(yield* world.ended(workflows, runId, true)).toMatchObject({
              status: "completed",
              result: {
                parts: [
                  {
                    outcome: "merged",
                    postMergeVerification: {
                      status: scenario.expected,
                      mergeSha: scenario.label === "no CLI sign-in" ? null : merge,
                    },
                  },
                ],
              },
            });
            expect(count).toBe(scenario.expectedReads);
            const notes = yield* workflows.stored(`factory/v1/note/${TASK_ID}/`);
            expect(notes).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  value: expect.objectContaining({ text: expect.stringContaining(scenario.note) }),
                }),
              ]),
            );
            expect(world.acts).toEqual([MERGE_ACT]);
          }),
        ),
    );
  }),
);

it.effect("post-merge matches shared workflow job identities and base-only failures", () =>
  Effect.promise(() => {
    const head = "a".repeat(40),
      base = "b".repeat(40),
      merge = "c".repeat(40);
    const baseOnly = "[deploy](https://example.invalid)";
    const scripted = script({ initialHead: head, reportedHead: head });
    const candidate = [checkRun("test", "SUCCESS", "CI"), checkRun("test", "SUCCESS", "Other")];
    return withWorld(
      {
        ...scripted,
        readPullRequest: (address, detail) =>
          Effect.map(scripted.readPullRequest(address, detail), (pr) => ({
            ...pr,
            checks: ["CI / test", "Other / test"].map((name) => ({
              name,
              status: "success" as const,
              description: null,
              url: null,
            })),
          })),
        githubRead: (args) => ({
          data: {
            repository: {
              pullRequest: {
                headRefOid: head,
                baseRefName: "main",
                commits: { nodes: [{ commit: observedCommit(head, candidate) }] },
                ...(args.some((arg) => arg.includes("mergeCommit"))
                  ? {
                      merged: true,
                      mergeCommit: {
                        ...observedCommit(merge, [
                          checkRun("test", "SUCCESS", "CI"),
                          checkRun("test", "SUCCESS", "Other"),
                          checkRun(baseOnly, "ERROR"),
                        ]),
                        parents: { nodes: [{ oid: base }] },
                      },
                    }
                  : {
                      baseRef: {
                        target: observedCommit(base, [
                          checkRun("test", "TIMED_OUT", "CI"),
                          checkRun("test", "SUCCESS", "Other"),
                          checkRun("test", "FAILURE", "Other", "COMPLETED", "2025-12-31T23:00:00Z"),
                          checkRun(baseOnly, "SUCCESS"),
                        ]),
                      },
                    }),
              },
            },
          },
        }),
      },
      (world) =>
        world.server(
          Effect.fn("factoryPack.riskRouting.sharedJobs")(function* (workflows) {
            const { runId } = yield* start(workflows, 1, {
              verifyAfterMerge: true,
              askMerge: true,
              checksTimeout: "2 seconds",
            });
            const child = yield* world.child(workflows, runId, 0);
            const question = yield* world.question(workflows, child.runId);
            expect(question.request).toMatchObject({
              data: {
                checkComparison: {
                  checks: [
                    { name: "CI / test", candidate: "success", base: "failure" },
                    { name: "Other / test", candidate: "success", base: "success" },
                  ],
                },
              },
            });
            yield* workflows.answer(child.runId, question.name, { choice: "Merge" });
            expect(yield* world.ended(workflows, runId, true)).toMatchObject({
              status: "completed",
              result: {
                parts: [
                  {
                    outcome: "merged",
                    postMergeVerification: { status: "regression", regressions: [baseOnly] },
                  },
                ],
              },
            });
            const tasks = yield* workflows.stored("factory/v1/task/");
            expect(tasks.filter((entry) => entry.key !== `factory/v1/task/${TASK_ID}`)).toEqual([
              expect.objectContaining({
                value: expect.objectContaining({
                  blockedBy: [TASK_ID],
                  description: expect.stringContaining("\\[deploy\\]"),
                }),
              }),
            ]);
            expect(yield* workflows.stored(`factory/v1/note/${TASK_ID}/`)).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  value: expect.objectContaining({ text: expect.stringContaining("regression") }),
                }),
              ]),
            );
          }),
        ),
    );
  }),
);
