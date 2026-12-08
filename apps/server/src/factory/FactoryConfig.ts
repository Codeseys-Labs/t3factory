import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import {
  isRoleInstructions,
  ROLE_INSTRUCTIONS_EXPECTED,
} from "../../../../factory/workflows/lib/roleInstructions.ts";

import * as Workflows from "../workflows/Workflows.ts";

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
          !isRoleInstructions(value.roleInstructions)
        ) {
          return yield* new Workflows.WorkflowInputError({
            problem: `Invalid roleInstructions at ${key}. Supply ${ROLE_INSTRUCTIONS_EXPECTED}.`,
          });
        }
        yield* workflows.storeSet(key, value);
      }),
    }),
  ),
);
