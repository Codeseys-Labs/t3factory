import { describe, expect, it } from "vite-plus/test";

import { includesOrchestratorPrompt, orchestratorPrompt } from "./orchestratorPrompt.logic";

describe("orchestratorPrompt", () => {
  it("names a Windows path as one JSON string with forward slashes", () => {
    expect(
      orchestratorPrompt(
        "C:\\Users\\Zoë O'Brien\\.t3factory-v2\\skills\\t3factory-orchestrator\\SKILL.md",
      ),
    ).toBe(
      `You are the Orchestrator for this project in T3 Factory. Your instructions are in the file "C:/Users/Zoë O'Brien/.t3factory-v2/skills/t3factory-orchestrator/SKILL.md". Read it now and follow it; read it again after your context is compacted and when I give you a new outcome. If you cannot read it, tell me and do nothing else. Start by listing this project's tasks and telling me what waits on me.`,
    );
  });

  it("leaves a POSIX path as it is, a backslash in a name included", () => {
    expect(orchestratorPrompt("/home/sam/team\\tools/my app/SKILL.md")).toContain(
      String.raw`in the file "/home/sam/team\\tools/my app/SKILL.md". Read it now`,
    );
  });

  it.each([null, undefined])("asks for the skill by name when the path is %s", (path) => {
    expect(orchestratorPrompt(path)).toBe(
      "You are the Orchestrator for this project in T3 Factory. Load the t3factory-orchestrator skill and follow it. Start by listing this project's tasks and telling me what waits on me.",
    );
  });

  it.each([
    {
      label: "the wording with a path",
      messages: ["hello", orchestratorPrompt("C:/a/SKILL.md")],
      sent: true,
    },
    { label: "the wording without one", messages: [orchestratorPrompt(null)], sent: true },
    {
      label: "a message that only quotes it",
      messages: [`You said: ${orchestratorPrompt(null)}`],
      sent: false,
    },
    { label: "no message", messages: [], sent: false },
  ])("a thread with $label was sent the first message: $sent", ({ messages, sent }) => {
    expect(includesOrchestratorPrompt(messages)).toBe(sent);
  });
});
