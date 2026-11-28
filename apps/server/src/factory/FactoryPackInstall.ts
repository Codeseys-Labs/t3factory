import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { applyInstall, prepareInstall } from "../../../../scripts/factory-pack-plan.ts";
import * as ServerConfig from "../config.ts";
import { BUNDLED_FACTORY_PACK, BUNDLED_ORCHESTRATOR_SKILL } from "./bundledPack.ts";

// WorkflowRuntime.ts reads its folder from this variable too, and does not export it.
const workflowsOverride = Config.String("T3CODE_WORKFLOWS").pipe(Config.option);
const encoder = new TextEncoder();
const SKILL_FILE = "SKILL.md";
const skillDirectory = (path: Path.Path, home: string) =>
  path.join(home, "skills", "t3factory-orchestrator");

export const OrchestratorSkill = Context.Reference<{
  readonly bundled: string | null;
  readonly checkout: string;
}>("t3/factory/FactoryPackInstall/OrchestratorSkill", {
  defaultValue: () => ({
    bundled: BUNDLED_ORCHESTRATOR_SKILL,
    checkout: `${import.meta.dirname}/../../../../factory/skills/t3factory-orchestrator`,
  }),
});

/**
 * Leaves `<home>/workflows` as `factory-pack.ts install` without `--force` would, when `workflows`
 * is that folder. Never fails: what keeps the pack out is logged once and the caller goes on.
 */
export const install = Effect.fn("FactoryPackInstall.install")(
  function* (input: {
    readonly pack: Readonly<Record<string, string>> | null;
    readonly home: string;
    readonly workflows: string;
  }) {
    if (input.pack === null) return;
    const path = yield* Path.Path;
    const directory = path.join(input.home, "workflows");
    if (path.resolve(input.workflows) !== path.resolve(directory)) {
      return yield* Effect.logWarning(
        "The bundled workflow pack is not installed: this server reads its workflows from another folder",
        { workflows: input.workflows, packFolder: directory },
      );
    }
    const prepared = yield* prepareInstall({
      directory,
      files: new Map(
        Object.entries(input.pack).map(([name, text]) => [name, encoder.encode(text)] as const),
      ),
      force: false,
      managed: true,
    });
    const { written, removed } = yield* applyInstall(prepared);
    if (written.length === 0 && removed.length === 0) return;
    yield* Effect.logInfo("Installed the bundled workflow pack", { directory, written, removed });
  },
  Effect.catchTags({
    FactoryPackConflictError: (error) =>
      Effect.logWarning(
        "The bundled workflow pack is not installed: files in its folder are not what the pack installed",
        { paths: error.paths },
      ),
  }),
  Effect.catchCause((cause) =>
    Effect.logWarning("The bundled workflow pack is not installed", { cause }),
  ),
);

/** Leaves the skill's own folder in `home` as `install` leaves the workflows, and never fails. */
export const installSkill = Effect.fn("FactoryPackInstall.installSkill")(
  function* (input: { readonly skill: string | null; readonly home: string }) {
    if (input.skill === null) return;
    const directory = skillDirectory(yield* Path.Path, input.home);
    const prepared = yield* prepareInstall({
      directory,
      files: new Map([[SKILL_FILE, encoder.encode(input.skill)]]),
      force: false,
      managed: true,
    });
    const { written } = yield* applyInstall(prepared);
    if (written.length === 0) return;
    yield* Effect.logInfo("Installed the Orchestrator skill", { directory, written });
  },
  Effect.catchTags({
    FactoryPackConflictError: (error) =>
      Effect.logWarning(
        "The bundled Orchestrator skill is not installed: the file in its place is not what was installed",
        { paths: error.paths },
      ),
  }),
  Effect.catchCause((cause) =>
    Effect.logWarning("The bundled Orchestrator skill is not installed", { cause }),
  ),
);

/** Neither install fails, so what keeps one out does not stop the other. */
export const installAll = Effect.fn("FactoryPackInstall.installAll")(function* (
  input: Parameters<typeof install>[0] & Parameters<typeof installSkill>[0],
) {
  yield* installSkill(input);
  yield* install(input);
});

/** The skill's absolute path on this machine, or null when there is no such file. */
export const orchestratorSkillPath = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { bundled, checkout } = yield* OrchestratorSkill;
  let directory = checkout;
  if (bundled !== null) {
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (Option.isNone(config)) return null;
    directory = skillDirectory(path, config.value.baseDir);
  }
  const file = path.resolve(directory, SKILL_FILE);
  const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));
  return exists ? file : null;
}).pipe(Effect.withSpan("FactoryPackInstall.orchestratorSkillPath"));

/** Installs what this build bundles into the home the server runs on; a checkout has nothing. */
export const installBundled = Effect.gen(function* () {
  const { bundled: skill } = yield* OrchestratorSkill;
  if (BUNDLED_FACTORY_PACK === null && skill === null) return;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  if (Option.isNone(config)) return;
  const override = yield* workflowsOverride;
  yield* installAll({
    pack: BUNDLED_FACTORY_PACK,
    skill,
    home: config.value.baseDir,
    workflows: Option.getOrElse(override, () => config.value.workflowsDir),
  });
}).pipe(
  Effect.catchCause((cause) =>
    Effect.logWarning("The bundled workflow pack is not installed", { cause }),
  ),
  Effect.withSpan("FactoryPackInstall.installBundled"),
);
