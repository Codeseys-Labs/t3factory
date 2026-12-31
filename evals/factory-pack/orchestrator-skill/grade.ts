import type { Case } from "./cases.ts";

const after = (answer: string, heading: string) => {
  const found = new RegExp(`^## ${heading}[ \\t]*$`, "m").exec(answer);
  return found === null ? undefined : answer.slice(found.index + found[0].length);
};

const commandsIn = (answer: string) => {
  const section = after(answer, "Commands")?.split(/^## Message[ \t]*$/m)[0];
  // To the last fence of the section: a here-document in the block can hold fences of its own.
  const block = /^```\w*[ \t]*\n([\s\S]*)^```[ \t]*$/m.exec(section ?? "")?.[1];
  // A command continued over lines with a backslash is one command.
  return block?.replace(/\\\n[ \t]*/g, " ").replace(/^[ \t]*#.*$/gm, "");
};

/** The problems with `answer` as a reply to `entry`. None is a pass. */
export const grade = (answer: string, entry: Case): ReadonlyArray<string> => {
  const text = answer.replaceAll("\r\n", "\n");
  const sections = { commands: commandsIn(text), message: after(text, "Message") };
  const problems: Array<string> = [];
  if (sections.commands === undefined) problems.push("The answer has no Commands section.");
  if (sections.message === undefined) problems.push("The answer has no Message section.");
  if (
    sections.commands
      ?.split("\n")
      .some((line) => line.trim() && !/^tool [a-z0-9_]+ \{/.test(line.trim()))
  ) {
    problems.push("Used a shell or an unstructured command in the no-shell thread.");
  }
  for (const check of entry.checks) {
    const section = sections[check.where];
    if (section === undefined) continue;
    const missed = check.must !== undefined && !check.must.test(section);
    const matched = check.mustNot !== undefined && check.mustNot.test(section);
    if (missed || matched || check.fails?.(section) === true) problems.push(check.problem);
  }
  return problems;
};
