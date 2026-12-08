import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as Workflows from "../workflows/Workflows.ts";

const text = Schema.String.check(Schema.isMaxLength(2000));
const validRoles = Schema.is(
  Schema.Struct({
    plan: Schema.optionalKey(text),
    worker: Schema.optionalKey(text),
    review: Schema.optionalKey(text),
  }),
);

export const layerConfigWrites = Layer.effect(
  Workflows.Workflows,
  Effect.map(Workflows.Workflows, (workflows) =>
    Workflows.Workflows.of({
      ...workflows,
      storeSet: Effect.fn("FactoryConfig.storeSet")(function* (key, value) {
        if (
          (key === "factory/v1/config" || key.startsWith("factory/v1/config/")) &&
          typeof value === "object" &&
          value !== null &&
          "roleInstructions" in value &&
          !validRoles(value.roleInstructions)
        ) {
          return yield* new Workflows.WorkflowInputError({
            problem: `Invalid roleInstructions at ${key}. Supply plan, worker or review strings of at most 2,000 characters each.`,
          });
        }
        yield* workflows.storeSet(key, value);
      }),
    }),
  ),
);
