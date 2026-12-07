// Pure checks shared by the installed pack and the Work server. The pack has no package imports.
type Attempt = { readonly taskId: string; readonly n: number; readonly runId: string | null };
type Receipt = {
  readonly taskId: string;
  readonly attempt: number;
  readonly runId: string;
  readonly kind: string;
  readonly by: string;
  readonly sha256: string;
};

/** Refuse the whole history if a row could hide a newer attempt. */
export function latestDeliveryAttempt<
  T extends Attempt & { readonly key: string; readonly workflow: string },
>(id: string, workflow: string, rows: ReadonlyArray<{ readonly key: string; readonly value: T }>) {
  let latest: T | undefined;
  for (const { key, value } of rows) {
    if (
      value.taskId !== id ||
      key !== `factory/v1/attempt/${id}/${String(value.n).padStart(4, "0")}` ||
      value.key !== `task/${id}/a${value.n}`
    )
      return undefined;
    if (latest === undefined || latest.n < value.n) latest = value;
  }
  return latest?.workflow === workflow && latest.runId !== null ? latest : undefined;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function mergedParts(value: unknown, attempt: Attempt): boolean {
  return (
    object(value) &&
    value.v === 1 &&
    value.taskId === attempt.taskId &&
    value.attempt === attempt.n &&
    value.runId === attempt.runId &&
    Array.isArray(value.parts) &&
    value.parts.length > 0 &&
    value.parts.every(
      (part: unknown) =>
        object(part) &&
        part.outcome === "merged" &&
        typeof part.prUrl === "string" &&
        /^https?:\/\/\S+$/.test(part.prUrl),
    )
  );
}

export function deliveryReceipt(workflow: string, attempt: Attempt, receipt: Receipt): boolean {
  if (
    receipt.taskId !== attempt.taskId ||
    receipt.attempt !== attempt.n ||
    receipt.runId !== attempt.runId ||
    !/^[a-f0-9]{64}$/.test(receipt.sha256)
  )
    return false;
  return workflow === "factory-brief"
    ? receipt.kind === "accepted" && (receipt.by === "agent" || receipt.by === "person")
    : workflow === "factory-experiment" &&
        receipt.by === "person" &&
        (receipt.kind === "accepted" || receipt.kind === "promoted");
}

export function blockerMessage(
  id: string,
  task?: { readonly number: number; readonly lane: string },
): string {
  if (!task) return `Blocked by ${id}: the task is missing or unreadable.`;
  return task.lane === "dropped"
    ? `Blocked by T-${task.number}: the task was dropped.`
    : `Blocked by T-${task.number}: its latest attempt has no confirmed delivery.`;
}
