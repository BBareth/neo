"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const providers = require("../shared/providers.js");
const { ROOT, loadSidebar } = require("../test-support/helpers.js");

function settings(overrides = {}) {
  return {
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-test",
    model: "gpt-4o-mini",
    systemPrompt: "system",
    temperature: 0.7,
    maxTokens: 4096,
    ...overrides,
  };
}

test("options lists the current Claude models in order", () => {
  const src = fs.readFileSync(path.join(ROOT, "options/options.js"), "utf8");
  const m = src.match(/anthropic:\s*\{[\s\S]*?models:\s*\[([\s\S]*?)\]/);
  assert.ok(m, "anthropic model list not found");
  const models = [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  assert.deepEqual(models, [
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-fable-5-2",
  ]);
});

test("saved retired Claude models map to their current family member", () => {
  assert.equal(providers.normalizeModel("anthropic", "claude-sonnet-4-20250514"), "claude-sonnet-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-opus-4-20250514"), "claude-opus-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-3-7-sonnet-latest"), "claude-sonnet-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-3-5-sonnet-latest"), "claude-sonnet-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-3-5-haiku-latest"), "claude-haiku-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-3-haiku-20240307"), "claude-haiku-5-5");
});

test("custom and current model names are left alone", () => {
  assert.equal(providers.normalizeModel("anthropic", "claude-opus-5-5"), "claude-opus-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-sonnet-5-5"), "claude-sonnet-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-haiku-5-5"), "claude-haiku-5-5");
  assert.equal(providers.normalizeModel("anthropic", "claude-fable-5-2"), "claude-fable-5-2");
  assert.equal(providers.normalizeModel("anthropic", "claude-custom"), "claude-custom");
  assert.equal(providers.normalizeModel("anthropic", "claude-opus-4-8"), "claude-opus-4-8");
  assert.equal(providers.normalizeModel("anthropic", "claude-opus-6"), "claude-opus-6");
  assert.equal(providers.normalizeModel("openai", "my-sonnet-model"), "my-sonnet-model");
  assert.equal(providers.normalizeModel("deepseek", "deepseek-v4-pro"), "deepseek-v4-pro");
});

test("Anthropic requests never send temperature, top_p or top_k", () => {
  const req = providers.buildRequest(
    settings({ provider: "anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-4-20250514", temperature: 0 }),
    { messages: [{ role: "user", content: "hello" }] },
    { stream: true },
  );
  assert.equal(req.url, "https://api.anthropic.com/v1/messages");
  assert.equal(req.headers["x-api-key"], "sk-test");
  const body = JSON.parse(req.body);
  assert.equal(body.model, "claude-sonnet-5-5");
  assert.equal(body.max_tokens, 4096);
  assert.equal(body.stream, true);
  assert.ok(!("temperature" in body));
  assert.ok(!("top_p" in body));
  assert.ok(!("top_k" in body));
});

test("OpenAI reasoning models use max_completion_tokens and no temperature", () => {
  for (const model of ["o1", "o1-mini", "o3", "o3-mini", "o4-mini", "gpt-5", "gpt-5-mini", "gpt-5.2"]) {
    const body = JSON.parse(
      providers.buildRequest(settings({ model, temperature: 0.2 }), { messages: [{ role: "user", content: "hi" }] }, { stream: false }).body,
    );
    assert.equal(body.model, model);
    assert.equal(body.max_completion_tokens, 4096, model);
    assert.ok(!("max_tokens" in body), model + " must not send max_tokens");
    assert.ok(!("temperature" in body), model + " must not send temperature");
  }
});

test("other OpenAI-compatible models keep max_tokens and temperature, including temperature 0", () => {
  for (const [provider, model] of [
    ["openai", "gpt-4o"],
    ["openai", "gpt-4o-mini"],
    ["deepseek", "deepseek-flash"],
    ["openai", "ollama/llama3"],
  ]) {
    const body = JSON.parse(
      providers.buildRequest(settings({ provider, model, temperature: 0 }), { messages: [{ role: "user", content: "hi" }] }, { stream: false }).body,
    );
    assert.equal(body.max_tokens, 4096, model);
    assert.equal(body.temperature, 0, model);
    assert.ok(!("max_completion_tokens" in body), model);
  }
});

test("Test connection and chat share the same request builder", () => {
  const optionsSrc = fs.readFileSync(path.join(ROOT, "options/options.js"), "utf8");
  const sidebarSrc = fs.readFileSync(path.join(ROOT, "sidebar/sidebar.js"), "utf8");
  assert.match(optionsSrc, /NeoProviders\.buildRequest\(/);
  assert.match(sidebarSrc, /NeoProviders\.buildRequest\(/);
  assert.doesNotMatch(optionsSrc, /function buildTestRequest/);
  assert.doesNotMatch(optionsSrc, /\|\|\s*0\.7/);
  assert.doesNotMatch(sidebarSrc, /\|\|\s*0\.7/);
});

test("Anthropic stream ignores thinking and reports stop_reason", async () => {
  const ctx = loadSidebar();
  const encoder = new TextEncoder();
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"stop_reason":null}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"secret"}}',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"refusal"}}',
    "",
  ].join("\n");
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(sse));
      controller.close();
    },
  });
  const deltas = [];
  const result = await ctx.__run("readSSE")({ body }, "anthropic", (d) => deltas.push(d));
  assert.deepEqual(deltas, ["Hi"]);
  assert.equal(result.text, "Hi");
  assert.equal(result.stopReason, "refusal");
});

test("empty reply errors cover refusals and max_tokens", () => {
  const ctx = loadSidebar();
  const emptyReplyError = ctx.__run("emptyReplyError");
  assert.match(emptyReplyError("refusal"), /refused/i);
  assert.match(emptyReplyError("max_tokens"), /max tokens/i);
  assert.match(emptyReplyError("length"), /max tokens/i);
  assert.equal(emptyReplyError("end_turn"), "");
  assert.equal(emptyReplyError(null), "");
});
