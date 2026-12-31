import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HttpRouter from "effect/http/HttpRouter";
import { layerTest as settingsLayer } from "../serverSettings.ts";
import { layerTest as configLayer } from "../config.ts";
import { layerBrowserApiCors } from "../http.ts";
import { LaunchNotices } from "../mcp/LaunchNotices.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { McpSessionRegistry } from "../mcp/McpSessionRegistry.ts";
import { MilestoneHub } from "../milestones/MilestoneHub.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProcessRunner } from "../processRunner.ts";
import { TextGenerators } from "../textGeneration/TextGenerators.ts";
import * as FactoryTools from "./FactoryOrchestratorToolkit.ts";
import { AssetSigner } from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { HomeWidgetService } from "../homeWidgets.ts";
import { GitManager } from "../git/GitManager.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { PreviewAutomationBroker } from "../mcp/PreviewAutomationBroker.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import { PullRequestSyncReactor } from "../orchestration-v2/PullRequestSyncReactor.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadIssueService } from "../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { IssueService } from "../issue/IssueService.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { FeedbackStore } from "../feedback/FeedbackStore.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { DocumentText } from "../provider/DocumentText.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";

import { HandoffImport } from "../peer/handoff/HandoffImport.ts";
import { McpSignIn } from "../mcpApps/McpSignIn.ts";
import { ThreadHandoff } from "../peer/handoff/ThreadHandoff.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { layer as threadViewersLayer } from "../orchestration-v2/ThreadViewers.ts";
import { WorkspaceFolders } from "../workspace/WorkspaceFolders.ts";

const registrationServices = Layer.mergeAll(
  // oxlint-disable t3code/no-mock-soup-in-tests -- The existing MCP registration test supplies inert dependencies for unrelated tools while exercising the production HTTP layer.
  Layer.mock(HandoffImport)({}),
  Layer.mock(McpSignIn)({}),
  Layer.succeed(LaunchNotices, { watch: () => Effect.void }),
  Layer.mock(ThreadHandoff)({}),
  Layer.mock(ThreadImportService)({}),
  threadViewersLayer,
  Layer.mock(WorkspaceFolders)({}),
  Layer.mock(AnalyticsService)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(HostResources)({}),
  Layer.mock(TaskFolders)({}),
  Layer.mock(IssueService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(McpProviderSessions)({
    toolResultEpoch: () => Effect.succeed(0),
    recordToolResult: () => Effect.void,
  }),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(Workflows)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({
    servesProject: () => Effect.succeed(true),
    pollsChecks: () => false,
  }),
  Layer.mock(PullRequestSyncReactor)({}),
  Layer.mock(HomeWidgetService)({}),
  Layer.mock(GitManager)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(SecretRequests)({}),
  Layer.mock(FeedbackStore)({}),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(ThreadIssueService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
  // oxlint-enable t3code/no-mock-soup-in-tests
);

const project = ProjectId.make("project");
const thread = ThreadId.make("thread");
const scope: McpInvocationScope = {
  environmentId: EnvironmentId.make("env"),
  issuedAt: 0,
  requestNamespace: "test",
  capabilities: new Set(["orchestration"]),
  thread: {
    threadId: thread,
    providerInstanceId: ProviderInstanceId.make("claude"),
    providerSessionId: "session",
  },
  client: undefined,
  workflows: true,
};
const database = NodeSqliteClient.layer({ filename: ":memory:" }).pipe(
  Layer.provideMerge(NodeServices.layer),
);
it.effect(
  "the production MCP layer registers Factory handlers and resolves access on each request",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE workflow_store (key TEXT PRIMARY KEY,value_json TEXT)`;
      yield* sql`INSERT INTO workflow_store VALUES ('factory/v1/orchestrator/project','{"threadId":"thread"}')`;
      const layer = McpHttpServer.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            registrationServices,
            Layer.succeed(SqlClient.SqlClient, sql),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Resolve the fixture scope without creating a real client session.
            Layer.mock(McpSessionRegistry)({
              resolve: () => Effect.succeed({ ...scope, thread: scope.thread! }),
            }),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Provide only the thread needed for the access check.
            Layer.mock(ProjectionStoreV2)({
              getThreadShell: () =>
                Effect.succeed({ projectId: project, worktreePath: "/fixture" } as NonNullable<
                  Effect.Success<ReturnType<ProjectionStoreV2["Service"]["getThreadShell"]>>
                >),
            }),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- The MCP registration path must not read live projects.
            Layer.mock(ProjectStoreV2)({}),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Intercept tool subprocesses in the HTTP fixture.
            Layer.mock(ProcessRunner)({
              run: () =>
                Effect.succeed({
                  code: ChildProcessSpawner.ExitCode(0),
                  stdout: "fixture-commit",
                  stderr: "",
                  timedOut: false,
                  stdoutTruncated: false,
                  stderrTruncated: false,
                  stdoutInvalidUtf8: false,
                  stderrInvalidUtf8: false,
                }),
            }),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Registration must not call a real generator.
            Layer.mock(TextGenerators)({}),
            // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Registration must not deliver milestones.
            Layer.mock(MilestoneHub)({}),
            settingsLayer(),
            layerBrowserApiCors,
          ),
        ),
        Layer.provide(configLayer(process.cwd(), { prefix: "factory-mcp-test-" })),
        Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      );
      const web = HttpRouter.toWebHandler(layer, { disableLogger: true });
      yield* Effect.addFinalizer(() => Effect.promise(() => web.dispose()));
      const post = (method: string, params: unknown, session?: string) =>
        Effect.promise(() =>
          web.handler(
            new Request("http://localhost/mcp", {
              method: "POST",
              headers: {
                accept: "application/json, text/event-stream",
                "content-type": "application/json",
                authorization: "Bearer scoped",
                ...(session
                  ? { "mcp-session-id": session, "mcp-protocol-version": "2025-06-18" }
                  : {}),
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: session ? 2 : 1, method, params }),
            }),
          ),
        );
      const initialized = yield* post("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "test", version: "1" },
      });
      const session = initialized.headers.get("mcp-session-id");
      expect(initialized.status, yield* Effect.promise(() => initialized.text())).toBe(200);
      expect(session).toBeTruthy();
      const call = (name: string, args: unknown = {}) =>
        post("tools/call", { name, arguments: args }, session!).pipe(
          Effect.flatMap((res) => Effect.promise(() => res.text())),
        );
      const listed = () =>
        post("tools/list", {}, session!).pipe(
          Effect.flatMap((r) => Effect.promise(() => r.text())),
        );
      const bound = yield* listed();
      for (const name of Object.keys(FactoryTools.toolkit.tools))
        expect(bound).toContain(`"name":"${name}"`);
      expect(bound).not.toContain('"name":"delegate_task"');
      expect(yield* call("factory_repository", { action: "log", threadId: thread })).toContain(
        "fixture-commit",
      );
      expect(yield* call("delegate_task")).toContain("outside the bound Factory Orchestrator");
      yield* sql`ALTER TABLE workflow_store RENAME TO offline`;
      expect((yield* post("tools/list", {}, session!)).status).toBe(503);
      yield* sql`ALTER TABLE offline RENAME TO workflow_store`;
      expect(yield* listed()).toContain('"name":"factory_workflow"');
      yield* sql`DELETE FROM workflow_store`;
      const ordinary = yield* listed();
      expect(ordinary).toContain('"name":"delegate_task"');
      expect(ordinary).not.toContain('"name":"factory_');
      expect(yield* call("factory_workflow")).toContain("outside the bound Factory Orchestrator");
      expect(yield* call("tool_search", { query: "factory_workflow" })).toContain('"tools":[]');
    }).pipe(Effect.provide(database)),
);
