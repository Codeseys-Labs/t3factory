import { now, observeLatestAttempt, readTask } from "./lib/records.ts";

const { runs, step, stop, workflow } = T3;

// WorkflowStore.runsWhere returns at most this many newest prefix matches.
const RUN_LOOKUP_LIMIT = 500;

const Evidence = Schema.Struct({
  taskId: Schema.String,
  projectId: Schema.NullOr(Schema.String),
  observedAt: Schema.String,
});
const Attempt = Schema.Struct({
  number: Schema.Number,
  workflow: Schema.String,
  key: Schema.String,
  recordedRunId: Schema.NullOr(Schema.String),
});
const Observation = Schema.Union([
  Schema.Struct({ ...Evidence.fields, outcome: Schema.Literal("not-started") }),
  Schema.Struct({
    ...Evidence.fields,
    outcome: Schema.Literal("unknown"),
    attempt: Schema.NullOr(Attempt),
    reason: Schema.Literals([
      "attempt-unreadable",
      "run-unrecorded",
      "run-missing",
      "run-lookup-incomplete",
      "run-mismatch",
      "run-ambiguous",
    ]),
  }),
  Schema.Struct({
    ...Evidence.fields,
    outcome: Schema.Literal("observed"),
    attempt: Attempt,
    run: Schema.Struct({
      id: Schema.String,
      status: Schema.String,
      detail: Schema.NullOr(Schema.String),
      planApprovalPending: Schema.Boolean,
    }),
  }),
]);

export default workflow(
  "factory-watchdog",
  {
    version: 1,
    payload: Schema.Struct({ taskId: Schema.String.check(Schema.isMinLength(1)) }),
    returns: Observation,
  },
  Effect.fn(function* ({ taskId }) {
    const observation = yield* step(
      "observe-current-attempt",
      { returns: Schema.NullOr(Observation) },
      Effect.gen(function* () {
        const observedAt = yield* now;
        const task = yield* readTask(taskId);
        if (Option.isNone(task)) return null;
        const evidence = { taskId, projectId: task.value.projectId, observedAt };
        const current = yield* observeLatestAttempt(taskId);
        if (current.outcome === "none") return { ...evidence, outcome: "not-started" } as const;
        if (current.outcome === "unreadable") {
          return {
            ...evidence,
            outcome: "unknown",
            attempt: null,
            reason: "attempt-unreadable",
          } as const;
        }
        const { n, workflow, key, runId } = current.attempt;
        const attempt = { number: n, workflow, key, recordedRunId: runId };
        if (runId === null) {
          return { ...evidence, outcome: "unknown", attempt, reason: "run-unrecorded" } as const;
        }
        const listed = yield* runs({ workflow, keyPrefix: key });
        let match: (typeof listed)[number] | undefined;
        for (const run of listed) {
          if (run.workflow !== workflow || run.key !== key) continue;
          if (match !== undefined) {
            return { ...evidence, outcome: "unknown", attempt, reason: "run-ambiguous" } as const;
          }
          match = run;
        }
        if (match === undefined) {
          const reason = listed.length >= RUN_LOOKUP_LIMIT ? "run-lookup-incomplete" : "run-missing";
          return { ...evidence, outcome: "unknown", attempt, reason } as const;
        }
        if (match.id !== runId) {
          return { ...evidence, outcome: "unknown", attempt, reason: "run-mismatch" } as const;
        }
        let planApprovalPending = false;
        if (match.status === "waiting") {
          const pending = yield* runs({ kind: "plan", status: "waiting", workflow, keyPrefix: key });
          planApprovalPending = pending.some(
            (run) => run.workflow === workflow && run.key === key && run.id === runId,
          );
        }
        return {
          ...evidence,
          outcome: "observed",
          attempt,
          run: { id: match.id, status: match.status, detail: match.detail, planApprovalPending },
        } as const;
      }),
    );
    return observation === null ? yield* stop(`No readable Factory task ${taskId}.`) : observation;
  }),
);
