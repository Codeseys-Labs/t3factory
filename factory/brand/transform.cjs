/* Build-time product naming for the T3 Factory fork. Upstream sources stay untouched in git:
 * the Vite plugin, the Metro worker and `scripts/factory-brand.ts apply` all run this. */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const nodeCrypto = require("node:crypto");
const { createRequire } = require("node:module");

// Dependencies come from the checkout that holds this file. Sources and rules come from the tree
// being built, which for a desktop stage is an export with no node_modules of its own yet.
const toolRoot = path.resolve(__dirname, "../..");
const requireFrom = (dir) => createRequire(path.join(toolRoot, dir, "package.json"));
let loaded;
function dependencies() {
  if (loaded) return loaded;
  const shared = requireFrom("packages/shared");
  const internal = shared.resolve("gt-i18n/internal");
  loaded = {
    hashSource: createRequire(internal)("generaltranslation/id").hashSource,
    parseSync: requireFrom("scripts")("vite-plus").parseSync,
  };
  return loaded;
}

const NAME = /T3((?:\s|&nbsp;|\\u00a0)+)Code(?![A-Za-z])/g;
const mentions = (text) => new RegExp(NAME.source).test(text);
const brand = (text) => text.replace(NAME, "T3$1Factory");
// Translations also hyphenate compounds ("T3-Code-Server") and inflect ("T3 Codes").
const TRANSLATED = /T3([\s -])Code(?=s?(?![A-Za-z]))/g;
const brandTranslation = (text) => text.replace(TRANSLATED, "T3$1Factory");

const SOURCE = /\.(?:ts|tsx)$/;
const CATALOG = /^apps\/(web|mobile|desktop)\/src\/i18n\/translations\/([A-Za-z-]+)\.json$/;
const GT_PACKAGES = new Set(["gt-react", "gt-react-native", "gt-i18n"]);

function walk(node, visit, parent, key) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit, parent, key);
    return;
  }
  if (!node || typeof node !== "object") return;
  const isNode = typeof node.type === "string";
  if (isNode && visit(node, parent, key) === false) return;
  for (const name in node) {
    if (name !== "type") walk(node[name], visit, isNode ? node : parent, isNode ? name : key);
  }
}

const literalValue = (node) => {
  if (node?.type === "Literal") return typeof node.value === "string" ? node.value : undefined;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return undefined;
};

// GT's variable components: what they hold is a value, not part of the message.
const VARIABLES = new Set(["Var", "Num", "DateTime", "Currency", "RelativeTime"]);
const branches = (element) =>
  element.openingElement.attributes
    .filter((a) => a.type === "JSXAttribute")
    .filter((a) => !["branch", "n", "locales"].includes(a.name.name))
    .sort((a, b) => a.name.name.localeCompare(b.name.name));

/** Visits the text a `<T>` template itself says, never what an expression or variable holds. */
function staticText(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) staticText(child, visit);
    return;
  }
  switch (node?.type) {
    case "JSXText":
      return visit(node);
    case "Literal":
      return typeof node.value === "string" ? visit(node) : undefined;
    case "TemplateLiteral":
      return node.expressions.length === 0 ? visit(node.quasis[0]) : undefined;
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
      return staticText(node.expression, visit);
    case "JSXFragment":
      return staticText(node.children, visit);
    case "JSXElement": {
      const name = node.openingElement.name.name;
      if (VARIABLES.has(name)) return;
      staticText(node.children, visit);
      if (name !== "Branch" && name !== "Plural") return;
      for (const branch of branches(node)) staticText(branch.value, visit);
    }
  }
}

function bindingNames(pattern, names = []) {
  if (pattern?.type === "Identifier") names.push(pattern.name);
  if (pattern?.type === "AssignmentPattern") bindingNames(pattern.left, names);
  if (pattern?.type === "RestElement") bindingNames(pattern.argument, names);
  if (pattern?.type === "TSParameterProperty") bindingNames(pattern.parameter, names);
  if (pattern?.type === "ArrayPattern") {
    for (const element of pattern.elements) bindingNames(element, names);
  }
  if (pattern?.type === "ObjectPattern") {
    for (const p of pattern.properties) bindingNames(p.value ?? p.argument, names);
  }
  return names;
}

const IMPORTED = { msg: "marker", gt: "translate", T: "template", useGT: "hook", getGT: "hook" };

/** The `var` names a function or module body declares, wherever in its blocks they sit. */
function hoisted(body) {
  const names = [];
  walk(body, (node) => {
    if (/Function|^StaticBlock$|^TSModuleBlock$/.test(node.type)) return false;
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      for (const { id } of node.declarations) bindingNames(id, names);
    }
  });
  return names;
}

/**
 * GT's translator calls and `<T>` elements, found by what their name is bound to in scope. Anything
 * whose binding cannot be traced to a GT import is left alone, however it is named.
 */
function gtSites(program) {
  const calls = [];
  const templates = [];
  const find = (scope, space, name) => {
    for (let s = scope; s; s = s.parent) if (s[space].has(name)) return s[space].get(name);
    return undefined;
  };
  const child = (parent) => ({ parent, names: new Map(), types: new Map() });
  // `ReturnType<typeof useGT>`, or a local alias of it, where `useGT` is GT's own.
  const translatorType = (type, scope) => {
    if (type?.type !== "TSTypeReference" || type.typeName.type !== "Identifier") return false;
    const local = find(scope, "types", type.typeName.name);
    if (local !== undefined) return local;
    const argument = type.typeArguments?.params[0];
    if (type.typeName.name === "Awaited") return translatorType(argument, scope);
    return (
      type.typeName.name === "ReturnType" &&
      argument?.type === "TSTypeQuery" &&
      find(scope, "names", argument.exprName.name) === "hook"
    );
  };
  const declare = (scope, statement) => {
    if (statement?.type === "ExportNamedDeclaration") return declare(scope, statement.declaration);
    if (statement?.type === "ImportDeclaration") {
      for (const specifier of statement.specifiers) {
        const role = GT_PACKAGES.has(statement.source.value)
          ? IMPORTED[specifier.imported?.name]
          : undefined;
        scope.names.set(specifier.local.name, role);
        scope.types.set(specifier.local.name, false);
      }
    } else if (statement?.type === "VariableDeclaration") {
      // `var` is not scoped to its block: `hoisted` declares it, as nothing known.
      if (statement.kind === "var") return;
      for (const { id, init } of statement.declarations) {
        const call = init?.type === "AwaitExpression" ? init.argument : init;
        const hook =
          statement.kind === "const" &&
          call?.type === "CallExpression" &&
          find(scope, "names", call.callee.name) === "hook";
        for (const name of bindingNames(id)) {
          scope.names.set(name, hook && id.type === "Identifier" ? "translate" : undefined);
        }
      }
    } else if (statement?.type === "TSTypeAliasDeclaration") {
      scope.types.set(statement.id.name, translatorType(statement.typeAnnotation, scope));
    } else if (statement?.id?.name) {
      scope.names.set(statement.id.name, undefined);
      scope.types.set(statement.id.name, false);
    }
  };
  // Imports, then types, so that what is declared later in a body can still be resolved.
  const declareAll = (scope, body) => {
    const rank = (statement) => {
      const { type } = statement.declaration ?? statement;
      return type === "ImportDeclaration" ? 0 : type === "TSTypeAliasDeclaration" ? 1 : 2;
    };
    for (const statement of [...body].sort((a, b) => rank(a) - rank(b))) declare(scope, statement);
  };
  const visit = (node, scope) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item, scope);
      return;
    }
    if (!node || typeof node !== "object") return;
    let inner = scope;
    if (/^(?:Program|BlockStatement|StaticBlock|TSModuleBlock)$/.test(node.type)) {
      inner = child(scope);
      declareAll(inner, node.body);
      if (node.type !== "BlockStatement") {
        for (const name of hoisted(node.body)) inner.names.set(name, undefined);
      }
    } else if (node.type === "SwitchStatement") {
      inner = child(scope);
      declareAll(
        inner,
        node.cases.flatMap((c) => c.consequent),
      );
    } else if (/Function(?:Declaration|Expression)$/.test(node.type)) {
      inner = child(scope);
      if (node.id) inner.names.set(node.id.name, undefined);
      for (const { name } of node.typeParameters?.params ?? []) {
        inner.types.set(name.name ?? name, false);
      }
      for (const param of node.params) {
        for (const name of bindingNames(param)) inner.names.set(name, undefined);
        // A translator handed down as an argument is known by its declared type.
        const binding = param.type === "AssignmentPattern" ? param.left : param;
        if (
          binding.type === "Identifier" &&
          translatorType(binding.typeAnnotation?.typeAnnotation, inner)
        ) {
          inner.names.set(binding.name, "translate");
        }
      }
      for (const name of hoisted(node.body)) inner.names.set(name, undefined);
    } else if (/^(?:CatchClause|ForStatement|ForInStatement|ForOfStatement)$/.test(node.type)) {
      inner = child(scope);
      for (const name of bindingNames(node.param)) inner.names.set(name, undefined);
      declare(inner, node.init ?? node.left);
    }
    if (node.type === "TaggedTemplateExpression") {
      const tag = node.tag.type === "CallExpression" ? node.tag.callee : node.tag;
      const role = tag.type === "Identifier" && find(inner, "names", tag.name);
      if (role === "translate" || role === "marker")
        calls.push({ node, marker: role === "marker" });
    }
    if (node.type === "CallExpression" && node.callee.type === "Identifier") {
      const role = find(inner, "names", node.callee.name);
      if (role === "translate" || role === "marker") {
        calls.push({ node, marker: role === "marker" });
      }
    }
    if (
      node.type === "JSXElement" &&
      find(inner, "names", node.openingElement.name.name) === "template"
    ) {
      templates.push(node);
    }
    for (const name in node) if (name !== "type") visit(node[name], inner);
  };
  visit(program, undefined);
  return { calls, templates };
}

/** Every piece of a source file that holds text: not comments, import paths or literal types. */
function textNodes(program) {
  const found = [];
  walk(program, (node, parent, key) => {
    if (node.type === "ImportDeclaration" || node.type === "TSLiteralType") return false;
    if (key === "source" && /^Export/.test(parent?.type)) return false;
    const value =
      node.type === "TemplateElement"
        ? (node.value.cooked ?? node.value.raw)
        : node.type === "JSXText"
          ? node.value
          : node.type === "Literal"
            ? (node.regex?.pattern ?? node.value)
            : undefined;
    if (typeof value === "string" && mentions(value)) {
      found.push({ node, value, isKey: key === "key" && parent?.type === "Property" });
    }
  });
  return found;
}

/** The text an expression or a run of JSX is certain to hold; `null` where it cannot be known. */
function pieces(node, seen) {
  if (Array.isArray(node)) return node.flatMap((item) => pieces(item, seen));
  switch (node?.type) {
    case "Literal":
      return typeof node.value === "string" || typeof node.value === "number"
        ? [String(node.value)]
        : [null];
    case "JSXText":
      return [node.value];
    case "JSXEmptyExpression":
      return [];
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
      return pieces(node.expression, seen);
    case "TemplateLiteral":
      seen.add(node);
      return node.quasis.flatMap((quasi, index) => [
        quasi.value.cooked ?? quasi.value.raw,
        ...(index < node.expressions.length ? pieces(node.expressions[index], seen) : []),
      ]);
    case "BinaryExpression":
      if (node.operator !== "+") return [null];
      seen.add(node);
      return [...pieces(node.left, seen), ...pieces(node.right, seen)];
    default:
      return [null];
  }
}

const countOf = (text) => text.match(NAME)?.length ?? 0;

/** Mentions that exist only once literal pieces are put together, as in `"T3 " + "Code"`. */
function joinedText(program) {
  const found = [];
  const seen = new Set();
  walk(program, (node) => {
    let parts;
    if (node.type === "JSXElement" || node.type === "JSXFragment") {
      parts = pieces(node.children, seen);
    } else if (
      (node.type === "BinaryExpression" || node.type === "TemplateLiteral") &&
      !seen.has(node)
    ) {
      parts = pieces(node, seen);
    } else return;
    const runs = [[]];
    for (const part of parts) {
      if (part === null) runs.push([]);
      else runs.at(-1).push(part);
    }
    for (const run of runs) {
      const value = run.join("");
      const alone = run.reduce((total, part) => total + countOf(part), 0);
      for (const key of matchKeys(value).slice(alone)) found.push({ start: node.start, key });
    }
  });
  return found;
}

// Escapes and character references spell the name without writing it.
const cooked = (line) =>
  line.replace(
    /\\u\{([0-9a-f]+)\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})|&#x([0-9a-f]+);|&#(\d+);/gi,
    (_, braced, unicode, hex, entity, decimal) =>
      String.fromCodePoint(
        decimal ? Number(decimal) : Number.parseInt(braced ?? unicode ?? hex ?? entity, 16),
      ),
  );

// A cheap screen before parsing that, unlike the name itself, a split or escaped one cannot pass.
const mayMention = (code) => /T3|\\u|\\x|&#/.test(code);

/** Names each mention of the product in a piece of text by the words around it. */
const matchKeys = (value) =>
  [...value.matchAll(NAME)].map((match) =>
    value
      .slice(Math.max(0, match.index - 24), match.index + match[0].length + 24)
      .replace(/\s+/g, " ")
      .trim(),
  );

/** Renames the mentions whose position is in `chosen`, counting from the start of `text`. */
function brandAt(text, chosen) {
  let index = -1;
  return text.replace(NAME, (match, space) => {
    index += 1;
    return chosen.has(index) ? `T3${space}Factory` : match;
  });
}

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  hellip: "…",
  mdash: "—",
  ndash: "–",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  rarr: "→",
};
const squash = (text) => text.replace(/\s+/g, "");
const jsxText = (text) =>
  squash(
    text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (entity, name) => {
      if (name.startsWith("#x")) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
      if (name.startsWith("#")) return String.fromCodePoint(Number(name.slice(1)));
      return ENTITIES[name] ?? entity;
    }),
  );

// A `<T>` template and its catalog entry reduce to the same signature: the literal text without
// whitespace, a NUL for each variable, then each branch in name order.
function catalogSignature(value) {
  if (typeof value === "string") return squash(value);
  if (Array.isArray(value)) return value.map(catalogSignature).join("");
  if (!value || typeof value !== "object") return "";
  if ("v" in value) return "\0";
  const branches = value.d?.b ?? {};
  return (
    catalogSignature(value.c ?? "") +
    Object.keys(branches)
      .sort()
      .map((name) => catalogSignature(branches[name]))
      .join("")
  );
}

function jsxSignature(node) {
  if (Array.isArray(node)) return node.map(jsxSignature).join("");
  switch (node?.type) {
    case "JSXText":
      return jsxText(node.value);
    case "Literal":
    case "TemplateLiteral": {
      const value = literalValue(node);
      return value === undefined ? "\0" : squash(value);
    }
    case "JSXEmptyExpression":
      return "";
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
      return jsxSignature(node.expression);
    case "JSXFragment":
      return jsxSignature(node.children);
    case "JSXElement": {
      const name = node.openingElement.name.name;
      if (VARIABLES.has(name)) return "\0";
      if (name !== "Branch" && name !== "Plural") return jsxSignature(node.children);
      return (
        jsxSignature(node.children) +
        branches(node)
          .map((a) => jsxSignature(a.value))
          .join("")
      );
    }
    default:
      return "\0";
  }
}

const deepBrand = (value) => {
  if (typeof value === "string") return brandTranslation(value);
  if (Array.isArray(value)) return value.map(deepBrand);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, deepBrand(child)]));
};

// What the drift check reads: everything a Factory build of web, desktop and server is made from,
// and mobile's JavaScript. Mobile's native sources and app config wait for a Factory mobile build.
const SCANNED_DIRS = [
  "apps/web/src",
  "apps/web/public",
  "apps/mobile/src",
  "apps/desktop/src",
  "apps/desktop/resources",
  "apps/desktop/gnome-extension",
  "apps/desktop/scripts",
  "apps/server/src",
];
const SCANNED_FILES = [
  "apps/web/index.html",
  "apps/web/vite.config.ts",
  "apps/desktop/package.json",
  "scripts/build-desktop-artifact.ts",
];
const SCANNED = /\.(?:[cm]?[jt]sx?|css|html|json|webmanifest|xml|svg|nsh|plist|sh|ps1|desktop)$/;
const SKIPPED =
  /\.(?:test|testkit|fixture|d)\.|(?:^|\/)(?:node_modules|translations|testkit|testing|fixtures|__fixtures__|provider-testing)\//;

function scannedFiles(root) {
  const packages = fs
    .readdirSync(path.join(root, "packages"))
    .map((name) => `packages/${name}/src`);
  const files = [...SCANNED_DIRS, ...packages].flatMap((directory) => {
    const from = path.join(root, directory);
    if (!fs.existsSync(from)) return [];
    return fs
      .readdirSync(from, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
      );
  });
  return [...files, ...SCANNED_FILES].filter((file) => SCANNED.test(file) && !SKIPPED.test(file));
}

function createBrand(root = toolRoot, inventory) {
  const brandDir = path.join(root, "factory/brand");
  const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
  const rules = readJson(path.join(brandDir, "rules.json"));
  const messages = readJson(path.join(brandDir, "messages.json"));
  const classified = inventory ?? readJson(path.join(brandDir, "inventory.json"));
  const kept = new Set(rules.keep.map((entry) => entry.hash));
  const replacements = Map.groupBy(rules.replace, (entry) => entry.file);
  // Factory's own sentences name upstream on purpose.
  const ownText = new Set(Object.values(messages).map((message) => message.en));

  const catalogDir = (app) => path.join(root, "apps", app, "src/i18n/translations");
  const englishCatalogs = new Map();
  const english = (app) => {
    const file = path.join(catalogDir(app), "en.json");
    const modified = fs.statSync(file).mtimeMs;
    let entry = englishCatalogs.get(app);
    if (entry?.modified !== modified) {
      entry = { modified, catalog: readJson(file) };
      englishCatalogs.set(app, entry);
    }
    return entry.catalog;
  };

  const withMessages = (text) =>
    text
      .replace(
        /gt\(__msg:([a-z0-9-]+)__\)/g,
        (_, id) => "gt`" + messages[id].en.replace(/[`\\$]/g, "\\$&") + "`",
      )
      .replace(/__msg:([a-z0-9-]+)__/g, (_, id) => JSON.stringify(messages[id].en));

  /** Applies a file's exact replacements. A tree that already has them is left as it is. */
  function replaceIn(file, code, problems) {
    let text = code.includes("\r\n") ? code.replaceAll("\r\n", "\n") : code;
    for (const { find, replace } of replacements.get(file) ?? []) {
      const next = withMessages(replace);
      const done = text.includes(next);
      if (text.includes(find) && !(done && next.includes(find))) {
        text = text.replaceAll(find, () => next);
      } else if (!done) {
        problems.push(`${file}: replacement no longer matches: ${find.slice(0, 80)}`);
      }
    }
    return text;
  }

  function templateHash(element, app, signature) {
    const context = element.openingElement.attributes.find((a) => a.name?.name === "context")?.value
      ?.value;
    const { hashSource } = dependencies();
    const matches = Object.entries(english(app)).filter(
      ([key, source]) =>
        catalogSignature(source) === signature &&
        hashSource({ source, dataFormat: "JSX", ...(context ? { context } : {}) }) === key,
    );
    return matches.length === 1 ? matches[0][0] : undefined;
  }

  const parse = (file, code, problems) => {
    const parsed = dependencies().parseSync(file, code);
    if (!parsed.errors?.length) return parsed.program;
    problems.push(`${file}: could not parse: ${parsed.errors[0].message}`);
    return undefined;
  };

  function messageTree(template, leaves) {
    const parts = [];
    for (const [i, quasi] of template.quasis.entries()) {
      leaves.push(quasi);
      if (quasi.value.cooked) parts.push(quasi.value.cooked);
      const hole = template.expressions[i];
      if (!hole) continue;
      if (hole.type === "ObjectExpression") {
        parts.push([hole.properties[0]?.key?.name]);
      } else if (hole.type === "CallExpression" && hole.callee.name === "plural") {
        const [count, choices] = hole.arguments;
        const branches = {};
        for (const prop of choices.properties) {
          branches[prop.key.name] = prop.value.quasi
            ? messageTree(prop.value.quasi, leaves)
            : prop.value.value;
        }
        parts.push([count.properties[0].key.name, "plural", branches]);
      } else return undefined;
    }
    return parts.length === 1 && typeof parts[0] === "string" ? parts[0] : parts;
  }

  /** The messages GT would translate that name the product, with the key each is looked up by. */
  function gtMessages(file, code, program, app, problems) {
    const sites = gtSites(program);
    const found = [];
    for (const { node, marker } of sites.calls) {
      const tagged = node.type === "TaggedTemplateExpression";
      const message = tagged ? node.quasi : node.arguments[0];
      const options = tagged ? node.tag.arguments?.[0] : undefined;
      if (!message || !mentions(code.slice(message.start, message.end))) continue;
      const leaves = tagged ? [] : [message];
      const value = tagged ? messageTree(message, leaves) : literalValue(message);
      if (value === undefined || ownText.has(value)) continue;
      if (!leaves.some((leaf) => mentions(code.slice(leaf.start, leaf.end)))) continue;
      const context = options?.properties?.find((p) => p.key?.name === "context")?.value.value;
      const hash = dependencies().hashSource({
        source: value,
        dataFormat: "MESSAGE_TREE",
        context,
      });
      found.push({ hash, leaves, call: { message, options, marker, tagged } });
    }
    for (const element of sites.templates) {
      const leaves = [];
      staticText(element.children, (node) => leaves.push(node));
      if (!leaves.some((node) => mentions(code.slice(node.start, node.end)))) continue;
      const hash = app ? templateHash(element, app, jsxSignature(element.children)) : undefined;
      if (hash) found.push({ hash, leaves, element });
      else problems.push(`${file}: no single catalog entry for a <T> that names the product`);
    }
    return found;
  }

  /** Brands the GT messages, and the other mentions the inventory lists under `brand`. */
  function brandCode(file, code, app, problems) {
    if (!mentions(code)) return code;
    const program = parse(file, code, problems);
    if (!program) return code;

    const edits = [];
    const translated = new Set();
    const insert = (at, text) => edits.push({ start: at, end: at, text });
    const replace = (node, text) => {
      if (text !== code.slice(node.start, node.end)) {
        edits.push({ start: node.start, end: node.end, text });
      }
    };

    for (const { hash, leaves, call, element } of gtMessages(file, code, program, app, problems)) {
      for (const leaf of leaves) translated.add(leaf);
      if (kept.has(hash)) continue;
      if (element) {
        insert(element.openingElement.name.end, ` _hash="${hash}"`);
        for (const leaf of leaves) replace(leaf, brand(code.slice(leaf.start, leaf.end)));
        continue;
      }
      const { message, options, marker, tagged } = call;
      for (const leaf of leaves) replace(leaf, brand(code.slice(leaf.start, leaf.end)));
      // A plain msg returns its source string. Its branded key is added in catalog().
      if (!tagged || (marker && !options && message.expressions.length === 0)) continue;
      if (options) insert(options.start + 1, ` $_hash: "${hash}",`);
      else insert(message.start, `({ $_hash: "${hash}" })`);
    }

    const listed = classified[file]?.brand;
    if (listed) {
      for (const { node, value, isKey } of textNodes(program)) {
        if (isKey || translated.has(node)) continue;
        const chosen = new Set(
          matchKeys(value).flatMap((key, index) => (key in listed ? [index] : [])),
        );
        if (chosen.size) replace(node, brandAt(code.slice(node.start, node.end), chosen));
      }
    }

    edits.sort((a, b) => b.start - a.start || b.end - a.end);
    return edits.reduce((text, e) => text.slice(0, e.start) + e.text + text.slice(e.end), code);
  }

  /** The built text of a source file, or `undefined` when nothing changes. */
  function source(file, code, app, problems = []) {
    const swap = path.join(brandDir, "modules", file);
    if (fs.existsSync(swap)) return fs.readFileSync(swap, "utf8");
    if (!SOURCE.test(file) || /\.(?:test|d)\./.test(file)) return undefined;
    if (!/^(?:apps|packages|scripts)\//.test(file)) return undefined;
    const next = brandCode(file, replaceIn(file, code, problems), app, problems);
    return next === code.replaceAll("\r\n", "\n") ? undefined : next;
  }

  /** A file no parser reads (HTML, JSON, XML), with the lines the inventory lists renamed. */
  function text(file, content) {
    const listed = classified[file]?.brand;
    if (!listed) return content;
    return content
      .split("\n")
      .map((line) => {
        const chosen = matchKeys(line).flatMap((key, index) => (key in listed ? [index] : []));
        return brandAt(line, new Set(chosen));
      })
      .join("\n");
  }

  /** Every mention in a file's upstream text, by line and key. */
  function mentionsIn(file, code, problems) {
    const lineOf = (at) => code.slice(0, at).split("\n").length;
    if (!SOURCE.test(file)) {
      return code.split("\n").flatMap((value, index) => {
        const written = matchKeys(value);
        const spelled = matchKeys(cooked(value));
        const keys = spelled.length > written.length ? spelled : written;
        return keys.map((key) => ({ line: index + 1, key }));
      });
    }
    if (!mayMention(code)) return [];
    const program = parse(file, code, problems);
    if (!program) return [];
    return [
      ...textNodes(program).flatMap(({ node, value }) =>
        matchKeys(value).map((key) => ({ line: lineOf(node.start), key, node })),
      ),
      ...joinedText(program).map(({ start, key }) => ({ line: lineOf(start), key })),
    ];
  }

  /**
   * Accounts for every mention in a file: renamed by the build, listed as a factual `mention` or
   * a `preserve`d non-display string, or a problem. Run against upstream's own text.
   */
  function audit(file, content, app) {
    const problems = [];
    const original = content.replaceAll("\r\n", "\n");
    const entry = classified[file] ?? {};
    const upstream = mentionsIn(file, original, problems);
    const counts = { branded: 0, mention: 0, preserve: 0 };
    const swapped = ["modules", "art"].some((kind) =>
      fs.existsSync(path.join(brandDir, kind, file)),
    );

    // What `brand` lists must still be there, as often as it says.
    const replaced = SOURCE.test(file) ? replaceIn(file, original, []) : original;
    const program =
      SOURCE.test(file) && mayMention(replaced) ? parse(file, replaced, problems) : undefined;
    const translated = new Set(
      (program ? gtMessages(file, replaced, program, app, []) : []).flatMap(({ leaves }) =>
        leaves.map((leaf) => leaf.start),
      ),
    );
    const literals = mentionsIn(file, replaced, problems).filter(
      ({ node }) => !node || !translated.has(node.start),
    );
    const found = Map.groupBy(literals, (match) => match.key);
    for (const [key, count] of Object.entries(entry.brand ?? {})) {
      const now = found.get(key)?.length ?? 0;
      if (now !== count) problems.push(`${file}: brand lists "${key}" ${count}x, found ${now}x`);
    }

    const built = swapped
      ? ""
      : SOURCE.test(file)
        ? (source(file, original, app, problems) ?? original)
        : text(file, original);
    const kinds = new Map();
    if (SOURCE.test(file) && mayMention(built)) {
      const output = parse(file, built, problems);
      for (const { hash, leaves } of output ? gtMessages(file, built, output, app, []) : []) {
        if (kept.has(hash)) for (const leaf of leaves) kinds.set(leaf.start, "mention");
      }
    }
    const left = { mention: { ...entry.mention }, preserve: { ...entry.preserve } };
    let added = 0;
    for (const { line, key, node } of mentionsIn(file, built, problems)) {
      const own = node && ownText.has(node.value?.cooked ?? node.value);
      if (own) added += 1;
      const kind = own
        ? "mention"
        : (node && kinds.get(node.start)) || ["mention", "preserve"].find((k) => left[k][key]);
      if (!kind) {
        problems.push(`${file}:${line}: unclassified "${key}"`);
        continue;
      }
      if (left[kind]?.[key]) left[kind][key] -= 1;
      counts[kind] += 1;
    }
    for (const kind of ["mention", "preserve"]) {
      for (const [key, count] of Object.entries(left[kind])) {
        if (count > 0) problems.push(`${file}: ${kind} lists "${key}" ${count}x more than found`);
      }
    }
    counts.branded = Math.max(0, upstream.length - (counts.mention + counts.preserve - added));
    return { counts, problems };
  }

  /** A translation catalog with the product renamed under the same keys. */
  function catalog(file, text) {
    const match = CATALOG.exec(file);
    if (!match) return undefined;
    const [, app, locale] = match;
    const translations = JSON.parse(text);
    const messageKey = (source) =>
      dependencies().hashSource({ source, dataFormat: "MESSAGE_TREE" });
    const result = {};
    for (const [key, value] of Object.entries(translations)) {
      result[key] = kept.has(key) ? value : deepBrand(value);
    }
    for (const [key, original] of Object.entries(english(app))) {
      if (typeof original !== "string" || !mentions(original)) continue;
      if (kept.has(key) || !(key in result) || messageKey(original) !== key) continue;
      result[messageKey(brand(original))] = result[key];
    }
    for (const message of Object.values(messages)) {
      if (message.apps.includes(app)) result[messageKey(message.en)] = message[locale];
    }
    return JSON.stringify(result);
  }

  /** What changes the output besides a file's own content, for bundler caches. */
  function fingerprint(app) {
    const hash = nodeCrypto.createHash("sha256");
    const files = [__filename, path.join(catalogDir(app), "en.json")];
    for (const entry of fs.readdirSync(brandDir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) files.push(path.join(entry.parentPath, entry.name));
    }
    for (const file of files.sort()) hash.update(fs.readFileSync(file));
    return hash.digest("hex");
  }

  return {
    rules,
    messages,
    inventory: classified,
    source,
    text,
    audit,
    catalog,
    replaceIn,
    fingerprint,
    relative: (file) => path.relative(root, file).replaceAll("\\", "/"),
    root,
    brandDir,
  };
}

module.exports = {
  createBrand,
  scannedFiles,
  brand,
  brandTranslation,
  mentions,
  mayMention,
  toolRoot,
};
