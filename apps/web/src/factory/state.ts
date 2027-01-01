import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  type AtomCommandResult,
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  applyFactoryTasksUpdate,
  FACTORY_WS_METHODS,
  type FactoryProxyRefusal,
  type FactoryProxyStatus,
  type FactorySignalCandidate,
  type FactoryTasksSnapshot,
} from "@t3tools/contracts/factory";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useGT, useMessages } from "gt-react";
import { useContext } from "react";

import { toastManager } from "../components/ui/toast";
import { composerDraftHasUserContent, useComposerDraftStore } from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { readThreadTurnItems, useProject } from "../state/entities";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { includesOrchestratorPrompt, orchestratorPrompt } from "./orchestratorPrompt.logic";
import { decisionInput, type SignalDecisionLock, signalDecisionWaits } from "./signals.logic";

export const factoryTasksLive = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:factory:tasks:live",
  tag: FACTORY_WS_METHODS.factoryTasksSubscribe,
  transform: (stream) =>
    stream.pipe(
      Stream.mapAccum(
        (): FactoryTasksSnapshot | undefined => undefined,
        (snapshot, update) => {
          const next = applyFactoryTasksUpdate(snapshot, update);
          return [next, [next]] as const;
        },
      ),
    ),
});

export const factoryTaskDetail = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:factory:tasks:get",
  tag: FACTORY_WS_METHODS.factoryTasksGet,
  // Read again when the task's entry changes, or its latest run or one of that run's parts moves:
  // a run that ends writes only a note, and a part's review round only its record, neither of
  // which changes the entry.
  refreshTrigger: ({ environmentId, input }) => {
    const live = factoryTasksLive({ environmentId, input: {} });
    const config = serverEnvironment.configValueAtom(environmentId);
    const workflows = serverEnvironment.workflowsLive({ environmentId, input: {} });
    return Atom.make((get) => {
      const task = Option.getOrUndefined(AsyncResult.value(get(live)))?.tasks.find(
        (candidate) => candidate.id === input.taskId,
      );
      if (task === undefined) return undefined;
      const runId = task.attempt?.runId ?? null;
      const runs =
        runId === null || get(config)?.settings.workflowsEnabled !== true
          ? []
          : (Option.getOrUndefined(AsyncResult.value(get(workflows)))?.runs ?? []);
      const moved = runs
        .filter((candidate) => candidate.runId === runId || candidate.parentRunId === runId)
        .map((candidate) => `${candidate.runId} ${candidate.status} ${candidate.updatedAt}`)
        .join(" ");
      return `${task.rev} ${task.updatedAt} ${moved}`;
    });
  },
});

export const createFactoryTask = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:tasks:create",
  tag: FACTORY_WS_METHODS.factoryTasksCreate,
});

export const updateFactoryTask = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:tasks:update",
  tag: FACTORY_WS_METHODS.factoryTasksUpdate,
});

export const startFactoryTask = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:tasks:start",
  tag: FACTORY_WS_METHODS.factoryTasksStart,
  // One start of a task at a time, so a double click does not start it twice.
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId, input }) => JSON.stringify([environmentId, input.taskId]),
  },
});

const STATUS_REFRESH_MS = 2000;

const proxyStatusRevision = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`factory:proxy:revision:${environmentId}`)),
);

type ProxyChange =
  | { readonly kind: "pending" }
  | { readonly kind: "answered"; readonly status: FactoryProxyStatus }
  | { readonly kind: "refused"; readonly reason: FactoryProxyRefusal | "permission" };

// Commands and refusals outlive the dialog; an answer is kept only until the live read returns.
export const factoryProxyChange = Atom.family((environmentId: EnvironmentId) =>
  Atom.make<ProxyChange | null>(null).pipe(
    Atom.keepAlive,
    Atom.withLabel(`factory:proxy:change:${environmentId}`),
  ),
);

const proxyStatusQuery = {
  tag: FACTORY_WS_METHODS.factoryProxyStatus,
  refreshTrigger: ({ environmentId }: { readonly environmentId: EnvironmentId }) =>
    proxyStatusRevision(environmentId),
};

export const factoryProxyStatus = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  ...proxyStatusQuery,
  label: "environment-data:factory:proxy:status",
});

export const factoryProxyStatusLive = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  ...proxyStatusQuery,
  label: "environment-data:factory:proxy:status-live",
  refreshIntervalMs: STATUS_REFRESH_MS,
  idleTtlMs: 0,
  onAnswer: ({ environmentId }, _status, registry) =>
    Effect.sync(() => {
      const change = factoryProxyChange(environmentId);
      if (registry.get(change)?.kind === "answered") registry.set(change, null);
    }),
});

const proxyChange = {
  scheduler: createAtomCommandScheduler(),
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId }: { readonly environmentId: EnvironmentId }) => environmentId,
  },
  onSettled: (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
    exit: Exit.Exit<FactoryProxyStatus, unknown>,
  ) =>
    Effect.sync(() => {
      const revision = proxyStatusRevision(environmentId);
      if (exit._tag === "Success") {
        registry.set(factoryProxyChange(environmentId), { kind: "answered", status: exit.value });
      }
      registry.set(revision, registry.get(revision) + 1);
    }),
} as const;

export const installFactoryProxy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  ...proxyChange,
  label: "environment-data:factory:proxy:install",
  tag: FACTORY_WS_METHODS.factoryProxyInstall,
});

export const startFactoryProxy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  ...proxyChange,
  label: "environment-data:factory:proxy:start",
  tag: FACTORY_WS_METHODS.factoryProxyStart,
});

export const stopFactoryProxy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  ...proxyChange,
  label: "environment-data:factory:proxy:stop",
  tag: FACTORY_WS_METHODS.factoryProxyStop,
});

export const uninstallFactoryProxy = createEnvironmentRpcCommand(connectionAtomRuntime, {
  ...proxyChange,
  label: "environment-data:factory:proxy:uninstall",
  tag: FACTORY_WS_METHODS.factoryProxyUninstall,
});

// Moved by every successful feed or decision command of an environment. Both list views read it,
// so one on screen is read again at once and one off screen when it is next shown.
const signalListsRevision = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`factory:signals:revision:${environmentId}`)),
);

/** The followed feeds and one view of their candidates, read again each minute while shown. */
export const factorySignalsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:factory:signals:list",
  tag: FACTORY_WS_METHODS.factorySignalsList,
  refreshIntervalMs: 60_000,
  refreshTrigger: ({ environmentId }) => signalListsRevision(environmentId),
});

// A decision or a feed change moves rows between the views, so both are read again.
const refreshSignalLists = (
  { environmentId }: { readonly environmentId: EnvironmentId },
  registry: AtomRegistry.AtomRegistry,
) =>
  Effect.sync(() => {
    const revision = signalListsRevision(environmentId);
    registry.set(revision, registry.get(revision) + 1);
  });

export const addSignalFeed = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:signals:feeds:add",
  tag: FACTORY_WS_METHODS.factorySignalFeedsAdd,
  onSuccess: refreshSignalLists,
});

export const removeSignalFeed = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:signals:feeds:remove",
  tag: FACTORY_WS_METHODS.factorySignalFeedsRemove,
  onSuccess: refreshSignalLists,
});

/** The key of one candidate's decisions, in the command scheduler and in `signalDecisionLocks`. */
export const signalDecisionKey = (environmentId: EnvironmentId, candidateId: string) =>
  JSON.stringify([environmentId, candidateId]);

// One decision on a candidate at a time, so a double click sends it once.
const signalDecision = {
  mode: "singleFlight",
  key: ({
    environmentId,
    input,
  }: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly candidateId: string };
  }) => signalDecisionKey(environmentId, input.candidateId),
} as const;

export const admitSignal = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:signals:admit",
  tag: FACTORY_WS_METHODS.factorySignalsAdmit,
  concurrency: signalDecision,
  onSuccess: refreshSignalLists,
});

export const dismissSignal = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:signals:dismiss",
  tag: FACTORY_WS_METHODS.factorySignalsDismiss,
  concurrency: signalDecision,
  onSuccess: refreshSignalLists,
});

// Kept alive and outside the dialog: a decision outlives the dialog it was made in, and the dialog
// opened again must not offer the other decision while the first runs or is not yet read back.
export const signalDecisionLocks = Atom.make<ReadonlyMap<string, SignalDecisionLock>>(
  new Map(),
).pipe(Atom.keepAlive, Atom.withLabel("factory:signals:decisions"));

/**
 * Admit and Dismiss of a candidate, one decision at a time whichever is asked: while one runs, or
 * once one succeeded and the list still shows the candidate as it was decided on, another sends
 * nothing and answers null.
 */
export function useSignalDecisions() {
  const registry = useContext(RegistryContext);
  const admit = useAtomCommand(admitSignal, {
    label: "factory signal admit",
    reportFailure: false,
  });
  const dismiss = useAtomCommand(dismissSignal, {
    label: "factory signal dismiss",
    reportFailure: false,
  });
  const decide = async <A, E>(
    environmentId: EnvironmentId,
    candidate: FactorySignalCandidate,
    run: () => Promise<AtomCommandResult<A, E>>,
  ): Promise<AtomCommandResult<A, E> | null> => {
    const key = signalDecisionKey(environmentId, candidate.id);
    const lock = (next: SignalDecisionLock | null) => {
      const locks = new Map(registry.get(signalDecisionLocks));
      if (next === null) locks.delete(key);
      else locks.set(key, next);
      registry.set(signalDecisionLocks, locks);
    };
    if (signalDecisionWaits(registry.get(signalDecisionLocks).get(key), candidate)) return null;
    lock({ phase: "running" });
    const result = await run();
    // A success keeps the buttons waiting until the list shows the candidate as decided.
    lock(
      result._tag === "Success"
        ? { phase: "decided", revision: candidate.revision, state: candidate.state }
        : null,
    );
    return result;
  };
  return {
    admit: (environmentId: EnvironmentId, candidate: FactorySignalCandidate) =>
      decide(environmentId, candidate, () =>
        admit({ environmentId, input: decisionInput(candidate) }),
      ),
    dismiss: (environmentId: EnvironmentId, candidate: FactorySignalCandidate) =>
      decide(environmentId, candidate, () =>
        dismiss({ environmentId, input: decisionInput(candidate) }),
      ),
  };
}

/** The Needs you item a Work panel was opened from, and the item keys then, to return focus to. */
export interface WorkTriage {
  readonly environmentId: EnvironmentId;
  readonly taskId: string;
  readonly key: string;
  readonly keys: ReadonlyArray<string>;
}

// Kept alive: the command palette sets it before Work has mounted to read it.
export const workTriage = Atom.make<WorkTriage | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("factory:work:triage"),
);

export const createOrchestratorThread = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:orchestrator:create-thread",
  tag: ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
});

export const setFactoryOrchestrator = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:factory:orchestrator:set",
  tag: FACTORY_WS_METHODS.factoryOrchestratorSet,
});

// One read when the action runs, so the palette holds no subscription while it is closed. A live
// stream's result stays `waiting`, so the read takes its first value and does not wait for that.
const readTaskSnapshot = (registry: AtomRegistry.AtomRegistry, environmentId: EnvironmentId) => {
  const live = factoryTasksLive({ environmentId, input: {} });
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* AtomRegistry.mount(registry, live);
        return yield* AtomRegistry.getResult(registry, live, { suspendOnWaiting: false });
      }),
    ).pipe(
      Effect.timeout("5 seconds"),
      Effect.orElseSucceed(() => undefined),
    ),
  );
};

/**
 * Makes the open thread its project's Orchestrator and puts the first message in its empty
 * composer, for the command palette. Null while there is no such thread to offer: none open, one
 * in no project, or no permission to set it.
 */
export function useMakeThreadOrchestrator(
  thread:
    | {
        readonly environmentId: EnvironmentId;
        readonly id: ThreadId;
        readonly projectId: ProjectId;
      }
    | null
    | undefined,
): ((unbind?: boolean) => Promise<void>) | null {
  const gt = useGT();
  const m = useMessages();
  const registry = useContext(RegistryContext);
  const project = useProject(
    thread == null ? null : scopeProjectRef(thread.environmentId, thread.projectId),
  );
  const allowed = useAtomValue(
    setFactoryOrchestrator.permissionAtom(thread?.environmentId ?? null),
  );
  const set = useAtomCommand(setFactoryOrchestrator, {
    label: "factory orchestrator set",
    reportFailure: false,
  });
  if (thread == null || project === null || project.isScratch === true || !allowed) return null;
  const { environmentId, id: threadId, projectId } = thread;
  const projectTitle = project.title;
  return async (unbind = false) => {
    if (unbind) {
      const result = await set({
        environmentId,
        input: { projectId, threadId: null, expectedThreadId: threadId },
      });
      if (result._tag !== "Success" && !isAtomCommandInterrupted(result))
        toastManager.add({
          type: "error",
          title: gt`Unbind Orchestrator`,
          description:
            errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
        });
      return;
    }
    // Before the binding changes: a thread that is the Orchestrator already was given its message.
    const before = await readTaskSnapshot(registry, environmentId);
    const wasOrchestrator = before?.orchestrators.some(
      (entry) => entry.projectId === projectId && entry.threadId === threadId,
    );
    const result = await set({ environmentId, input: { projectId, threadId } });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`This thread is now the Orchestrator for ${{ project: projectTitle }}`,
      });
      const target = scopeThreadRef(environmentId, threadId);
      // So was a thread the Work page started. Only the loaded messages are looked at, so a long
      // thread bound late can get the draft a second time; it is a draft, and the person sends it.
      const sent = readThreadTurnItems(target).flatMap(({ item }) =>
        item.type === "user_message" ? [item.text] : [],
      );
      if (wasOrchestrator === true || includesOrchestratorPrompt(sent)) return;
      const { getComposerDraft, setPrompt } = useComposerDraftStore.getState();
      if (!composerDraftHasUserContent(getComposerDraft(target))) {
        setPrompt(target, orchestratorPrompt());
      }
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Could not make this thread the Orchestrator`,
      description:
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`An error occurred.`,
    });
  };
}
