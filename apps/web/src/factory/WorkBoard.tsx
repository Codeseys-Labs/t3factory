import type { FactoryTaskKind } from "@t3tools/contracts/factory";
import { formatModelSlugName } from "@t3tools/shared/model";
import { type Msg, msg, Plural, T, useGT, useMessages, Var } from "gt-react";
import { memo, useEffect, useId, useRef, useState } from "react";

import { cn } from "../lib/utils";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { ScrollArea } from "../components/ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import {
  type AttentionItem,
  type AttentionKind,
  groupWorkCards,
  WORK_COLUMN_DEFINITIONS,
  WORK_COLUMNS,
  type WorkBadge,
  type WorkCard,
  type WorkColumn,
} from "./workBoard.logic";
import { nextAttentionFocus } from "./workDetail.logic";

export const WORK_COLUMN_LABELS: Record<WorkColumn, string | Msg> = {
  backlog: msg({ context: "work board column: tasks not yet ready" })`Backlog`,
  ready: msg({ context: "work board column: tasks ready to start" })`Ready`,
  doing: msg({ context: "work board column: tasks under way" })`Doing`,
  review: msg({ context: "work board column: tasks in review" })`Review`,
  done: msg({ context: "work board column: finished tasks" })`Done`,
};

const BADGE_LABELS: Record<WorkBadge, string | Msg> = {
  "needs-you": msg({ context: "task badge: its run waits on a person" })`Needs you`,
  failed: msg({ context: "task badge: a step of its run failed and paused it" })`Failed`,
  blocked: msg({ context: "task badge: a task it waits on is not done" })`Blocked`,
  stopped: msg({ context: "task badge: its run was stopped" })`Stopped`,
};

const BADGE_VARIANTS = {
  "needs-you": "warning",
  failed: "error",
  blocked: "secondary",
  stopped: "outline",
} as const satisfies Record<WorkBadge, string>;

export const TASK_KIND_LABELS: Record<FactoryTaskKind, string | Msg> = {
  software: msg({ context: "kind of task: work that changes code" })`Software`,
  knowledge: msg({ context: "kind of task: work that produces a written brief" })`Knowledge`,
  research: msg({ context: "kind of task: work that runs an experiment" })`Research`,
};

const ATTENTION_LABELS: Record<AttentionKind, string | Msg> = {
  "issue-closed": msg("Tracker issue closed"),
  "approve-plan": msg({ context: "a task's plan waits on the user to approve it" })`Approve plan`,
  "approve-merge": msg({
    context: "a task's pull request waits on the user to approve merging it",
  })`Merge`,
  accept: msg({ context: "a task's result waits on the user to accept it" })`Accept`,
  stuck: msg({ context: "a task's review did not pass, so it waits on the user" })`Review stuck`,
  failed: msg({ context: "a failing step paused a task's run" })`Failed`,
  question: msg({ context: "a task's run asks the user something" })`Question`,
};

/** How many cards a column, or rows the list, shows at first and adds each time. */
export const WORK_PAGE_SIZE = 50;

/** How a task is named everywhere: `T-` and its number. */
export const taskNumber = (task: { readonly number: number }) => `T-${task.number}`;

/** Whether two cards show the same thing, so a card re-renders only when its own task changed. */
export const sameWorkCard = (left: WorkCard, right: WorkCard) =>
  left.task.rev === right.task.rev &&
  left.task.updatedAt === right.task.updatedAt &&
  left.task.kind === right.task.kind &&
  left.column === right.column &&
  left.rolledUp === right.rolledUp &&
  left.badges.join() === right.badges.join() &&
  left.run?.status === right.run?.status &&
  left.childCount === right.childCount &&
  left.openBlockers.length === right.openBlockers.length &&
  left.activity === right.activity &&
  left.liveParts === right.liveParts;

/** What a card's run is doing, while nothing on it waits on a person. */
export const shownActivity = (card: WorkCard) =>
  card.badges.some((badge) => badge === "needs-you" || badge === "failed") ? null : card.activity;

export function WorkActivity({ activity }: { readonly activity: WorkCard["activity"] }) {
  if (activity === null) return null;
  return activity === "working" ? (
    <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-info-foreground">
      <span aria-hidden className="size-1.5 rounded-full bg-info" />
      <T context="task status: an agent is at work on it">Working</T>
    </span>
  ) : (
    <span className="shrink-0 text-xs text-muted-foreground">
      <T context="task status: its run waits, and nothing waits on a person">Waiting</T>
    </span>
  );
}

/** A card's column comes from its run until the run list arrives to say otherwise. */
export const waitsOnRun = (card: WorkCard) => card.run === null && card.task.attempt?.runId != null;

export function WorkBadges({
  badges,
  wrap = false,
}: {
  readonly badges: ReadonlyArray<WorkBadge>;
  /** Lets the badges break onto more lines instead of keeping their full width. */
  readonly wrap?: boolean;
}) {
  const m = useMessages();
  if (badges.length === 0) return null;
  return (
    <span className={cn("flex items-center gap-1", wrap ? "min-w-0 flex-wrap" : "shrink-0")}>
      {badges.map((badge) => (
        <Badge key={badge} size="sm" variant={BADGE_VARIANTS[badge]}>
          {m(BADGE_LABELS[badge])}
        </Badge>
      ))}
    </span>
  );
}

/** A chip naming a task's kind, shown for every kind but the default, software. */
export function WorkKind({ kind }: { readonly kind: FactoryTaskKind | undefined }) {
  const m = useMessages();
  if (kind === undefined || kind === "software") return null;
  return (
    <Badge size="sm" variant="outline">
      {m(TASK_KIND_LABELS[kind])}
    </Badge>
  );
}

/** Every item the shown tasks wait on a person for, oldest first, above any of their layouts. */
export function WorkNeedsYou({
  items,
  held,
  onOpenItem,
  onOpenRun,
}: {
  readonly items: ReadonlyArray<AttentionItem>;
  /** Stays shown with no items, so focus has its heading to come back to. */
  readonly held: boolean;
  readonly onOpenItem: (item: AttentionItem) => void;
  readonly onOpenRun: (runId: string) => void;
}) {
  const m = useMessages();
  // The item opened last from here, so "Next item needing me" moves on past it.
  const [lastOpened, setLastOpened] = useState<string | null>(null);
  // Focus is in the strip, so an emptied strip stays for it to land on.
  const [ownsFocus, setOwnsFocus] = useState(false);
  // The row holding focus, and the keys as last shown, to move focus on when that row's item goes.
  const focusedKey = useRef<string | null>(null);
  const shownKeys = useRef<ReadonlyArray<string>>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser drops DOM focus to the page when the focused row's item goes; this moves it to the next row or the heading
  useEffect(() => {
    const before = shownKeys.current;
    const after = items.map((item) => item.key);
    shownKeys.current = after;
    const current = focusedKey.current;
    if (current === null || after.includes(current)) return;
    const active = document.activeElement;
    if (active !== null && active !== document.body) {
      focusedKey.current = null;
      return;
    }
    const next = nextAttentionFocus(before, after, current);
    focusedKey.current = next;
    focusAttention(next);
  }, [items]);
  if (items.length === 0 && !held && !ownsFocus) return null;
  const open = (item: AttentionItem) => {
    setLastOpened(item.key);
    onOpenItem(item);
  };
  const next =
    items.length === 0
      ? null
      : items[(items.findIndex((item) => item.key === lastOpened) + 1) % items.length]!;
  return (
    <section
      className="shrink-0 border-b"
      onFocus={() => setOwnsFocus(true)}
      onBlur={(event) => {
        const to = event.relatedTarget;
        if (to instanceof Node && event.currentTarget.contains(to)) return;
        // Another window took focus; it comes back here.
        if (to === null && !document.hasFocus()) return;
        setOwnsFocus(false);
        // Toward nothing can be a focused row whose item went; the effect needs its key.
        if (to !== null) focusedKey.current = null;
      }}
    >
      <div className="flex items-center gap-2 px-4 pt-2 pb-1">
        <h2
          data-work-attention-heading
          tabIndex={-1}
          className="flex min-w-0 flex-1 items-center gap-2 text-xs font-medium text-muted-foreground outline-none"
          onFocus={() => {
            focusedKey.current = null;
          }}
        >
          <T context="the items whose tasks wait on the user">Needs you</T>
          <span className="tabular-nums">{items.length}</span>
        </h2>
        {next === null ? null : (
          <Button
            size="xs"
            variant="outline"
            onFocus={() => {
              focusedKey.current = null;
            }}
            onClick={() => open(next)}
          >
            <T>Next item needing me</T>
          </Button>
        )}
      </div>
      {items.length === 0 ? (
        <p className="px-4 pb-2 text-xs text-muted-foreground">
          <T>Nothing needs you now.</T>
        </p>
      ) : (
        <ul className="flex max-h-72 flex-col sm:max-h-36 gap-1 overflow-y-auto px-4 pb-2">
          {items.map((item) => (
            <li
              key={item.key}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center justify-items-start gap-2 text-sm sm:flex"
              onFocus={() => {
                focusedKey.current = item.key;
              }}
            >
              <Badge size="sm" variant={item.kind === "failed" ? "error" : "warning"}>
                {m(ATTENTION_LABELS[item.kind])}
              </Badge>
              <button
                type="button"
                data-work-attention={item.key}
                className="order-last col-span-2 flex min-w-0 flex-1 cursor-pointer flex-wrap items-center gap-2 rounded-sm sm:order-none sm:flex-nowrap text-left hover:underline focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:outline-none focus-visible:ring-inset"
                onClick={() => open(item)}
              >
                <span className="min-w-0 max-w-full wrap-anywhere font-mono text-xs text-muted-foreground sm:max-w-none sm:shrink-0 sm:wrap-normal">
                  {taskNumber({ number: item.taskNumber })}
                </span>
                <span className="min-w-0 basis-full wrap-anywhere sm:max-w-64 sm:basis-auto sm:truncate">
                  {item.taskTitle}
                </span>
                {item.detail === null ? null : (
                  <span className="min-w-0 basis-full wrap-anywhere text-xs text-muted-foreground sm:flex-1 sm:basis-auto sm:truncate">
                    {item.detail}
                  </span>
                )}
              </button>
              {item.runId !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    if (item.runId !== null) onOpenRun(item.runId);
                  }}
                >
                  <T context="verb, opens the workflow run that waits on the user">Open run</T>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Moves focus to the Needs you row with that key, or to the strip's heading for null. */
export function focusAttention(key: string | null): boolean {
  const target = document.querySelector<HTMLElement>(
    key === null ? "[data-work-attention-heading]" : `[data-work-attention="${CSS.escape(key)}"]`,
  );
  target?.focus();
  return target !== null;
}

/** The five columns, each with its count and what it means. */
export function WorkBoard({
  cards,
  projectNames,
  selectedTaskId,
  runsPending,
  onOpenTask,
}: {
  readonly cards: ReadonlyArray<WorkCard>;
  readonly projectNames: ReadonlyMap<string, string>;
  readonly selectedTaskId: string | null;
  /** Workflows are on and their runs have not arrived, so run-derived columns are not final. */
  readonly runsPending: boolean;
  readonly onOpenTask: (taskId: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [limits, setLimits] = useState<Partial<Record<WorkColumn, number>>>({});
  const columns = groupWorkCards(cards);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1">
        <ScrollArea>
          <div className="flex min-h-full min-w-0 flex-col gap-3 p-4 md:min-w-240 md:flex-row">
            {WORK_COLUMNS.map((column) => {
              const all = columns[column];
              const limit = limits[column] ?? WORK_PAGE_SIZE;
              const hidden = all.length - limit;
              const label = m(WORK_COLUMN_LABELS[column]);
              const definition = m(WORK_COLUMN_DEFINITIONS[column]);
              return (
                <section
                  key={column}
                  aria-label={label}
                  aria-describedby={`${id}-${column}`}
                  className="flex min-w-0 flex-col gap-2 md:min-w-44 md:flex-1 md:basis-0"
                >
                  <h2 className="flex items-center gap-2 px-1 text-xs font-medium text-muted-foreground">
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span
                            tabIndex={0}
                            className="rounded-sm focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:outline-none focus-visible:ring-inset"
                          />
                        }
                      >
                        {label}
                      </TooltipTrigger>
                      <TooltipPopup side="top">{definition}</TooltipPopup>
                    </Tooltip>
                    <span className="tabular-nums">{all.length}</span>
                    <span id={`${id}-${column}`} hidden>
                      {definition}
                    </span>
                  </h2>
                  {all.length === 0 ? (
                    <p className="px-1 text-xs text-muted-foreground">
                      <T>No tasks</T>
                    </p>
                  ) : (
                    <ul className="flex flex-col gap-2">
                      {all.slice(0, limit).map((card) => (
                        <WorkCardItem
                          key={card.task.id}
                          card={card}
                          projectName={
                            card.task.projectId === null
                              ? null
                              : (projectNames.get(card.task.projectId) ?? null)
                          }
                          current={card.task.id === selectedTaskId}
                          runPending={runsPending && waitsOnRun(card)}
                          onOpen={onOpenTask}
                        />
                      ))}
                    </ul>
                  )}
                  {hidden <= 0 ? null : (
                    <div className="flex justify-center">
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => setLimits({ ...limits, [column]: limit + WORK_PAGE_SIZE })}
                      >
                        {gt`Show ${{ count: Math.min(hidden, WORK_PAGE_SIZE) }} more`}
                      </Button>
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}

interface WorkCardItemProps {
  readonly card: WorkCard;
  readonly projectName: string | null;
  readonly current: boolean;
  readonly runPending: boolean;
  readonly onOpen: (taskId: string) => void;
}

const WorkCardItem = memo(
  function WorkCardItem({ card, projectName, current, runPending, onOpen }: WorkCardItemProps) {
    const { task } = card;
    const blockers = card.openBlockers.length;
    return (
      <li>
        <button
          type="button"
          data-work-task={task.id}
          aria-current={current ? "true" : undefined}
          className={cn(
            "flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2 text-left focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:outline-none focus-visible:ring-inset",
            current ? "bg-accent" : "bg-background hover:bg-accent/50",
          )}
          onClick={() => onOpen(task.id)}
        >
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <span className="shrink-0 font-mono">{taskNumber(task)}</span>
            <WorkKind kind={task.kind} />
            <span className="min-w-0 flex-1 truncate">{projectName}</span>
            <WorkActivity activity={shownActivity(card)} />
          </span>
          <span className="text-sm wrap-anywhere text-foreground">{task.title}</span>
          <WorkBadges badges={card.badges} wrap />
          {task.model === null &&
          card.childCount === 0 &&
          blockers === 0 &&
          !runPending &&
          card.rolledUp !== true ? null : (
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
              {card.rolledUp === true ? (
                <span className="shrink-0">
                  <T context="a parent task's column comes from its subtasks' columns">
                    From children
                  </T>
                </span>
              ) : null}
              {runPending ? (
                <span className="shrink-0">
                  <T context="a task's column waits on its workflow run to load">
                    Checking its run…
                  </T>
                </span>
              ) : null}
              {task.model === null ? null : (
                <span className="min-w-0 truncate">{formatModelSlugName(task.model.model)}</span>
              )}
              {card.childCount === 0 ? null : (
                <span className="shrink-0">
                  <T>
                    <Plural
                      n={card.childCount}
                      one={
                        <>
                          <Var>{card.childCount}</Var> subtask
                        </>
                      }
                    >
                      <Var>{card.childCount}</Var> subtasks
                    </Plural>
                  </T>
                </span>
              )}
              {blockers === 0 ? null : (
                <span className="shrink-0">
                  <T>
                    <Plural
                      n={blockers}
                      one={
                        <>
                          <Var>{blockers}</Var> open blocker
                        </>
                      }
                    >
                      <Var>{blockers}</Var> open blockers
                    </Plural>
                  </T>
                </span>
              )}
            </span>
          )}
        </button>
      </li>
    );
  },
  (previous, next) =>
    sameWorkCard(previous.card, next.card) &&
    previous.projectName === next.projectName &&
    previous.current === next.current &&
    previous.runPending === next.runPending &&
    previous.onOpen === next.onOpen,
);
