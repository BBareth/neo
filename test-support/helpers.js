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
      const lastChild = selector.includes(":last-child");
      if (lastChild && !(this.parentNode && this.parentNode.children[this.parentNode.children.length - 1] === this)) {
        return false;
      }
      const cleaned = selector.replace(":last-child", "");
      return cleaned.split(".").filter(Boolean).every((part) =>
        this._classes.has(part) || this.tagName === part.toUpperCase(),
      );
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const chain = selector.trim().split(/\s+/);
      const last = chain[chain.length - 1];
      const ancestors = chain.slice(0, -1);
      const ancestorMatches = (node) => {
        let parent = node.parentNode;
        for (let i = ancestors.length - 1; i >= 0; i -= 1) {
          while (parent && !(parent.matches && parent.matches(ancestors[i]))) parent = parent.parentNode;
          if (!parent) return false;
          parent = parent.parentNode;
        }
        return true;
      };
      const out = [];
      const walk = (node) => {
        for (const c of node.children || []) {
          if (c.matches && c.matches(last) && ancestorMatches(c)) out.push(c);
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
      parseFromString() { return { body: { firstElementChild: null } }; }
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

function makeSharedStore(initial = {}) {
  const clone = (v) => (v === undefined ? undefined : structuredClone(v));
  const data = clone(initial) || {};
  const ops = [];
  const changesLog = [];
  let failSets = 0;
  const api = {
    data,
    ops,
    changesLog,
    failNextSets(n = 1) { failSets = n; },
    local: {
      async get(keys) {
        if (keys === null || keys === undefined) return clone(data);
        if (typeof keys === "string") {
          const out = {};
          if (Object.prototype.hasOwnProperty.call(data, keys)) out[keys] = clone(data[keys]);
          return out;
        }
        if (Array.isArray(keys)) {
          const out = {};
          for (const key of keys) {
            if (Object.prototype.hasOwnProperty.call(data, key)) out[key] = clone(data[key]);
          }
          return out;
        }
        return {};
      },
      async set(obj) {
        ops.push({ type: "set", keys: Object.keys(obj) });
        if (failSets > 0) {
          failSets -= 1;
          throw new Error("storage write failed");
        }
        const changes = {};
        for (const [key, value] of Object.entries(obj)) {
          const oldValue = Object.prototype.hasOwnProperty.call(data, key) ? clone(data[key]) : undefined;
          data[key] = clone(value);
          changes[key] = { oldValue, newValue: clone(value) };
        }
        changesLog.push(changes);
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        ops.push({ type: "remove", keys: list });
        const changes = {};
        let any = false;
        for (const key of list) {
          if (Object.prototype.hasOwnProperty.call(data, key)) {
            changes[key] = { oldValue: clone(data[key]), newValue: undefined };
            delete data[key];
            any = true;
          }
        }
        if (any) changesLog.push(changes);
      },
    },
  };
  return api;
}

function makeBrowser(store) {
  const listeners = [];
  return {
    storage: {
      local: store.local,
      onChanged: {
        addListener(fn) { listeners.push(fn); },
      },
    },
    runtime: { openOptionsPage() {} },
    tabs: {
      create() {},
      query: async () => [],
      captureVisibleTab: async () => "",
    },
    scripting: { executeScript: async () => [] },
    __listeners: listeners,
    dispatch(changes) {
      for (const fn of listeners) fn(changes, "local");
    },
  };
}

function setupSidebarDom(ctx, document) {
  const ids = [
    "convToggle", "brand", "newChatBtn", "newChatBtn2", "addPageBtn",
    "screenshotBtn", "settingsBtn", "convDrawer", "convList", "tabPicker",
    "messages", "composer", "attachments", "input", "sendBtn", "toast",
  ];
  const elements = {};
  for (const id of ids) {
    const el = document.createElement(id === "input" ? "textarea" : "div");
    el.id = id;
    elements[id] = el;
  }
  ctx.__elements = elements;
  ctx.__run("for (const [id, el] of Object.entries(__elements)) els[id] = el;");
  return elements;
}

module.exports = { ROOT, loadSidebar, makeSharedStore, makeBrowser, setupSidebarDom };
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
