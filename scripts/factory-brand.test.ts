// oxlint-disable effecttsgo/node-builtin-import -- The brand transform is plain synchronous Node.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import { createBrand, toolRoot } from "../factory/brand/transform.cjs";
import { applyBrand, checkBrand, MARK_PATH } from "./factory-brand.ts";

const brand = createBrand();
const read = (file: string) => NodeFS.readFileSync(NodePath.join(toolRoot, file), "utf8");
const catalog = (file: string) => JSON.parse(read(file)) as Record<string, unknown>;
const branded = (file: string) =>
  JSON.parse(brand.catalog(file, read(file))!) as Record<string, unknown>;
const build = (file: string, app: "web" | "mobile" | "desktop" | null) =>
  brand.source(file, read(file), app)!;

const WEB = "apps/web/src/i18n/translations";

it("accounts for every mention upstream makes today", () => {
  assert.deepStrictEqual(checkBrand().problems, []);
});

it("keeps each renamed message under the key upstream's catalogs use", () => {
  const queued = build("apps/web/src/components/chat/QueuedRunsControl.tsx", "web");
  const template = /<T _hash="([0-9a-f]+)">Sent by T3 Factory<\/T>/.exec(queued)?.[1];
  const chrome = build("apps/web/src/components/sidebar/SidebarChrome.tsx", "web");
  const call = /gt\(\{ \$_hash: "([0-9a-f]+)" \}\)`T3 Factory home`/.exec(chrome)?.[1];

  const english = catalog(`${WEB}/en.json`);
  assert.strictEqual(english[template!], "Sent by T3 Code");
  assert.strictEqual(english[call!], "T3 Code home");

  const german = catalog(`${WEB}/de.json`);
  const renamed = branded(`${WEB}/de.json`);
  for (const key of [template!, call!]) {
    assert.include(String(german[key]), "Code");
    assert.include(String(renamed[key]), "Factory");
    assert.notInclude(String(renamed[key]), "T3 Code");
  }
});

it("keeps a desktop version variable in the translated message tree", () => {
  const source = build("apps/desktop/src/window/DesktopApplicationMenu.ts", "desktop");
  const key =
    /msg\(\{ \$_hash: "([0-9a-f]+)" \}\)`T3 Factory \$\{\{ version: updateState.availableVersion \}\} is available/.exec(
      source,
    )?.[1];
  assert.isDefined(key);
  const german = branded("apps/desktop/src/i18n/translations/de.json");
  assert.include(JSON.stringify(german[key!]), "T3 Factory");
  assert.deepInclude(german[key!], ["version"]);
});

it("leaves the exceptions naming upstream, in source and in every catalog", () => {
  assert.isUndefined(
    brand.source(
      "apps/web/src/components/GitHubStarPrompt.tsx",
      read("apps/web/src/components/GitHubStarPrompt.tsx"),
      "web",
    ),
  );
  const themes = "apps/web/src/components/settings/ThemeImportDialog.tsx";
  assert.isUndefined(brand.source(themes, read(themes), "web"));

  for (const app of ["web", "mobile"]) {
    const file = `apps/${app}/src/i18n/translations/de.json`;
    const upstream = catalog(file);
    const renamed = branded(file);
    for (const { hash } of brand.rules.keep) {
      assert.deepStrictEqual(renamed[hash], upstream[hash]);
    }
  }
});

it("renames an app-owned template without touching what is interpolated into it", () => {
  const file = "apps/server/src/orchestration-v2/UserFacingErrors.ts";
  const listed = createBrand(toolRoot, { [file]: { brand: { "T3 Code could not read": 1 } } });
  const output = listed.source(
    file,
    "const text = (path, detail) => `T3 Code could not read ${path}: ${detail}`;",
    null,
  )!;
  const text = new Function(`${output} return text;`)() as (a: string, b: string) => string;
  assert.strictEqual(
    text("C:/work/T3 Code/config.json", "ENOENT: C:/work/T3 Code/config.json"),
    "T3 Factory could not read C:/work/T3 Code/config.json: ENOENT: C:/work/T3 Code/config.json",
  );
});

it("renames only the listed mentions of a file that also holds other kinds", () => {
  const file = "packages/shared/src/example.ts";
  const listed = createBrand(toolRoot, { [file]: { brand: { "T3 Code could not start.": 1 } } });
  const untouched = [
    "const T3Code = { clientName: 'T3 Code' };",
    'const path = "C:/work/T3 Code/config.json";',
    'const instructions = "You are an agent running inside T3 Code.";',
    "const marker = `[T3 Code: scheduled task ${id}]`;",
    'const shim = "\\n# Added by T3 Code\\n";',
    'const keys = { "T3 Code could not start.": 1 };',
  ].join("\n");
  const output = listed.source(
    file,
    `${untouched}\nconst notice = "T3 Code could not start.";`,
    null,
  );
  assert.strictEqual(output, `${untouched}\nconst notice = "T3 Factory could not start.";`);
});

it("takes a translator call by what its name is bound to, not by the name", () => {
  const output = brand.source(
    "apps/web/src/example.ts",
    [
      'import { useGT } from "gt-react";',
      "function translated() { const gt = useGT(); return gt`T3 Code home`; }",
      "function shadowed(gt: (key: string) => string) { return gt`T3 Code home`; }",
      "const gt = (key: string) => key; gt`T3 Code home`;",
    ].join("\n"),
    "web",
  )!;
  assert.strictEqual(output.match(/T3 Factory home/g)?.length, 1);
  assert.include(output, "const gt = useGT(); return gt({ $_hash:");
  assert.strictEqual(output.match(/T3 Code home/g)?.length, 2);
});

/** A probe's build output and what the drift check says about it. */
const probe = (lines: ReadonlyArray<string>) => {
  const file = "apps/web/src/example.ts";
  const code = lines.join("\n");
  return {
    built: brand.source(file, code, "web"),
    problems: brand.audit(file, code, "web").problems.join("\n"),
  };
};

it("leaves a call alone when a local `type GT` only looks like GT's", () => {
  const { built, problems } = probe([
    "type GT = (s: string) => string;",
    "export const home = (gt: GT) => gt`T3 Code home`;",
  ]);
  assert.isUndefined(built);
  assert.include(problems, 'unclassified "T3 Code home"');
});

it("leaves a call alone when a `var` in a block hides the imported translator", () => {
  const { built, problems } = probe([
    'import { gt } from "gt-react";',
    "export function home(ready: boolean, lookup: (key: string) => string) {",
    "  if (ready) {",
    "    var gt = lookup;",
    "  }",
    "  return gt`T3 Code home`;",
    "}",
  ]);
  assert.isUndefined(built);
  assert.include(problems, 'unclassified "T3 Code home"');
});

it("renames a translator handed down under a type that really is GT's", () => {
  const { built, problems } = probe([
    'import { useGT } from "gt-react";',
    "export const alias = (gt: GT) => gt`T3 Code home`;",
    "type GT = ReturnType<typeof useGT>;",
    "export const direct = (gt: ReturnType<typeof useGT>) => gt`T3 Code home`;",
  ]);
  assert.strictEqual(built?.match(/gt\(\{ \$_hash/g)?.length, 2);
  assert.strictEqual(problems, "");
});

it("calls the GNOME extension by its real name and renames the app around it", () => {
  const { name } = catalog("apps/desktop/gnome-extension/metadata.json") as { name: string };
  const dialog = "apps/web/src/components/settings/SnapShotSetupDialog.tsx";
  const web = build(dialog, "web");
  assert.include(web, `msg("Enable ${name} to start capturing windows.")`);
  assert.include(web, `msg("Check ${name} in GNOME Extensions, then try again.")`);
  assert.include(web, '"The T3 Code GNOME extension lets you capture');
  assert.include(web, "It's included with T3 Factory.");

  const desktop = build("apps/desktop/src/snapShot/GnomeCaptureSetup.ts", "desktop");
  assert.include(desktop, "The T3 Code extension is running.");
  assert.include(desktop, "Enable the T3 Code extension to allow");
  assert.include(desktop, "Update T3 Factory instead of replacing it.");
  assert.include(desktop, "Restarting T3 Factory alone is not enough.");
  assert.include(desktop, "T3 Factory will not enable your other extensions");
});

// Each probe goes in a file with no other mention. One run of the check covers all three.
const SPLIT_NAMES = [
  [
    "concatenated literals",
    "packages/shared/src/usageLimits.ts",
    'export const probe = "T3 " + "Code";',
  ],
  [
    "JSX text around a literal",
    "apps/web/src/components/ui/button.tsx",
    'export const probe = <span>T3{" "}Code</span>;',
  ],
  [
    "an escaped letter",
    "packages/shared/src/semver.ts",
    String.raw`export const probe = "T3 Code";`,
  ],
] as const;
let splitProblems: ReadonlyArray<string> | undefined;

it.each(SPLIT_NAMES)("fails the check on a name written as %s", (_shape, file, line) => {
  splitProblems ??= checkBrand(
    toolRoot,
    new Map(SPLIT_NAMES.map(([, path, added]) => [path, `${read(path)}\n${added}\n`])),
  ).problems;
  assert.strictEqual(splitProblems.length, SPLIT_NAMES.length, splitProblems.join("\n"));
  const own = splitProblems.filter((problem) => problem.startsWith(`${file}:`));
  assert.strictEqual(own.length, 1, `${line}\n${splitProblems.join("\n")}`);
  assert.include(own[0], 'unclassified "T3 Code"');
});

it("renames a `<T>`'s own words and not what its variables hold", () => {
  const output = brand.source(
    "apps/web/src/example.tsx",
    [
      'import { T, Var } from "gt-react";',
      'const a = <T>Restart T3 Code on <Var>{"C:/work/T3 Code"}</Var>.</T>;',
      'const b = <T>Open <Var>{ready ? "T3 Code" : name}</Var></T>;',
    ].join("\n"),
    "web",
  )!;
  assert.include(output, '>Restart T3 Factory on <Var>{"C:/work/T3 Code"}</Var>.</T>');
  assert.include(output, '<T>Open <Var>{ready ? "T3 Code" : name}</Var></T>');
});

it("leaves model-facing text, protocol markers and shim markers in the real sources", () => {
  for (const [file, marker] of [
    ["packages/contracts/src/orchestrationV2.ts", "[T3 Code: scheduled task"],
    ["apps/desktop/src/app/DesktopCliShim.ts", "Written by T3 Code:"],
    ["apps/server/src/provider/CodexProvider.ts", '"T3 Code"'],
    ["apps/server/src/mcp/toolkits/theme/tools.ts", "Restyle T3 Code itself"],
  ] as const) {
    assert.include(brand.source(file, read(file), null) ?? read(file), marker);
  }
});

it("fails on a mention nobody has classified, so an upstream sync cannot slip one in", () => {
  const added = "apps/web/src/components/settings/ThemePreviewCircles.tsx";
  const quiet = "packages/shared/src/usageLimits.ts";
  const { problems } = checkBrand(
    toolRoot,
    new Map([
      [added, `${read(added)}\nexport const probe = "T3 Code";\n`],
      [quiet, `${read(quiet)}\nexport const probe = "Ask T3 Code anything";\n`],
    ]),
  );
  assert.strictEqual(problems.length, 2, problems.join("\n"));
  assert.include(problems.join("\n"), `${added}: brand lists "T3 Code" 1x, found 2x`);
  assert.include(problems.join("\n"), 'unclassified "Ask T3 Code anything"');
});

it("counts Factory's own notice about upstream as a factual mention", () => {
  const about = "apps/web/src/components/settings/SettingsPanels.tsx";
  assert.strictEqual(brand.audit(about, read(about), "web").counts.mention, 1);
});

it("sends the web recovery screen to Factory, not upstream", () => {
  const screen = build("apps/web/src/lib/bootError.ts", "web");
  assert.include(screen, "Codeseys-Labs/t3factory/issues/new");
  assert.include(screen, "docs/user/factory.md#if-it-will-not-start");
  assert.notInclude(screen, "pingdotgg");
  assert.notInclude(screen, "t3.codes/download");
  assert.notInclude(screen, 'boot-error-command" }');
});

it("renames the title upstream's vite.config.ts writes into the page", () => {
  const plugin = (
    NodeModule.createRequire(import.meta.url)("../factory/brand/vite.cjs") as () => {
      transformIndexHtml: { order: string; handler: (html: string) => string };
    }
  )().transformIndexHtml;
  assert.strictEqual(plugin.order, "post");
  assert.strictEqual(
    plugin.handler("<title>T3 Code (Beta)</title>"),
    "<title>T3 Factory (Beta)</title>",
  );
});

it("leaves other literals of a file it was not told to rename", () => {
  const prompt = "packages/provider-core/src/server/runtimeInstructions.ts";
  assert.isUndefined(brand.source(prompt, read(prompt), null));
  const shim = build("apps/desktop/src/app/DesktopCliCommand.ts", "desktop");
  assert.include(shim, "# Added by T3 Code");
});

it("puts the branded source and catalog in front of Metro's own worker", () => {
  const require = NodeModule.createRequire(import.meta.url);
  const worker = require("../factory/brand/metro-worker.cjs") as {
    transform: (...args: unknown[]) => unknown;
  };
  const echo = NodePath.join(toolRoot, "factory/brand/testing/echo-worker.cjs");
  const projectRoot = NodePath.join(toolRoot, "apps/mobile");
  const through = (file: string) =>
    String(
      worker.transform(
        { factoryBrandWorker: echo },
        projectRoot,
        file,
        Buffer.from(read(`apps/mobile/${file}`)),
        {},
      ),
    );
  assert.include(through("src/components/BrandMark.tsx"), ">T3 Factory</Text>");
  assert.include(through("src/i18n/translations/en.json"), "T3 Factory");
  const wrapped = through("src/features/wrapped/wrappedWebBundle.generated.json");
  assert.include(wrapped, "T3 Factory Wrapped");
  assert.include(wrapped, "Everyone in T3 Code");
  assert.include(wrapped, "Twój rok w T3 Factory");
  assert.include(through("src/components/brandAssets.ts"), "factory/brand/art/assets/prod/");
});

// Expo CLI puts its own worker in front and never asks ours for a cache key.
it("keys Metro's cache on the brand rules through the config itself", () => {
  const withBrand = NodeModule.createRequire(import.meta.url)("../factory/brand/metro.cjs") as (
    config: object,
  ) => { cacheVersion: string };
  const { cacheVersion } = withBrand({ cacheVersion: "upstream", transformer: {} });
  assert.strictEqual(cacheVersion, `upstream:${brand.fingerprint("mobile")}`);
});

it("draws the same mark in the replaced wordmarks as in the artwork", () => {
  for (const app of ["web", "mobile"]) {
    assert.include(
      read(`factory/brand/modules/apps/${app}/src/components/T3Wordmark.tsx`),
      MARK_PATH,
    );
  }
});

it("refuses to rewrite the checkout", () => {
  assert.throws(() => applyBrand(toolRoot), "never the checkout");
});
