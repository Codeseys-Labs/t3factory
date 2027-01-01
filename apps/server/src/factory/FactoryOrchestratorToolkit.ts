import {
  FactoryOrchestratorWorkflowInput,
  FactoryOrchestratorRepositoryInput,
  FactoryOrchestratorRelationshipInput,
  FactoryOrchestratorOpinionInput,
} from "@t3tools/contracts/factory";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as McpSchema from "effect/ai/McpSchema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Schema from "effect/Schema";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as Invocation from "../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProjectStoreV2 } from "../orchestration-v2/ProjectStore.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ProcessRunner } from "../processRunner.ts";
import { TextGenerators } from "../textGeneration/TextGenerators.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { Workflows } from "../workflows/Workflows.ts";
import * as Operations from "./FactoryOrchestratorOperations.ts";

const common = {
  failure: OrchestratorMcpFailure,
  success: Schema.Unknown,
  failureMode: "return" as const,
};
const base = [Invocation.McpInvocationContext, ThreadManagementService] as const;
export const toolkit = Toolkit.make(
  Tool.make("factory_workflow", {
    ...common,
    parameters: FactoryOrchestratorWorkflowInput,
    description:
      "Operate Factory workflows in your bound project. instructions returns the Orchestrator skill and project ID. list, show and questions inspect runs. signal answers an open question as this thread. start takes workflow, input and a stable key. store reads a Factory key. store_set and store_delete may only tighten approval and path gates. resume, cancel and withdraw address a runId.",
    dependencies: [
      ...base,
      Workflows,
      SqlClient.SqlClient,
      Path.Path,
      FileSystem.FileSystem,
      ServerConfig,
    ],
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("factory_opinion", {
    ...common,
    parameters: FactoryOrchestratorOpinionInput,
    description:
      "Ask an independent text-only model to review supplied evidence. Omit arguments to list configured generators, pass instanceId to list models, then pass instanceId, model and question. The reviewer receives only your question and has no workspace or tools.",
    dependencies: [...base, TextGenerators, ServerSettingsService],
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("factory_repository", {
    ...common,
    parameters: FactoryOrchestratorRepositoryInput,
    description:
      "Read the bound project checkout, or a project thread's worktree by threadId. status includes ahead/behind when tracked. log and branches show recent history and refs. diff compares full base and head commit IDs. file reads a repository-relative path at the full head commit ID.",
    dependencies: [...base, ProjectionStoreV2, ProjectStoreV2, ProcessRunner],
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
  Tool.make("factory_issue_relationship", {
    ...common,
    parameters: FactoryOrchestratorRelationshipInput,
    description:
      "Manage relationships on the bound checkout's GitHub origin. parent adds related as a child of issue. blocker makes issue blocked by related. children and blockers read back the corresponding URLs.",
    dependencies: [...base, ProjectionStoreV2, ProjectStoreV2, ProcessRunner],
  }).annotate(McpSchema.EnabledWhen, Invocation.hiddenFromOutsideClients),
);
export const handlers = McpToolAccess.toLayer(toolkit, {
  factory_workflow: McpToolAccess.actsAsCaller(Operations.workflow),
  factory_opinion: McpToolAccess.actsAsCaller(Operations.opinion),
  factory_repository: McpToolAccess.readsAsCaller(Operations.repository),
  factory_issue_relationship: McpToolAccess.actsAsCaller(Operations.relationship),
});
