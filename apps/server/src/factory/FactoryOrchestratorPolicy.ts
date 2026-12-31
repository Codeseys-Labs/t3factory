import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_ORCHESTRATOR_REFUSAL } from "@t3tools/contracts/factory";
import type { ProviderAdapterRuntimePolicy } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  ClaudeAgentSdkQueryOptions,
  ClaudeRuntimeQueryPolicy,
} from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";

const providers = {
  claudeAgent: true,
  codex: false,
  cursor: false,
  grok: false,
  opencode: false,
  antigravity: false,
  kiro: false,
  pi: false,
  muse: false,
  fx: false,
  replay: false,
} as const;
const sandbox = Schema.Struct({
  type: Schema.Literal("readOnly"),
  factoryOrchestrator: Schema.Literal(true),
  supported: Schema.Boolean,
});
export const isFactoryPolicy = (policy: ProviderAdapterRuntimePolicy) =>
  Schema.is(sandbox)(policy.sandboxPolicy);
const supported = (driver: string | undefined) =>
  driver !== undefined &&
  Object.hasOwn(providers, driver) &&
  providers[driver as keyof typeof providers];
export const refusal = (policy: ProviderAdapterRuntimePolicy) =>
  Schema.is(sandbox)(policy.sandboxPolicy) && !policy.sandboxPolicy.supported
    ? {
        signal: "factory-orchestrator-refused",
        title: "Factory Orchestrator",
        error: new Error(FACTORY_ORCHESTRATOR_REFUSAL),
        message: FACTORY_ORCHESTRATOR_REFUSAL,
      }
    : undefined;

export const applyBinding = (
  policy: ProviderAdapterRuntimePolicy,
  bound: boolean,
  driver: string | undefined,
): ProviderAdapterRuntimePolicy =>
  bound
    ? {
        cwd: policy.cwd,
        runtimeMode: "approval-required",
        maxRuntimeMode: "approval-required",
        interactionMode: "default",
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "readOnly",
          factoryOrchestrator: true,
          supported: supported(driver),
        },
      }
    : policy;

const bindingPrefix = "factory/v1/orchestrator/";
export const bindingProjects = (sql: SqlClient.SqlClient, threadId: ThreadId) =>
  sql<{ key: string }>`SELECT key FROM workflow_store WHERE key GLOB 'factory/v1/orchestrator/*'
    AND json_extract(value_json,'$.threadId') = ${threadId}`.pipe(
    Effect.map((rows) => rows.map((row) => row.key.slice(bindingPrefix.length))),
  );

export const layer = Layer.effect(
  RuntimePolicy.RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicy.RuntimePolicyV2;
    const sql = yield* SqlClient.SqlClient;
    const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    return RuntimePolicy.RuntimePolicyV2.of({
      resolve: Effect.fn("FactoryOrchestrator.resolve")(function* (input) {
        const policy = yield* base.resolve(input);
        const projects = yield* bindingProjects(sql, input.thread.id).pipe(
          Effect.mapError(
            (cause) =>
              new RuntimePolicy.RuntimePolicyResolveError({
                projectId: input.thread.projectId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
        );
        if (projects.length === 0) return policy;
        return applyBinding(
          policy,
          true,
          projects.length === 1 && projects[0] === input.thread.projectId
            ? (yield* registry.getInstance(input.modelSelection.instanceId))?.driverKind
            : undefined,
        );
      }),
    });
  }),
);

const tools = [
  "factory_workflow",
  "factory_opinion",
  "factory_repository",
  "factory_issue_relationship",
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "link_issue",
  "pull_request_list",
  "pull_request_read",
  "schedule_task",
  "list_scheduled_tasks",
  "t3_thread_organize",
  "t3_worktree_status",
  "orchestrator_capabilities",
] as const;
export const inProfile = (name: string) => tools.some((tool) => tool === name);
const allowedTools = tools.map((tool) => "mcp__t3-code__" + tool);
export const claudePolicy: ClaudeRuntimeQueryPolicy = {
  permissionMode: "dontAsk",
  tools: [],
  allowedTools,
  installPermissionCallback: false,
};
export const claudeOptions = (options: ClaudeAgentSdkQueryOptions): ClaudeAgentSdkQueryOptions => {
  const server = options.mcpServers?.["t3-code"];
  return {
    ...(options.resume === undefined
      ? { sessionId: options.sessionId }
      : { resume: options.resume }),
    ...(options.resumeSessionAt === undefined ? {} : { resumeSessionAt: options.resumeSessionAt }),
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.pathToClaudeCodeExecutable === undefined
      ? {}
      : { pathToClaudeCodeExecutable: options.pathToClaudeCodeExecutable }),
    model: options.model,
    includePartialMessages: true,
    tools: [],
    permissionMode: "dontAsk",
    allowedTools: [...allowedTools],
    settingSources: [],
    allowDangerouslySkipPermissions: false,
    strictMcpConfig: true,
    plugins: [],
    extraArgs: { "disable-slash-commands": null },
    settings: {
      disableAllHooks: true,
      disableSkillShellExecution: true,
      permissions: { disableBypassPermissionsMode: "disable" },
    },
    systemPrompt:
      "You are the project's Factory Orchestrator. First call factory_workflow with action instructions and follow the returned skill.",
    mcpServers: server?.type === "http" ? { "t3-code": server } : {},
    canUseTool: async () => ({
      behavior: "deny",
      message: "The Factory Orchestrator cannot escalate permissions.",
    }),
  };
};

export const permitsTool = (name: string, payload: unknown, project: string, thread: string) => {
  if (!inProfile(name)) return false;
  const args = payload ?? {};
  if (typeof args !== "object" || Array.isArray(args)) return false;
  const get = (key: string): unknown => Reflect.get(args, key);
  if (
    get("environmentId") !== undefined ||
    (get("projectId") !== undefined && get("projectId") !== project)
  )
    return false;
  if (
    get("threadId") !== undefined &&
    get("threadId") !== thread &&
    name !== "t3_thread_organize" &&
    name !== "factory_repository"
  )
    return false;
  if (name === "schedule_task")
    return get("bindToCurrentThread") === true && get("freshSession") !== true;
  if (name === "t3_thread_organize") return get("action") === "settle";
  if (name === "pull_request_read" && (get("repository") !== undefined || get("url") !== undefined))
    return false;
  if (name === "read_issue" || name === "comment_on_issue" || name === "link_issue")
    return (
      get("url") === undefined &&
      typeof get("key") === "string" &&
      /^(?:#?\d+|[A-Za-z][A-Za-z0-9_]*-\d+)$/.test(String(get("key")))
    );
  return true;
};
