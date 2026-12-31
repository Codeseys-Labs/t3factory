import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { expect, it } from "vite-plus/test";

import type * as Workflows from "../../apps/server/src/workflows/Workflows.ts";
import { type AgentTurnInput, type World, withWorld } from "./world.ts";

type Service = Workflows.Workflows["Service"];
const projectId = "project-1";
const model = { instanceId: "codex", model: "test-worker" };
const decodeTask = Schema.decodeUnknownEffect(
  Schema.Struct({ taskId: Schema.String, number: Schema.Number }),
);
const script = {
  agent: (turn: AgentTurnInput) => {
    if (turn.origin.step !== "plan") throw new Error(`Unexpected step ${turn.origin.step}`);
    return { output: { summary: "Plan", parts: [{ title: "Part", brief: "Work" }] } };
  },
  standing: () => {
    throw new Error("No pull request should be read");
  },
};

const capture = Effect.fnUntraced(function* (world: World, workflows: Service) {
  const { runId } = yield* workflows.start(
    "factory-capture",
    { title: "Watchdog target", projectId, model },
    { idempotencyKey: "watchdog-test/capture" },
  );
  const run = yield* world.ended(workflows, runId, true);
  return yield* decodeTask(run.result).pipe(Effect.orDie);
});

const observe = Effect.fnUntraced(function* (
  world: World,
  workflows: Service,
  taskId: string,
  invocation: string,
) {
  const { runId } = yield* workflows.start(
    "factory-watchdog",
    { taskId },
    { idempotencyKey: `watchdog-test/${invocation}` },
  );
  return yield* world.ended(workflows, runId);
});

it("observes a task without attempts and stops for a missing task", () =>
  withWorld(script, (world) =>
    world.server(
      Effect.fnUntraced(function* (workflows) {
        const { taskId } = yield* capture(world, workflows);
        expect(yield* observe(world, workflows, taskId, "not-started")).toMatchObject({
          status: "completed",
          result: { outcome: "not-started", taskId, projectId, observedAt: expect.any(String) },
        });
        expect(yield* observe(world, workflows, "missing-task", "missing")).toMatchObject({
          status: "stopped",
          detail: "No readable Factory task missing-task.",
        });
        expect(world.turns).toEqual([]);
      }),
    ),
  ));

it("keeps reporting malformed persisted attempt JSON as unreadable", () => {
  const taskId = "watchdog-corrupt-attempt";
  const damagedKey = `factory/v1/attempt/${taskId}/0001`;
  const at = "2026-11-29T00:00:00.000Z";
  const task = JSON.stringify({
    v: 1,
    id: taskId,
    number: 1,
    rev: 1,
    projectId,
    title: "A task with damaged history",
    description: "",
    lane: "backlog",
    laneSetAt: at,
    parentId: null,
    blockedBy: [],
    assignee: null,
    model: null,
    source: { _tag: "local" },
    createdAt: at,
    updatedAt: at,
  });
  const seedDatabase = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO workflow_store (key, value_json, updated_at)
      VALUES (${`factory/v1/task/${taskId}`}, ${task}, ${at}),
             (${damagedKey}, '{', ${at})
    `;
  }).pipe(Effect.orDie);

  return withWorld({ ...script, seedDatabase }, (world) =>
    world.server(
      Effect.fnUntraced(function* (workflows) {
        for (const invocation of ["malformed-json", "malformed-json-again"]) {
          const run = yield* observe(world, workflows, taskId, invocation);
          expect(run).toMatchObject({
            status: "completed",
            result: {
              taskId,
              projectId,
              outcome: "unknown",
              reason: "attempt-unreadable",
              attempt: null,
            },
          });
          expect(run.result).not.toHaveProperty("run");
        }
        expect(world.turns).toEqual([]);
        yield* workflows.storeDelete(damagedKey);
      }),
    ),
  );
});

it("classifies plan approval only for the exact waiting run", () => {
  const waitingKey = "task/";
  const waitingRunId = "watchdog-test/waiting-without-plan";
  const seedDatabase = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO workflow_runs (
        run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at
      )
      VALUES (
        ${waitingRunId}, 'factory-task', 8, 'test-fixture', ${waitingKey},
        'Waiting without a plan request', 'waiting', '2026-01-01', '2026-01-01'
      )
    `;
  }).pipe(Effect.orDie);
  return withWorld({ ...script, seedDatabase }, (world) =>
    world.server(
      Effect.fnUntraced(function* (workflows) {
        const task = yield* capture(world, workflows);
        const { taskId } = task;
        const start = (attempt: number) =>
          workflows.start(
            "factory-task",
            {
              ...task,
              attempt,
              title: "Watchdog target",
              description: "",
              projectId,
              model,
              issueUrl: null,
            },
            { idempotencyKey: `task/${taskId}/a${attempt}` },
          );
        const first = yield* start(1);
        yield* world.question(workflows, first.runId);
        const collision = yield* start(20);
        yield* world.question(workflows, collision.runId);
        const attemptRecord = (n: number, runId: string | null) => ({
          v: 1,
          taskId,
          n,
          key: `task/${taskId}/a${n}`,
          workflow: "factory-task",
          runId,
          requestedBy: "test",
          startedAt: "2026-11-29T00:00:00.000Z",
        });
        const prefix = `factory/v1/attempt/${taskId}/`;
        yield* workflows.storeSet(`${prefix}0001`, attemptRecord(1, first.runId));
        const before = yield* workflows.stored("factory/v1/");
        expect((yield* observe(world, workflows, taskId, "waiting")).result).toMatchObject({
          outcome: "observed",
          attempt: { number: 1, recordedRunId: first.runId },
          run: { id: first.runId, status: "waiting", planApprovalPending: true },
        });
        expect(yield* workflows.stored("factory/v1/")).toEqual(before);

        yield* workflows.storeSet(`${prefix}0002`, attemptRecord(2, first.runId));
        expect((yield* observe(world, workflows, taskId, "recorded-run-missing")).result).toMatchObject({
          outcome: "unknown",
          reason: "run-missing",
          attempt: { number: 2, recordedRunId: first.runId },
        });

        yield* workflows.storeSet(`${prefix}0002`, attemptRecord(2, null));
        const unrecordedBefore = yield* workflows.stored("factory/v1/");
        const noExact = (yield* observe(world, workflows, taskId, "prefix-collision")).result;
        expect(noExact).toMatchObject({
          outcome: "unknown",
          reason: "run-unrecorded",
          attempt: {
            number: 2,
            workflow: "factory-task",
            key: `task/${taskId}/a2`,
            recordedRunId: null,
          },
        });
        expect(noExact).not.toHaveProperty("run");
        expect(yield* workflows.stored("factory/v1/")).toEqual(unrecordedBefore);

        yield* workflows.storeSet(`${prefix}0002`, { ...attemptRecord(2, null), v: 2 });
        expect((yield* observe(world, workflows, taskId, "unreadable")).result).toMatchObject({
          outcome: "unknown",
          reason: "attempt-unreadable",
          attempt: null,
        });
        yield* workflows.storeSet(`${prefix}0002`, attemptRecord(2, null));
        yield* workflows.storeSet(`${prefix}0020`, attemptRecord(20, first.runId));
        expect((yield* observe(world, workflows, taskId, "recorded-id-mismatch")).result).toMatchObject({
          outcome: "unknown",
          reason: "run-mismatch",
          attempt: { number: 20, recordedRunId: first.runId },
        });

        yield* workflows.storeSet(`${prefix}0020`, attemptRecord(20, null));
        const exactBefore = yield* workflows.stored("factory/v1/");
        const exact = (yield* observe(world, workflows, taskId, "unrecorded-id")).result;
        expect(exact).toMatchObject({
          outcome: "unknown",
          reason: "run-unrecorded",
          attempt: {
            number: 20,
            workflow: "factory-task",
            key: `task/${taskId}/a20`,
            recordedRunId: null,
          },
        });
        expect(exact).not.toHaveProperty("run");
        expect(yield* workflows.stored("factory/v1/")).toEqual(exactBefore);

        yield* workflows.storeSet(`${prefix}0020`, attemptRecord(20, collision.runId));
        const recordedBefore = yield* workflows.stored("factory/v1/");
        expect((yield* observe(world, workflows, taskId, "recorded-id")).result).toMatchObject({
          outcome: "observed",
          attempt: { number: 20, recordedRunId: collision.runId },
          run: { id: collision.runId, status: "waiting", planApprovalPending: true },
        });
        expect(yield* workflows.stored("factory/v1/")).toEqual(recordedBefore);

        // Both real plan waits have longer keys under waitingKey.
        yield* workflows.storeSet(`${prefix}0020`, {
          ...attemptRecord(20, waitingRunId),
          key: waitingKey,
        });
        expect((yield* observe(world, workflows, taskId, "prefix-only-plan")).result).toMatchObject({
          outcome: "observed",
          run: { id: waitingRunId, status: "waiting", planApprovalPending: false },
        });
        expect(world.turns.map((turn) => turn.origin.step)).toEqual(["plan", "plan"]);
      }),
    ),
  );
});

it("only reports a missing run when the prefix search was not saturated", () => {
  const hidden = "watchdog-test/crowded/hidden";
  const visible = "watchdog-test/crowded/visible";
  const seedDatabase = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      WITH RECURSIVE counters(n) AS (
        SELECT 0 UNION ALL SELECT n + 1 FROM counters WHERE n < 500
      ),
      cases(prefix, exact_at, collision_at) AS (
        VALUES (${hidden}, '2026-01-01', '2026-01-02'),
               (${visible}, '2026-01-02', '2026-01-01')
      ),
      fixtures(key, started_at) AS (
        SELECT CASE WHEN n = 0 THEN prefix ELSE prefix || '/' || n END,
               CASE WHEN n = 0 THEN exact_at ELSE collision_at END
        FROM counters CROSS JOIN cases
      )
      INSERT INTO workflow_runs (
        run_id, workflow, version, engine_tag, idempotency_key, title, status,
        started_at, updated_at, ended_at, engine_pruned_at
      )
      SELECT key, 'factory-task', 8, 'test-fixture', key, key, 'completed',
             started_at, started_at, started_at, started_at
      FROM fixtures
    `;
  }).pipe(Effect.orDie);
  return withWorld({ ...script, seedDatabase }, (world) =>
    world.server(
      Effect.fnUntraced(function* (workflows) {
        const { taskId } = yield* capture(world, workflows);
        const storeKey = `factory/v1/attempt/${taskId}/0001`;
        const attempt = {
          v: 1,
          taskId,
          n: 1,
          workflow: "factory-task",
          requestedBy: "test",
          startedAt: "2026-01-01T00:00:00.000Z",
        };
        yield* workflows.storeSet(storeKey, { ...attempt, key: hidden, runId: hidden });
        const before = yield* workflows.stored("factory/v1/");
        const incomplete = (yield* observe(world, workflows, taskId, "crowded")).result;
        expect(incomplete).toMatchObject({
          outcome: "unknown",
          reason: "run-lookup-incomplete",
          attempt: { number: 1, recordedRunId: hidden },
        });
        expect(incomplete).not.toHaveProperty("run");
        expect(yield* workflows.stored("factory/v1/")).toEqual(before);

        yield* workflows.storeSet(storeKey, { ...attempt, key: visible, runId: visible });
        expect((yield* observe(world, workflows, taskId, "visible")).result).toMatchObject({
          outcome: "observed",
          run: { id: visible, status: "completed", planApprovalPending: false },
        });
        expect(world.turns).toEqual([]);
      }),
    ),
  );
});
