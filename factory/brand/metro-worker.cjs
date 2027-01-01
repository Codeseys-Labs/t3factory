"use strict";
const path = require("node:path");
const { createBrand } = require("./transform.cjs");

const brand = createBrand();

function branded(file, data) {
  if (file.startsWith("..") || file.includes("node_modules/")) return data;
  const problems = [];
  const code = data.toString("utf8");
  const next = file.endsWith(".json")
    ? (brand.catalog(file, code) ?? (brand.inventory[file]?.brand && brand.text(file, code)))
    : brand.source(file, code, "mobile", problems);
  for (const problem of problems) console.warn(`factory-brand: ${problem}`);
  return next === undefined ? data : Buffer.from(next);
}

module.exports = {
  transform(config, projectRoot, filename, data, options) {
    const file = brand.relative(path.resolve(projectRoot, filename));
    return require(config.factoryBrandWorker).transform(
      config,
      projectRoot,
      filename,
      branded(file, data),
      options,
    );
  },
  getCacheKey: (config, ...rest) =>
    require(config.factoryBrandWorker).getCacheKey?.(config, ...rest) ?? "",
};
