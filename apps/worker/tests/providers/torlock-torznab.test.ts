import assert from "node:assert/strict";
import { test } from "node:test";
import { torlockProvider } from "../../src/providers/torlock-torznab.ts";
import { getProviderAdapter } from "../../src/providers/registry.ts";
import { createProviderContext, xmlResponse } from "./test-helpers.ts";

const magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
const feed = (items: string) => `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
const item = (detail = "https://www.torlock.com/torrent/123", magnetValue = magnet) => `<item><title><![CDATA[Example Torrent]]></title><guid>${detail}</guid><attr name="magneturl" value="${magnetValue}" /><attr name="seeders" value="20" /><attr name="peers" value="4" /><size>1024</size><pubDate>Mon, 16 Nov 2026 20:33:00 +0800</pubDate></item>`;
const source = { id: "torlock", name: "Torlock", category: "torrent" as const, contentCategory: "jav" as const, enabled: true, searchModes: ["number" as const, "keyword" as const], capabilities: ["metadata" as const, "magnet" as const], timeoutMs: 10000 };
const context = (fetcher: typeof fetch, cache?: Cache) => createProviderContext(source, fetcher, { cache });
test("registers Torlock Torznab adapter", () => {
  assert.equal(getProviderAdapter("torlock-torznab"), torlockProvider);
  assert.ok(torlockProvider.searchModes.includes("number"));
});
test("builds a Torznab request and maps RSS metadata", async () => {
  let requested = "";
  const results = await torlockProvider.search({ query: "ABP-123", mode: "number" }, context(async (input) => {
    requested = String(input);
    return xmlResponse(feed(item()));
  }));
  const url = new URL(requested);
  assert.equal(url.origin + url.pathname, "https://www.torlock.com/torznab/api");
  assert.equal(url.searchParams.get("t"), "search");
  assert.equal(url.searchParams.get("q"), "ABP-123");
  assert.equal(url.searchParams.get("cat"), "6000");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Example Torrent");
  assert.equal(results[0]?.magnetUri, magnet);
  assert.match(results[0]?.description ?? "", /Seeds: 20/);
});
test("drops unsafe detail links, custom ports, and invalid magnets", async () => {
  const invalidItems = [
    item("https://evil.example/torrent/123", "magnet:?xt=urn:btih:bad"),
    item("https://user@www.torlock.com/torrent/123"),
    item("https://www.torlock.com:8443/torrent/123"),
  ].join("");
  const results = await torlockProvider.search(
    { query: "test", mode: "keyword" },
    context(async () => xmlResponse(feed(invalidItems))),
  );
  assert.deepEqual(results, []);
});
test("parses valid Torznab XML with a generic MIME type and rejects non-RSS bodies", async () => {
  const plainTextXml: typeof fetch = async () => new Response(feed(item()), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
  const results = await torlockProvider.search(
    { query: "ABP-123", mode: "number" },
    context(plainTextXml),
  );
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Example Torrent");
  assert.equal(results[0]?.magnetUri, magnet);

  const invalidFetcher: typeof fetch = async () => xmlResponse("<rss/>");
  const invalidFeed = torlockProvider.search({ query: "test", mode: "keyword" }, context(invalidFetcher));
  await assert.rejects(invalidFeed, /invalid Torznab RSS/);

  const htmlFetcher: typeof fetch = async () => new Response("<html>blocked</html>", {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
  await assert.rejects(
    torlockProvider.search({ query: "test", mode: "keyword" }, context(htmlFetcher)),
    /invalid Torznab RSS/,
  );
});

test("ignores an invalid cached feed and refreshes from upstream", async () => {
  let fetchCalls = 0;
  const cache = {
    match: async () => xmlResponse("<rss><channel>"),
    put: async () => {},
  } as unknown as Cache;
  const results = await torlockProvider.search(
    { query: "ABP-123", mode: "number" },
    context(async () => {
      fetchCalls += 1;
      return xmlResponse(feed(item()));
    }, cache),
  );
  assert.equal(fetchCalls, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Example Torrent");
});

test("keeps live results when cache lookup and writes fail", async () => {
  let fetchCalls = 0;
  const cache = {
    match: async () => { throw new Error("cache unavailable"); },
    put: async () => { throw new Error("cache write unavailable"); },
  } as unknown as Cache;
  const results = await torlockProvider.search(
    { query: "ABP-123", mode: "number" },
    context(async () => {
      fetchCalls += 1;
      return xmlResponse(feed(item()));
    }, cache),
  );
  assert.equal(fetchCalls, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Example Torrent");
});

test("uses the configured source identity for reused Adapter registrations", async () => {
  const selectedSource = { ...source, id: "torlock-secondary", name: "Torlock Secondary" };
  const results = await torlockProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(selectedSource, async () => xmlResponse(feed(item()))),
  );
  assert.equal(results[0]?.sourceId, "torlock-secondary");
  assert.equal(results[0]?.sourceName, "Torlock Secondary");
});
