import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { CommandId, EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import type { FactoryTaskSummary } from "@t3tools/contracts/factory";
import type { WorkflowQuestion, WorkflowRun } from "@t3tools/contracts/workflow";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { part, plural, Plural, T, useGT, Var } from "gt-react";
import { BotIcon, KanbanIcon, NetworkIcon, PlusIcon, RssIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { isElectron } from "~/env";
import { useComposerDraftStore } from "../composerDraftStore";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveProjectDefaultProviderModelSelection } from "../providerInstances";
import { useAtomCommand } from "../state/use-atom-command";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn, newThreadId } from "../lib/utils";
import { useProjects } from "../state/entities";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../state/environments";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment, environmentServerConfigsAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { SidebarInset } from "../components/ui/sidebar";
import { Switch } from "../components/ui/switch";
import { toastManager } from "../components/ui/toast";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useWorkflowEnvironmentIds } from "../components/workflows/useWorkflowEnvironmentIds";
import { useRememberWorkEnvironment } from "./FactoryWorkSidebarItem";
import { NewTaskDialog } from "./NewTaskDialog";
import { orchestratorPrompt } from "./orchestratorPrompt.logic";
import { ProxyDialog } from "./ProxyDialog";
import { SignalsDialog } from "./SignalsDialog";
import { pendingTotal } from "./signals.logic";
import {
  createFactoryTask,
  createOrchestratorThread,
  setFactoryOrchestrator,
  factoryProxyStatus,
  factorySignalsList,
  factoryTasksLive,
  workTriage,
} from "./state";
import { TaskPanel } from "./TaskPanel";
import { useHomePreference } from "./useHomePreference";
import { focusAttention, WorkBoard, WorkNeedsYou } from "./WorkBoard";
import {
  type AttentionItem,
  deriveWorkCards,
  filterWorkCards,
  selectAttentionItems,
} from "./workBoard.logic";
import { nextAttentionFocus } from "./workDetail.logic";
import { WorkGraph } from "./WorkGraph";
import { WorkList } from "./WorkList";

export type WorkView = "board" | "list" | "graph";

export interface WorkSearch {
  readonly env?: string;
  readonly view?: WorkView;
  /** A project id, or `none` for the tasks that have no project. */
  readonly project?: string;
  readonly task?: string;
}

const NO_PROJECT = "none";
const EVERY_PROJECT = "";
const NO_TASKS: ReadonlyArray<FactoryTaskSummary> = [];
const NO_RUNS: ReadonlyArray<WorkflowRun> = [];
const NO_QUESTIONS: ReadonlyArray<WorkflowQuestion> = [];

function WorkEmpty({
  title,
  description,
}: {
  readonly title: string;
  readonly description: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <KanbanIcon />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    </div>
  );
}

/** One environment's tasks across all its projects, as a board, list or graph, beside the open task. */
export function WorkPage() {
  const search = useSearch({ from: "/_chat/work" });
  const navigate = useNavigate();
  const gt = useGT();
  const createThread = useAtomCommand(createOrchestratorThread);
  const bind = useAtomCommand(setFactoryOrchestrator);
  const serverConfigs = useAtomValue(environmentServerConfigsAtom);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connectedIds = useConnectedEnvironmentIds();
  const { environments } = useEnvironments();
  const workflowIds = useWorkflowEnvironmentIds();
  const connected = environments.filter((environment) =>
    connectedIds.includes(environment.environmentId),
  );
  const asked = search.env === undefined ? null : EnvironmentId.make(search.env);
  // An environment the address names is kept while it is away: its tasks mean nothing on another.
  const environmentId =
    asked !== null
      ? (connected.find((environment) => environment.environmentId === asked)?.environmentId ??
        null)
      : (connected.find((environment) => environment.environmentId === primaryEnvironmentId)
          ?.environmentId ??
        connected[0]?.environmentId ??
        null);
  const away =
    asked !== null && environmentId === null
      ? (environments.find((environment) => environment.environmentId === asked)?.label ?? asked)
      : null;
  const live = useEnvironmentQuery(
    environmentId === null ? null : factoryTasksLive({ environmentId, input: {} }),
  );
  useRememberWorkEnvironment(environmentId);
  const workflowsOn = environmentId !== null && workflowIds.includes(environmentId);
  const workflows = useEnvironmentQuery(
    environmentId !== null && workflowIds.includes(environmentId)
      ? serverEnvironment.workflowsLive({ environmentId, input: {} })
      : null,
  );
  const allProjects = useProjects();
  const projects = allProjects.filter((project) => project.environmentId === environmentId);
  const canBind = useAtomValue(setFactoryOrchestrator.permissionAtom(environmentId));
  const canCreate = useAtomValue(createFactoryTask.permissionAtom(environmentId));
  // The environment New task was opened on: the dialog stays on it whatever the page shows.
  const [creatingOn, setCreatingOn] = useState<EnvironmentId | null>(null);
  // The environment Signals was opened on, kept the same way.
  const [signalsOn, setSignalsOn] = useState<EnvironmentId | null>(null);
  // An older server has no such method: the call fails and the page offers no Signals. The button
  // follows the latest answer, so a server that loses the method loses the button too.
  const signals = useEnvironmentQuery(
    environmentId === null
      ? null
      : factorySignalsList({ environmentId, input: { view: "pending" } }),
  );
  const signalsList = signals.isSuccess ? signals.data : null;
  const waitingSignals = signalsList === null ? 0 : pendingTotal(signalsList);
  const [proxyOn, setProxyOn] = useState<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly opener: HTMLButtonElement;
  } | null>(null);
  const work = useRef<HTMLElement>(null);
  const workHeading = useRef<HTMLHeadingElement>(null);
  const proxy = useEnvironmentQuery(
    environmentId === null ? null : factoryProxyStatus({ environmentId, input: {} }),
  );
  const [text, setText] = useState("");
  const [rollUp, setRollUp] = useState(false);
  const [home, setHome] = useHomePreference();
  // The Needs you item the open panel came from, here or in the palette, to bring focus back to.
  const triage = useAtomValue(workTriage);
  const setTriage = useAtomSet(workTriage);

  const pinned = environmentId ?? search.env;
  const env = pinned === undefined ? {} : { env: pinned };
  const view = search.view ?? "board";
  const shown = {
    view,
    project: search.project ?? null,
    task: search.task ?? null,
  };
  const searchFor = (next: typeof shown): WorkSearch => ({
    ...env,
    ...(next.view === "board" ? {} : { view: next.view }),
    ...(next.project === null ? {} : { project: next.project }),
    ...(next.task === null ? {} : { task: next.task }),
  });
  const show = (next: typeof shown) =>
    void navigate({ to: "/work", search: searchFor(next), replace: true });
  const openRun = (runId: string) =>
    void navigate({ to: "/workflows", search: { ...env, run: runId } });
  // Cards are memoised on what they show, so the handler they hold keeps one identity.
  const openTask = useStableCallback((taskId: string) => {
    setTriage(null);
    show({ ...shown, task: taskId });
  });

  const snapshot = live.data;
  // A failing or switched-off workflows list leaves the board as the tasks say.
  const runsSnapshot = workflows.error === null ? workflows.data : null;
  const runsPending = workflowsOn && workflows.error === null && workflows.data === null;
  const runs = runsSnapshot?.runs ?? NO_RUNS;
  const questions = runsSnapshot?.questions ?? NO_QUESTIONS;
  const tasks = snapshot?.tasks ?? NO_TASKS;
  // Rolling up needs every child: a cut-off or unreadable list could be missing some.
  const complete = snapshot !== null && !snapshot.truncated && snapshot.damaged === 0;
  const cards = deriveWorkCards({ tasks, runs, questions, rollUpParents: rollUp && complete });
  const projectFilter =
    search.project === undefined
      ? undefined
      : search.project === NO_PROJECT
        ? null
        : search.project;
  const query = text.trim();
  const visible = filterWorkCards(cards, {
    ...(projectFilter === undefined ? {} : { projectId: projectFilter }),
    ...(query === "" ? {} : { text: query }),
  });
  const attention = selectAttentionItems({ cards: visible, runs, questions });
  const projectNames: ReadonlyMap<string, string> = new Map(
    projects.map((project) => [project.id, project.title] as const),
  );
  const ready = environmentId !== null && live.error === null && snapshot !== null;
  const openTaskId = environmentId === null || live.error !== null ? null : shown.task;
  const panelOpen = openTaskId !== null;
  // Prerequisites read each task's own column, as blockers do, not the one rolled up from children.
  const relationCards =
    rollUp && complete && openTaskId !== null ? deriveWorkCards({ tasks, runs, questions }) : cards;
  const openAttention = useStableCallback((item: AttentionItem) => {
    if (environmentId !== null) {
      setTriage({
        environmentId,
        taskId: item.taskId,
        key: item.key,
        keys: attention.map((entry) => entry.key),
      });
    }
    show({ ...shown, task: item.taskId });
  });
  // Closing a panel opened from Needs you returns to that item's row, or the next one still there.
  const returnFocus = useStableCallback((closedTaskId: string) => {
    if (triage === null || triage.taskId !== closedTaskId) return false;
    // The item's panel is gone, whatever replaced it, so the item no longer steers focus.
    setTriage(null);
    if (triage.environmentId !== environmentId || openTaskId !== null) return false;
    return focusAttention(
      nextAttentionFocus(
        triage.keys,
        attention.map((item) => item.key),
        triage.key,
      ),
    );
  });
  const listedProject =
    projectFilter === undefined || projectFilter === null
      ? null
      : (projects.find((project) => project.id === projectFilter) ?? null);
  const binding = snapshot?.orchestrators.find((entry) => entry.projectId === listedProject?.id);
  const openOrchestrator = async (projectId: ProjectId) => {
    if (environmentId === null) return;
    let threadId = binding?.threadId;
    if (threadId === undefined) {
      const server = serverConfigs.get(environmentId);
      if (!server || !canBind) return;
      const defaults = resolveProjectSettings(server.settings, projectId, listedProject).settings;
      const modelSelection =
        defaults.defaultModelSelection ??
        resolveProjectDefaultProviderModelSelection(server.providers, server.settings, projectId);
      if (!modelSelection) {
        toastManager.add({ type: "error", title: gt`Choose a model for this project first.` });
        return;
      }
      threadId = newThreadId();
      const created = await createThread({
        environmentId,
        input: {
          type: "thread.create",
          commandId: CommandId.make(`factory:orchestrator:create:${threadId}`),
          createdBy: "user",
          creationSource: "web",
          threadId,
          projectId,
          title: gt`Orchestrator`,
          modelSelection,
          runtimeMode: defaults.defaultRuntimeMode,
          interactionMode: "default",
          branch: null,
          worktreePath: null,
        },
      });
      if (created._tag !== "Success") return;
      const bound = await bind({
        environmentId,
        input: { projectId, threadId, expectedThreadId: null },
      });
      if (bound._tag !== "Success") return;
      useComposerDraftStore
        .getState()
        .setPrompt(scopeThreadRef(environmentId, threadId), orchestratorPrompt());
    }
    await navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(environmentId, threadId)),
    });
  };
  // Opens a task of the environment a dialog was opened on, which the page may not be showing.
  const openFromDialog = (dialogOn: EnvironmentId, taskId: string) => {
    setCreatingOn(null);
    setSignalsOn(null);
    void navigate({
      to: "/work",
      search: {
        env: dialogOn,
        ...(view === "board" ? {} : { view }),
        ...(dialogOn === environmentId && search.project !== undefined
          ? { project: search.project }
          : {}),
        task: taskId,
      },
      replace: true,
    });
  };

  const notices: Array<{ readonly key: string; readonly body: ReactNode }> = [];
  if (ready && snapshot.damaged > 0) {
    notices.push({
      key: "damaged",
      body: (
        <T>
          <Plural
            n={snapshot.damaged}
            one={
              <>
                <Var>{snapshot.damaged}</Var> task record could not be read.
              </>
            }
          >
            <Var>{snapshot.damaged}</Var> task records could not be read.
          </Plural>
        </T>
      ),
    });
  }
  if (ready && snapshot.truncated) {
    notices.push({ key: "truncated", body: <T>Showing the newest 2,000 tasks.</T> });
  }
  if (ready && !workflowsOn) {
    notices.push({
      key: "workflows",
      body: (
        <T>
          Workflows are off on this server, so tasks cannot start. Turn them on in{" "}
          <Link to="/settings/labs" className="underline underline-offset-2">
            Settings → Labs
          </Link>
          .
        </T>
      ),
    });
  } else if (ready && workflows.error !== null) {
    notices.push({
      key: "workflows",
      body: (
        <T>
          Workflow runs could not load, so cards show no run state. Check workflows in{" "}
          <Link to="/settings/labs" className="underline underline-offset-2">
            Settings → Labs
          </Link>
          .
        </T>
      ),
    });
  } else if (ready && runsPending) {
    notices.push({
      key: "workflows",
      body: <T>Loading workflow runs. Tasks with a run may still change column.</T>,
    });
  }

  const body =
    away !== null ? (
      <WorkEmpty
        title={gt`${{ name: away }} is not connected`}
        description={gt`Its tasks show again when it reconnects. Pick another environment to see its tasks.`}
      />
    ) : environmentId === null ? (
      <WorkEmpty
        title={gt`No environment connected`}
        description={gt`Connect an environment to see its tasks.`}
      />
    ) : live.error !== null ? (
      <WorkEmpty title={gt`This server has no Work support`} description={live.error} />
    ) : snapshot === null ? (
      <p className="p-6 text-sm text-muted-foreground" role="status">
        <T>Loading tasks…</T>
      </p>
    ) : cards.length === 0 ? (
      <WorkEmpty title={gt`No tasks yet`} description={gt`Add the first one with New task.`} />
    ) : view === "list" ? (
      <WorkList
        cards={visible}
        projectNames={projectNames}
        selectedTaskId={openTaskId}
        runsPending={runsPending}
        onOpenTask={openTask}
      />
    ) : view === "graph" ? (
      <WorkGraph
        cards={visible}
        tasks={tasks}
        selectedTaskId={openTaskId}
        runsPending={runsPending}
        onOpenTask={openTask}
      />
    ) : (
      <WorkBoard
        cards={visible}
        projectNames={projectNames}
        selectedTaskId={openTaskId}
        runsPending={runsPending}
        onOpenTask={openTask}
      />
    );

  return (
    <SidebarInset ref={work} className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1">
        {/* Below md there is room for one thing, and an open task is that thing. */}
        <div
          className={cn(
            "min-h-0 min-w-0 flex-1 flex-col bg-background",
            panelOpen ? "hidden md:flex" : "flex",
          )}
        >
          <WorkspacePageHeader
            electron={isElectron}
            reserveNativeControls={!panelOpen}
            className="border-b max-sm:gap-2"
          >
            <WorkspaceBreadcrumb ariaLabel={gt`Work breadcrumb`} className="flex-1">
              <WorkspaceBreadcrumbItem current>
                <h1 ref={workHeading} tabIndex={-1} className="truncate">
                  <T context="page title: the board of tasks">Work</T>
                </h1>
              </WorkspaceBreadcrumbItem>
            </WorkspaceBreadcrumb>
            {(connected.length > 1 && environmentId !== null) ||
            (away !== null && connected.length > 0) ? (
              // The picker gives way first, so the action buttons stay in a narrow header.
              <div className="w-44 min-w-0 shrink">
                <Select
                  value={environmentId ?? asked}
                  onValueChange={(value) => {
                    if (value !== null) {
                      void navigate({ to: "/work", search: { env: value }, replace: true });
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="min-w-0"
                    aria-label={gt({ context: "a T3 Code server to pick" })`Environment`}
                  >
                    <SelectValue>
                      {away ??
                        connected.find((environment) => environment.environmentId === environmentId)
                          ?.label ??
                        environmentId}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {connected.map((environment) => (
                      <SelectItem key={environment.environmentId} value={environment.environmentId}>
                        {environment.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
            {signalsList === null || environmentId === null ? null : (
              <Button
                size="sm"
                variant="outline"
                aria-label={
                  waitingSignals > 0
                    ? gt`${plural({ n: waitingSignals }, { one: part`Signals, ${{ n: waitingSignals }} item waiting`, other: part`Signals, ${{ n: waitingSignals }} items waiting` })}`
                    : undefined
                }
                onClick={() => setSignalsOn(environmentId)}
              >
                <RssIcon />
                <span className="max-sm:sr-only">
                  <T context="opens the items found in followed feeds">Signals</T>
                </span>
                {waitingSignals > 0 ? (
                  <Badge aria-hidden size="sm">
                    {waitingSignals}
                  </Badge>
                ) : null}
              </Button>
            )}
            {environmentId === null || !proxy.isSuccess ? null : (
              <Button
                key={environmentId}
                variant="outline"
                size="sm"
                aria-haspopup="dialog"
                onClick={(event) =>
                  setProxyOn({
                    environmentId,
                    opener: event.currentTarget,
                    label:
                      connected.find((environment) => environment.environmentId === environmentId)
                        ?.label ?? environmentId,
                  })
                }
              >
                <NetworkIcon aria-hidden />
                <span className="max-sm:sr-only">
                  <T context="button: opens the CLIProxyAPI proxy of this server">Model proxy</T>
                </span>
              </Button>
            )}
            <Button
              size="sm"
              disabled={!ready || !canCreate}
              onClick={() => setCreatingOn(environmentId)}
            >
              <PlusIcon aria-hidden />
              <span className="max-sm:sr-only">
                <T>New task</T>
              </span>
            </Button>
          </WorkspacePageHeader>
          {ready ? (
            <WorkNeedsYou
              items={attention}
              held={
                triage !== null &&
                triage.environmentId === environmentId &&
                (openTaskId === null || openTaskId === triage.taskId)
              }
              onOpenItem={openAttention}
              onOpenRun={openRun}
            />
          ) : null}
          {ready ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2">
              <ToggleGroup
                aria-label={gt`Show tasks as`}
                value={[view]}
                onValueChange={(next) => {
                  const value = next[0];
                  if (value === "board" || value === "list" || value === "graph") {
                    show({ ...shown, view: value });
                  }
                }}
              >
                <Toggle value="board">
                  <T context="show the tasks as a board of columns">Board</T>
                </Toggle>
                <Toggle value="list">
                  <T context="show the tasks as a list of rows">List</T>
                </Toggle>
                <Toggle value="graph">
                  <T context="show the tasks as a graph of what blocks what">Graph</T>
                </Toggle>
              </ToggleGroup>
              <div className="w-48 shrink-0">
                <Select
                  value={search.project ?? EVERY_PROJECT}
                  onValueChange={(value) =>
                    show({
                      ...shown,
                      project: value === null || value === EVERY_PROJECT ? null : value,
                    })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={gt({ context: "picker that filters tasks by project" })`Project`}
                  >
                    <SelectValue>
                      {projectFilter === undefined
                        ? gt`All projects`
                        : projectFilter === null
                          ? gt`No project`
                          : (listedProject?.title ?? projectFilter)}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={EVERY_PROJECT}>
                      <T>All projects</T>
                    </SelectItem>
                    <SelectItem value={NO_PROJECT}>
                      <T>No project</T>
                    </SelectItem>
                    {projects.map((project) => (
                      <SelectItem key={project.id} value={project.id}>
                        {project.title}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <div className="min-w-40 flex-1 sm:max-w-72">
                <Input
                  type="search"
                  size="sm"
                  value={text}
                  placeholder={gt`Filter by title or T-number`}
                  aria-label={gt`Filter tasks`}
                  onChange={(event) => setText(event.currentTarget.value)}
                />
              </div>
              <Label>
                <Switch
                  size="sm"
                  checked={rollUp && complete}
                  disabled={!complete}
                  onCheckedChange={(checked) => setRollUp(checked)}
                />
                <T context="view setting: show a parent task in the column its subtasks add up to">
                  Roll up parents
                </T>
              </Label>
              <Label>
                <Switch
                  size="sm"
                  checked={home === "work"}
                  onCheckedChange={(checked) => setHome(checked ? "work" : "thread")}
                />
                {gt`Start on the Work board`}
              </Label>
              {listedProject === null ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!binding && (!canBind || snapshot === undefined)}
                  onClick={() => void openOrchestrator(listedProject.id)}
                >
                  <BotIcon />
                  <T context="opens the agent thread that runs this project's tasks">
                    Orchestrator
                  </T>
                </Button>
              )}
              {binding && canBind && environmentId ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void bind({
                      environmentId,
                      input: {
                        projectId: binding.projectId,
                        threadId: null,
                        expectedThreadId: binding.threadId,
                      },
                    })
                  }
                >
                  {gt`Unbind Orchestrator`}
                </Button>
              ) : null}
            </div>
          ) : null}
          {notices.map((notice) => (
            <p
              key={notice.key}
              role="status"
              className="shrink-0 border-b px-4 py-1.5 text-xs text-muted-foreground"
            >
              {notice.body}
            </p>
          ))}
          {body}
        </div>
        {environmentId === null || openTaskId === null ? null : (
          <aside
            aria-label={gt({ context: "the open task beside the board" })`Task`}
            className="min-h-0 w-full max-w-full shrink-0 bg-background md:w-104 md:border-s"
          >
            <TaskPanel
              key={`${environmentId}:${openTaskId}`}
              environmentId={environmentId}
              taskId={openTaskId}
              card={cards.find((card) => card.task.id === openTaskId) ?? null}
              cards={relationCards}
              tasks={tasks}
              runs={runs}
              questions={questions}
              taskSearch={(taskId) => searchFor({ ...shown, task: taskId })}
              onOpenTask={openTask}
              onOpenRun={openRun}
              returnFocus={returnFocus}
              onClose={() => show({ ...shown, task: null })}
            />
          </aside>
        )}
      </div>
      {creatingOn === null ? null : (
        <NewTaskDialog
          environmentId={creatingOn}
          environmentLabel={
            environments.find((environment) => environment.environmentId === creatingOn)?.label ??
            creatingOn
          }
          connected={connectedIds.includes(creatingOn)}
          projects={allProjects.filter(
            (project) => project.environmentId === creatingOn && !project.archivedAt,
          )}
          projectId={creatingOn === environmentId ? (listedProject?.id ?? null) : null}
          onClose={() => setCreatingOn(null)}
          onOpenTask={(taskId) => openFromDialog(creatingOn, taskId)}
        />
      )}
      {signalsOn === null ? null : (
        <SignalsDialog
          key={signalsOn}
          environmentId={signalsOn}
          projects={allProjects.filter((project) => project.environmentId === signalsOn)}
          projectId={signalsOn === environmentId ? (listedProject?.id ?? null) : null}
          workflowsOn={workflowIds.includes(signalsOn)}
          onClose={() => setSignalsOn(null)}
          onOpenTask={(taskId) => openFromDialog(signalsOn, taskId)}
        />
      )}
      {proxyOn === null ? null : (
        <ProxyDialog
          key={proxyOn.environmentId}
          environmentId={proxyOn.environmentId}
          environmentLabel={proxyOn.label}
          connected={connectedIds.includes(proxyOn.environmentId)}
          finalFocus={() => {
            const opener = proxyOn.opener;
            if (opener.isConnected && opener.getClientRects().length > 0) return opener;
            const controls = work.current?.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled):not([aria-disabled='true'])",
            );
            for (const control of controls ?? []) {
              if (control.getClientRects().length > 0) return control;
            }
            return workHeading.current;
          }}
          onClose={() => setProxyOn(null)}
        />
      )}
    </SidebarInset>
  );
}
