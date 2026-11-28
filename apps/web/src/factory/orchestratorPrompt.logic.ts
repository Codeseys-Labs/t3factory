// Sent to an agent, so it stays in English.
const OPENING = "You are the Orchestrator for this project in T3 Factory.";

/** The first message of a new Orchestrator thread. */
export function orchestratorPrompt(skillPath: string | null | undefined): string {
  if (skillPath === null || skillPath === undefined) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to an agent
    return `${OPENING} Load the t3factory-orchestrator skill and follow it. Start by listing this project's tasks and telling me what waits on me.`;
  }
  // Forward slashes survive every Windows shell. A POSIX name may hold a backslash of its own.
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(skillPath);
  const file = JSON.stringify(windows ? skillPath.replaceAll("\\", "/") : skillPath);
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to an agent
  return `${OPENING} Your instructions are in the file ${file}. Read it now and follow it; read it again after your context is compacted and when I give you a new outcome. If you cannot read it, tell me and do nothing else. Start by listing this project's tasks and telling me what waits on me.`;
}

/** Whether a thread was already sent that first message, in either wording. */
export const includesOrchestratorPrompt = (userMessages: ReadonlyArray<string>) =>
  userMessages.some((text) => text.startsWith(OPENING));
