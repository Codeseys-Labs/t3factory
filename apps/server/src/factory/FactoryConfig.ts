import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  isRoleInstructions,
  ROLE_INSTRUCTIONS_EXPECTED,
} from "../../../../factory/workflows/lib/roleInstructions.ts";

import * as Workflows from "../workflows/Workflows.ts";

const isBoolean = Schema.is(Schema.Boolean);

// Keep the model shape aligned with the workflow pack's ModelChoice in lib/records.ts.
const isPlanCritiqueModel = Schema.is(
  Schema.NullOr(
    Schema.Struct({
      instanceId: Schema.String,
      model: Schema.String,
      options: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            id: Schema.String,
            value: Schema.Union([Schema.String, Schema.Boolean]),
          }),
        ),
      ),
    }),
  ),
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
          value !== null
        ) {
          if ("roleInstructions" in value && !isRoleInstructions(value.roleInstructions)) {
            return yield* new Workflows.WorkflowInputError({
              problem: `Invalid roleInstructions at ${key}. Supply ${ROLE_INSTRUCTIONS_EXPECTED}.`,
            });
          }
          for (const [field, candidate] of Object.entries(value)) {
            if (
              (field === "verifyAfterMerge" || field === "reproduceFirst") &&
              !isBoolean(candidate)
            ) {
              return yield* new Workflows.WorkflowInputError({
                problem: `Invalid ${field} at ${key}. Supply a boolean.`,
              });
            }
            if (field === "planCritiqueModel" && !isPlanCritiqueModel(candidate)) {
              return yield* new Workflows.WorkflowInputError({
                problem: `Invalid planCritiqueModel at ${key}. Supply null or a model choice with instanceId and model strings and optional options containing an id string and a string or boolean value.`,
              });
            }
          }
        }
        yield* workflows.storeSet(key, value);
      }),
    }),
  ),
);
