"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT, loadSidebar, loadBackground, makeFakeDocument } = require("../test-support/helpers.js");

const DATA_ICON = "data:image/png;base64,iVBORw0KGgo=";

test("no remote favicon service is referenced", () => {
  for (const file of ["sidebar/sidebar.js", "background.js"]) {
    const src = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.doesNotMatch(src, /google\.com\/s2\/favicons/);
    assert.doesNotMatch(src, /faviconFor\(/);
  }
});

test("only data: favicon URLs are accepted", () => {
  const ctx = loadSidebar();
  const safeFaviconUrl = ctx.__run("safeFaviconUrl");
  assert.equal(safeFaviconUrl(DATA_ICON), DATA_ICON);
  assert.equal(safeFaviconUrl("https://example.com/favicon.ico"), "");
  assert.equal(safeFaviconUrl("http://example.com/favicon.ico"), "");
  assert.equal(safeFaviconUrl("moz-extension://abc/icon.png"), "");
  assert.equal(safeFaviconUrl(""), "");
  assert.equal(safeFaviconUrl(undefined), "");
  assert.equal(safeFaviconUrl(null), "");
});

test("stored pages render data icons and otherwise use a placeholder", () => {
  const document = makeFakeDocument();
  const ctx = loadSidebar({ document });
  const buildPageCard = ctx.__run("buildPageCard");

  const oldPage = buildPageCard({ title: "Old", url: "https://example.com/page" });
  assert.equal(oldPage.children[0].tagName, "SPAN");
  assert.equal(oldPage.children[0].className, "fav-placeholder");
  assert.ok(!oldPage.children.some((c) => c.tagName === "IMG"));

  const remoteIconPage = buildPageCard({
    title: "Remote",
    url: "https://example.com/page",
    favicon: "https://example.com/favicon.ico",
  });
  assert.equal(remoteIconPage.children[0].tagName, "SPAN");
  assert.ok(!remoteIconPage.children.some((c) => c.tagName === "IMG"));

  const dataIconPage = buildPageCard({
    title: "Data",
    url: "https://example.com/page",
    favicon: DATA_ICON,
  });
  assert.equal(dataIconPage.children[0].tagName, "IMG");
  assert.equal(dataIconPage.children[0].src, DATA_ICON);
});

test("background page extraction keeps only data: favicons", async () => {
  const { context, handlers, browser } = loadBackground();
  browser.scripting.executeScript = async () => [{ result: { description: "d", text: "t" } }];
  const getPageInfo = context.__run("getPageInfo");
  const remote = await getPageInfo({
    id: 1,
    title: "T",
    url: "https://example.com",
    favIconUrl: "https://example.com/favicon.ico",
  });
  assert.equal(remote.favicon, "");
  const local = await getPageInfo({
    id: 1,
    title: "T",
    url: "https://example.com",
    favIconUrl: DATA_ICON,
  });
  assert.equal(local.favicon, DATA_ICON);

  await handlers.menuClick(
    { menuItemId: "neo-add-selection", selectionText: "quoted" },
    { id: 1, title: "T", url: "https://example.com", favIconUrl: "https://example.com/favicon.ico" },
  );
  assert.equal(handlers.lastSet.pendingContext.page.favicon, "");
  await handlers.menuClick(
    { menuItemId: "neo-add-selection", selectionText: "quoted" },
    { id: 1, title: "T", url: "https://example.com", favIconUrl: DATA_ICON },
  );
  assert.equal(handlers.lastSet.pendingContext.page.favicon, DATA_ICON);
});
