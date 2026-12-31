import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerLifecycleWelcomePayload } from "@t3tools/contracts/server";

export const DEFAULT_HOME = "work";

interface HomeEnvironment {
  readonly id: EnvironmentId;
  readonly primary: boolean;
  readonly enabled: boolean;
  readonly phase: EnvironmentConnectionPhase;
  readonly workflowsEnabled: boolean | undefined;
}

/**
 * A server started in a project folder opens that folder's thread from the home path when its
 * welcome arrives. `thread` leaves the home path to it, and `pending` waits to learn which it
 * is, so the two never race.
 */
export type HomeBootstrap = "thread" | "none" | "pending";

export function resolveHomeBootstrap(input: {
  /** A welcome already here when home opened was acted on when it arrived. */
  readonly welcomedBeforeVisit: boolean;
  readonly welcome: Pick<
    ServerLifecycleWelcomePayload,
    "bootstrapStatus" | "bootstrapProjectId" | "bootstrapThreadId"
  > | null;
  /** Null when there is no primary server or it is turned off. */
  readonly primaryPhase: EnvironmentConnectionPhase | null;
  /** A connected primary has had its time to send a settled welcome. */
  readonly waitedOut: boolean;
}): HomeBootstrap {
  const { welcome, primaryPhase } = input;
  if (input.welcomedBeforeVisit) return "none";
  if (welcome?.bootstrapProjectId && welcome.bootstrapThreadId) return "thread";
  if (welcome !== null && welcome.bootstrapStatus !== "pending") return "none";
  if (primaryPhase === "connecting") return "pending";
  return primaryPhase === "connected" && !input.waitedOut ? "pending" : "none";
}

export type FactoryHomeTarget =
  | "upstream"
  | "pending"
  /** Work, on this server. Null leaves the choice to Work, which shows the primary. */
  | { readonly work: EnvironmentId | null };

export function resolveFactoryHome(
  preference: "work" | "thread",
  projectCount: number,
  environments: ReadonlyArray<HomeEnvironment> | null,
  bootstrap: HomeBootstrap,
): FactoryHomeTarget {
  if (preference === "thread" || projectCount === 0 || bootstrap === "thread") return "upstream";
  if (environments === null) return "pending";

  let work: EnvironmentId | null | undefined;
  let pending = false;
  let primaryUndecided = false;
  for (const { id, primary, enabled, phase, workflowsEnabled } of environments) {
    if (!enabled) continue;
    // A cached project can arrive before the first connection. Reconnects can last indefinitely.
    if (phase === "connecting" || (phase === "connected" && workflowsEnabled === undefined)) {
      pending = true;
      primaryUndecided ||= primary;
    }
    if (phase !== "connected" || workflowsEnabled !== true) continue;
    if (primary) work = null;
    else if (work === undefined) work = id;
  }
  // Work shows the primary unless told otherwise, so another server is named only once the
  // primary is known to have workflows off.
  if (work !== undefined && !primaryUndecided) {
    return bootstrap === "pending" ? "pending" : { work };
  }
  return pending ? "pending" : "upstream";
}
