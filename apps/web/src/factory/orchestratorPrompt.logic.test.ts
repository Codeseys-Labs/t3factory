import { describe, expect, it } from "vite-plus/test";

import { includesOrchestratorPrompt, orchestratorPrompt } from "./orchestratorPrompt.logic";

describe("orchestratorPrompt", () => {
  it("loads its instructions through the bound tool", () => {
    expect(orchestratorPrompt()).toContain("factory_workflow");
    expect(orchestratorPrompt()).toContain("instructions");
  });

  it.each([
    {
      label: "the wording with a path",
      messages: [
        "hello",
        "You are the Orchestrator for this project in T3 Factory. Your instructions are in the file ...",
      ],
      sent: true,
    },
    { label: "the wording without one", messages: [orchestratorPrompt()], sent: true },
    {
      label: "a message that only quotes it",
      messages: [`You said: ${orchestratorPrompt()}`],
      sent: false,
    },
    { label: "no message", messages: [], sent: false },
  ])("a thread with $label was sent the first message: $sent", ({ messages, sent }) => {
    expect(includesOrchestratorPrompt(messages)).toBe(sent);
  });
});
