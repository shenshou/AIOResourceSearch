import assert from "node:assert/strict";
import { test } from "node:test";
import { yourBittorrentProvider } from "../../src/providers/yourbittorrent-json.ts";
import { getProviderAdapter } from "../../src/providers/registry.ts";
import { createProviderContext, jsonResponse } from "./test-helpers.ts";

const magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567";
const source = { id: "yourbittorrent", name: "YourBittorrent", category: "torrent" as const, contentCategory: "jav" as const, enabled: true, searchModes: ["number" as const, "keyword" as const], capabilities: ["metadata" as const, "magnet" as const, "torrent" as const], timeoutMs: 10000 };
const context = (fetcher: typeof fetch) => createProviderContext(source, fetcher);
test("registers the JSON API adapter", () => {
  assert.equal(getProviderAdapter("yourbittorrent-json"), yourBittorrentProvider);
  assert.ok(yourBittorrentProvider.searchModes.includes("number"));
});
test("sends adult-category query and maps torrent results", async () => {
  let requested = "";
  const fetcher: typeof fetch = async (input) => {
    requested = String(input);
    return jsonResponse({ status: "ok", results: [{ id: 123, name: " Example ", magnet, url: "https://yourbittorrent.com/torrent/123", torrent_file: "https://yourbittorrent.com/down/123", size: "1.2 GB", size_bytes: 1288490188, seeds: 10, peers: 2, verified: true, infohash: "0123456789abcdef0123456789abcdef01234567", category: "Adult", category_id: 7, added: 1652882016, added_iso: "2022-05-18T13:53:36+00:00" }] });
  };
  const results = await yourBittorrentProvider.search({ query: "ABP-123", mode: "number" }, context(fetcher));
  const url = new URL(requested);
  assert.equal(url.origin + url.pathname, "https://yourbittorrent.com/api/search.json");
  assert.equal(url.searchParams.get("q"), "ABP-123");
  assert.equal(url.searchParams.get("category"), "7");
  assert.equal(url.searchParams.get("limit"), "50");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.id, "123");
  assert.equal(results[0]?.title, "Example");
  assert.equal(results[0]?.magnetUri, magnet);
  assert.equal(results[0]?.torrentUrl, "https://yourbittorrent.com/down/123");
  assert.match(results[0]?.description ?? "", /Verified/);
  assert.deepEqual(results[0]?.metadata, {
    infoHash: "0123456789abcdef0123456789abcdef01234567",
    category: "Adult",
    categoryId: "7",
    sizeBytes: "1288490188",
    addedAt: "2022-05-18T13:53:36.000Z",
    addedAtSource: "2022-05-18T13:53:36+00:00",
  });
});
test("rejects queries above the documented 100-character API limit", async () => {
  let fetchCalls = 0;
  await assert.rejects(
    yourBittorrentProvider.search(
      { query: "x".repeat(101), mode: "keyword" },
      context(async () => {
        fetchCalls += 1;
        return jsonResponse({ status: "ok", results: [] });
      }),
    ),
    /100-character API limit/,
  );
  assert.equal(fetchCalls, 0);
});

test("uses the configured Provider source identity instead of a hard-coded catalog ID", async () => {
  const customSource = { ...source, id: "yourbittorrent-custom", name: "YourBittorrent Custom" };
  const results = await yourBittorrentProvider.search(
    { query: "ABP-123", mode: "keyword" },
    createProviderContext(customSource, async () => jsonResponse({
      status: "ok",
      results: [{ id: 123, name: "Configured identity", magnet, url: "https://yourbittorrent.com/torrent/123" }],
    })),
  );
  assert.equal(results[0]?.sourceId, "yourbittorrent-custom");
  assert.equal(results[0]?.sourceName, "YourBittorrent Custom");
});

test("bounds normalized output to the requested 50-result page", async () => {
  const results = Array.from({ length: 60 }, (_, index) => ({
    id: index + 1,
    name: `Result ${index}`,
    magnet,
    url: `https://yourbittorrent.com/torrent/${index + 1}`,
  }));
  const output = await yourBittorrentProvider.search(
    { query: "test", mode: "keyword" },
    context(async () => jsonResponse({ status: "ok", results })),
  );
  assert.equal(output.length, 50);
  assert.equal(output[0]?.title, "Result 0");
  assert.equal(output[49]?.title, "Result 49");
});

test("drops invalid magnet and untrusted result links", async () => {
  const fetcher: typeof fetch = async () => jsonResponse({ status: "ok", results: [
    { id: 1, name: "Bad magnet", magnet: "magnet:?xt=urn:btih:nope", url: "https://yourbittorrent.com/torrent/1" },
    { id: 2, name: "Bad host", magnet, url: "https://yourbittorrent.com.evil.test/torrent/2" },
    { id: 3, name: "Noncanonical port", magnet, url: "https://yourbittorrent.com:8443/torrent/3" },
  ] });
  assert.deepEqual(await yourBittorrentProvider.search({ query: "test", mode: "keyword" }, context(fetcher)), []);
});
test("uses valid cached JSON without issuing an upstream request", async () => {
  const cached = jsonResponse({ status: "ok", results: [{ id: 123, name: "Cached", magnet, url: "https://yourbittorrent.com/torrent/123" }] });
  const cache = { match: async () => cached.clone(), put: async () => undefined } as unknown as Cache;
  const results = await yourBittorrentProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(source, async () => { throw new Error("upstream should not be called"); }, { cache }),
  );
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Cached");
});

test("ignores malformed, invalid, and oversized cache entries and refreshes upstream", async () => {
  const invalidCaches = [
    () => new Response("{", { headers: { "Content-Type": "application/json" } }),
    () => jsonResponse({ unexpected: true }),
    () => new Response("x".repeat(2 * 1024 * 1024 + 1), { headers: { "Content-Type": "application/json" } }),
  ];
  for (const createCachedResponse of invalidCaches) {
    let upstreamCalls = 0;
    const cache = { match: async () => createCachedResponse(), put: async () => undefined } as unknown as Cache;
    const results = await yourBittorrentProvider.search(
      { query: "ABP-123", mode: "number" },
      createProviderContext(source, async () => {
        upstreamCalls += 1;
        return jsonResponse({ status: "ok", results: [{ id: 123, name: "Fresh", magnet, url: "https://yourbittorrent.com/torrent/123" }] });
      }, { cache }),
    );
    assert.equal(upstreamCalls, 1);
    assert.equal(results[0]?.title, "Fresh");
  }
});

test("rejects unexpected content types and invalid response envelopes", async () => {
  const wrongTypeFetcher: typeof fetch = async () => new Response("blocked", { headers: { "Content-Type": "text/html" } });
  const wrongType = yourBittorrentProvider.search({ query: "test", mode: "keyword" }, context(wrongTypeFetcher));
  await assert.rejects(wrongType, /unexpected content type/);
  const invalidEnvelope = yourBittorrentProvider.search({ query: "test", mode: "keyword" }, context(async () => jsonResponse({})));
  await assert.rejects(invalidEnvelope, /invalid JSON response/);
});

test("keeps live results when cache lookup and writes fail", async () => {
  let fetchCalls = 0;
  const cache = {
    match: async () => { throw new Error("cache unavailable"); },
    put: async () => { throw new Error("cache write unavailable"); },
  } as unknown as Cache;
  const results = await yourBittorrentProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(source, async () => {
      fetchCalls += 1;
      return jsonResponse({ status: "ok", results: [{ id: 123, name: "Fresh", magnet, url: "https://yourbittorrent.com/torrent/123" }] });
    }, { cache }),
  );
  assert.equal(fetchCalls, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Fresh");
});
