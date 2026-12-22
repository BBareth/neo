"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  loadSidebar,
  makeSharedStore,
  makeBrowser,
  makeFakeDocument,
  setupSidebarDom,
} = require("../test-support/helpers.js");

const silentConsole = { error() {}, warn() {}, log() {} };
const noTimers = { setTimeout: () => 1, clearTimeout: () => {} };

function makeSidebar(store, overrides = {}) {
  const document = overrides.document || makeFakeDocument();
  const browser = overrides.browser || makeBrowser(store);
  const ctx = loadSidebar({
    browser,
    document,
    setTimeout: overrides.setTimeout || noTimers.setTimeout,
    clearTimeout: overrides.clearTimeout || noTimers.clearTimeout,
    fetch: overrides.fetch,
    globals: { console: silentConsole },
  });
  const elements = setupSidebarDom(ctx, document);
  return { ctx, document, browser, elements };
}

function getState(ctx) {
  return JSON.parse(ctx.__run("JSON.stringify(state)"));
}

function conversation(id, title, messages = []) {
  return {
    id,
    title,
    titleSet: true,
    createdAt: 1,
    updatedAt: 1,
    messages,
  };
}

test("chat saves write only the changed conversation key", async () => {
  const c1 = conversation("c1", "One", [{ id: "m1", role: "user", content: "hi" }]);
  const c2 = conversation("c2", "Two", [{ id: "m2", role: "user", content: "yo" }]);
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c2",
  });
  const { ctx } = makeSidebar(store);
  await ctx.__run("loadState()");
  assert.deepEqual(Object.keys(store.data).sort(), [
    "activeId",
    "conv:c1",
    "conv:c2",
    "settings",
  ]);

  store.ops.length = 0;
  ctx.__run("state.conversations.find((c) => c.id === 'c1').title = 'Changed'");
  await ctx.__run("persistConversation(state.conversations.find((c) => c.id === 'c1'))");

  assert.equal(store.ops.length, 1);
  assert.deepEqual(store.ops[0], { type: "set", keys: ["conv:c1"] });
  assert.equal(store.data["conv:c1"].title, "Changed");
  assert.equal(store.data["conv:c2"].title, "Two");
  assert.equal(store.data.settings.apiKey, "sk");
  assert.equal(store.data.activeId, "c2");
});

test("legacy conversations migrate to per-conversation keys once", async () => {
  const c1 = conversation("c1", "One");
  const c2 = conversation("c2", "Two");
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c2",
  });
  const { ctx } = makeSidebar(store);
  await ctx.__run("loadState()");

  assert.ok(store.data["conv:c1"]);
  assert.ok(store.data["conv:c2"]);
  assert.ok(!("conversations" in store.data));
  const setIndex = store.ops.findIndex((o) => o.type === "set" && o.keys.includes("conv:c1"));
  const removeIndex = store.ops.findIndex(
    (o) => o.type === "remove" && o.keys.includes("conversations"),
  );
  assert.ok(setIndex >= 0 && removeIndex > setIndex, "old key removed only after new keys are written");
  assert.equal(getState(ctx).activeId, "c2");
  assert.equal(getState(ctx).conversations.length, 2);
});

test("an interrupted migration keeps the old key and retries without loss", async () => {
  const c1 = conversation("c1", "One");
  const c2 = conversation("c2", "Two");
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c1",
  });
  store.failNextSets(1);
  const { ctx } = makeSidebar(store);
  await ctx.__run("loadState()");

  assert.ok(store.data.conversations, "old key must remain after a failed write");
  assert.ok(!("conv:c1" in store.data));
  const stateAfterFailure = getState(ctx);
  assert.equal(stateAfterFailure.conversations.length, 2);

  await ctx.__run("loadState()");
  assert.ok(!("conversations" in store.data));
  assert.equal(store.data["conv:c1"].title, "One");
  assert.equal(store.data["conv:c2"].title, "Two");
  assert.equal(getState(ctx).conversations.length, 2);
});

test("two pages migrating at once do not lose conversations", async () => {
  const c1 = conversation("c1", "One");
  const c2 = conversation("c2", "Two");
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c2",
  });
  const first = makeSidebar(store);
  const second = makeSidebar(store);
  await Promise.all([first.ctx.__run("loadState()"), second.ctx.__run("loadState()")]);

  assert.ok(!("conversations" in store.data));
  assert.equal(store.data["conv:c1"].title, "One");
  assert.equal(store.data["conv:c2"].title, "Two");
  assert.equal(getState(first.ctx).conversations.length, 2);
  assert.equal(getState(second.ctx).conversations.length, 2);
});

test("deleting a conversation stops a stale in-memory copy from resurrecting it", async () => {
  const c1 = conversation("c1", "One");
  const c2 = conversation("c2", "Two");
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c2",
  });
  const { ctx } = makeSidebar(store);
  await ctx.__run("loadState()");
  const stale = ctx.__run("state.conversations.find((c) => c.id === 'c1')");
  ctx.__deleted = stale;

  ctx.__run("deleteConversation('c1')");
  assert.ok(!("conv:c1" in store.data));
  assert.equal(getState(ctx).conversations.length, 1);

  store.ops.length = 0;
  await ctx.__run("persistConversation(__deleted)");
  assert.equal(store.ops.length, 0);
  assert.ok(!("conv:c1" in store.data));
});

test("a storage deletion removes the conversation in other windows and wins over late writes", async () => {
  const c1 = conversation("c1", "One");
  const c2 = conversation("c2", "Two");
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c2",
  });
  const a = makeSidebar(store);
  const b = makeSidebar(store);
  await a.ctx.__run("loadState()");
  await b.ctx.__run("loadState()");
  const staleInB = b.ctx.__run("state.conversations.find((c) => c.id === 'c1')");
  b.ctx.__stale = staleInB;

  a.ctx.__run("deleteConversation('c1')");
  const change = { "conv:c1": { oldValue: conversation("c1", "One"), newValue: undefined } };
  b.ctx.__run("handleStorageChange")(change, "local");
  assert.equal(getState(b.ctx).conversations.length, 1);

  store.ops.length = 0;
  await b.ctx.__run("persistConversation(__stale)");
  assert.equal(store.ops.length, 0);

  // Even if a stale write races the removal event, the next value change is
  // removed again instead of bringing the chat back.
  store.data["conv:c1"] = conversation("c1", "One");
  b.ctx.__run("handleStorageChange")(
    { "conv:c1": { oldValue: undefined, newValue: conversation("c1", "One") } },
    "local",
  );
  assert.ok(!("conv:c1" in store.data));
});

test("storage changes update other conversations without changing active chat or input", async () => {
  const c1 = conversation("c1", "One", [
    { id: "m1", role: "user", content: "hello" },
    { id: "m2", role: "assistant", content: "", stopped: true },
  ]);
  const c2 = conversation("c2", "Two", [
    { id: "m3", role: "user", content: "other" },
    { id: "m4", role: "assistant", content: "", stopped: true },
  ]);
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [c1, c2],
    activeId: "c1",
  });
  const { ctx, elements } = makeSidebar(store);
  await ctx.__run("loadState()");
  ctx.__run("render()");
  elements.input.value = "typing a draft";

  const c3 = conversation("c3", "Three", []);
  ctx.__run("handleStorageChange")(
    { "conv:c3": { oldValue: undefined, newValue: c3 } },
    "local",
  );
  assert.equal(getState(ctx).conversations.length, 3);
  assert.equal(getState(ctx).activeId, "c1");
  assert.equal(elements.input.value, "typing a draft");

  const updatedC1 = conversation("c1", "Renamed", [
    { id: "m1", role: "user", content: "hello" },
    { id: "m2", role: "assistant", content: "remote reply", stopped: false },
  ]);
  ctx.__run("handleStorageChange")(
    { "conv:c1": { oldValue: c1, newValue: updatedC1 } },
    "local",
  );
  assert.equal(getState(ctx).activeId, "c1");
  assert.equal(getState(ctx).conversations.find((c) => c.id === "c1").title, "Renamed");
  assert.equal(elements.input.value, "typing a draft");

  ctx.__run("handleStorageChange")(
    { activeId: { oldValue: "c1", newValue: "c2" } },
    "local",
  );
  assert.equal(getState(ctx).activeId, "c1");
});

test("storage changes do not overwrite a reply streaming in this window", async () => {
  const live = conversation("c1", "Live", [
    { id: "m1", role: "user", content: "question" },
    { id: "m2", role: "assistant", content: "partial" },
  ]);
  const c2 = conversation("c2", "Other", []);
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
    conversations: [live, c2],
    activeId: "c1",
  });
  const { ctx, elements } = makeSidebar(store);
  await ctx.__run("loadState()");
  ctx.__run("render()");
  ctx.__run("streaming = true; streamingConversationId = 'c1';");
  elements.input.value = "still typing";
  const liveRef = ctx.__run("state.conversations.find((c) => c.id === 'c1')");
  ctx.__live = liveRef;

  const remoteOverwrite = conversation("c1", "Remote", [
    { id: "m1", role: "user", content: "question" },
    { id: "m2", role: "assistant", content: "stale from another window" },
  ]);
  ctx.__run("handleStorageChange")(
    { "conv:c1": { oldValue: live, newValue: remoteOverwrite } },
    "local",
  );
  assert.equal(ctx.__run("state.conversations.find((c) => c.id === 'c1') === __live"), true);
  assert.equal(
    ctx.__run("state.conversations.find((c) => c.id === 'c1').messages[1].content"),
    "partial",
  );
  assert.equal(ctx.__run("streaming"), true);

  const remoteC2 = conversation("c2", "Other updated", []);
  ctx.__run("handleStorageChange")(
    { "conv:c2": { oldValue: c2, newValue: remoteC2 } },
    "local",
  );
  assert.equal(getState(ctx).conversations.find((c) => c.id === "c2").title, "Other updated");
  assert.equal(getState(ctx).activeId, "c1");
  assert.equal(elements.input.value, "still typing");
});

test("a rejected storage write does not leave the composer stuck", async () => {
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
  });
  store.failNextSets(10);
  let fetchCalls = 0;
  const { ctx, elements } = makeSidebar(store, {
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("should not fetch");
    },
  });
  await ctx.__run("loadState()");
  elements.input.value = "hello";

  await ctx.__run("onSend()");
  assert.equal(ctx.__run("streaming"), false);
  assert.equal(elements.sendBtn.textContent, "➤");
  assert.equal(elements.sendBtn.classList.contains("stop"), false);
  assert.equal(elements.addPageBtn.disabled, false);
  assert.equal(elements.screenshotBtn.disabled, false);
  assert.equal(fetchCalls, 0);
});

test("a rejected final save still releases the composer", async () => {
  const store = makeSharedStore({
    settings: { provider: "openai", apiKey: "sk" },
  });
  let setCount = 0;
  const originalSet = store.local.set.bind(store.local);
  store.local.set = async (obj) => {
    setCount += 1;
    if (setCount === 3) throw new Error("final save failed");
    return originalSet(obj);
  };
  const fetch = async () => ({
    ok: true,
    headers: { get: () => "application/json" },
    json: async () => ({
      choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
    }),
  });
  const { ctx, elements } = makeSidebar(store, { fetch });
  await ctx.__run("loadState()");
  elements.input.value = "hello";

  await ctx.__run("onSend()");
  assert.equal(ctx.__run("streaming"), false);
  assert.equal(elements.sendBtn.textContent, "➤");
  assert.equal(elements.addPageBtn.disabled, false);
});
