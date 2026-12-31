#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- The brand transform is plain synchronous Node.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import sharp from "sharp";
import {
  createBrand,
  mayMention,
  mentions,
  scannedFiles,
  toolRoot,
} from "../factory/brand/transform.cjs";
import { BRAND_ASSET_PATHS } from "./lib/brand-assets.ts";

class FactoryBrandError extends Schema.TaggedError<FactoryBrandError>()("FactoryBrandError", {
  message: Schema.String,
}) {}

const LOCALES = ["en", "de", "es", "fr", "ja", "ko", "pl", "pt-BR", "ru", "sv", "zh"];

type App = "web" | "mobile" | "desktop";
const appOf = (file: string): App | null =>
  (/^apps\/(web|mobile|desktop)\//.exec(file)?.[1] as App | undefined) ?? null;

const filesUnder = (directory: string) =>
  NodeFS.readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      NodePath.relative(directory, NodePath.join(entry.parentPath, entry.name)).replaceAll(
        "\\",
        "/",
      ),
    );

/**
 * Brands what no bundler plugin reaches, in an exported copy of the repository: the server, the
 * desktop main process, packaging text and artwork. Web and mobile JavaScript are branded as they
 * bundle.
 */
export function applyBrand(directory: string): number {
  const root = NodeFS.realpathSync(directory);
  const fromCheckout = NodePath.relative(NodeFS.realpathSync(toolRoot), root);
  if (!fromCheckout.startsWith("..") && !NodePath.isAbsolute(fromCheckout)) {
    throw new FactoryBrandError({ message: "apply rewrites a staged copy, never the checkout" });
  }
  const brand = createBrand(root);
  const problems: string[] = [];
  let changed = 0;
  const write = (file: string, next: string | undefined) => {
    const before = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    if (next === undefined || next === before) return;
    NodeFS.writeFileSync(NodePath.join(root, file), next);
    changed += 1;
  };
  const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  // Web and mobile sources are left to their bundlers.
  for (const file of scannedFiles(root).filter((file) => !/^apps\/(?:web|mobile)\//.test(file))) {
    if (/\.tsx?$/.test(file)) write(file, brand.source(file, read(file), appOf(file), problems));
    else if (brand.inventory[file]?.brand) write(file, brand.text(file, read(file)));
  }
  const translations = "apps/desktop/src/i18n/translations";
  for (const name of NodeFS.readdirSync(NodePath.join(root, translations))) {
    const file = `${translations}/${name}`;
    write(file, brand.catalog(file, read(file)));
  }
  const art = NodePath.join(brand.brandDir, "art");
  NodeFS.cpSync(art, root, { recursive: true });
  if (problems.length) throw new FactoryBrandError({ message: problems.join("\n") });
  return changed + filesUnder(art).length;
}

/**
 * Accounts for every mention of upstream's name in what Factory builds, and finds every rule that
 * upstream has moved out from under. `edited` stands in for files' contents, for tests.
 */
export function checkBrand(root = toolRoot, edited: ReadonlyMap<string, string> = new Map()) {
  const brand = createBrand(root);
  const problems: string[] = [];
  const counts = { branded: 0, mention: 0, preserve: 0 };
  const exists = (file: string) => NodeFS.existsSync(NodePath.join(root, file));
  const read = (file: string) =>
    edited.get(file) ?? NodeFS.readFileSync(NodePath.join(root, file), "utf8");
  const english = (["web", "mobile", "desktop"] as const).map(
    (app) =>
      JSON.parse(read(`apps/${app}/src/i18n/translations/en.json`)) as Record<string, unknown>,
  );
  const keys = new Set(english.flatMap((catalog) => Object.keys(catalog)));

  for (const { hash, english: text } of brand.rules.keep) {
    const found = english.some((catalog) => mentions(JSON.stringify(catalog[hash] ?? "")));
    if (!found) problems.push(`keep ${hash} (${text}) names no catalog message`);
  }

  const scanned = new Set(scannedFiles(root));
  for (const file of Object.keys(brand.inventory)) {
    if (!scanned.has(file))
      problems.push(`${file}: inventory entry for a file that is not scanned`);
  }
  for (const file of new Set(brand.rules.replace.map((entry) => entry.file))) {
    if (!scanned.has(file)) problems.push(`${file}: replacement target is not scanned`);
  }
  const replaced = new Set(brand.rules.replace.map((entry) => entry.file));
  for (const file of scanned) {
    const content = read(file);
    if (!mayMention(content) && !brand.inventory[file] && !replaced.has(file)) continue;
    // Packages ship inside the web and mobile bundles; neither has a `<T>` of its own.
    const app = appOf(file);
    const audit = brand.audit(file, content, app);
    problems.push(...audit.problems);
    counts.branded += audit.counts.branded;
    counts.mention += audit.counts.mention;
    counts.preserve += audit.counts.preserve;
    if (!/\.tsx?$/.test(file)) continue;
    const next = brand.source(file, content, app);
    for (const [, hash] of next?.matchAll(/_hash(?:: |=)"([0-9a-f]+)"/g) ?? []) {
      if (!keys.has(hash!)) problems.push(`${file}: ${hash} is not a message in any catalog`);
    }
  }

  const replacements = brand.rules.replace.map((entry) => entry.replace).join("\n");
  for (const [id, message] of Object.entries(brand.messages)) {
    if (!replacements.includes(`__msg:${id}__`)) problems.push(`message ${id} is never used`);
    for (const locale of LOCALES) {
      if (!message[locale]) problems.push(`message ${id} has no ${locale} text`);
    }
  }

  for (const kind of ["art", "modules"]) {
    for (const file of filesUnder(NodePath.join(brand.brandDir, kind))) {
      if (!exists(file)) problems.push(`factory/brand/${kind}/${file} replaces no upstream file`);
    }
  }
  for (const file of Object.values(BRAND_ASSET_PATHS)) {
    if (/\.(?:png|ico)$/.test(file) && !exists(`factory/brand/art/${file}`)) {
      problems.push(`${file} has no Factory artwork`);
    }
  }
  return { problems, counts };
}

// The interim mark: a sawtooth roof, a chimney and three windows, on a 64-unit grid.
export const MARK_PATH =
  "M6 56V14h10v20l14-10v10l14-10v10l14-10v32zM14 42v7h8v-7zM28 42v7h8v-7zM42 42v7h8v-7z";
const MARK_BOUNDS = { width: 52, centreX: 32, centreY: 35 };

const mark = (fill: string, width: number, x: number, y: number) => {
  const scale = width / MARK_BOUNDS.width;
  const dx = x - MARK_BOUNDS.centreX * scale;
  const dy = y - MARK_BOUNDS.centreY * scale;
  return `<path d="${MARK_PATH}" fill="${fill}" fill-rule="evenodd" transform="translate(${dx} ${dy}) scale(${scale})"/>`;
};

const svg = (width: number, height: number, body: string, attributes = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"${attributes}>${body}</svg>\n`;

type Variant = "dev" | "nightly" | "prod";
const VARIANTS: Record<Variant, { from: string; to: string; mark: string }> = {
  dev: { from: "#2E7BE8", to: "#1630B8", mark: "#FFFFFF" },
  nightly: { from: "#101538", to: "#2A1650", mark: "#F5A524" },
  prod: { from: "#151517", to: "#151517", mark: "#F5A524" },
};

function backdrop(variant: Variant, size: number, shape: string) {
  const { from, to } = VARIANTS[variant];
  const step = size / 8;
  const detail =
    variant === "dev"
      ? `<path d="${[1, 2, 3, 4, 5, 6, 7].map((i) => `M${i * step} 0V${size}M0 ${i * step}H${size}`).join("")}" stroke="#FFFFFF" stroke-opacity=".14" stroke-width="${size / 400}"/>`
      : variant === "nightly"
        ? [
            [0.18, 0.2],
            [0.78, 0.16],
            [0.86, 0.72],
            [0.12, 0.78],
          ]
            .map(
              ([x, y]) =>
                `<circle cx="${x! * size}" cy="${y! * size}" r="${size / 110}" fill="#FFFFFF" opacity=".6"/>`,
            )
            .join("")
        : "";
  return `<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient><clipPath id="tile">${shape}</clipPath></defs><g clip-path="url(#tile)"><rect width="${size}" height="${size}" fill="url(#bg)"/>${detail}</g>`;
}

/** A square icon. `inset` is the transparent margin macOS keeps around its tile. */
function icon(variant: Variant, size: number, { inset = 0, radius = 0.225, markWidth = 0.6 } = {}) {
  const margin = inset * size;
  const side = size - margin * 2;
  const shape = `<rect x="${margin}" y="${margin}" width="${side}" height="${side}" rx="${radius * side}"/>`;
  return svg(
    size,
    size,
    backdrop(variant, size, shape) +
      mark(VARIANTS[variant].mark, side * markWidth, size / 2, size / 2),
  );
}

const png = (source: string) => sharp(Buffer.from(source)).png({ compressionLevel: 9 }).toBuffer();

/** An ICO of PNG entries, which Windows and browsers read. */
async function ico(variant: Variant) {
  const sizes = [16, 32, 48, 64, 128, 256];
  const images = await Promise.all(
    sizes.map((size) => png(icon(variant, size, { markWidth: 0.72 }))),
  );
  const header = Buffer.alloc(6 + sizes.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const at = 6 + index * 16;
    header.writeUInt8(sizes[index]! % 256, at);
    header.writeUInt8(sizes[index]! % 256, at + 1);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(image.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}

function dmg(nightly: boolean) {
  const ink = nightly ? "#EDF0FF" : "#303034";
  const soft = nightly ? "#D0CFE6" : "#626269";
  const text = (y: number, size: number, weight: number, fill: string, value: string) =>
    `<text x="320" y="${y}" fill="${fill}" font-family="Helvetica" font-size="${size}" font-weight="${weight}" text-anchor="middle">${value}</text>`;
  const body = [
    `<rect width="640" height="432" fill="${nightly ? "#171B42" : "#E9E9EB"}"/>`,
    mark(ink, 30, 47, 35),
    nightly
      ? `<text x="608" y="38" fill="#C3C8E5" font-family="Helvetica" font-size="9" text-anchor="end">NIGHTLY</text>`
      : "",
    text(104, 23, 700, ink, "Drag T3 Factory into Applications."),
    `<path d="M270 204Q320 179 370 204M358 190L370 204L351 209" stroke="${soft}" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`,
    text(367, 12, 400, soft, "Once copied, open it from Applications."),
  ].join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="864" viewBox="0 0 640 432">${body}</svg>\n`;
}

/**
 * Every upstream artwork file the fork replaces, by repository path. Mobile's launcher, splash,
 * notification and widget art are left until Factory ships a mobile build.
 */
async function artwork(): Promise<Map<string, string | Buffer>> {
  const files = new Map<string, string | Buffer>();
  const prefix = (variant: Variant) =>
    variant === "dev" ? "blueprint" : variant === "nightly" ? "nightly" : "black";
  for (const variant of ["dev", "nightly", "prod"] as const) {
    const base = `assets/${variant}/${prefix(variant)}`;
    files.set(`${base}-ios-1024.png`, await png(icon(variant, 1024)));
    files.set(`${base}-universal-1024.png`, await png(icon(variant, 1024)));
    files.set(`${base}-macos-1024.png`, await png(icon(variant, 1024, { inset: 100 / 1024 })));
    const web = variant === "prod" ? "assets/prod/t3-black" : base;
    for (const [name, size] of [
      ["web-favicon-16x16", 16],
      ["web-favicon-32x32", 32],
      ["web-apple-touch-180", 180],
      ["web-icon-192x192", 192],
      ["web-icon-512x512", 512],
    ] as const) {
      files.set(`${web}-${name}.png`, await png(icon(variant, size, { markWidth: 0.68 })));
    }
    files.set(`${web}-web-favicon.ico`, await ico(variant));
    files.set(
      variant === "prod" ? "assets/prod/t3-black-windows.ico" : `${base}-windows.ico`,
      await ico(variant),
    );
  }
  // The checked-in web icons are upstream's development set.
  for (const [name, size] of [
    ["apple-touch-icon", 180],
    ["favicon-16x16", 16],
    ["favicon-32x32", 32],
    ["icon-192x192", 192],
    ["icon-512x512", 512],
  ] as const) {
    files.set(`apps/web/public/${name}.png`, await png(icon("prod", size, { markWidth: 0.68 })));
  }
  files.set("apps/web/public/favicon.ico", await ico("prod"));
  files.set("assets/prod/logo.svg", icon("prod", 128, { radius: 0.08, markWidth: 0.62 }));
  files.set("apps/desktop/resources/dmg/dmg-background-latest.svg", dmg(false));
  files.set("apps/desktop/resources/dmg/dmg-background-nightly.svg", dmg(true));
  return files;
}

const command = Command.make("factory-brand").pipe(
  Command.withDescription("Name the T3 Factory build."),
  Command.withSubcommands([
    Command.make("check", {}, () =>
      Effect.gen(function* () {
        const { problems, counts } = checkBrand();
        if (problems.length) {
          return yield* new FactoryBrandError({
            message: [
              ...problems,
              "Classify each new mention in factory/brand/inventory.json as brand, mention or preserve.",
            ].join("\n"),
          });
        }
        yield* Console.log(
          `factory-brand: ok (${counts.branded} branded, ${counts.mention} factual mentions, ${counts.preserve} preserved)`,
        );
      }),
    ),
    Command.make("apply", { dir: Flag.String("dir") }, ({ dir }) =>
      Effect.suspend(() => Console.log(`factory-brand: wrote ${applyBrand(dir)} files`)),
    ),
    Command.make("art", {}, () =>
      Effect.gen(function* () {
        const files = yield* Effect.promise(artwork);
        for (const [file, content] of files) {
          const target = NodePath.join(toolRoot, "factory/brand/art", file);
          NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
          NodeFS.writeFileSync(target, content);
        }
        yield* Console.log(`factory-brand: drew ${files.size} files`);
      }),
    ),
  ]),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
