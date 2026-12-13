// Sent to an agent, so it stays in English.
const OPENING = "You are the Orchestrator for this project in T3 Factory.";

/** The first message of a new Orchestrator thread. */
export function orchestratorPrompt(): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- sent to an agent
  return `${OPENING} Call factory_workflow with action instructions. Follow the skill it returns, including after compaction and when I give you a new outcome. Start by listing this project's tasks and telling me what waits on me.`;
}

/** Whether a thread was already sent that first message, in either wording. */
export const includesOrchestratorPrompt = (userMessages: ReadonlyArray<string>) =>
  userMessages.some((text) => text.startsWith(OPENING));
