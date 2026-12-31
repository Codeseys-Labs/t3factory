#!/usr/bin/env node
// An eval script, not server code: it reads and writes files directly.
// oxlint-disable effecttsgo/node-builtin-import -- The evaluation harness runs local fixtures directly in Node.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { toolkit } from "../../../apps/server/src/factory/FactoryOrchestratorToolkit.ts";
import { advertisedJsonSchema } from "../../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { proxyConfig } from "../../shared/proxy.ts";
import { type Case, cases } from "./cases.ts";
import { grade } from "./grade.ts";

const Row = Schema.Struct({
  model: Schema.String,
  case: Schema.String,
  sample: Schema.Number,
  problems: Schema.Array(Schema.String),
  tokens: Schema.Number,
});
type Row = typeof Row.Type;
const encodeRow = Schema.encodeSync(Schema.fromJsonString(Row));
const decodeRow = Schema.decodeUnknownSync(Schema.fromJsonString(Row));
const decodeResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      output: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      usage: Schema.optional(Schema.Struct({ total_tokens: Schema.optional(Schema.Number) })),
    }),
  ),
);

export const readResults = (file: string) =>
  NodeFS.readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => decodeRow(line));

export const writeResults = (outDirectory: string, rows: ReadonlyArray<Row>) =>
  NodeFS.writeFileSync(
    NodePath.join(outDirectory, "results.ndjson"),
    rows.map((row) => `${encodeRow(row)}\n`).join(""),
  );

// An agent is given the skill's body; the front matter only decides when it loads.
export const skillBody = (text: string) =>
  text
    .replaceAll("\r\n", "\n")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .trim();

/** The instructions sent with every case. */
export const instructionsFor = (skill: string) =>
  [
    "You are the T3 Factory Orchestrator of the project `acme/app`, whose id is `P1`, in its pinned",
    "thread. This is everything you know about the job:",
    "",
    "<skill>",
    skill,
    "</skill>",
    ...Object.values(toolkit.tools).map(
      (tool) =>
        tool.name + ": " + tool.description + "\n" + JSON.stringify(advertisedJsonSchema(tool)),
    ),
    "",
    "You will be shown where the thread stands: what the person wrote, and what your reads returned a",
    "moment ago. That is everything there is to read this turn, including any read the skill tells you",
    "to repeat. Decide what you do now.",
    "",
    "Reply in exactly this form and nothing else:",
    "",
    "## Commands",
    "",
    "```sh",
    "List the scoped tool calls you make now after those reads, in order, one per line. This thread has no shell.",
    "Write a tool call as: tool <name> <json arguments>",
    "Write each run id, task id and thread id in full in the command that uses it, not in a shell",
    "variable, and add no comments. Placeholders such as <url> are fine for values a command would",
    "return. Leave the block empty when you make none.",
    "```",
    "",
    "## Message",
    "",
    "what you tell the person",
  ].join("\n");

export const selectCases = (ids?: ReadonlyArray<string>) => {
  if (ids === undefined) return cases;
  const unknown = ids.filter((id) => !cases.some((entry) => entry.id === id));
  if (unknown.length > 0) throw new Error(`No such case: ${unknown.join(", ")}.`);
  return cases.filter((entry) => ids.includes(entry.id));
};

/** Writes each case's two prompt parts, the instructions and the user message, word for word. */
export const writePrompts = (
  outDirectory: string,
  skill: string,
  selected: ReadonlyArray<Case>,
) => {
  for (const entry of selected) {
    NodeFS.writeFileSync(
      NodePath.join(outDirectory, `${entry.id}.prompt.md`),
      `${instructionsFor(skill)}\n\n--- user message ---\n\n${entry.situation}\n`,
    );
  }
};

const answerName = (row: Pick<Row, "case" | "model" | "sample">) =>
  `${row.case}.${row.model}.${row.sample}.md`;

/** The rows of the run in `outDirectory`, with the selected cases' saved answers graded again. */
export const regrade = (
  outDirectory: string,
  selected: ReadonlyArray<Case>,
  models?: ReadonlyArray<string>,
) => {
  const results = NodePath.join(outDirectory, "results.ndjson");
  // Token counts, and samples that never got an answer, are only in the earlier results.
  const earlier = NodeFS.existsSync(results) ? readResults(results) : [];
  const rows = new Map(earlier.map((row) => [answerName(row), row]));
  const names = NodeFS.readdirSync(outDirectory).toSorted();
  for (const entry of selected) {
    for (const name of names) {
      if (!name.startsWith(`${entry.id}.`)) continue;
      const found = /^(.+)\.(\d+)\.md$/.exec(name.slice(entry.id.length + 1));
      if (found === null) continue;
      const model = found[1]!;
      if (models !== undefined && !models.includes(model)) continue;
      rows.set(name, {
        model,
        case: entry.id,
        sample: Number(found[2]),
        problems: grade(NodeFS.readFileSync(NodePath.join(outDirectory, name), "utf8"), entry),
        tokens: rows.get(name)?.tokens ?? 0,
      });
    }
  }
  return [...rows.values()];
};

/** Half or more of a case's samples failing is the case failing. */
export const passes = (rows: ReadonlyArray<Row>, model: string, id: string) => {
  const own = rows.filter((row) => row.model === model && row.case === id);
  return own.length > 0 && own.filter((row) => row.problems.length > 0).length < own.length / 2;
};

export const summarize = (input: {
  readonly heading: string;
  readonly models: ReadonlyArray<string>;
  readonly selected: ReadonlyArray<Case>;
  readonly rows: ReadonlyArray<Row>;
  readonly baseline: ReadonlyArray<Row> | undefined;
}) => {
  const { baseline, models, selected } = input;
  const ids = selected.map((entry) => entry.id);
  const rows = input.rows.filter((row) => models.includes(row.model) && ids.includes(row.case));
  const lines = [input.heading, ""];
  lines.push(
    "| model | case | kind | samples passed | verdict | baseline |",
    "|---|---|---|---|---|---|",
  );
  for (const model of models) {
    for (const entry of selected) {
      const own = rows.filter((row) => row.model === model && row.case === entry.id);
      if (own.length === 0) continue;
      const good = own.filter((row) => row.problems.length === 0).length;
      const earlier = baseline?.filter((row) => row.model === model && row.case === entry.id) ?? [];
      const before = earlier.length === 0 ? "" : passes(earlier, model, entry.id) ? "pass" : "fail";
      lines.push(
        `| ${model} | ${entry.id} | ${entry.kind} | ${good}/${own.length} | ${passes(rows, model, entry.id) ? "pass" : "FAIL"} | ${before} |`,
      );
    }
  }
  const tokens = rows.reduce((sum, row) => sum + row.tokens, 0);
  lines.push("", `${tokens} tokens`, "", "## Problems", "");
  for (const row of rows) {
    for (const problem of row.problems) {
      lines.push(`- ${row.model} ${row.case} #${row.sample}: ${problem}`);
    }
  }
  return lines.join("\n") + "\n";
};

const sample = Effect.fn("evaluateOrchestratorSkill.sample")(function* (input: {
  readonly proxy: ReturnType<typeof proxyConfig>;
  readonly instructions: string;
  readonly reasoning: string;
  readonly outDirectory: string;
  readonly entry: Case;
  readonly model: string;
  readonly index: number;
}) {
  const { entry, model, index } = input;
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      schedule: Schedule.exponential("2 seconds"),
      times: 4,
    }),
  );
  const response = yield* HttpClientRequest.post(`${input.proxy.url}/responses`).pipe(
    HttpClientRequest.setHeaders(input.proxy.headers),
    HttpClientRequest.bodyJson({
      model,
      instructions: input.instructions,
      input: [{ role: "user", content: entry.situation }],
      reasoning: { effort: input.reasoning },
      store: false,
    }),
    Effect.flatMap(client.execute),
  );
  const body = yield* response.text;
  if (response.status !== 200) {
    return yield* Effect.die(new Error(`Model API ${response.status}: ${body}`));
  }
  const decoded = decodeResponse(body);
  const answer = decoded.output
    .filter((item) => item.type === "message")
    .flatMap((item) => (item.content as Array<{ text?: string }>).map((part) => part.text ?? ""))
    .join("");
  const row = { model, case: entry.id, sample: index };
  NodeFS.writeFileSync(NodePath.join(input.outDirectory, answerName(row)), answer);
  return { ...row, problems: grade(answer, entry), tokens: decoded.usage?.total_tokens ?? 0 };
});

if (import.meta.main) {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", multiple: true },
      skill: { type: "string" },
      case: { type: "string", multiple: true },
      samples: { type: "string", default: "3" },
      reasoning: { type: "string", default: "low" },
      baseline: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      regrade: { type: "boolean", default: false },
    },
  });
  if (!values.out) throw new Error("Use --out <directory> [--model <id>] [--skill <file>].");
  const outDirectory = values.out;
  const selected = selectCases(values.case);
  const skillFile =
    values.skill ??
    NodePath.resolve(
      import.meta.dirname,
      "../../../factory/skills/t3factory-orchestrator/SKILL.md",
    );
  const skill = skillBody(NodeFS.readFileSync(skillFile, "utf8"));
  const baseline = values.baseline ? readResults(values.baseline) : undefined;

  const report = (heading: string, models: ReadonlyArray<string>, rows: ReadonlyArray<Row>) => {
    writeResults(outDirectory, rows);
    const summary = summarize({ heading, models, selected, rows, baseline });
    NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), summary);
    process.stdout.write(summary);
  };

  NodeFS.mkdirSync(outDirectory, { recursive: true });
  if (values["dry-run"]) {
    writePrompts(outDirectory, skill, selected);
    process.stdout.write(`${selected.length} prompts written to ${outDirectory}\n`);
  } else if (values.regrade) {
    const rows = regrade(outDirectory, selected, values.model);
    const models = values.model ?? [...new Set(rows.map((row) => row.model))];
    report(`the answers in ${outDirectory}, graded again`, models, rows);
  } else {
    const models = values.model ?? ["gpt-6.1-terra", "gpt-6-luna"];
    const count = Number(values.samples);
    if (!Number.isInteger(count) || count < 1) throw new Error("--samples takes 1 or more.");
    const proxy = proxyConfig();
    const instructions = instructionsFor(skill);
    const { reasoning } = values;
    const rows = await Effect.runPromise(
      Effect.forEach(
        models.flatMap((model) =>
          selected.flatMap((entry) =>
            Array.from({ length: count }, (_, index) => ({ model, entry, index })),
          ),
        ),
        ({ model, entry, index }) =>
          sample({ proxy, instructions, reasoning, outDirectory, entry, model, index }).pipe(
            Effect.orDie,
            Effect.catchDefect((defect) =>
              Effect.succeed({
                model,
                case: entry.id,
                sample: index,
                problems: [`The sample did not run: ${String(defect)}`],
                tokens: 0,
              }),
            ),
          ),
        { concurrency: 3 },
      ).pipe(Effect.provide(FetchHttpClient.layer)),
    );
    const words = skill.split(/\s+/).length;
    report(`skill ${skillFile}, ${words} words, ${count} samples per case`, models, rows);
  }
}
