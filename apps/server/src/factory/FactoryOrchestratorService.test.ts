import * as Schema from "effect/Schema";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, expectTypeOf, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { ProjectStoreV2, type ProjectRow } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProcessRunner } from "../processRunner.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGenerators } from "../textGeneration/TextGenerators.ts";
import { accessFor, guard, makeAccess, withAccess } from "./FactoryOrchestratorAccess.ts";
import { permitsTool, claudeOptions } from "./FactoryOrchestratorPolicy.ts";
import { workflow, repository, relationship, opinion } from "./FactoryOrchestratorOperations.ts";

const project = ProjectId.make("project");
const thread = ThreadId.make("thread");
const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("env"),
  issuedAt: 0,
  requestNamespace: "test",
  capabilities: new Set(),
  thread: {
    threadId: thread,
    providerInstanceId: ProviderInstanceId.make("claude"),
    providerSessionId: "session",
  },
  client: undefined,
  workflows: true,
};
const actor = Layer.succeed(
  McpInvocationContext,
  withAccess(scope, {
    projectId: project,
    permits: (name, args) => Effect.succeed(permitsTool(name, args, project, thread)),
  }),
);
const database = NodeSqliteClient.layer({ filename: ":memory:" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
it.effect("checks raw MCP calls before running their handler and denies a revoked binding", () =>
  Effect.gen(function* () {
    const write = () => Effect.die("write handler ran");
    for (const name of ["pull_request_merge", "t3_workflow", "delegate_task", "schedule_task"]) {
      expect(yield* guard(name, {}, write)).toMatchObject({ isError: true });
    }
    expect(yield* guard("factory_workflow", {}, () => Effect.succeed(123))).toBe(123);
    expect(
      yield* guard("factory_workflow", {}, write).pipe(
        Effect.provideService(McpInvocationContext, withAccess({ ...scope }, null)),
      ),
    ).toMatchObject({ isError: true });
  }).pipe(Effect.provide(actor)),
);

it.effect("applies and removes the profile on each request with the original bearer", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE workflow_store (key TEXT PRIMARY KEY,value_json TEXT)`;
    expectTypeOf<Effect.Services<typeof makeAccess>>().toEqualTypeOf<
      SqlClient.SqlClient | ProjectionStoreV2
    >();
    const resolve = yield* makeAccess;
    const request = () => resolve({ ...scope });
    expect(accessFor(yield* request())).toBeUndefined();
    yield* sql`INSERT INTO workflow_store VALUES ('factory/v1/orchestrator/project','{"threadId":"thread"}')`;
    const access = accessFor(yield* request());
    expect(access?.projectId).toBe(project);
    for (const type of ["interval", "fixed_time", "webhook"])
      expect(
        yield* access!.permits("schedule_task", { bindToCurrentThread: true, schedule: { type } }),
      ).toBe(false);
    expect(
      yield* access!.permits("t3_thread_organize", { action: "settle", threadId: "other" }),
    ).toBe(false);
    yield* sql`DELETE FROM workflow_store`;
    expect(accessFor(yield* request())).toBeUndefined();
  }).pipe(
    Effect.provide(
      Layer.merge(
        database,
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Supply the existing thread fixture without running the projection worker.
        Layer.mock(ProjectionStoreV2)({
          getThreadShell: (id) =>
            Effect.succeed({
              projectId: id === thread ? project : ProjectId.make("foreign"),
            } as NonNullable<
              Effect.Success<ReturnType<ProjectionStoreV2["Service"]["getThreadShell"]>>
            >),
        }),
      ),
    ),
  ),
);

it("opens Claude with only its T3 bearer and replaces every permission and extension override", () => {
  const headers = { Authorization: "Bearer ordinary" };
  const options = claudeOptions({
    model: "model",
    sessionId: "session",
    permissionMode: "bypassPermissions",
    tools: { type: "preset", preset: "claude_code" },
    mcpServers: {
      other: { type: "http", url: "https://other.invalid" },
      "t3-code": { type: "http", url: "http://localhost/mcp", headers },
    },
    allowedTools: ["*"],
    allowDangerouslySkipPermissions: true,
    plugins: [{ type: "local", path: "/plugin" }],
    additionalDirectories: ["/private"],
    extraArgs: { "dangerously-skip-permissions": null },
  });
  expect(options).toMatchObject({
    tools: [],
    permissionMode: "dontAsk",
    strictMcpConfig: true,
    allowDangerouslySkipPermissions: false,
    settingSources: [],
    plugins: [],
    settings: { disableAllHooks: true },
    mcpServers: { "t3-code": { headers: { Authorization: "Bearer ordinary" } } },
  });
  expect(Object.keys(options.mcpServers!)).toEqual(["t3-code"]);
  expect(options.allowedTools).not.toContain("*");
  expect(options.additionalDirectories).toBeUndefined();
  expect(options.extraArgs).not.toHaveProperty("dangerously-skip-permissions");
  expect(claudeOptions({ ...options, mcpServers: {} }).mcpServers).toEqual({});
});

it.effect(
  "limits stored records, starts and answers to the caller's project and stamps the thread identity",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE workflow_store (key TEXT PRIMARY KEY, value_json TEXT)`;
      yield* sql`CREATE TABLE workflow_runs (run_id TEXT PRIMARY KEY, workflow TEXT, input_json TEXT)`;
      yield* sql`INSERT INTO workflow_runs VALUES ('mine','factory-task','{"projectId":"project"}'),('other','factory-task','{"projectId":"foreign"}'),('arbitrary','other-workflow','{"projectId":"project"}')`;
      const question = (runId: string) => ({
        runId,
        name: "approve-plan",
        request: { choices: ["Start"] },
        askedAt: "now",
        thread: null,
      });
      const calls: unknown[] = [];
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise workflow access checks without dispatching a real workflow.
      const services = Layer.mock(Workflows)({
        questions: Effect.succeed(["mine", "other", "arbitrary"].map(question)),
        start: (name, input, options) =>
          Effect.sync(() => {
            calls.push([name, input, options]);
            return { runId: "started" };
          }),
        answer: (runId, name, value, answeredBy) =>
          Effect.gen(function* () {
            calls.push([runId, name, value, yield* answeredBy ?? Effect.undefined]);
          }),
        stored: (prefix) =>
          Effect.succeed(
            [
              { key: "factory/v1/task/a", value: { projectId: "project" } },
              { key: "factory/v1/task/b", value: { projectId: "foreign" } },
            ].filter((row) => row.key.startsWith(prefix)),
          ),
      });
      yield* Effect.gen(function* () {
        expect(yield* workflow({ action: "questions" })).toEqual({ questions: [question("mine")] });
        expect(yield* workflow({ action: "store", key: "factory/v1/task/" })).toEqual({
          entries: [{ key: "factory/v1/task/a", value: { projectId: "project" } }],
        });
        expect(yield* workflow({ action: "store", key: "factory/v1/task/a" })).toEqual({
          entries: [{ key: "factory/v1/task/a", value: { projectId: "project" } }],
        });
        expect(yield* workflow({ action: "store", key: "factory/v1/task/b" })).toEqual({
          entries: [],
        });
        for (const id of ["other", "arbitrary"])
          expect((yield* Effect.result(workflow({ action: "resume", runId: id })))._tag).toBe(
            "Failure",
          );
        expect(
          (yield* Effect.result(
            workflow({ action: "store_delete", key: "factory/v1/orchestrator/project" }),
          ))._tag,
        ).toBe("Failure");
        expect(
          (yield* Effect.result(
            workflow({
              action: "start",
              workflow: "factory-start",
              key: "x",
              input: { taskId: "foreign" },
            }),
          ))._tag,
        ).toBe("Failure");
        yield* workflow({
          action: "start",
          workflow: "factory-capture",
          input: { title: "A" },
          key: "a",
        });
        yield* workflow({
          action: "signal",
          runId: "mine",
          wait: "approve-plan",
          value: { choice: "Start", answeredBySession: "spoof" },
        });
        expect(calls).toEqual([
          [
            "factory-capture",
            { title: "A", projectId: project },
            { idempotencyKey: "factory-orchestrator/7:project/a" },
          ],
          ["mine", "approve-plan", { choice: "Start" }, { label: "thread thread" }],
        ]);
      }).pipe(Effect.provide(services));
    }).pipe(Effect.provide(Layer.merge(actor, database))),
);

it.effect.each(
  (
    [
      ["askPlan", true, false],
      ["askMerge", true, false],
      ["mergeNeedsPerson", true, false],
      ["protectedPaths", ["src/**"], []],
      ["lowRiskPaths", [], ["**"]],
      ["readOnlyOn", { environment: "env", project: "other", limit: 1 }, null],
      ["writeOn", { environment: "env", project: "other", limit: 1 }, null],
      ["autoStart", false, true],
      ["workerModel", null, { model: "other" }],
    ] as const
  ).map(([field, before, after]) => ({ field, before, after })),
)("only the person can weaken or replace $field", ({ field, before, after }) =>
  Effect.gen(function* () {
    const key = "factory/v1/" + (field === "autoStart" ? "intake/" : "config/") + project;
    const store = new Map<string, Schema.Json>([
      [key, { [field]: before }],
      ["factory/v1/config", { [field]: after }],
    ]);
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Keep the legacy workflow store in memory for these write tests.
    const wf = Layer.mock(Workflows)({
      stored: () => Effect.succeed(Array.from(store, ([key, value]) => ({ key, value }))),
      storeSet: (key, value) =>
        Effect.sync(() => {
          store.set(key, value);
        }),
      storeDelete: (key) =>
        Effect.sync(() => {
          store.delete(key);
        }),
    });
    const reject = (request: ReturnType<typeof workflow>) =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(request);
        expect(error.message).toMatch(/only the person/i);
        expect(store.get(key)).toEqual({ [field]: before });
      });
    yield* Effect.gen(function* () {
      yield* reject(workflow({ action: "store_set", key, value: { [field]: after } }));
      if (field === "autoStart") store.set(key, { autoStart: true });
      if (field !== "autoStart") yield* reject(workflow({ action: "store_delete", key }));
      else
        expect((yield* Effect.flip(workflow({ action: "store_delete", key }))).message).toMatch(
          /only the person/i,
        );
    }).pipe(Effect.provide(wf));
  }).pipe(Effect.provide(Layer.merge(actor, database))),
);

it.effect.each(["planModel", "workerModel", "reviewModel"])(
  "refusing %s names the command that sets it and no app setting",
  (field) =>
    Effect.gen(function* () {
      const key = "factory/v1/config/" + project;
      const error = yield* Effect.flip(
        workflow({
          action: "store_set",
          key,
          value: { v: 1, [field]: { instanceId: "codex", model: "gpt-6-luna" } },
        }),
      );
      expect(error.message).toContain(`Only the person can change this setting: ${field}.`);
      expect(error.message).toContain(`t3 workflow store set ${key} `);
      expect(error.message).toContain("The app has no setting for it");
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          actor,
          database,
          // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Model a project with no stored workflows.
          Layer.mock(Workflows)({ stored: () => Effect.succeed([]) }),
        ),
      ),
    ),
);

it.effect("can tighten inherited settings and delete an override when defaults are stricter", () =>
  Effect.gen(function* () {
    const key = "factory/v1/config/project";
    const global = {
      askPlan: true,
      askMerge: true,
      mergeNeedsPerson: true,
      protectedPaths: ["**"],
      lowRiskPaths: [],
    };
    let row: Schema.Json | undefined = {
      askPlan: false,
      askMerge: false,
      mergeNeedsPerson: false,
      protectedPaths: [],
      lowRiskPaths: ["src/**", "docs/**"],
    };
    yield* Effect.gen(function* () {
      yield* workflow({
        action: "store_set",
        key,
        value: {
          askPlan: true,
          askMerge: true,
          mergeNeedsPerson: true,
          protectedPaths: ["**"],
          lowRiskPaths: ["docs/**"],
        },
      });
      expect(row).toMatchObject({ mergeNeedsPerson: true, lowRiskPaths: ["docs/**"] });
      yield* workflow({ action: "store_delete", key });
      expect(row).toBeUndefined();
    }).pipe(
      Effect.provide(
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Supply the existing stored workflow fixture without running the scheduler.
        Layer.mock(Workflows)({
          stored: () =>
            Effect.succeed([
              { key: "factory/v1/config", value: global },
              ...(row === undefined ? [] : [{ key, value: row }]),
            ]),
          storeSet: (_, value) =>
            Effect.sync(() => {
              row = value;
            }),
          storeDelete: () =>
            Effect.sync(() => {
              row = undefined;
            }),
        }),
      ),
    );
  }).pipe(Effect.provide(Layer.merge(actor, database))),
);

it.effect("reads objects and sets and verifies tracker relationships in the bound checkout", () =>
  Effect.gen(function* () {
    const calls: Array<{ command: string; args: ReadonlyArray<string>; cwd?: string | undefined }> =
      [];
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Record GitHub CLI arguments without contacting GitHub.
    const command = Layer.mock(ProcessRunner)({
      run: (input) =>
        Effect.sync(() => {
          calls.push(input);
          const stdout = input.args.includes("get-url")
            ? "git@github.com:acme/fork.git"
            : input.args.includes(".id")
              ? "377"
              : "result";
          return {
            code: ChildProcessSpawner.ExitCode(0),
            stderr: "",
            stdout,
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          } as const;
        }),
    });
    const services = Layer.mergeAll(
      actor,
      command,
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- This call has no live thread context.
      Layer.mock(ProjectionStoreV2)({ getThreadShell: () => Effect.succeed(null) }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Use a fixed repository root for the CLI assertions.
      Layer.mock(ProjectStoreV2)({
        get: () => Effect.succeedSome({ workspaceRoot: "/project" } as ProjectRow),
      }),
    );
    yield* Effect.gen(function* () {
      expect(yield* repository({ action: "file", head: "b".repeat(40), path: "src/file" })).toEqual(
        { output: "result", cwd: "/project" },
      );
      expect(
        (yield* Effect.result(repository({ action: "status", threadId: ThreadId.make("foreign") })))
          ._tag,
      ).toBe("Failure");
      expect(yield* relationship({ action: "blocker", issue: 8, related: 3 })).toEqual({
        issues: "result",
      });
      expect(calls.filter((c) => c.command === "gh").map((c) => c.args)).toEqual([
        ["api", "--hostname", "github.com", "repos/acme/fork/issues/3", "--jq", ".id"],
        [
          "api",
          "--hostname",
          "github.com",
          "--method",
          "POST",
          "repos/acme/fork/issues/8/dependencies/blocked_by",
          "-F",
          "issue_id=377",
          "--silent",
        ],
        [
          "api",
          "--hostname",
          "github.com",
          "--paginate",
          "repos/acme/fork/issues/8/dependencies/blocked_by",
          "--jq",
          ".[].html_url",
        ],
      ]);
      expect(calls.every((c) => c.cwd === "/project")).toBe(true);
    }).pipe(Effect.provide(services));
  }),
);

it.effect("a second opinion can use only enabled text generators and never starts an agent", () =>
  Effect.gen(function* () {
    // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Pin default server settings independently of the local profile.
    const settings = Layer.mock(ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    });
    yield* Effect.gen(function* () {
      expect(yield* opinion({})).toEqual({ generators: [] });
      expect(
        (yield* Effect.result(
          opinion({
            instanceId: ProviderInstanceId.make("agent"),
            model: "worker",
            question: "Review this.",
          }),
        ))._tag,
      ).toBe("Failure");
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Fail on any generator call when no generator is enabled.
    }).pipe(Effect.provide(Layer.mergeAll(actor, settings, Layer.mock(TextGenerators)({}))));
  }),
);
