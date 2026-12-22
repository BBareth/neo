"use strict";

// Shared between the sidebar/popup and the options page so the request sent
// by "Test connection" and the request sent by a chat cannot drift apart.
(function (root) {
  // Claude models earlier versions of Neo offered that Anthropic has retired.
  // Listed one by one, so a model someone typed in themselves is never swapped.
  const RETIRED_CLAUDE_MODELS = {
    "claude-sonnet-4-20250514": "claude-sonnet-5-5",
    "claude-opus-4-20250514": "claude-opus-5-5",
    "claude-3-7-sonnet-latest": "claude-sonnet-5-5",
    "claude-3-5-sonnet-latest": "claude-sonnet-5-5",
    "claude-3-5-haiku-latest": "claude-haiku-5-5",
    "claude-3-haiku-20240307": "claude-haiku-5-5",
  };

  function normalizeModel(provider, model) {
    return (provider === "anthropic" && RETIRED_CLAUDE_MODELS[model]) || model;
  }

  // These reject `max_tokens` and any temperature other than the default.
  function isOpenAiReasoningModel(model) {
    return /^(o\d|gpt-[5-9])(?:$|[-.])/i.test(String(model || "").trim());
  }

  function resolveTemperature(value, fallback) {
    if (value === "" || value === null || value === undefined) {
      return fallback === undefined ? 0.7 : fallback;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : (fallback === undefined ? 0.7 : fallback);
  }

  function resolveMaxTokens(value, fallback) {
    const n = Number(value);
    const f = fallback === undefined ? 4096 : fallback;
    return Number.isFinite(n) && n > 0 ? n : f;
  }

  function attachmentsOf(m, type) {
    return (m.attachments || []).filter((a) => a.type === type);
  }

  function buildContextText(m) {
    const lines = [];
    for (const a of attachmentsOf(m, "page")) {
      const p = a.page || {};
      lines.push("[Webpage]\nTitle: " + (p.title || "") + "\nURL: " + (p.url || ""));
      if (p.description) lines.push("Description: " + p.description);
      if (p.text) lines.push("Page content:\n" + p.text);
    }
    for (const s of attachmentsOf(m, "selection")) {
      lines.push(
        "[Selected text" + (s.page && s.page.title ? " from " + s.page.title : "") + "]\n" + (s.text || ""),
      );
    }
    return lines.join("\n\n");
  }

  function parseDataUrl(dataUrl) {
    const m = String(dataUrl).match(/^data:([^;,]+);base64,([\s\S]*)$/);
    return m ? { mediaType: m[1], data: m[2] } : { mediaType: "image/png", data: String(dataUrl) };
  }

  function openaiContent(m) {
    const images = attachmentsOf(m, "image");
    const context = buildContextText(m);
    let text = m.content || "";
    if (context) text = (text ? text + "\n\n" : "") + context;
    if (!images.length) return text;
    const parts = [{ type: "text", text }];
    for (const img of images) {
      parts.push({ type: "image_url", image_url: { url: img.dataUrl } });
    }
    return parts;
  }

  function anthropicContent(m) {
    const parts = [];
    const context = buildContextText(m);
    let text = m.content || "";
    if (context) text = (text ? text + "\n\n" : "") + context;
    if (text) parts.push({ type: "text", text });
    for (const img of attachmentsOf(m, "image")) {
      const parsed = parseDataUrl(img.dataUrl);
      parts.push({
        type: "image",
        source: { type: "base64", media_type: parsed.mediaType, data: parsed.data },
      });
    }
    if (!parts.length) parts.push({ type: "text", text: "" });
    return parts;
  }

  function buildRequest(settings, convo, options) {
    const opts = options || {};
    const provider = settings.provider === "anthropic" ? "anthropic" : "openai";
    const model = normalizeModel(provider, settings.model);
    const stream = opts.stream === true;
    const maxTokens = resolveMaxTokens(
      opts.maxTokens !== undefined ? opts.maxTokens : settings.maxTokens,
    );
    const systemPrompt =
      opts.systemPrompt !== undefined ? opts.systemPrompt : (settings.systemPrompt || "");
    const rawMessages = (convo && convo.messages) || [];
    // Skip assistant turns with no text: the placeholder for the reply being
    // requested, and replies that failed or were interrupted.
    const history = rawMessages.filter(
      (m) => m.role === "user" || (m.role === "assistant" && m.content),
    );
    const base = String(settings.baseUrl || "").replace(/\/+$/, "");

    if (provider === "anthropic") {
      const messages = history.map((m) => ({ role: m.role, content: anthropicContent(m) }));
      return {
        url: base.replace(/\/v1$/, "") + "/v1/messages",
        headers: {
          "content-type": "application/json",
          "x-api-key": settings.apiKey,
          "anthropic-version": "2023-06-01",
          // Required by Anthropic for requests that carry a browser Origin.
          "anthropic-dangerous-direct-browser-access": "true",
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          system: systemPrompt,
          messages,
          stream,
        }),
      };
    }

    const messages = [];
    if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
    for (const m of history) {
      messages.push({ role: m.role, content: openaiContent(m) });
    }
    const body = { model, stream, messages };
    if (isOpenAiReasoningModel(model)) {
      body.max_completion_tokens = maxTokens;
    } else {
      body.temperature = resolveTemperature(settings.temperature);
      body.max_tokens = maxTokens;
    }
    return {
      url: base + "/chat/completions",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer " + settings.apiKey,
      },
      body: JSON.stringify(body),
    };
  }

  const api = {
    normalizeModel,
    isOpenAiReasoningModel,
    resolveTemperature,
    resolveMaxTokens,
    buildRequest,
  };
  root.NeoProviders = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
