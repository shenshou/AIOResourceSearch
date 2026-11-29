import assert from "node:assert/strict";
import { test } from "node:test";
import { sukebeiRssProvider } from "../../src/providers/sukebei-rss.ts";
import { getProviderAdapter } from "../../src/providers/registry.ts";
import { createProviderContext, xmlResponse } from "./test-helpers.ts";

const magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
const source = { id: "sukebei", name: "Sukebei", category: "torrent" as const, contentCategory: "jav" as const, enabled: true, searchModes: ["number" as const, "keyword" as const], capabilities: ["metadata" as const, "magnet" as const], timeoutMs: 10000 };
const context = (fetcher: typeof fetch, signal: AbortSignal = new AbortController().signal) =>
  createProviderContext(source, fetcher, { signal });
const feed = (guid: string, link = magnet) => `<?xml version="1.0"?><rss><channel><item><title><![CDATA[Example & Release]]></title><guid>${guid}</guid><link>${link}</link><pubDate>Mon, 16 Nov 2026 20:33:00 +0800</pubDate></item></channel></rss>`;
test("registers the public RSS adapter", () => {
  assert.equal(getProviderAdapter("sukebei-rss"), sukebeiRssProvider);
  assert.equal(sukebeiRssProvider.mechanism, "rss");
});
test("queries the public magnet feed and maps detail, magnet and attribution links", async () => {
  let requested = "";
  const results = await sukebeiRssProvider.search({ query: "ABP-123", mode: "number" }, context(async (input) => {
    requested = String(input);
    return xmlResponse(feed("https://sukebei.nyaa.net/view/123"));
  }));
  const url = new URL(requested);
  assert.equal(url.origin + url.pathname, "https://sukebei.nyaa.net/feed/magnet");
  assert.equal(url.searchParams.get("q"), "ABP-123");
  assert.equal(url.searchParams.get("limit"), "50");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.url, "https://sukebei.nyaa.net/view/123");
  assert.equal(results[0]?.title, "Example & Release");
  assert.equal(results[0]?.magnetUri, magnet);
  assert.equal(results[0]?.externalLinks?.[0]?.url, "https://sukebei.nyaa.net/?q=ABP-123");
});
test("rejects an untrusted detail host and unexpected feed format", async () => {
  const results = await sukebeiRssProvider.search({ query: "test", mode: "keyword" }, context(async () => xmlResponse(feed("https://evil.example/view/not-numeric"))));
  assert.deepEqual(results, []);
  for (const detail of [
    "https://user@sukebei.nyaa.net/view/123",
    "https://sukebei.nyaa.net:8443/view/123",
  ]) {
    const invalidAuthority = await sukebeiRssProvider.search(
      { query: "test", mode: "keyword" },
      context(async () => xmlResponse(feed(detail))),
    );
    assert.deepEqual(invalidAuthority, []);
  }
  const htmlFetcher: typeof fetch = async () => new Response("<html>blocked</html>", { headers: { "Content-Type": "text/html" } });
  const unexpectedFormat = sukebeiRssProvider.search({ query: "test", mode: "keyword" }, context(htmlFetcher));
  await assert.rejects(unexpectedFormat, /unexpected feed format/);
});

test("preserves numeric and relative canonical GUID compatibility", async () => {
  for (const guid of ["123", "/view/123"]) {
    const results = await sukebeiRssProvider.search(
      { query: "ABP-123", mode: "number" },
      context(async () => xmlResponse(feed(guid))),
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]?.url, "https://sukebei.nyaa.net/view/123");
  }
});

test("does not issue an upstream request when already cancelled", async () => {
  const controller = new AbortController();
  controller.abort(new Error("diagnostic cancelled"));
  let fetchCalls = 0;
  await assert.rejects(
    sukebeiRssProvider.search(
      { query: "test", mode: "keyword" },
      context(async () => {
        fetchCalls += 1;
        return xmlResponse(feed("https://sukebei.nyaa.net/view/123"));
      }, controller.signal),
    ),
    /diagnostic cancelled/,
  );
  assert.equal(fetchCalls, 0);
});

test("parses a valid RSS feed even when the server labels it as plain text", async () => {
  const fetcher: typeof fetch = async () => new Response(
    feed("https://sukebei.nyaa.net/view/123"),
    { headers: { "Content-Type": "text/plain; charset=utf-8" } },
  );
  const results = await sukebeiRssProvider.search(
    { query: "ABP-123", mode: "number" },
    context(fetcher),
  );
  assert.equal(results.length, 1);
  assert.equal(results[0]?.url, "https://sukebei.nyaa.net/view/123");
});

test("uses the configured source identity for reused Adapter registrations", async () => {
  const selectedSource = { ...source, id: "sukebei-secondary", name: "Sukebei Secondary" };
  const results = await sukebeiRssProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(selectedSource, async () => xmlResponse(feed("https://sukebei.nyaa.net/view/123"))),
  );
  assert.equal(results[0]?.sourceId, "sukebei-secondary");
  assert.equal(results[0]?.sourceName, "Sukebei Secondary");
});
