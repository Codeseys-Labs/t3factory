// @effect-diagnostics nodeBuiltinImport:off - Reads the sources the build would rename.
import * as NodeFS from "node:fs";
import { GTProvider, initializeGT, T, useGT } from "gt-react";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformWithOxc } from "vite-plus";
import { describe, expect, it } from "vite-plus/test";

import { createBrand, toolRoot } from "../../../../factory/brand/transform.cjs";

// Node resolves GT's server entry, which has its own setup call.
initializeGT({ defaultLocale: "en", locales: ["en", "de"] });
const brand = createBrand();
const read = (file: string) => NodeFS.readFileSync(`${toolRoot}/${file}`, "utf8");

// The two ways upstream writes this page's title and the sidebar's label, as the build emits them.
async function builtTitle() {
  const file = "apps/web/src/components/onboarding/WelcomePage.tsx";
  const template = /<T _hash="[0-9a-f]+">Welcome to T3 Factory<\/T>/.exec(
    brand.source(file, read(file), "web")!,
  )![0];
  const sidebar = "apps/web/src/components/sidebar/SidebarChrome.tsx";
  const label = /gt\("T3 Factory home", \{[^}]*\}\)/.exec(
    brand.source(sidebar, read(sidebar), "web")!,
  )![0];
  const { code } = await transformWithOxc(
    `function Title() { const gt = useGT(); return <h1 aria-label={${label}}>${template}</h1>; }`,
    "title.tsx",
    { jsx: { runtime: "classic" } },
  );
  return new Function("React", "T", "useGT", `${code} return Title;`)(
    React,
    T,
    useGT,
  ) as React.ComponentType;
}

async function render(translations: Record<string, unknown>) {
  const Title = await builtTitle();
  return renderToStaticMarkup(
    <GTProvider locale="de" translations={{ de: translations as never }}>
      <Title />
    </GTProvider>,
  );
}

describe("build-time branding in a German client", () => {
  it("shows T3 Factory when it falls back to the English source", async () => {
    expect(await render({})).toBe('<h1 aria-label="T3 Factory home">Welcome to T3 Factory</h1>');
  });

  it("finds the German translation under upstream's key, renamed", async () => {
    const file = "apps/web/src/i18n/translations/de.json";
    const markup = await render(JSON.parse(brand.catalog(file, read(file))!));
    expect(markup).toContain("T3 Factory");
    expect(markup).not.toContain("T3 Code");
    expect(markup).not.toContain("Welcome");
  });
});
