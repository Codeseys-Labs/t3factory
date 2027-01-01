import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import type * as Types from "effect/Types";
import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as McpSchema from "effect/ai/McpSchema";
import { McpInvocationContext, type McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { bindingProjects, inProfile, permitsTool } from "./FactoryOrchestratorPolicy.ts";

export interface FactoryAccess {
  readonly projectId: ProjectId;
  readonly permits: (tool: string, args: unknown) => Effect.Effect<boolean>;
}
// Each authenticated request has its own scope, including when it reuses an MCP session.
const profiles = new WeakMap<McpInvocationScope, FactoryAccess | null>();
export const accessFor = (scope?: McpInvocationScope) => scope && profiles.get(scope);
export const withAccess = (scope: McpInvocationScope, access: FactoryAccess | null) => {
  profiles.set(scope, access);
  return scope;
};

export const makeAccess = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  return Effect.fn("FactoryOrchestrator.access")(function* (scope: McpInvocationScope) {
    const caller = scope.thread;
    if (caller === undefined) return scope;
    const projects = yield* bindingProjects(sql, caller.threadId);
    if (!projects.length) return scope;
    const thread = yield* projections.getThreadShell(caller.threadId);
    if (!thread || projects.length !== 1 || projects[0] !== thread.projectId)
      return withAccess(scope, null);
    const project = thread.projectId;
    const permits = Effect.fn("FactoryOrchestrator.permits")(function* (
      name: string,
      args: unknown,
    ) {
      if (!permitsTool(name, args, project, caller.threadId)) return false;
      if (!args || typeof args !== "object") return true;
      const target: unknown = Reflect.get(args, "threadId");
      if (typeof target === "string" && target !== caller.threadId)
        return (yield* projections.getThreadShell(target as ThreadId))?.projectId === project;
      const schedule: unknown = Reflect.get(args, "schedule");
      if (
        name === "schedule_task" &&
        schedule !== undefined &&
        !(
          typeof schedule === "object" &&
          schedule !== null &&
          Reflect.get(schedule, "type") === "once"
        )
      )
        return false;
      const id: unknown = Reflect.get(args, "scheduledTaskId");
      if (name === "schedule_task" && id !== undefined) {
        if (typeof id !== "string") return false;
        return (
          (yield* sql`SELECT 1 FROM scheduled_tasks WHERE task_id=${id} AND project_id=${project} AND thread_id=${caller.threadId} AND json_extract(schedule_json,'$.type') = 'once'`)
            .length === 1
        );
      }
      return true;
    });
    return withAccess(scope, {
      projectId: project,
      permits: (name: string, args: unknown) =>
        permits(name, args).pipe(Effect.orElseSucceed(() => false)),
    });
  });
});

type AuthenticatedRequest = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  Types.unhandled,
  McpInvocationContext
>;

export const afterAuthentication = Effect.fn("FactoryOrchestrator.afterAuthentication")(function* <
  E,
  R,
  Dependencies,
>(
  makeAuth: Effect.Effect<
    (handle: AuthenticatedRequest) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    never,
    Dependencies
  >,
) {
  const authenticate = yield* makeAuth;
  const resolve = yield* makeAccess;
  return (handle: AuthenticatedRequest) =>
    authenticate(
      McpInvocationContext.pipe(
        Effect.flatMap((scope) =>
          Effect.matchEffect(resolve(scope), {
            onFailure: () => Effect.succeed(HttpServerResponse.empty({ status: 503 })),
            onSuccess: () => handle,
          }),
        ),
      ),
    );
});

export function searchable({ tool }: { readonly tool: { readonly name: string } }) {
  const fiber = Fiber.getCurrent();
  return (
    listing(tool.name, fiber && Context.getOrUndefined(fiber.context, McpInvocationContext)) !==
    false
  );
}

export function listing(name: string, scope?: McpInvocationScope) {
  const access = accessFor(scope);
  if (access !== undefined) return access !== null && inProfile(name);
  return name.startsWith("factory_") ? false : undefined;
}

export const guard = Effect.fn("FactoryOrchestrator.guard")(function* <A, E, R>(
  name: string,
  args: unknown,
  handle: () => Effect.Effect<A, E, R>,
) {
  const scope = Option.getOrUndefined(yield* Effect.serviceOption(McpInvocationContext));
  const access = accessFor(scope);
  if (
    access === null ||
    (access ? !(yield* access.permits(name, args)) : name.startsWith("factory_"))
  )
    return new McpSchema.CallToolResult({
      isError: true,
      content: [
        {
          type: "text",
          text: "This operation is outside the bound Factory Orchestrator's permissions.",
        },
      ],
    });
  return yield* handle();
});
