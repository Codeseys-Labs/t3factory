import { describe, expect, it } from "vite-plus/test";
import {
  gitReadArguments,
  githubRepository,
  mayAnswer,
  scopedStoreKey,
} from "./FactoryOrchestratorOperations.ts";

describe("Factory's scoped operations", () => {
  it("limits store changes to the bound project", () => {
    expect(scopedStoreKey("p", "factory/v1/config/p", true)).toBe(true);
    expect(scopedStoreKey("p", "factory/v1/intake/p", true)).toBe(true);
    for (const key of [
      "factory/v1/config/q",
      "factory/v1/config",
      "factory/v1/task/x",
      "factory/v1/orchestrator/p",
      "factory/v1/intake-since/p",
    ])
      expect(scopedStoreKey("p", key, true)).toBe(false);
  });
  it("reads the task list or one task, and nothing else by prefix", () => {
    for (const key of ["factory/v1/task/", "factory/v1/task/x", "factory/v1/config"])
      expect(scopedStoreKey("p", key, false)).toBe(true);
    for (const key of [
      "factory/v1/task",
      "factory/v1/",
      "factory/v1/config/q",
      "factory/v1/receipt/x",
    ])
      expect(scopedStoreKey("p", key, false)).toBe(false);
  });
  it("keeps every agent off person gates and emergency merges", () => {
    const request = {
      data: { riskTier: "low", rulings: [], findings: [], requiresPerson: false },
      choices: ["Merge", "Merge anyway"],
    };
    expect(mayAnswer("approve-merge", request, { choice: "Merge" })).toBe(true);
    expect(mayAnswer("approve-merge", request, { choice: "Merge anyway" })).toBe(false);
    for (const severity of ["blocker", "major"]) {
      expect(
        mayAnswer(
          "approve-merge",
          { data: { ...request.data, findings: [{ severity }] } },
          { choice: "Merge" },
        ),
      ).toBe(false);
    }
    for (const riskTier of ["low", "standard"])
      expect(
        mayAnswer(
          "approve-merge",
          { data: { riskTier, findings: [], rulings: [] } },
          { choice: "Merge" },
        ),
      ).toBe(false);
    expect(mayAnswer("approve-merge/person", request, { choice: "Merge" })).toBe(false);
    expect(
      mayAnswer(
        "approve-merge",
        { ...request, data: { riskTier: "high", rulings: [] } },
        { choice: "Merge" },
      ),
    ).toBe(false);
    expect(
      mayAnswer(
        "approve-merge",
        { ...request, data: { riskTier: "standard", rulings: [{}] } },
        { choice: "Merge" },
      ),
    ).toBe(false);
  });
  it("accepts only fixed reads and full commit IDs for blobs", () => {
    expect(gitReadArguments({ action: "file", head: "--help", path: "x" })).toBeUndefined();
    expect(
      gitReadArguments({ action: "file", head: "a".repeat(40), path: "../outside" }),
    ).toBeUndefined();
    expect(gitReadArguments({ action: "file", head: "a".repeat(40), path: "src/x.ts" })).toEqual([
      "cat-file",
      "blob",
      "a".repeat(40) + ":src/x.ts",
    ]);
    expect(gitReadArguments({ action: "status" })).toContain("--porcelain=v2");
  });
  it("pins tracker writes to the checkout's GitHub origin", () => {
    expect(githubRepository("git@github.com:acme/fork.git")).toBe("acme/fork");
    expect(githubRepository("https://github.com/acme/fork.git")).toBe("acme/fork");
    expect(githubRepository("https://github.com.invalid/acme/fork")).toBeUndefined();
  });
});
