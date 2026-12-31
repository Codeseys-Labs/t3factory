import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import * as Queue from "effect/Queue";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { it, expect } from "@effect/vitest";
import {
  ThreadId,
  ProjectId,
  RunId,
  RunAttemptId,
  MessageId,
  NodeId,
  ProviderSessionId,
} from "@t3tools/contracts/baseSchemas";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  ClaudeAgentSdkQueryRunnerError,
  makeClaudeAdapter,
  CLAUDE_DEFAULT_INSTANCE_ID,
  type ClaudeAgentSdkQueryOptions,
} from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import { applyBinding } from "./FactoryOrchestratorPolicy.ts";

const settings = Schema.decodeSync(ClaudeSettings)({});

it.effect("isolates bound Claude turns, continuations and compaction", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "factory-claude-" });
    const path = yield* Path.Path;
    const project = path.join(cwd, "projects", "fixture");
    yield* fileSystem.makeDirectory(project, { recursive: true });
    yield* fileSystem.writeFileString(
      path.join(project, "factory-native.jsonl"),
      '{"type":"assistant","uuid":"00000000-0000-4000-8000-000000000001","parentUuid":null,"sessionId":"factory-native","message":{"role":"assistant","content":[],"stop_reason":"end_turn"}}\n',
    );
    const forks: string[] = [];
    const opens: ClaudeAgentSdkQueryOptions[] = [];
    const closes: number[] = [];
    const queries: Queue.Queue<SDKMessage>[] = [];
    const modelSelection = { instanceId: CLAUDE_DEFAULT_INSTANCE_ID, model: "claude-sonnet-4-6" };
    const adapter = yield* makeClaudeAdapter({
      instanceId: CLAUDE_DEFAULT_INSTANCE_ID,
      settings,
      environment: { CLAUDE_CONFIG_DIR: cwd },
      fileSystem,
      path,
      attachmentsDir: cwd,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      random: yield* SecureRandom.SecureRandom,
      queryRunner: {
        allocateSessionId: Effect.succeed("factory-native"),
        open: ({ options }) =>
          Effect.gen(function* () {
            const index = opens.push(options);
            const frames = yield* Queue.unbounded<SDKMessage>();
            queries.push(frames);
            const ended = yield* Deferred.make<void>();
            return {
              messages: Stream.fromQueue(frames).pipe(Stream.interruptWhen(Deferred.await(ended))),
              close: Deferred.succeed(ended, undefined).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    closes.push(index);
                  }),
                ),
                Effect.asVoid,
              ),
              offer: () => Effect.void,
              setModel: () => Effect.void,
              setPermissionMode: () => Effect.void,
              applyFlagSettings: () => Effect.void,
              renameSession: () => Effect.void,
              backgroundTasks: () => Effect.succeed(false),
              hasListeningServer: Effect.succeed(false),
              mcpServerStatus: Effect.succeed([]),
              readMcpResource: () => Effect.die("unused"),
              callMcpTool: () => Effect.die("unused"),
              mcpAuthenticate: () => Effect.die("unused"),
              mcpSubmitOAuthCallbackUrl: () => Effect.die("unused"),
              reconnectMcpServer: () => Effect.die("unused"),
              listPermissionRules: Effect.die("unused"),
              stopTask: () => Effect.void,
              interrupt: Effect.void,
            };
          }),
        forkSession: ({ sessionId }) => {
          forks.push(sessionId);
          return Effect.fail(
            new ClaudeAgentSdkQueryRunnerError({ method: "forkSession", cause: "stop at fork" }),
          );
        },
        subagentLaunchToolUseId: () => Effect.succeed(null),
        subagentModel: () => Effect.succeed(null),
        assertComplete: Effect.void,
      },
    });
    const threadId = ThreadId.make("factory");
    const ordinary = { cwd, runtimeMode: "full-access", interactionMode: "default" } as const;
    const session = yield* adapter.openSession({
      backgroundCompaction: Effect.succeed(true),
      threadId,
      providerSessionId: ProviderSessionId.make("session"),
      modelSelection,
      runtimePolicy: ordinary,
    });
    const providerThread = yield* session.ensureThread({
      threadId,
      modelSelection,
      runtimePolicy: ordinary,
    });
    const now = yield* DateTime.now;
    const events = yield* session.events.pipe(Stream.toQueue({ capacity: "unbounded" }));
    for (const [i, bound] of [false, true, false].entries()) {
      yield* session.startTurn({
        threadId,
        providerThread,
        modelSelection,
        appThread: {
          id: threadId,
          projectId: ProjectId.make("p"),
          title: "Factory",
          providerInstanceId: CLAUDE_DEFAULT_INSTANCE_ID,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          createdBy: "user",
          creationSource: "web",
          branch: null,
          worktreePath: cwd,
          activeProviderThreadId: providerThread.id,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
        runtimePolicy: applyBinding(ordinary, bound, "claudeAgent"),
        runId: RunId.make("run-" + i),
        attemptId: RunAttemptId.make("attempt-" + i),
        rootNodeId: NodeId.make("node-" + i),
        runOrdinal: i + 1,
        providerTurnOrdinal: i + 1,
        message: {
          messageId: MessageId.make("message-" + i),
          text: "Continue",
          attachments: [],
          createdBy: "agent",
          creationSource: "provider",
        },
      });
      yield* Queue.offer(queries.at(-1)!, {
        type: "result",
        subtype: "success",
        session_id: "factory-native",
        uuid: `00000000-0000-4000-8000-00000000000${i}`,
        num_turns: 1,
        is_error: false,
        terminal_reason: "completed",
        result: "complete",
        stop_reason: "end_turn",
        duration_ms: 1,
        duration_api_ms: 1,
        total_cost_usd: 0,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          output_tokens_details: { thinking_tokens: 0 },
          fallback_credit: null,
          cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          inference_geo: "",
          iterations: [],
          server_tool_use: { web_fetch_requests: 0, web_search_requests: 0 },
          service_tier: "standard",
          speed: "standard",
        },
        modelUsage: {},
        permission_denials: [],
      });
      while (true) {
        const event = yield* Queue.take(events);
        if (event.type === "provider_turn.updated" && event.providerTurn.status === "completed")
          break;
      }
      const before = forks.length;
      const prepare = session.prepareCompaction!({ providerThread, modelSelection });
      if (bound) {
        expect(yield* prepare).toBeNull();
      } else {
        yield* Effect.flip(prepare);
      }
      expect(forks.slice(before)).toEqual(bound ? [] : ["factory-native"]);
    }
    expect(opens.map((o) => o.permissionMode)).toEqual([
      "bypassPermissions",
      "dontAsk",
      "bypassPermissions",
    ]);
    expect(opens[1]).toMatchObject({
      tools: [],
      strictMcpConfig: true,
      allowDangerouslySkipPermissions: false,
      includePartialMessages: true,
    });
    expect(closes).toEqual([1, 2]);
  }).pipe(
    Effect.provide(
      Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
        Layer.provideMerge(NodeCrypto.layer),
      ),
    ),
  ),
);
