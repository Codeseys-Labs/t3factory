import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_HOME, resolveFactoryHome, resolveHomeBootstrap } from "./factoryHome.logic";

const primaryId = EnvironmentId.make("primary");
const otherId = EnvironmentId.make("other");
const on = {
  id: primaryId,
  primary: true,
  enabled: true,
  phase: "connected",
  workflowsEnabled: true,
} as const;
const off = { ...on, workflowsEnabled: false };
const loading = { ...on, workflowsEnabled: undefined };
const offline = { ...on, phase: "offline" } as const;
const other = { ...on, id: otherId, primary: false };
const work = { work: null };

describe("resolveFactoryHome", () => {
  it("starts on Work by default once the primary has workflows", () => {
    expect(resolveFactoryHome(DEFAULT_HOME, 1, [on], "none")).toEqual(work);
    expect(
      resolveFactoryHome("work", 1, [{ ...other, workflowsEnabled: undefined }, on], "none"),
    ).toEqual(work);
  });

  it("names another server only when the primary cannot show Work", () => {
    expect(resolveFactoryHome("work", 1, [off, other], "none")).toEqual({ work: otherId });
    expect(resolveFactoryHome("work", 1, [offline, other], "none")).toEqual({ work: otherId });
    expect(resolveFactoryHome("work", 1, [other], "none")).toEqual({ work: otherId });
    expect(resolveFactoryHome("work", 1, [other, on], "none")).toEqual(work);
  });

  it("waits for the primary before naming another server", () => {
    expect(resolveFactoryHome("work", 1, [loading, other], "none")).toBe("pending");
    expect(resolveFactoryHome("work", 1, [{ ...off, phase: "connecting" }, other], "none")).toBe(
      "pending",
    );
  });

  it("leaves the thread choice and onboarding to the index without waiting for config", () => {
    expect(resolveFactoryHome("thread", 1, [on], "none")).toBe("upstream");
    expect(resolveFactoryHome("thread", 1, null, "pending")).toBe("upstream");
    expect(resolveFactoryHome("work", 0, [on], "none")).toBe("upstream");
  });

  it("waits for discovery, the initial connection and connected servers' config", () => {
    expect(resolveFactoryHome("work", 1, null, "none")).toBe("pending");
    expect(resolveFactoryHome("work", 1, [{ ...loading, phase: "connecting" }], "none")).toBe(
      "pending",
    );
    expect(
      resolveFactoryHome("work", 1, [off, { ...other, workflowsEnabled: undefined }], "none"),
    ).toBe("pending");
  });

  it("ignores stale config from disconnected servers and never waits for them to return", () => {
    expect(resolveFactoryHome("work", 1, [offline], "none")).toBe("upstream");
    expect(resolveFactoryHome("work", 1, [{ ...loading, phase: "reconnecting" }], "none")).toBe(
      "upstream",
    );
  });

  it("falls back when no enabled server has workflows", () => {
    expect(resolveFactoryHome("work", 1, [], "none")).toBe("upstream");
    expect(
      resolveFactoryHome("work", 1, [off, { ...other, workflowsEnabled: false }], "pending"),
    ).toBe("upstream");
    expect(
      resolveFactoryHome(
        "work",
        1,
        [
          { ...on, enabled: false },
          { ...other, enabled: false },
        ],
        "none",
      ),
    ).toBe("upstream");
  });

  it("leaves the home path to a server that opens its own folder's thread", () => {
    expect(resolveFactoryHome("work", 1, [on], "thread")).toBe("upstream");
    expect(resolveFactoryHome("work", 1, null, "thread")).toBe("upstream");
  });

  it("waits to learn whether the server opens its own thread before going to Work", () => {
    expect(resolveFactoryHome("work", 1, [on], "pending")).toBe("pending");
  });
});

describe("resolveHomeBootstrap", () => {
  const visit = {
    welcomedBeforeVisit: false,
    welcome: null,
    primaryPhase: "connected",
    waitedOut: false,
  } as const;
  const thread = {
    bootstrapProjectId: ProjectId.make("project"),
    bootstrapThreadId: ThreadId.make("thread"),
  };

  it("waits for the primary's welcome while it connects, and briefly once connected", () => {
    expect(resolveHomeBootstrap({ ...visit, primaryPhase: "connecting", waitedOut: true })).toBe(
      "pending",
    );
    expect(resolveHomeBootstrap(visit)).toBe("pending");
    expect(resolveHomeBootstrap({ ...visit, waitedOut: true })).toBe("none");
  });

  it("does not wait without a primary that can send one", () => {
    expect(resolveHomeBootstrap({ ...visit, primaryPhase: null })).toBe("none");
    expect(resolveHomeBootstrap({ ...visit, primaryPhase: "reconnecting" })).toBe("none");
    expect(resolveHomeBootstrap({ ...visit, primaryPhase: "offline" })).toBe("none");
  });

  it("yields to a folder's thread only for the welcome that arrives during the visit", () => {
    expect(resolveHomeBootstrap({ ...visit, welcome: thread })).toBe("thread");
    expect(resolveHomeBootstrap({ ...visit, welcome: {} })).toBe("none");
    expect(resolveHomeBootstrap({ ...visit, welcome: thread, welcomedBeforeVisit: true })).toBe(
      "none",
    );
  });

  it("keeps waiting while the server is still preparing its folder's thread", () => {
    const preparing = { bootstrapStatus: "pending" } as const;
    expect(resolveHomeBootstrap({ ...visit, welcome: preparing })).toBe("pending");
    expect(resolveHomeBootstrap({ ...visit, welcome: preparing, waitedOut: true })).toBe("none");
  });
});
