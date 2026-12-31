import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Schema from "effect/Schema";
import { expect } from "vite-plus/test";

import * as Workflows from "../workflows/Workflows.ts";
import { layerConfigWrites } from "./FactoryConfig.ts";

const cases: ReadonlyArray<{
  field: string;
  valid: ReadonlyArray<Schema.Json>;
  invalid: ReadonlyArray<Schema.Json>;
}> = [
  {
    field: "verifyAfterMerge",
    valid: [true, false],
    invalid: [null, "true", 1, {}, []],
  },
  {
    field: "reproduceFirst",
    valid: [true, false],
    invalid: [null, "false", 0, {}, []],
  },
  {
    field: "planCritiqueModel",
    valid: [
      null,
      { instanceId: "claude", model: "critic" },
      { instanceId: "", model: "", options: [] },
      {
        instanceId: "codex",
        model: "critic",
        options: [
          { id: "effort", value: "high" },
          { id: "enabled", value: true },
          { id: "disabled", value: false },
        ],
      },
    ],
    invalid: [
      false,
      "critic",
      [],
      {},
      { instanceId: "claude" },
      { model: "critic" },
      { instanceId: 1, model: "critic" },
      { instanceId: "claude", model: null },
      { instanceId: "claude", model: "critic", options: null },
      { instanceId: "claude", model: "critic", options: {} },
      { instanceId: "claude", model: "critic", options: [null] },
      { instanceId: "claude", model: "critic", options: [{ id: "effort" }] },
      { instanceId: "claude", model: "critic", options: [{ id: 1, value: true }] },
      { instanceId: "claude", model: "critic", options: [{ id: "effort", value: 1 }] },
    ],
  },
];

it.effect.each(cases)("validates $field before storing global or project config", (entry) => {
  const stored = new Map<string, Schema.Json>();
  const underlying = Workflows.Workflows.of({
    ...Workflows.disabled,
    storeSet: (key, value) =>
      Effect.sync(() => {
        stored.set(key, value);
      }),
  });
  return Effect.gen(function* () {
    const workflows = yield* Workflows.Workflows;
    for (const key of ["factory/v1/config", "factory/v1/config/project-1"]) {
      for (const value of entry.valid) {
        const accepted = { [entry.field]: value };
        yield* workflows.storeSet(key, accepted);
        expect(stored.get(key)).toEqual(accepted);
        for (const invalid of entry.invalid) {
          const result = yield* Effect.result(workflows.storeSet(key, { [entry.field]: invalid }));
          expect(result).toMatchObject({
            _tag: "Failure",
            failure: { _tag: "WorkflowInputError", problem: expect.stringContaining(entry.field) },
          });
          expect(stored.get(key)).toEqual(accepted);
        }
      }
      yield* workflows.storeSet(key, {});
      expect(stored.get(key)).toEqual({});
    }
    const unrelated = { [entry.field]: entry.invalid[0] ?? null };
    yield* workflows.storeSet("factory/v1/task/task-1", unrelated);
    expect(stored.get("factory/v1/task/task-1")).toEqual(unrelated);
  }).pipe(
    Effect.provide(
      layerConfigWrites.pipe(Layer.provide(Layer.succeed(Workflows.Workflows, underlying))),
    ),
  );
});
