import type { ProjectId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { FactoryTaskError } from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";

const stopFirst = () =>
  new FactoryTaskError({
    reason: "conflict",
    message: "Stop the thread and its background work before making it the Orchestrator.",
  });

export const makeBindingCheck = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const manager = Option.getOrUndefined(yield* Effect.serviceOption(ProviderSessionManagerV2));

  const check = Effect.fn("FactoryOrchestrator.checkIdle")(
    function* (project: ProjectId, thread: ThreadId) {
      const [candidate] = yield* sql<{ project_id: string; busy: number }>`
      SELECT project_id,
        EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE thread_id = ${thread}
                AND status IN ('queued','preparing','starting','running','waiting'))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${thread}
                   AND (status = 'active' OR json_array_length(payload_json,'$.pendingBackgroundTasks') > 0))
        OR EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items WHERE thread_id = ${thread}
                   AND type IN ('command_execution','dynamic_tool','subagent') AND status IN ('pending','running','waiting')) AS busy
      FROM orchestration_v2_projection_threads WHERE thread_id = ${thread} AND deleted_at IS NULL`;
      if (candidate?.project_id !== project)
        return yield* new FactoryTaskError({
          reason: "invalid",
          message: "Choose an existing thread in this project.",
        });
      if (candidate.busy) return yield* stopFirst();
      const sessions = yield* sql<{
        provider_session_id: ProviderSessionId;
        driver: string | null;
      }>`
      SELECT provider_session_id, driver FROM orchestration_v2_projection_provider_sessions
      WHERE thread_id = ${thread} OR provider_session_id IN (
        SELECT provider_session_id FROM orchestration_v2_projection_provider_threads WHERE thread_id = ${thread}
      )`;
      const live: ProviderSessionId[] = [];
      for (const session of sessions) {
        if (!manager) return yield* stopFirst();
        if (!(yield* manager.isLive(session.provider_session_id))) continue;
        // Claude has one thread per process. Leave shared sessions to the normal thread-stop path.
        if (session.driver !== "claudeAgent") return yield* stopFirst();
        live.push(session.provider_session_id);
      }
      return live;
    },
    Effect.mapError((error) => (error._tag === "FactoryTaskError" ? error : stopFirst())),
  );

  const close = Effect.fn("FactoryOrchestrator.closeIdle")(function* (
    ids: ReadonlyArray<ProviderSessionId>,
  ) {
    for (const providerSessionId of ids) {
      if (!manager) return yield* stopFirst();
      const released = yield* manager
        .releaseUnlessBusy({
          providerSessionId,
          ownProviderThreadIds: [],
          throughRunOrdinal: 0,
          reason: "manual_shutdown",
        })
        .pipe(Effect.mapError(stopFirst));
      if (!released && (yield* manager.isLive(providerSessionId))) return yield* stopFirst();
    }
  });
  return { check, close, stopFirst };
});
