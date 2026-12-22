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
  return { id, title, titleSet: true, createdAt: 1, updatedAt: 1, messages };
}

const SETTINGS = {
  provider: "openai",
  baseUrl: "https://api.openai.com/v1",
  apiKey: "sk",
  model: "gpt-4o-mini",
  systemPrompt: "",
  temperature: 0.7,
  maxTokens: 4096,
};

async function flush() {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

test("literal @@CODE tokens do not throw or collide with code blocks", () => {
  const ctx = loadSidebar();
  const markdown = ctx.__run("markdown");

  assert.doesNotThrow(() => markdown("@@CODE0@@"));
  assert.match(markdown("@@CODE0@@"), /@@CODE0@@/);
  assert.match(markdown("@@CODE999@@"), /@@CODE999@@/);

  const both = markdown("@@CODE0@@\n\n```js\nconst x = 1;\n```\n\n@@CODE0@@");
  assert.equal((both.match(/<pre class="code-block">/g) || []).length, 1);
  assert.equal((both.match(/@@CODE0@@/g) || []).length, 2);
  assert.match(both, /const x = 1;/);

  const html = markdown("```html\n<script>alert(1)</script>\n```\n\n<b>raw</b>");
  assert.ok(!html.includes("<script>"));
  assert.ok(!html.includes("<b>"));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;raw&lt;\/b&gt;/);
});

test("saving an API key re-renders the setup banner without clearing typed input", async () => {
  const store = makeSharedStore({
    settings: { ...SETTINGS, apiKey: "" },
  });
  const { ctx, elements } = makeSidebar(store);
  await ctx.__run("loadState()");
  ctx.__run("render()");
  assert.equal(elements.messages.querySelector("h2").textContent, "Connect your AI");
  elements.input.value = "draft message";

  ctx.__run("handleStorageChange")(
    { settings: { oldValue: { ...SETTINGS, apiKey: "" }, newValue: { ...SETTINGS, apiKey: "sk-new" } } },
    "local",
  );
  assert.equal(elements.messages.querySelector("h2").textContent, "Hi, I'm Neo");
  assert.equal(elements.input.value, "draft message");
});

test("a settings change during a stream does not detach the streaming reply", async () => {
  const store = makeSharedStore({ settings: SETTINGS });
  let ctxRef = null;
  let liveDuringStream = false;
  let pendingDuringStream = false;
  const sse = [
    'data: {"choices":[{"delta":{"content":"hi"},"finish_reason":null}]}',
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
    "",
  ].join("\n");
  const fetch = async () => {
    ctxRef.__run("handleStorageChange")(
      { settings: { oldValue: { ...SETTINGS }, newValue: { ...SETTINGS, apiKey: "sk-new" } } },
      "local",
    );
    liveDuringStream = ctxRef.__run(
      "streamContentEl !== null && els.messages.querySelector('.msg.assistant .content') === streamContentEl",
    );
    pendingDuringStream = ctxRef.__run("pendingSettingsRender");
    return {
      ok: true,
      headers: { get: () => "text/event-stream" },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse));
          controller.close();
        },
      }),
    };
  };
  const { ctx, elements } = makeSidebar(store, { fetch });
  ctxRef = ctx;
  await ctx.__run("loadState()");
  elements.input.value = "hello";

  await ctx.__run("onSend()");
  assert.equal(liveDuringStream, true);
  assert.equal(pendingDuringStream, true);
  assert.equal(ctx.__run("pendingSettingsRender"), false);
  assert.equal(getState(ctx).settings.apiKey, "sk-new");
  assert.equal(ctx.__run("streaming"), false);
});

test("switching conversations while streaming re-attaches the reply element", async () => {
  const c1 = conversation("c1", "One", []);
  const c2 = conversation("c2", "Two", []);
  const store = makeSharedStore({
    settings: SETTINGS,
    conversations: [c1, c2],
    activeId: "c1",
  });
  let controller;
  const stream = new ReadableStream({
    start(c) { controller = c; },
  });
  const fetch = async () => ({
    ok: true,
    headers: { get: () => "text/event-stream" },
    body: stream,
  });
  const { ctx, elements } = makeSidebar(store, { fetch });
  await ctx.__run("loadState()");
  ctx.__run("render()");
  elements.input.value = "question";

  const sendPromise = ctx.__run("onSend()");
  await flush();
  controller.enqueue(
    new TextEncoder().encode('data: {"choices":[{"delta":{"content":"first"},"finish_reason":null}]}\n\n'),
  );
  await flush();
  const firstEl = ctx.__run("streamContentEl");
  assert.ok(firstEl);
  assert.equal(
    ctx.__run("els.messages.querySelector('.msg.assistant .content') === streamContentEl"),
    true,
  );

  ctx.__run("selectConversation('c2')");
  assert.equal(ctx.__run("streamContentEl"), null);
  ctx.__run("selectConversation('c1')");
  const secondEl = ctx.__run("streamContentEl");
  assert.ok(secondEl);
  assert.notEqual(secondEl, firstEl);
  assert.equal(
    ctx.__run("els.messages.querySelector('.msg.assistant .content') === streamContentEl"),
    true,
  );

  controller.enqueue(
    new TextEncoder().encode(
      'data: {"choices":[{"delta":{"content":" second"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
    ),
  );
  controller.close();
  await sendPromise;
  assert.equal(ctx.__run("streaming"), false);
  const active = getState(ctx).conversations.find((c) => c.id === "c1");
  const assistant = active.messages[active.messages.length - 1];
  assert.equal(assistant.content, "first second");
});
