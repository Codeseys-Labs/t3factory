// Every five minutes, turns the new issues of each project with intake on into Ready tasks.
import {
  INTAKE_PREFIX,
  FactoryTask,
  IntakeBinding,
  StartOutcome,
  TaskRef,
  addNote,
  capturedKey,
  comparableIssueUrl,
  createTask,
  isStored,
  listAttempts,
  now,
  readAll,
  readIssueTasks,
  readTask,
  seenKey,
  startPool,
  startTask,
  writeNote,
} from "./lib/records.ts";

const {
  workflow,
  step,
  skip,
  every,
  within,
  ask,
  cancel,
  runs,
  start,
  tags,
  title,
  withdraw,
  issues,
  store,
  Tick,
} = T3;

const Binding = Schema.Struct({
  projectId: Schema.String,
  labels: Schema.Array(Schema.String),
  autoStart: Schema.Boolean,
  authors: Schema.Array(Schema.String),
  since: Schema.String,
});

const NewIssue = Schema.Struct({
  key: Schema.String,
  displayKey: Schema.String,
  title: Schema.String,
  url: Schema.String,
  tracker: Schema.String,
  author: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});

const Reason = Schema.Literals([
  "tracker-not-github",
  "no-authors",
  "no-author",
  "author-not-listed",
  "created-at-invalid",
  "before-since",
  "autostart-off",
]);
type Reason = typeof Reason.Type;

const CapturedIssue = Schema.Struct({
  taskId: Schema.String,
  number: Schema.Number,
  projectId: Schema.String,
  issueKey: Schema.String,
  start: Schema.Union([
    Schema.Literals(["started", "running", "dropped", "blocked", "failed"]),
    Reason,
  ]),
  reason: Schema.optionalKey(Schema.String),
});

/** An issue that was already a task when intake first met it. */
const CarriedIssue = Schema.Struct({
  taskId: Schema.String,
  number: Schema.Number,
  projectId: Schema.String,
  issueKey: Schema.String,
});

const Failure = Schema.Struct({ projectId: Schema.String, reason: Schema.String });
const TickResult = Schema.Struct({
  captured: Schema.Array(CapturedIssue),
  failed: Schema.Array(Failure),
  carried: Schema.optionalKey(Schema.Array(CarriedIssue)),
});
const Taken = Schema.Struct({
  taskId: Schema.String,
  number: Schema.Number,
  carried: Schema.Boolean,
});
const Problem = Schema.Struct({ problem: Schema.String });
const PreviewBinding = Schema.Struct({
  ...Binding.fields,
  enabled: Schema.Boolean,
  since: Schema.NullOr(Schema.String),
});
const PreviewIssue = Schema.Struct({
  issueKey: Schema.String,
  displayKey: Schema.String,
  title: Schema.String,
  tracker: Schema.String,
  author: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  outcome: Schema.Literals(["seen", "carried", "start", "capture", "refused"]),
  reason: Schema.Union([
    Schema.Literals(["already-captured", "already-a-task", "eligible", "ambiguous-key"]),
    Reason,
  ]),
});
const PreviewResult = Schema.Struct({
  projectId: Schema.String,
  enabled: Schema.Boolean,
  autoStart: Schema.Boolean,
  since: Schema.NullOr(Schema.String),
  evaluatedAt: Schema.String,
  issues: Schema.Array(PreviewIssue),
});

const LOGIN = /^[A-Za-z0-9-]{1,39}$/;
const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const utcMillis = (value: string) => (UTC_INSTANT.test(value) ? Date.parse(value) : NaN);
const IntakeSince = Schema.Struct({
  v: Schema.Literal(1),
  since: Schema.String.check(
    Schema.makeFilter((value: string) => Number.isFinite(utcMillis(value)), {
      expected: "a UTC instant",
    }),
  ),
});
const decodeStamp = Schema.decodeUnknownOption(IntakeSince);
const decodeBinding = Schema.decodeUnknownOption(IntakeBinding);
const stampKey = (projectId: string) => `factory/v1/intake-since/${projectId}`;
const bindingBad = (projectId: string) =>
  `The intake binding at ${INTAKE_PREFIX}${projectId} does not decode, so its issues were not read.`;
const readStamp = (projectId: string) =>
  Effect.map(
    store.entry(stampKey(projectId), Schema.Json).get,
    (raw): { since: string | null } | { problem: string } => {
      if (Option.isNone(raw)) return { since: null };
      const decoded = decodeStamp(raw.value);
      if (Option.isSome(decoded)) return { since: decoded.value.since };
      return {
        problem: `The intake stamp at ${stampKey(projectId)} does not decode, so its issues were not read.`,
      };
    },
  );

const bindingFields = (projectId: string, binding: typeof IntakeBinding.Type) => ({
  projectId,
  labels: binding.labels,
  autoStart: binding.autoStart,
  authors: binding.authors ?? [],
});

const readBindings = Effect.gen(function* () {
  const at = yield* now;
  const bindings: Array<typeof Binding.Type> = [];
  const refused: Array<typeof Failure.Type> = [];
  for (const row of yield* store.entries(INTAKE_PREFIX, Schema.Json)) {
    const projectId = row.key.slice(INTAKE_PREFIX.length);
    const decoded = decodeBinding(row.value);
    if (Option.isNone(decoded)) {
      refused.push({ projectId, reason: bindingBad(projectId) });
      continue;
    }
    const binding = decoded.value;
    if (!binding.enabled) continue;
    const picked: typeof Binding.Type | typeof Failure.Type | null = yield* store.transaction(
      Effect.gen(function* () {
        const stamp = yield* readStamp(projectId);
        if ("problem" in stamp) return { projectId, reason: stamp.problem };
        if (stamp.since !== null) {
          return { ...bindingFields(projectId, binding), since: stamp.since };
        }
        const raw = yield* store.entry(row.key, Schema.Json).get;
        if (Option.isNone(raw)) return null;
        const latest = decodeBinding(raw.value);
        if (Option.isNone(latest)) return { projectId, reason: bindingBad(projectId) };
        if (!latest.value.enabled) return null;
        yield* store.entry(stampKey(projectId), IntakeSince).set({ v: 1, since: at });
        return { ...bindingFields(projectId, latest.value), since: at };
      }),
    );
    if (picked === null) continue;
    if ("reason" in picked) refused.push(picked);
    else bindings.push(picked);
  }
  return { bindings, refused };
});

const startDecision = (
  binding: typeof Binding.Type,
  row: typeof NewIssue.Type,
  evaluatedAt: string,
): "eligible" | Reason => {
  if (row.tracker !== "github") return "tracker-not-github";
  if (binding.authors.length === 0) return "no-authors";
  if (row.author === null) return "no-author";
  if (!LOGIN.test(row.author)) return "author-not-listed";
  // Both sides passed LOGIN, so lower-casing folds ASCII A–Z only.
  const login = row.author.toLowerCase();
  if (!binding.authors.some((author) => author.toLowerCase() === login)) return "author-not-listed";
  const created = utcMillis(row.createdAt);
  if (!Number.isFinite(created) || created > Date.parse(evaluatedAt)) return "created-at-invalid";
  if (created <= Date.parse(binding.since)) return "before-since";
  return binding.autoStart ? "eligible" : "autostart-off";
};

const noteText = (
  reason: Exclude<Reason, "autostart-off">,
  row: typeof NewIssue.Type,
  since: string,
  evaluatedAt: string,
) => {
  const prefix = "Intake captured this issue but did not start it: ";
  switch (reason) {
    case "tracker-not-github":
      return `${prefix}it comes from ${row.tracker}, and intake starts work only for GitHub issues.`;
    case "no-authors":
      return `${prefix}this project's intake lists no authors whose issues may start work.`;
    case "no-author":
      return `${prefix}the tracker did not say who opened it.`;
    case "author-not-listed":
      return `${prefix}${row.author} is not one of this project's intake authors.`;
    case "created-at-invalid":
      return `${prefix}its creation time ${row.createdAt} is not a UTC instant at or before ${evaluatedAt}.`;
    case "before-since":
      return `${prefix}it was opened at ${row.createdAt}, not after intake began at ${since}.`;
  }
};

const listIssues = (project: string, labels: ReadonlyArray<string>) =>
  Effect.map(issues.list({ project, state: "open", labels, limit: 50 }), (listed) =>
    listed.map(({ key, displayKey, title, url, tracker, author, createdAt }) => ({
      key,
      displayKey,
      title,
      url,
      tracker,
      author: author?.login ?? null,
      createdAt,
    })),
  );

const CLOSURE_READ_LIMIT = 5;
const CLOSURE_QUESTION = "issue-closed";
const RESOLVED_CLOSURE_REASON = "Task already resolved.";
const RESOLVED_CLOSURE_TAGS = new Set(["outcome:done", "outcome:dropped", "outcome:resolved"]);
const closureRunKey = (taskId: string, observedAt: string) =>
  `intake-closure/${taskId}/${observedAt}`;
const resolvedWithdrawalKey = (taskId: string, questionName: string) =>
  `factory/v1/intake-closure-resolved/${taskId}/${questionName}`;
const closureSequence = (baseKey: string, key: string) => {
  if (key === baseKey) return 0;
  const suffix = key.startsWith(`${baseKey}/`) ? Number(key.slice(baseKey.length + 1)) : Number.NaN;
  return Number.isInteger(suffix) && suffix > 0 ? suffix : 0;
};
const closureQuestionName = (round: number) =>
  round === 0 ? CLOSURE_QUESTION : `${CLOSURE_QUESTION}/x${round}`;
const isClosureQuestionName = (name: string | null): name is string =>
  name === CLOSURE_QUESTION || (name !== null && /^issue-closed\/x[1-9]\d*$/.test(name));

const ClosurePayload = Schema.Struct({
  taskId: Schema.String,
  number: Schema.Number,
  projectId: Schema.String,
  title: Schema.String,
  issueUrl: Schema.String,
  displayKey: Schema.String,
  observedAt: Schema.String,
});

const ClosureDecision = Schema.Literals([
  "ask",
  "running",
  "done",
  "dropped",
  "resolved",
  "reopened",
]);

const ClosureResult = Schema.Struct({
  taskId: Schema.String,
  outcome: Schema.Literals(["done", "dropped", "resolved", "reopened", "withdrawn"]),
});

interface StoredAttempt {
  readonly n: number;
  readonly workflow: string;
  readonly key: string;
  readonly runId: string | null;
}

const attemptRun = Effect.fn("factoryIntake.attemptRun")(function* (attempt: StoredAttempt) {
  const listed = yield* runs({ workflow: attempt.workflow, keyPrefix: attempt.key });
  return attempt.runId !== null
    ? listed.find((entry) => entry.id === attempt.runId)
    : listed.find((entry) => entry.key === attempt.key);
});

const latestCompletedAttemptEnd = Effect.fn("factoryIntake.latestCompletedAttemptEnd")(function* (
  task: FactoryTask,
) {
  const attempts = yield* listAttempts(task.id);
  const latest = attempts.reduce<StoredAttempt | undefined>(
    (last, attempt) => (last === undefined || attempt.n > last.n ? attempt : last),
    undefined,
  );
  if (latest === undefined) return undefined;
  const run = yield* attemptRun(latest);
  return run !== undefined && run.endedAt !== null && run.status === "completed"
    ? run.endedAt
    : undefined;
});

const isTaskResolved = Effect.fn("factoryIntake.isTaskResolved")(function* (task: FactoryTask) {
  if (task.lane === "done" || task.lane === "dropped") return true;
  const completedAt = yield* latestCompletedAttemptEnd(task);
  return completedAt !== undefined && task.laneSetAt <= completedAt;
});

const clearResolvedClosureStamp = Effect.fn("factoryIntake.clearResolvedClosureStamp")(function* (
  task: FactoryTask,
) {
  const at = yield* now;
  const { issueClosedAt: _previous, ...fields } = task;
  yield* store.entry(`factory/v1/task/${task.id}`, FactoryTask).set({
    ...fields,
    rev: task.rev + 1,
    updatedAt: at,
  });
});

const hasRunningAttempt = Effect.fn("factoryIntake.hasRunningAttempt")(function* (taskId: string) {
  const attempts = yield* listAttempts(taskId);
  for (const attempt of attempts) {
    const run = yield* attemptRun(attempt);
    if (run !== undefined && run.endedAt === null) return true;
  }
  return false;
});

const factoryIntakeClosure = workflow(
  "factory-intake-closure",
  {
    version: 1,
    payload: ClosurePayload,
    returns: ClosureResult,
    asks: { issueClosed: "Tracker issue closed" },
  },
  Effect.fn(function* (input) {
    yield* title(`T-${input.number} ${input.title}: ${input.displayKey} closed`);
    yield* tags([`task:${input.taskId}`, `project:${input.projectId}`]);
    const ready = yield* step(
      "check",
      { returns: ClosureDecision },
      store.transaction(
        Effect.gen(function* () {
          const found = yield* readTask(input.taskId);
          if (Option.isNone(found)) return "resolved" as const;
          const task = found.value;
          if (yield* isTaskResolved(task)) {
            if (
              task.lane !== "done" &&
              task.lane !== "dropped" &&
              task.issueClosedAt !== undefined
            ) {
              yield* clearResolvedClosureStamp(task);
            }
            return "resolved" as const;
          }
          if (task.issueClosedAt !== input.observedAt) return "reopened" as const;
          return "ask" as const;
        }),
      ),
    );
    if (ready === "resolved" || ready === "reopened") {
      yield* tags([`task:${input.taskId}`, `project:${input.projectId}`, `outcome:${ready}`]);
      return { taskId: input.taskId, outcome: ready };
    }
    const protocol = URL.parse(input.issueUrl)?.protocol;
    const links =
      protocol === "https:" || protocol === "http:"
        ? [{ label: input.displayKey.trim() || "Issue", url: input.issueUrl }]
        : undefined;
    for (let round = 0; ; round++) {
      const questionName = closureQuestionName(round);
      const answer = yield* ask(questionName, {
        title:
          round === 0
            ? `T-${input.number} ${input.title}: ${input.displayKey} closed on the tracker`
            : `T-${input.number} ${input.title}: ${input.displayKey} closed on the tracker (wait for the running attempt to end first)`,
        kind: "issueClosed",
        choices: ["Done", "Drop"],
        data: {
          taskId: input.taskId,
          number: input.number,
          projectId: input.projectId,
          issueUrl: input.issueUrl,
          displayKey: input.displayKey,
          observedAt: input.observedAt,
        },
        ...(links === undefined ? {} : { links }),
      });
      if (Option.isNone(answer)) {
        const resolved = yield* step(
          round === 0 ? "withdrawn" : `withdrawn/x${round}`,
          { returns: Schema.Boolean },
          store.transaction(
            Effect.gen(function* () {
              const marker = store.entry(
                resolvedWithdrawalKey(input.taskId, questionName),
                Schema.Boolean,
              );
              const byResolution = Option.getOrElse(yield* marker.get, () => false);
              if (byResolution) {
                yield* marker.delete;
                return true;
              }
              const found = yield* readTask(input.taskId);
              return Option.isNone(found) ? false : yield* isTaskResolved(found.value);
            }),
          ),
        );
        yield* tags([
          `task:${input.taskId}`,
          `project:${input.projectId}`,
          resolved ? "outcome:resolved" : "outcome:withdrawn",
        ]);
        return { taskId: input.taskId, outcome: "withdrawn" as const };
      }
      const lane = answer.value.choice === "Done" ? ("done" as const) : ("dropped" as const);
      const outcome = yield* within(
        startPool(input.taskId),
        { limit: 1 },
        step(
          round === 0 ? "resolve" : `resolve/x${round}`,
          { returns: ClosureDecision },
          store.transaction(
            Effect.gen(function* () {
              const found = yield* readTask(input.taskId);
              if (Option.isNone(found)) return "resolved" as const;
              const current = found.value;
              if (yield* isTaskResolved(current)) {
                if (
                  current.lane !== "done" &&
                  current.lane !== "dropped" &&
                  current.issueClosedAt !== undefined
                ) {
                  yield* clearResolvedClosureStamp(current);
                }
                return "resolved" as const;
              }
              if (current.issueClosedAt !== input.observedAt) return "reopened" as const;
              if (yield* hasRunningAttempt(input.taskId)) return "running" as const;
              const at = yield* now;
              yield* store.entry(`factory/v1/task/${input.taskId}`, FactoryTask).set({
                ...current,
                lane,
                laneSetAt: at,
                updatedAt: at,
                rev: current.rev + 1,
              });
              return lane;
            }),
          ),
        ),
      );
      if (outcome === "running") continue;
      if (
        outcome === "done" ||
        outcome === "dropped" ||
        outcome === "resolved" ||
        outcome === "reopened"
      ) {
        yield* tags([`task:${input.taskId}`, `project:${input.projectId}`, `outcome:${outcome}`]);
        return { taskId: input.taskId, outcome };
      }
    }
  }),
);

const startClosureAsk = Effect.fn("factoryIntake.startClosureAsk")(function* (
  projectId: string,
  task: FactoryTask,
  url: string,
  displayKey: string,
  observedAt: string,
  key = closureRunKey(task.id, observedAt),
) {
  const protocol = URL.parse(url)?.protocol;
  yield* start(
    factoryIntakeClosure,
    {
      taskId: task.id,
      number: task.number,
      projectId,
      title: task.title,
      issueUrl: url,
      displayKey,
      observedAt,
    },
    {
      key,
      ...(protocol === "https:" || protocol === "http:" ? { subject: url } : {}),
    },
  );
});

const closePendingAsks = Effect.fn("factoryIntake.closePendingAsks")(function* (
  taskId: string,
  reason: string,
  forResolution = false,
) {
  const pending = yield* runs({
    workflow: factoryIntakeClosure,
    keyPrefix: `intake-closure/${taskId}/`,
  });
  for (const entry of pending) {
    if (entry.endedAt !== null) continue;
    const name = isClosureQuestionName(entry.detail) ? entry.detail : CLOSURE_QUESTION;
    const marker = store.entry(resolvedWithdrawalKey(taskId, name), Schema.Boolean);
    if (forResolution) yield* marker.set(true);
    const withdrawn = yield* withdraw({ run: entry.id, name, reason });
    if (withdrawn === "not_open") {
      if (forResolution) yield* marker.delete;
      yield* cancel(entry.id, reason);
    }
  }
});

// A missing row in the capped, label-filtered open listing is not evidence of closure.
const reconcileClosures = Effect.fn("factoryIntake.reconcileClosures")(function* (
  projectId: string,
  listed: ReadonlyArray<typeof NewIssue.Type>,
) {
  const open = new Set(listed.map((row) => comparableIssueUrl(row.url)));
  const seen = yield* readAll(seenKey(projectId, ""), TaskRef);
  const allTasks = yield* readAll("factory/v1/task/", FactoryTask);
  const tasksById = new Map(allTasks.map(({ value }) => [value.id, value] as const));
  const candidates: Array<{ readonly key: string; readonly taskId: string }> = [];
  const queued = new Set<string>();
  for (const {
    key,
    value: { taskId },
  } of seen) {
    if (queued.has(taskId)) continue;
    queued.add(taskId);
    candidates.push({ key, taskId });
  }
  for (const { key, value: task } of allTasks) {
    if (queued.has(task.id)) continue;
    if (task.projectId !== projectId || task.source._tag !== "issue") continue;
    queued.add(task.id);
    candidates.push({ key, taskId: task.id });
  }
  const openClosures = [
    ...(yield* runs({ workflow: factoryIntakeClosure, status: "waiting" })),
    ...(yield* runs({ workflow: factoryIntakeClosure, status: "running" })),
  ];
  const hasOpenClosure = (taskId: string) =>
    openClosures.some((entry) => entry.key.startsWith(`intake-closure/${taskId}/`));
  const cursor = store.entry(`factory/v1/intake-closure-cursor/${projectId}`, Schema.String);
  const previous = Option.getOrUndefined(yield* cursor.get);
  const startOffset = candidates.findIndex(({ key }) => key === previous) + 1;
  const verifiedByUrl = new Map<string, boolean | "unverified">();
  let reads = 0;
  let last = previous;
  let changed = 0;
  for (let index = 0; index < candidates.length; index++) {
    const { key, taskId } = candidates[(startOffset + index) % candidates.length]!;
    let task = tasksById.get(taskId);
    if (task === undefined || task.projectId !== projectId || task.source._tag !== "issue") {
      if (hasOpenClosure(taskId)) yield* closePendingAsks(taskId, "Task no longer open.");
      continue;
    }
    if (task.lane === "done" || task.lane === "dropped") {
      if (!hasOpenClosure(taskId)) continue;
      const latest = yield* readTask(taskId);
      if (
        Option.isNone(latest) ||
        latest.value.projectId !== projectId ||
        latest.value.source._tag !== "issue"
      ) {
        yield* closePendingAsks(taskId, "Task no longer open.");
        continue;
      }
      if (yield* isTaskResolved(latest.value)) {
        yield* closePendingAsks(taskId, RESOLVED_CLOSURE_REASON, true);
        continue;
      }
      task = latest.value;
    }
    if (task.source._tag !== "issue") continue;
    let { url, displayKey } = task.source;
    let comparable = comparableIssueUrl(url);
    if (open.has(comparable) && task.issueClosedAt === undefined && !hasOpenClosure(taskId)) {
      continue;
    }
    let completedAt = yield* latestCompletedAttemptEnd(task);
    if (completedAt !== undefined && task.laneSetAt <= completedAt) {
      if (task.issueClosedAt === undefined && !hasOpenClosure(taskId)) continue;
      const resolution = yield* store.transaction(
        Effect.gen(function* () {
          const latest = yield* readTask(taskId);
          if (
            Option.isNone(latest) ||
            latest.value.projectId !== projectId ||
            latest.value.source._tag !== "issue"
          ) {
            return { state: "deleted" as const };
          }
          if (!(yield* isTaskResolved(latest.value))) {
            return { state: "active" as const, task: latest.value };
          }
          let cleared = false;
          if (
            latest.value.lane !== "done" &&
            latest.value.lane !== "dropped" &&
            latest.value.issueClosedAt !== undefined
          ) {
            yield* clearResolvedClosureStamp(latest.value);
            cleared = true;
          }
          return { state: "resolved" as const, cleared };
        }),
      );
      if (resolution.state === "deleted") {
        if (hasOpenClosure(taskId)) yield* closePendingAsks(taskId, "Task no longer open.");
        continue;
      }
      if (resolution.state === "resolved") {
        if (resolution.cleared) changed++;
        if (resolution.cleared || hasOpenClosure(taskId)) {
          yield* closePendingAsks(taskId, RESOLVED_CLOSURE_REASON, true);
        }
        continue;
      }
      task = resolution.task;
      if (task.source._tag !== "issue") continue;
      url = task.source.url;
      displayKey = task.source.displayKey;
      comparable = comparableIssueUrl(url);
      if (open.has(comparable) && task.issueClosedAt === undefined && !hasOpenClosure(taskId)) {
        continue;
      }
      completedAt = yield* latestCompletedAttemptEnd(task);
    }
    let closed = false;
    if (!open.has(comparable)) {
      let verified = verifiedByUrl.get(comparable);
      if (verified === undefined) {
        if (reads === CLOSURE_READ_LIMIT) continue;
        reads++;
        last = key;
        const result = yield* Effect.result(issues.read({ project: projectId, url }));
        if (result._tag === "Failure") {
          yield* Effect.logDebug(`Could not verify tracker issue ${url}`, result.failure);
          verified = "unverified";
        } else if (
          result.success.projectId !== projectId ||
          comparableIssueUrl(result.success.url) !== comparable
        ) {
          verified = "unverified";
        } else {
          verified = result.success.state.category === "closed";
        }
        verifiedByUrl.set(comparable, verified);
      }
      if (verified === "unverified") continue;
      closed = verified;
    }
    if (closed && task.issueClosedAt !== undefined) {
      const baseKey = closureRunKey(taskId, task.issueClosedAt);
      const existing = (yield* runs({
        workflow: factoryIntakeClosure,
        keyPrefix: baseKey,
      })).filter((entry) => entry.key === baseKey || entry.key.startsWith(`${baseKey}/`));
      if (existing.length === 0) {
        yield* startClosureAsk(projectId, task, url, displayKey, task.issueClosedAt);
        changed++;
        continue;
      }
      if (existing.some((entry) => entry.endedAt === null)) continue;
      const latestClosure = existing.reduce((latest, entry) =>
        closureSequence(baseKey, entry.key) > closureSequence(baseKey, latest.key) ? entry : latest,
      );
      const latestSeq = closureSequence(baseKey, latestClosure.key);
      const supersededByResolution =
        latestClosure.tags.some((tag) => RESOLVED_CLOSURE_TAGS.has(tag)) ||
        (latestClosure.status === "cancelled" &&
          latestClosure.detail === RESOLVED_CLOSURE_REASON) ||
        (completedAt !== undefined &&
          latestClosure.endedAt !== null &&
          completedAt >= latestClosure.endedAt);
      if (supersededByResolution) {
        yield* startClosureAsk(
          projectId,
          task,
          url,
          displayKey,
          task.issueClosedAt,
          `${baseKey}/${latestSeq + 1}`,
        );
        changed++;
      }
      continue;
    }
    if (!closed && task.issueClosedAt === undefined) {
      if (hasOpenClosure(taskId)) yield* closePendingAsks(taskId, "Tracker issue is open.");
      continue;
    }
    if (closed) {
      const recorded = yield* store.transaction(
        Effect.gen(function* () {
          const latest = yield* readTask(taskId);
          if (
            Option.isNone(latest) ||
            latest.value.rev !== task.rev ||
            (yield* isTaskResolved(latest.value)) ||
            latest.value.issueClosedAt !== undefined
          ) {
            return undefined;
          }
          const at = yield* now;
          yield* writeNote(
            taskId,
            `The tracker reports ${displayKey} closed. ${url}`,
            "factory-intake",
            at,
          );
          yield* store.entry(`factory/v1/task/${taskId}`, FactoryTask).set({
            ...latest.value,
            issueClosedAt: at,
            rev: latest.value.rev + 1,
            updatedAt: at,
          });
          return { at, task: latest.value };
        }),
      );
      if (recorded !== undefined) {
        yield* startClosureAsk(projectId, recorded.task, url, displayKey, recorded.at);
        changed++;
      }
      continue;
    }
    const cleared = yield* store.transaction(
      Effect.gen(function* () {
        const latest = yield* readTask(taskId);
        if (
          Option.isNone(latest) ||
          latest.value.rev !== task.rev ||
          latest.value.issueClosedAt === undefined
        ) {
          return false;
        }
        const at = yield* now;
        const { issueClosedAt: _previous, ...fields } = latest.value;
        yield* store.entry(`factory/v1/task/${taskId}`, FactoryTask).set({
          ...fields,
          rev: latest.value.rev + 1,
          updatedAt: at,
        });
        return true;
      }),
    );
    if (cleared) {
      yield* closePendingAsks(taskId, "Tracker issue reopened.");
      changed++;
    }
  }
  if (reads === CLOSURE_READ_LIMIT && last !== undefined && last !== previous)
    yield* cursor.set(last);
  return changed;
});

const keyCounts = (rows: ReadonlyArray<typeof NewIssue.Type>) => {
  const counts = new Map<string, number>();
  for (const { key } of rows) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
};

const issueTitle = (issue: typeof NewIssue.Type) =>
  (issue.title.trim() || issue.displayKey.trim()).slice(0, 200).trimEnd();

/**
 * The issue's task and its seen record, written together: a new Ready task, or the one that
 * already carries it. Null when another run saw it first. This run's markers come first, so a
 * step that runs again gives back what it wrote.
 */
const captureIssue = Effect.fn("factoryIntake.captureIssue")(function* (
  runId: string,
  projectId: string,
  issue: typeof NewIssue.Type,
) {
  const seen = seenKey(projectId, issue.key);
  const marker = capturedKey(runId, `${projectId}/${issue.key}`);
  const carriedMarker = store.entry(capturedKey(runId, `carried/${projectId}/${issue.key}`), Taken);
  return yield* store.transaction(
    Effect.gen(function* () {
      const replayed = yield* carriedMarker.get;
      if (Option.isSome(replayed)) return replayed.value;
      if (!(yield* isStored(marker))) {
        if (yield* isStored(seen)) return null;
        const carrier = (yield* readIssueTasks(projectId))(issue.url);
        if (carrier !== undefined) {
          const taken = { taskId: carrier.id, number: carrier.number, carried: true };
          yield* store.entry(seen, TaskRef).set({ v: 1, taskId: carrier.id });
          yield* carriedMarker.set(taken);
          return taken;
        }
      }
      const created = yield* createTask(
        {
          projectId,
          title: issueTitle(issue),
          description: issue.url,
          lane: "ready",
          parentId: null,
          blockedBy: [],
          assignee: null,
          model: null,
          source: { _tag: "issue", url: issue.url, displayKey: issue.displayKey },
        },
        marker,
      );
      if ("problem" in created) return yield* Effect.fail(created.problem);
      yield* store.entry(seen, TaskRef).set({ v: 1, taskId: created.task.id });
      return { taskId: created.task.id, number: created.task.number, carried: false };
    }),
  );
});

export default [
  workflow(
    "factory-intake",
    {
      version: 4,
      payload: Tick,
      returns: TickResult,
      triggers: [every("5 minutes")],
    },
    Effect.fn(function* (_tick, run) {
      const { bindings, refused } = yield* step(
        "bindings",
        {
          returns: Schema.Struct({
            bindings: Schema.Array(Binding),
            refused: Schema.Array(Failure),
          }),
        },
        readBindings,
      );
      const captured: Array<typeof CapturedIssue.Type> = [];
      const carried: Array<typeof CarriedIssue.Type> = [];
      const failed = [...refused];
      let changed = 0;
      for (const binding of bindings) {
        const { projectId, labels, autoStart } = binding;
        const listing = yield* step.try(
          `issues/${projectId}`,
          {
            returns: Schema.Struct({
              rows: Schema.Array(NewIssue),
              evaluatedAt: Schema.String,
              changed: Schema.Number,
              failed: Schema.Array(Failure),
            }),
          },
          Effect.gen(function* () {
            const listed = yield* listIssues(projectId, labels);
            const counts = keyCounts(listed);
            const rows: Array<typeof NewIssue.Type> = [];
            for (const issue of listed) {
              // Even previously captured keys must be reported when they collide in this listing.
              if (counts.get(issue.key) === 1 && (yield* isStored(seenKey(projectId, issue.key)))) {
                continue;
              }
              rows.push(issue);
            }
            return {
              rows,
              evaluatedAt: yield* now,
              changed: yield* reconcileClosures(projectId, listed),
              failed: [],
            };
          }),
        );
        if (listing.outcome === "failed") {
          failed.push({ projectId, reason: listing.reason });
          continue;
        }
        const { rows, evaluatedAt } = listing.value;
        failed.push(...listing.value.failed);
        changed += listing.value.changed;
        const counts = keyCounts(rows);
        for (const issue of rows) {
          const n = counts.get(issue.key) ?? 0;
          if (n > 1) {
            failed.push({
              projectId,
              reason: `Issue key ${issue.key} is shared by ${n} issues in this project's listing, so ${issue.url} was neither captured nor started.`,
            });
            continue;
          }
          const capture = yield* step.try(
            `capture/${projectId}/${issue.key}`,
            { returns: Schema.NullOr(Taken) },
            captureIssue(run.id, projectId, issue),
          );
          if (capture.outcome === "failed") {
            failed.push({ projectId, reason: capture.reason });
            continue;
          }
          const task = capture.value;
          if (task === null) continue;
          const { taskId, number } = task;
          const record = { taskId, number, projectId, issueKey: issue.key };
          if (task.carried) {
            carried.push(record);
            continue;
          }
          const decision = startDecision(binding, issue, evaluatedAt);
          if (decision !== "eligible") {
            if (autoStart && decision !== "autostart-off") {
              const slot = `note/${projectId}/${issue.key}`;
              const noted = yield* step.try(
                slot,
                { returns: Schema.Void },
                addNote(
                  task.taskId,
                  noteText(decision, issue, binding.since, evaluatedAt),
                  "factory-intake",
                  capturedKey(run.id, slot),
                ),
              );
              if (noted.outcome === "failed") failed.push({ projectId, reason: noted.reason });
            }
            captured.push({ ...record, start: decision });
            continue;
          }
          const started = yield* within(
            startPool(task.taskId),
            { limit: 1 },
            step.try(
              `start/${projectId}/${issue.key}`,
              { returns: StartOutcome },
              startTask(task.taskId, "factory-intake", {
                runId: run.id,
                slot: `start/${projectId}/${issue.key}`,
              }),
            ),
          );
          if (started.outcome === "failed") failed.push({ projectId, reason: started.reason });
          captured.push({
            ...record,
            ...(started.outcome === "done" && started.value.outcome === "blocked"
              ? { reason: started.value.reason }
              : {}),
            start: started.outcome === "failed" ? "failed" : started.value.outcome,
          });
        }
      }
      if (changed === 0 && captured.length === 0 && carried.length === 0 && failed.length === 0) {
        return yield* skip("no new issues");
      }
      return { captured, failed, ...(carried.length === 0 ? {} : { carried }) };
    }),
  ),
  workflow(
    "factory-intake-preview",
    {
      version: 2,
      payload: Schema.Struct({ projectId: Schema.String }),
      returns: Schema.Union([PreviewResult, Problem]),
    },
    Effect.fn(function* ({ projectId }) {
      if (projectId === "" || projectId !== projectId.trim()) {
        return {
          problem: "A preview needs the projectId of a project, with no surrounding spaces.",
        };
      }
      const binding = yield* step(
        "preview/read",
        { returns: Schema.Union([PreviewBinding, Problem]) },
        Effect.gen(function* () {
          const key = `${INTAKE_PREFIX}${projectId}`;
          const raw = yield* store.entry(key, Schema.Json).get;
          if (Option.isNone(raw)) return { problem: `No intake binding is stored at ${key}.` };
          const decoded = decodeBinding(raw.value);
          const stamp = yield* readStamp(projectId);
          if (Option.isNone(decoded) || "problem" in stamp) {
            return {
              problem: `The intake binding at ${key} or its stamp at ${stampKey(projectId)} does not decode.`,
            };
          }
          return {
            ...bindingFields(projectId, decoded.value),
            enabled: decoded.value.enabled,
            since: stamp.since,
          };
        }),
      );
      if ("problem" in binding) return binding;
      return yield* step(
        "preview/issues",
        { returns: PreviewResult },
        Effect.gen(function* () {
          const rows = yield* listIssues(projectId, binding.labels);
          const counts = keyCounts(rows);
          const seen = new Set<string>();
          for (const key of counts.keys()) {
            if (yield* isStored(seenKey(projectId, key))) seen.add(key);
          }
          const unseen = rows.some((row) => counts.get(row.key) === 1 && !seen.has(row.key));
          const carrierOf = unseen ? yield* readIssueTasks(projectId) : () => undefined;
          const evaluatedAt = yield* now;
          const policy = { ...binding, since: binding.since ?? evaluatedAt };
          const issues = rows.map((row): typeof PreviewIssue.Type => {
            const fields = {
              issueKey: row.key,
              displayKey: row.displayKey,
              title: issueTitle(row),
              tracker: row.tracker,
              author: row.author,
              createdAt: row.createdAt,
            };
            if ((counts.get(row.key) ?? 0) > 1) {
              return { ...fields, outcome: "refused", reason: "ambiguous-key" };
            }
            if (seen.has(row.key))
              return { ...fields, outcome: "seen", reason: "already-captured" };
            if (carrierOf(row.url) !== undefined) {
              return { ...fields, outcome: "carried", reason: "already-a-task" };
            }
            const reason = startDecision(policy, row, evaluatedAt);
            return { ...fields, outcome: reason === "eligible" ? "start" : "capture", reason };
          });
          return {
            projectId,
            enabled: binding.enabled,
            autoStart: binding.autoStart,
            since: binding.since,
            evaluatedAt,
            issues,
          };
        }),
      );
    }),
  ),
  factoryIntakeClosure,
];
