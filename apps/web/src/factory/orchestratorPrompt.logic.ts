/** The first message of a new Orchestrator thread. */
export function orchestratorPrompt(skillPath: string | null | undefined): string {
  if (skillPath === null || skillPath === undefined) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to an agent
    return "You are the Orchestrator for this project in T3 Factory. Load the t3factory-orchestrator skill and follow it. Start by listing this project's tasks and telling me what waits on me.";
  }
  const file = JSON.stringify(skillPath.replaceAll("\\", "/"));
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to an agent
  return `You are the Orchestrator for this project in T3 Factory. Your instructions are in the file ${file}. Read it now and follow it; read it again after your context is compacted and when I give you a new outcome. If you cannot read it, tell me and do nothing else. Start by listing this project's tasks and telling me what waits on me.`;
}
