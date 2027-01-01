import { it, expect } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { CommandId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FACTORY_ORCHESTRATOR_REFUSAL } from "@t3tools/contracts/factory";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import { OrchestrationEffectWorkerV2 } from "../orchestration-v2/EffectWorker.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { layerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import { applyBinding } from "./FactoryOrchestratorPolicy.ts";

it.effect(
  "records an unsupported provider refusal before opening a session for first and later turns",
  () => {
    const instanceId = ProviderInstanceId.make("codex");
    const selection = { instanceId, model: "codex" };
    const openSession = vi.fn(() => Effect.die("An unsupported provider must never open"));
    const adapter = {
      instanceId,
      driver: ProviderDriverKind.make("codex"),
      getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
      planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
      openSession,
    } as ProviderAdapter["Service"];
    const policy = applyBinding(
      { cwd: null, runtimeMode: "auto", interactionMode: "default" },
      true,
      "codex",
    );
    const layer = layerWithRegistry(
      {
        name: "factory-bound",
        runtimePolicyOverride: {
          approvalPolicy: policy.approvalPolicy,
          sandboxPolicy: policy.sandboxPolicy,
        },
      },
      layerFromAdapters([adapter]),
      { runEffectWorker: false },
    );
    return Effect.gen(function* () {
      const app = yield* OrchestratorV2;
      const worker = yield* OrchestrationEffectWorkerV2;
      const threadId = ThreadId.make("factory-turn");
      yield* app.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("factory-project"),
        title: "Factory",
        modelSelection: selection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      for (const id of ["first", "later"]) {
        yield* app.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(id),
          threadId,
          messageId: MessageId.make(id),
          text: "Continue",
          attachments: [],
          modelSelection: selection,
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });
        yield* worker.drain();
        const projection = yield* app.getThreadProjection(threadId);
        expect(projection.runs.at(-1)?.status).toBe("failed");
        expect(
          projection.turnItems.some(
            (item) =>
              item.type === "error" && item.failure?.message === FACTORY_ORCHESTRATOR_REFUSAL,
          ),
        ).toBe(true);
        expect(openSession).not.toHaveBeenCalled();
      }
    }).pipe(Effect.provide(layer));
  },
);
