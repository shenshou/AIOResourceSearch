import assert from "node:assert/strict";
import { test } from "node:test";
import { genericHtmlProvider } from "../../src/providers/generic-html.ts";
import { getProviderAdapter } from "../../src/providers/registry.ts";
import { createProviderContext } from "./test-helpers.ts";
import type { SourceDefinition } from "@aio-resource-search/shared";

const baseSource = {
  id: "generic-example", name: "Generic Example", category: "torrent" as const, contentCategory: "jav" as const,
  enabled: true, searchModes: ["number" as const, "keyword" as const], capabilities: ["metadata" as const, "magnet" as const],
  timeoutMs: 10000, baseUrl: "https://example.test",
  providerSearchUrlTemplate: "https://example.test/search?q={query}",
  htmlSelectors: { result: ".result", title: ".title", link: "a.detail", magnet: "a.magnet" },
};
const extracted = [
  { title: " Valid result ", url: "/detail/1", magnetUri: "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567" },
  { title: "Hostile result", url: "https://evil.example/detail/2" },
];
const context = (fetcher: typeof fetch, source: SourceDefinition = baseSource) =>
  createProviderContext(source, fetcher, { parseHtml: async () => extracted });
test("registers a configurable HTML adapter", () => {
  assert.equal(getProviderAdapter("generic-html"), genericHtmlProvider);
  assert.equal(genericHtmlProvider.mechanism, "html");
  assert.ok(genericHtmlProvider.searchModes.includes("number"));
});
test("uses configured same-origin HTTPS template and normalizes parsed results", async () => {
  let requested = "";
  const results = await genericHtmlProvider.search({ query: "ABP 123", mode: "number" }, context(async (input) => {
    requested = String(input);
    return new Response("<html>fixture</html>", { headers: { "Content-Type": "text/html" } });
  }));
  assert.equal(requested, "https://example.test/search?q=ABP%20123");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Valid result");
  assert.equal(results[0]?.url, "https://example.test/detail/1");
  assert.equal(results[0]?.sourceId, "generic-example");
  assert.equal(results[0]?.sourceName, "Generic Example");
  assert.equal(results[0]?.magnetUri, extracted[0]?.magnetUri);
});
test("rejects cross-origin templates, redirects, and missing capability selectors", async () => {
  await assert.rejects(genericHtmlProvider.search({ query: "test", mode: "keyword" }, context(async () => new Response() , { ...baseSource, providerSearchUrlTemplate: "https://evil.example/?q={query}" })), /configured HTTPS source origin/);
  const redirectFetcher: typeof fetch = async () => new Response(null, { status: 302, headers: { Location: "https://example.test/elsewhere" } });
  const redirect = genericHtmlProvider.search({ query: "test", mode: "keyword" }, context(redirectFetcher));
  await assert.rejects(redirect, /redirected/);
  const missingSelector = genericHtmlProvider.search({ query: "test", mode: "keyword" }, context(async () => new Response("<html/>", { headers: { "Content-Type": "text/html" } }), { ...baseSource, htmlSelectors: { result: ".r", title: ".t", link: "a" } }));
  await assert.rejects(missingSelector, /matching optional-field selectors/);
});

test("does not issue an upstream request when already cancelled", async () => {
  const controller = new AbortController();
  controller.abort(new Error("diagnostic cancelled"));
  let fetchCalls = 0;
  await assert.rejects(
    genericHtmlProvider.search(
      { query: "ABP-123", mode: "number" },
      createProviderContext(
        baseSource,
        async () => {
          fetchCalls += 1;
          return new Response("<html/>", { headers: { "Content-Type": "text/html" } });
        },
        {
          parseHtml: async () => extracted,
          signal: controller.signal,
        },
      ),
    ),
    /diagnostic cancelled/,
  );
  assert.equal(fetchCalls, 0);
});

test("preserves HTTPS torrent links hosted on an external CDN", async () => {
  const source: SourceDefinition = {
    ...baseSource,
    capabilities: ["metadata", "torrent"],
    htmlSelectors: { ...baseSource.htmlSelectors, magnet: undefined, torrent: "a.download" },
  };
  const externalTorrent = "https://cdn.example.net/files/release.torrent?token=public";
  const results = await genericHtmlProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(
      source,
      async () => new Response("<html>fixture</html>", { headers: { "Content-Type": "text/html" } }),
      { parseHtml: async () => [{
        title: "CDN-hosted release",
        url: "/detail/123",
        torrentUrl: externalTorrent,
      }] },
    ),
  );
  assert.equal(results.length, 1);
  assert.equal(results[0]?.torrentUrl, externalTorrent);
  assert.deepEqual(results[0]?.resourceLinks, [{ type: "torrent", url: externalTorrent }]);
});

test("rejects insecure or credential-bearing external torrent links", async () => {
  const source: SourceDefinition = {
    ...baseSource,
    capabilities: ["metadata", "torrent"],
    htmlSelectors: { ...baseSource.htmlSelectors, magnet: undefined, torrent: "a.download" },
  };
  for (const torrentUrl of [
    "http://cdn.example.net/files/release.torrent",
    "https://user:password@cdn.example.net/files/release.torrent",
  ]) {
    const results = await genericHtmlProvider.search(
      { query: "ABP-123", mode: "number" },
      createProviderContext(
        source,
        async () => new Response("<html>fixture</html>", { headers: { "Content-Type": "text/html" } }),
        { parseHtml: async () => [{ title: "Release", url: "/detail/123", torrentUrl }] },
      ),
    );
    assert.equal(results[0]?.torrentUrl, undefined);
  }
});


test("fills the valid-result limit after rejecting invalid source-page URLs", async () => {
  const candidates = [
    ...Array.from({ length: 50 }, (_, index) => ({
      title: `External result ${index + 1}`,
      url: `https://evil.example/detail/${index + 1}`,
    })),
    { title: "Valid result after rejected candidates", url: "/detail/51" },
  ];
  let parserBaseUrl = "";
  const results = await genericHtmlProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(
      baseSource,
      async () => new Response("<html>fixture</html>", { headers: { "Content-Type": "text/html" } }),
      {
        parseHtml: async (_response, _selectors, baseUrl) => {
          parserBaseUrl = baseUrl ?? "";
          return candidates;
        },
      },
    ),
  );
  assert.equal(parserBaseUrl, "https://example.test/");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Valid result after rejected candidates");
  assert.equal(results[0]?.url, "https://example.test/detail/51");
});
