import { describe, expect, it } from "vite-plus/test";
import { claudeRuntimeQueryPolicyForRuntimePolicy } from "../orchestration-v2/Adapters/ClaudeAdapterV2.ts";
import { applyBinding, permitsTool } from "./FactoryOrchestratorPolicy.ts";

const normal = { runtimeMode: "full-access", interactionMode: "plan", cwd: "/project" } as const;
describe("a Factory Orchestrator turn", () => {
  it("restricts each bound provider and preserves an unbound policy", () => {
    for (const driver of [
      "claudeAgent",
      "codex",
      "cursor",
      "grok",
      "opencode",
      "antigravity",
      "kiro",
      "pi",
      "muse",
      "fx",
      "replay",
      "future-provider",
    ]) {
      const bound = applyBinding(normal, true, driver);
      expect(bound.approvalPolicy).toBe("never");
      expect(bound.sandboxPolicy).toMatchObject({
        type: "readOnly",
        supported: driver === "claudeAgent",
      });
      expect(applyBinding(normal, false, driver)).toBe(normal);
    }
  });
  it("removes native shell, edit and approval capabilities even from a plan-mode thread", () => {
    const policy = claudeRuntimeQueryPolicyForRuntimePolicy(
      applyBinding(normal, true, "claudeAgent"),
    );
    expect(policy).toMatchObject({
      permissionMode: "dontAsk",
      tools: [],
      installPermissionCallback: false,
    });
  });
  it("rejects direct writes, dispatch to other environments, and wakes in new threads", () => {
    for (const tool of [
      "pull_request_merge",
      "delegate_task",
      "t3_workflow",
      "t3_thread_send",
      "unknown",
    ]) {
      expect(permitsTool(tool, {}, "project", "thread")).toBe(false);
    }
    expect(permitsTool("schedule_task", { bindToCurrentThread: true }, "project", "thread")).toBe(
      true,
    );
    expect(permitsTool("schedule_task", {}, "project", "thread")).toBe(false);
    for (const selector of [
      { url: "https://github.com/elsewhere/repo/pull/1" },
      { repository: "elsewhere/repo" },
    ])
      expect(permitsTool("pull_request_read", selector, "project", "thread")).toBe(false);
    expect(permitsTool("create_issue", { projectId: "other" }, "project", "thread")).toBe(false);
  });
});
