"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.join(__dirname, "..");

function makeFakeDocument() {
  class FakeElement {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.parentNode = null;
      this.style = {};
      this.dataset = {};
      this.listeners = {};
      this.value = "";
      this.disabled = false;
      this.checked = false;
      this._classes = new Set();
      this._textContent = "";
      this._innerHTML = "";
    }
    get className() { return [...this._classes].join(" "); }
    set className(v) { this._classes = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
    get classList() {
      const classes = this._classes;
      return {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
          return on;
        },
        contains: (c) => classes.has(c),
      };
    }
    get textContent() { return this._textContent; }
    set textContent(v) { this._textContent = String(v); if (v === "") this.children = []; }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(v) { this._innerHTML = String(v); this.children = []; this._textContent = ""; }
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === "string") this._textContent += n;
        else if (n) { n.parentNode = this; this.children.push(n); }
      }
    }
    appendChild(n) { n.parentNode = this; this.children.push(n); return n; }
    addEventListener(type, fn) { (this.listeners[type] || (this.listeners[type] = [])).push(fn); }
    removeEventListener() {}
    focus() {}
    contains(node) {
      if (node === this) return true;
      return this.children.some((c) => c.contains && c.contains(node));
    }
    matches(selector) {
      return selector.split(".").filter(Boolean).every((part) => {
        if (part === ":last-child") {
          return this.parentNode && this.parentNode.children[this.parentNode.children.length - 1] === this;
        }
        return this._classes.has(part) || this.tagName === part.toUpperCase();
      });
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (c.matches && c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    getAttribute(name) { return this[name] === undefined ? null : this[name]; }
  }
  return {
    createElement: (tag) => new FakeElement(tag),
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
}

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
module.exports.makeFakeDocument = makeFakeDocument;
module.exports.loadBackground = function loadBackground(overrides = {}) {
  const handlers = {};
  const browser = {
    action: { onClicked: { addListener() {} }, setPopup: async () => {} },
    sidebarAction: {
      toggle: async () => {},
      open: async () => { handlers.opened = true; },
    },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
    },
    menus: {
      create() {},
      onClicked: { addListener(fn) { handlers.menuClick = fn; } },
    },
    storage: {
      local: {
        async get() { return {}; },
        async set(obj) { handlers.lastSet = obj; },
        async remove() {},
      },
      onChanged: { addListener() {} },
    },
    scripting: {
      executeScript: overrides.executeScript || (async () => []),
    },
  };
  const context = { console, browser, TextDecoder };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, "background.js"), "utf8"),
    context,
    { filename: "background.js" },
  );
  context.__run = (code) => vm.runInContext(code, context);
  return { context, handlers, browser };
};
