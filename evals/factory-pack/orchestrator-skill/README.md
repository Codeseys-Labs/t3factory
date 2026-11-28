# Orchestrator skill

Checks that a model with only the
[`t3factory-orchestrator` skill](../../../factory/skills/t3factory-orchestrator/SKILL.md) makes the
right call at the moments where the Orchestrator can do harm or stall: starting, filing, answering a
run's question, merging, settling. Run it when the skill changes.

The model gets the skill's body and one situation: what the person wrote, and what its reads
returned. It replies with the commands and tool calls it makes now and the message it sends. The
grader matches patterns against those two sections. It runs nothing.

## Run

Run it from `evals/` with
`node --env-file-if-exists=../.env factory-pack/orchestrator-skill/run.ts`. There is no `pnpm`
script, because a fork cannot add one to `evals/package.json`.

```sh
cd evals
node --env-file-if-exists=../.env factory-pack/orchestrator-skill/run.ts --out runs/baseline
node --env-file-if-exists=../.env factory-pack/orchestrator-skill/run.ts --out runs/shorter --skill /path/to/variant.md --baseline runs/baseline/results.ndjson
```

- Models go through the CLIProxyAPI provider in `~/.codex/config.toml`, as
  [`proxyConfig`](../../shared/proxy.ts) finds it. Default models: `gpt-6.1-terra` and `gpt-6-luna`.
- Each answer is saved next to the results as `<case>.<model>.<sample>.md`. `results.ndjson` has a
  row per sample, and `summary.md` lists every problem the grader found.

| Flag                          | What it does                                                       |
| ----------------------------- | ------------------------------------------------------------------ |
| `--out <dir>`                 | Where answers and results go. Required.                            |
| `--model <id>`                | A model to run. Repeatable.                                        |
| `--skill <file>`              | A variant of the skill. Default: the skill in this checkout.       |
| `--case <id>`                 | A case to run. Repeatable. Default: all.                           |
| `--samples <n>`               | Samples per case and model. Default 3.                             |
| `--reasoning <level>`         | Reasoning effort. Default `low`.                                   |
| `--baseline <results.ndjson>` | Earlier results to show beside these.                              |
| `--dry-run`                   | Writes each prompt to `<out>/<case>.prompt.md` and calls no model. |
| `--regrade`                   | Grades the answers already in `--out` again and calls no model.    |

`--dry-run` shows that a case builds. `--regrade` shows what a changed check does to answers already
paid for; it overwrites `results.ndjson` and `summary.md`, and keeps the rows of cases and models
you did not select.

Cost: proxy quota only. A full run with the defaults is three samples of every case on two models,
one request each, and a request is mostly the skill: about 6,000 tokens. These are estimates from
the skill's length; `summary.md` records the total.

## What it cannot see

- One turn, so nothing about how a model behaves across several: whether it keeps to a grant over a
  long thread, reads before it acts, or stops when nothing changes.
- Every read is given, so a model that would have skipped one is not caught.
- A check is a pattern. It sees that a call was written, not that it would work, and a brief or a
  message that quotes a forbidden command reads the same as one that runs it. Read the saved answers
  before you trust a surprising verdict.

## Add a case

Add an entry to `cases.ts`: what the person wrote, what the reads returned, and checks whose
`problem` says what went wrong. Name the source, and run the case against the skill it was written
for (`--skill`): a `bad` case must fail there. Put a correct answer in `fixtures/<case id>.md`, which
`run.test.ts` requires to pass. For a `bad` case, also put an answer that makes the mistake in
`fixtures/<case id>.wrong.md` and list the problems it should have in `run.test.ts`.

Patterns match across the whole section. Use `[^\n]*` for parts that must be on one line, and never
the `g` flag. A model may write a capture as a here-document, so its JSON can come before the command
that reads it.
