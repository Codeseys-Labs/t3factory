"use strict";

const { createBrand } = require("./transform.cjs");

/** Runs the brand transform in front of whatever transform worker the Metro config ends with. */
module.exports = (config) => ({
  ...config,
  // Not the worker's getCacheKey: Expo CLI wraps the worker and asks only its own.
  cacheVersion: `${config.cacheVersion}:${createBrand().fingerprint("mobile")}`,
  transformerPath: require.resolve("./metro-worker.cjs"),
  transformer: { ...config.transformer, factoryBrandWorker: config.transformerPath },
});
