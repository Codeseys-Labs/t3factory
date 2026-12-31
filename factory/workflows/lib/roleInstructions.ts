type RoleInstructions = Partial<Record<"plan" | "worker" | "review", string>>;

export const ROLE_INSTRUCTIONS_EXPECTED =
  "plan, worker or review strings of at most 2,000 characters each";

export function isRoleInstructions(value: unknown): value is RoleInstructions {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.entries(value).every(
      ([role, text]) =>
        (role === "plan" || role === "worker" || role === "review") &&
        typeof text === "string" &&
        text.length <= 2000,
    )
  );
}
