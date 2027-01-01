import { accessFor } from "./FactoryOrchestratorAccess.ts";
import { DEFAULT_CONFIG } from "../../../../factory/workflows/lib/configDefaults.ts";
import * as Equal from "effect/Equal";
import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryOrchestratorWorkflowInput,
  FactoryOrchestratorRepositoryInput,
  FactoryOrchestratorRelationshipInput,
  FactoryOrchestratorOpinionInput,
} from "@t3tools/contracts/factory";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { TextGenerators } from "../textGeneration/TextGenerators.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { ProcessRunner } from "../processRunner.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { answerProblem } from "../workflows/workflowAgent.ts";
import { orchestratorSkillPath } from "./FactoryPackInstall.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const unavailable = (cause: { message: string }) => invalid(cause.message);
const caller = Effect.gen(function* () {
  const scope = yield* McpInvocationContext;
  const access = accessFor(scope);
  if (!access || !scope.thread)
    return yield* invalid("This tool needs a bound Factory Orchestrator thread.");
  return {
    project: access.projectId,
    thread: scope.thread.threadId,
    workflows: scope.workflows,
  };
});
const obj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const TASK_KEYS = "factory/v1/task/";
export const scopedStoreKey = (project: string, key: string, write: boolean) =>
  key === "factory/v1/config/" + project ||
  key === "factory/v1/intake/" + project ||
  (!write && (key === "factory/v1/config" || key.startsWith(TASK_KEYS)));
const strings = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((part) => typeof part === "string");

function onlyTightens(field: string, before: unknown, after: unknown, config: boolean) {
  if (Equal.equals(before, after)) return true;
  if (!config) return false;
  switch (field) {
    case "askPlan":
    case "askMerge":
    case "mergeNeedsPerson":
      return before === false && after === true;
    case "protectedPaths":
      return strings(before) && strings(after) && before.every((glob) => after.includes(glob));
    case "lowRiskPaths":
      return strings(before) && strings(after) && after.every((glob) => before.includes(glob));
    default:
      return false;
  }
}

export const mayAnswer = (name: string, request: unknown, value: unknown) => {
  if (
    name.endsWith("/person") ||
    !obj(value) ||
    typeof value.choice !== "string" ||
    value.choice === "Merge anyway"
  )
    return false;
  if (!obj(request)) return false;
  if (name !== "approve-merge") return true;
  const data = request.data;
  return (
    obj(data) &&
    (data.riskTier === "low" || data.riskTier === "standard") &&
    Array.isArray(data.rulings) &&
    data.rulings.length === 0 &&
    data.requiresPerson === false &&
    (value.choice !== "Merge" ||
      (Array.isArray(data.findings) &&
        data.findings.every(
          (finding) => obj(finding) && (finding.severity === "minor" || finding.severity === "nit"),
        )))
  );
};
const ownRuns = (sql: SqlClient.SqlClient, project: ProjectId, ids: ReadonlyArray<string>) =>
  ids.length === 0
    ? Effect.succeed(new Set<string>())
    : sql<{ run_id: string }>`SELECT r.run_id FROM workflow_runs r
    LEFT JOIN workflow_store t ON t.key = 'factory/v1/task/' || json_extract(r.input_json,'$.taskId')
    WHERE ${sql.in("run_id", ids)} AND r.workflow IN ('factory-capture','factory-start','factory-task','factory-task-part','factory-intake-preview','factory-brief','factory-experiment')
    AND (json_extract(r.input_json,'$.projectId')=${project} OR
      (json_extract(r.input_json,'$.projectId') IS NULL AND json_extract(t.value_json,'$.projectId')=${project}))`.pipe(
        Effect.map((rows) => new Set(rows.map((r) => r.run_id))),
      );
const requireTask = Effect.fn("FactoryOrchestrator.requireTask")(function* (
  sql: SqlClient.SqlClient,
  project: ProjectId,
  id: unknown,
) {
  if (
    typeof id !== "string" ||
    !(yield* sql`SELECT 1 FROM workflow_store WHERE key=${"factory/v1/task/" + id} AND json_extract(value_json,'$.projectId')=${project}`)
      .length
  )
    return yield* invalid("This task does not belong to the bound project.");
});
export const workflow = Effect.fn("FactoryOrchestrator.workflow")(function* (
  input: typeof FactoryOrchestratorWorkflowInput.Type,
) {
  const { project, thread, workflows: enabled } = yield* caller;
  if (input.action === "instructions") {
    const path = yield* orchestratorSkillPath;
    if (path === null) return yield* invalid("The Orchestrator skill is missing on this server.");
    return {
      projectId: project,
      skill: yield* (yield* FileSystem.FileSystem).readFileString(path),
    };
  }
  if (enabled !== true) return yield* invalid("Turn on Settings → Labs → Workflows.");
  const wf = yield* Workflows;
  const sql = yield* SqlClient.SqlClient;
  const key = input.key;
  if (input.action === "store" || input.action === "store_set" || input.action === "store_delete") {
    if (key === undefined || !scopedStoreKey(project, key, input.action !== "store"))
      return yield* invalid(
        "Use the bound project's Factory config or intake key, or read its tasks or default config.",
      );
    if (input.action !== "store") {
      const next = input.action === "store_delete" ? {} : input.value;
      if (!obj(next)) return yield* invalid("Supply a config or intake record.");
      yield* sql.withTransaction(
        Effect.gen(function* () {
          const read = Effect.fn("FactoryOrchestrator.readConfig")(function* (recordKey: string) {
            const row = (yield* wf.stored(recordKey)).find((entry) => entry.key === recordKey);
            if (!row) return {};
            if (!obj(row.value))
              return yield* invalid("Only the person can change this invalid record.");
            return row.value;
          });
          const config = key === "factory/v1/config/" + project;
          const defaults = config
            ? {
                ...DEFAULT_CONFIG,
                readOnlyOn: null,
                writeOn: null,
                ...(yield* read("factory/v1/config")),
              }
            : { v: 1, autoStart: false, enabled: false, labels: [], authors: [] };
          const stored = yield* read(key);
          // An incomplete intake row is inactive. Filling a missing required field could activate it.
          if (!config && input.action === "store_set" && !Equal.equals(stored, next))
            return yield* invalid("Only the person can change this intake binding.");
          const before: Record<string, unknown> = { ...defaults, ...stored };
          const after: Record<string, unknown> = { ...defaults, ...next };
          for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
            if (!onlyTightens(field, before[field], after[field], config))
              return yield* invalid(
                `Only the person can change this setting: ${field}. The Orchestrator may only tighten approval and path gates.` +
                  (config
                    ? ` The app has no setting for it. Give the person this command, with the full merged config because it replaces the whole value: t3 workflow store set ${key} '<json>'`
                    : ""),
              );
          }
          if (input.action === "store_delete") yield* wf.storeDelete(key);
          else yield* wf.storeSet(key, next as Schema.Json);
        }),
      );
    }
    return {
      entries: (yield* wf.stored(key)).filter((row) =>
        key.startsWith(TASK_KEYS)
          ? obj(row.value) && row.value.projectId === project
          : row.key === key,
      ),
    };
  }
  if (input.action === "start") {
    if (!input.workflow || !key || !input.input)
      return yield* invalid("Supply workflow, input and a stable key.");
    const args = input.input;
    if (args.projectId !== undefined && args.projectId !== project)
      return yield* invalid("The target must be the bound project.");
    if (input.workflow === "factory-start") yield* requireTask(sql, project, args.taskId);
    if (args.parentId != null) yield* requireTask(sql, project, args.parentId);
    if (Array.isArray(args.blockedBy))
      for (const id of args.blockedBy) yield* requireTask(sql, project, id);
    return yield* wf.start(
      input.workflow,
      input.workflow === "factory-start"
        ? { taskId: args.taskId }
        : { ...args, projectId: project },
      { idempotencyKey: `factory-orchestrator/${project.length}:${project}/${key}` },
    );
  }
  if (input.action === "list") {
    const runs = yield* wf.list({
      ...(input.status && { status: input.status }),
      ...(input.tag && { tag: input.tag }),
    });
    const own = yield* ownRuns(
      sql,
      project,
      runs.map((r) => r.runId),
    );
    return {
      runs: runs.filter((r) => own.has(r.runId) && (!input.status || r.status === input.status)),
    };
  }
  if (input.action === "questions") {
    const questions = yield* wf.questions;
    const own = yield* ownRuns(
      sql,
      project,
      questions.map((q) => q.runId),
    );
    return { questions: questions.filter((q) => own.has(q.runId)) };
  }
  const id = input.runId;
  if (!id || !(yield* ownRuns(sql, project, [id])).has(id))
    return yield* invalid("This run does not belong to the bound Factory project.");
  if (input.action === "show") return yield* wf.get(id);
  if (input.action === "resume") yield* wf.resume(id);
  else if (input.action === "cancel") yield* wf.cancel(id, input.reason);
  else {
    const question = (yield* wf.questions).find((q) => q.runId === id && q.name === input.wait);
    if (!question || question.name.endsWith("/person"))
      return yield* invalid("An open question answerable by this thread is required.");
    const value = input.action === "withdraw" ? { choice: "Hold" } : input.value;
    if (!mayAnswer(question.name, question.request, value))
      return yield* invalid("This question or choice requires the person in the app.");
    if (input.action === "withdraw")
      return {
        withdrawal: yield* wf.withdraw(id, question.name, {
          by: "thread " + thread,
          reason: input.reason,
        }),
      };
    if (!obj(value) || typeof value.choice !== "string") return yield* invalid("Supply a choice.");
    const problem = answerProblem(question.request, value);
    if (problem) return yield* invalid(problem);
    yield* wf.answer(
      id,
      question.name,
      {
        choice: value.choice,
        ...(typeof value.reason === "string" ? { reason: value.reason } : {}),
      },
      Effect.succeed({ label: "thread " + thread }),
    );
  }
  return { runId: id };
}, Effect.mapError(unavailable));

const sha = (s: string | undefined) => !!s && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(s);
export const gitReadArguments = (
  input: typeof FactoryOrchestratorRepositoryInput.Type,
): string[] | undefined => {
  switch (input.action) {
    case "status":
      return [
        "status",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=all",
        "--ignore-submodules=all",
      ];
    case "log":
      return ["log", "-20", "--no-show-signature", "--no-notes", "--format=%H %s", "HEAD", "--"];
    case "branches":
      return [
        "for-each-ref",
        "--count=100",
        "--format=%(refname:short) %(objectname) %(upstream:short) %(upstream:track)",
        "refs/heads/",
      ];
    case "diff":
      return sha(input.base) && sha(input.head)
        ? [
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--ignore-submodules=all",
            input.base!,
            input.head!,
            "--",
          ]
        : undefined;
    case "file":
      return sha(input.head) &&
        input.path &&
        !input.path.includes("\\") &&
        !input.path.includes("\0") &&
        input.path.split("/").every((part) => part && part !== ".." && part !== ".")
        ? ["cat-file", "blob", input.head + ":" + input.path]
        : undefined;
  }
};
const cwdFor = Effect.fn("FactoryOrchestrator.cwd")(function* (
  project: ProjectId,
  target?: ThreadId,
) {
  if (target) {
    const thread = yield* (yield* ProjectionStoreV2).getThreadShell(target);
    if (thread?.projectId !== project)
      return yield* invalid("The thread must belong to the bound project.");
    if (thread.worktreePath) return thread.worktreePath;
  }
  const record = yield* (yield* ProjectStoreV2).get(project);
  if (Option.isNone(record)) return yield* invalid("The bound project has no workspace.");
  return record.value.workspaceRoot;
});
const run = Effect.fn("FactoryOrchestrator.process")(function* (
  command: "git" | "gh",
  args: string[],
  cwd: string,
) {
  const result = yield* (yield* ProcessRunner).run({
    command,
    args,
    cwd,
    timeout: "15 seconds",
    maxOutputBytes: 50_000,
    env: {
      GIT_OPTIONAL_LOCKS: "0",
      GIT_NO_LAZY_FETCH: "1",
      GIT_ALLOW_PROTOCOL: "factory-no-transport",
      GH_PROMPT_DISABLED: "1",
    },
  });
  if (result.code !== 0 || result.stdoutTruncated)
    return yield* invalid(command + " could not verify the requested repository data.");
  return result.stdout.trimEnd();
});
const gitPrefix = [
  "--no-pager",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
  "-c",
  "core.hooksPath=/dev/null",
];
export const repository = Effect.fn("FactoryOrchestrator.repository")(function* (
  input: typeof FactoryOrchestratorRepositoryInput.Type,
) {
  const { project } = yield* caller;
  const cwd = yield* cwdFor(project, input.threadId);
  const args = gitReadArguments(input);
  if (!args)
    return yield* invalid("Supply full commit IDs, and a repository-relative path for file.");
  const overrides: string[] = [];
  if (input.action === "status") {
    // Status can invoke a clean filter while comparing the worktree to its index.
    const config = yield* run(
      "git",
      [...gitPrefix, "config", "--null", "--name-only", "--list"],
      cwd,
    );
    for (const name of config.split("\0"))
      if (/^filter\..+\.(clean|process|required)$/i.test(name))
        overrides.push("-c", name + "=" + (name.endsWith(".required") ? "false" : ""));
  }
  return { output: yield* run("git", [...gitPrefix, ...overrides, ...args], cwd), cwd };
}, Effect.mapError(unavailable));

export const githubRepository = (remote: string) => {
  const found =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/[\w.-]+?)\/?$/i.exec(
      remote,
    );
  const repo = found?.[1]?.replace(/\.git$/i, "");
  return repo && !repo.split("/").some((part) => part === "." || part === "..") ? repo : undefined;
};
export const relationship = Effect.fn("FactoryOrchestrator.relationship")(function* (
  input: typeof FactoryOrchestratorRelationshipInput.Type,
) {
  const { project } = yield* caller;
  const cwd = yield* cwdFor(project);
  const repo = githubRepository(
    yield* run("git", [...gitPrefix, "remote", "get-url", "origin"], cwd),
  );
  if (!repo) return yield* invalid("This checkout needs a GitHub origin for issue relationships.");
  const root = "repos/" + repo + "/issues/";
  const parent = input.action === "parent" || input.action === "children";
  const endpoint = root + input.issue + (parent ? "/sub_issues" : "/dependencies/blocked_by");
  if (input.action === "parent" || input.action === "blocker") {
    if (!input.related)
      return yield* invalid("Supply the related issue number in this repository.");
    const id = yield* run(
      "gh",
      ["api", "--hostname", "github.com", root + input.related, "--jq", ".id"],
      cwd,
    );
    if (!/^\d+$/.test(id)) return yield* invalid("GitHub did not identify the related issue.");
    yield* run(
      "gh",
      [
        "api",
        "--hostname",
        "github.com",
        "--method",
        "POST",
        endpoint,
        "-F",
        (parent ? "sub_issue_id" : "issue_id") + "=" + id,
        "--silent",
      ],
      cwd,
    );
  }
  return {
    issues: yield* run(
      "gh",
      ["api", "--hostname", "github.com", "--paginate", endpoint, "--jq", ".[].html_url"],
      cwd,
    ),
  };
}, Effect.mapError(unavailable));

export const opinion = Effect.fn("FactoryOrchestrator.opinion")(function* (
  input: typeof FactoryOrchestratorOpinionInput.Type,
) {
  yield* caller;
  const service = yield* ServerSettingsService;
  if (service.managedPolicy?.limits?.providers?.allowedDrivers !== undefined)
    return yield* invalid("Your organization's policy disables text generators.");
  const settings = yield* service.getSettings;
  if (!input.instanceId)
    return {
      generators: Object.entries(settings.textGenerators)
        .filter(([, g]) => g.enabled)
        .map(([instanceId, g]) => ({ instanceId, label: g.label })),
    };
  if (!settings.textGenerators[input.instanceId]?.enabled)
    return yield* invalid("Choose an enabled text generator.");
  const generators = yield* TextGenerators;
  const { models } = yield* generators.listModels({ id: input.instanceId });
  if (!input.question) return { models };
  const model = input.model;
  if (!model || !models.some((m) => m.id === model))
    return yield* invalid("Choose a listed model for this opinion.");
  const ask = yield* generators.runner(input.instanceId);
  if (!ask) return yield* invalid("This text generator is unavailable.");
  const modelSelection = { instanceId: input.instanceId, model };
  const { review } = yield* ask({
    operation: "generateReviewGuide",
    cwd: ".",
    modelSelection,
    prompt:
      "Give an independent opinion on the question using only the evidence supplied. Return JSON with one string field, review.\n\n" +
      input.question,
    outputSchema: Schema.Struct({ review: Schema.String }),
  });
  return { modelSelection, review };
}, Effect.mapError(unavailable));
