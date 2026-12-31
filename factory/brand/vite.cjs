"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { createBrand } = require("./transform.cjs");

const MANIFEST = "manifest.webmanifest";
const INDEX = "apps/web/index.html";
const PUBLIC_MANIFEST = `apps/web/public/${MANIFEST}`;
const TYPES = { ".ico": "image/x-icon", ".png": "image/png" };

/** Names the web client T3 Factory at build time. Tests keep upstream's strings. */
module.exports = function factoryBrand() {
  const brand = createBrand();
  const icons = path.join(brand.brandDir, "art/apps/web/public");
  let publicDir;
  let outDir;
  return {
    name: "factory:brand",
    enforce: "pre",
    apply: (_config, env) => env.mode !== "test",
    configResolved(config) {
      publicDir = config.publicDir;
      outDir = path.resolve(config.root, config.build.outDir);
    },
    // GT compiles tagged templates in a pre hook. Brand the source before it does.
    transform: {
      order: "pre",
      handler(code, id) {
        const [filename, query = ""] = id.split("?");
        const file = brand.relative(filename);
        if (file.startsWith("..") || file.includes("node_modules/")) return null;
        if (/(?:^|&)(?:raw|url)\b/.test(query)) return null;
        const problems = [];
        const next = file.endsWith(".json")
          ? brand.catalog(file, code)
          : brand.source(file, code, "web", problems);
        for (const problem of problems) this.warn(problem);
        return next === undefined ? null : { code: next, map: null };
      },
    },
    // After upstream's own plugins: vite.config.ts writes the title from a name no transform reads.
    transformIndexHtml: {
      order: "post",
      handler: (html) => brand.text(INDEX, html).replace("<title>T3 Code", "<title>T3 Factory"),
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const name = (request.url ?? "").split("?")[0].slice(1);
        if (name === MANIFEST) {
          response.setHeader("Content-Type", "application/manifest+json");
          response.end(
            brand.text(PUBLIC_MANIFEST, fs.readFileSync(path.join(publicDir, name), "utf8")),
          );
          return;
        }
        const icon = path.join(icons, name);
        const type = TYPES[path.extname(name)];
        if (!type || name !== path.basename(name) || !fs.existsSync(icon)) return next();
        response.setHeader("Content-Type", type);
        response.end(fs.readFileSync(icon));
      });
    },
    closeBundle() {
      const manifest = path.join(outDir, MANIFEST);
      if (!fs.existsSync(manifest)) return;
      fs.writeFileSync(manifest, brand.text(PUBLIC_MANIFEST, fs.readFileSync(manifest, "utf8")));
      fs.cpSync(icons, outDir, { recursive: true });
    },
  };
};
