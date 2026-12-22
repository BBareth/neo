"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

function loadSidebar(overrides = {}) {
  const browser = overrides.browser || {
    storage: {
      local: {
        async get() { return {}; },
        async set() {},
        async remove() {},
      },
      onChanged: { addListener() {} },
    },
    runtime: { openOptionsPage() {} },
    tabs: {
      create() {},
      query: async () => [],
      captureVisibleTab: async () => "",
    },
    scripting: { executeScript: async () => [] },
  };
  const context = {
    console,
    setTimeout: overrides.setTimeout || setTimeout,
    clearTimeout: overrides.clearTimeout || clearTimeout,
    TextDecoder,
    AbortController,
    fetch: overrides.fetch || (async () => { throw new Error("unexpected fetch"); }),
    DOMParser: overrides.DOMParser || class {
      parseFromString() { throw new Error("DOMParser not stubbed"); }
    },
    document: overrides.document || { addEventListener() {} },
    browser,
    ...(overrides.globals || {}),
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, "shared/providers.js"), "utf8"),
    context,
    { filename: "shared/providers.js" },
  );
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, "sidebar/sidebar.js"), "utf8"),
    context,
    { filename: "sidebar/sidebar.js" },
  );
  context.__run = (code) => vm.runInContext(code, context);
  return context;
}

module.exports = { ROOT, loadSidebar };
