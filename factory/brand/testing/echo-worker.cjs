"use strict";

// Stands in for Metro's transform worker in the brand tests: returns the source it was given.
module.exports = { transform: (_config, _root, _filename, data) => data };
