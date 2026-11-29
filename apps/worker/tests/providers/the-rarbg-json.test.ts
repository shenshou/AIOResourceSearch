import assert from "node:assert/strict";
import { test } from "node:test";
import { theRarBgProvider } from "../../src/providers/the-rarbg-json.ts";
import { getProviderAdapter } from "../../src/providers/registry.ts";
import { createProviderContext, jsonResponse } from "./test-helpers.ts";
import type { SourceDefinition } from "@aio-resource-search/shared";

const hash = "0123456789abcdef0123456789abcdef01234567";
const magnet = `magnet:?xt=urn:btih:${hash}`;
const source = { id: "the-rarbg-jav", name: "The RarBg · JAV", category: "torrent" as const, contentCategory: "jav" as const, enabled: true, searchModes: ["keyword" as const, "number" as const], capabilities: ["metadata" as const, "magnet" as const], timeoutMs: 10000 };
const context = (fetcher: typeof fetch, selectedSource: SourceDefinition = source) => createProviderContext(selectedSource, fetcher);
test("registers The RarBg JSON adapter and declares supported categories", () => {
  assert.equal(getProviderAdapter("the-rarbg-json"), theRarBgProvider);
  assert.ok(theRarBgProvider.contentCategories.includes("jav"), "JAV category must remain supported");
  assert.ok(theRarBgProvider.searchModes.includes("number"));
});
test("sends category-aware JSON search and maps validated torrent metadata", async () => {
  let requested = "";
  const fetcher: typeof fetch = async (input) => {
    requested = String(input);
    return jsonResponse({ results: [{ infoHash: hash, name: " Example release ", magnet, url: "https://therarbg.com/post-detail/123", seeders: 12, leechers: 3, size: 2048, category: "XXX", qualityScore: 90, tags: ["jav", "1080p"], imdb: "tt1234567", resolution: "1080p", source: "WEB-DL", codec: "x265", hdr: "HDR10", audio: "AAC", releaseGroup: "ExampleGroup", proper: true, repack: false }] });
  };
  const results = await theRarBgProvider.search({ query: "ABP-123", mode: "number" }, context(fetcher));
  const url = new URL(requested);
  assert.equal(url.origin + url.pathname, "https://therarbg.com/api/v1/search/");
  assert.equal(url.searchParams.get("q"), "ABP-123");
  assert.equal(url.searchParams.get("category"), "XXX");
  assert.equal(url.searchParams.get("limit"), "50");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.id, hash);
  assert.equal(results[0]?.sourceId, "the-rarbg-jav");
  assert.equal(results[0]?.sourceName, "The RarBg · JAV");
  assert.equal(results[0]?.title, "Example release");
  assert.equal(results[0]?.magnetUri, magnet);
  assert.equal(results[0]?.metadata?.qualityScore, "90");
  assert.equal(results[0]?.metadata?.imdbId, "tt1234567");
  assert.equal(results[0]?.metadata?.resolution, "1080p");
  assert.equal(results[0]?.metadata?.source, "WEB-DL");
  assert.equal(results[0]?.metadata?.codec, "x265");
  assert.equal(results[0]?.metadata?.hdr, "HDR10");
  assert.equal(results[0]?.metadata?.audio, "AAC");
  assert.equal(results[0]?.metadata?.releaseGroup, "ExampleGroup");
  assert.equal(results[0]?.metadata?.proper, "true");
  assert.equal(results[0]?.metadata?.repack, "false");
});
test("bounds normalized output to the requested 50-result page", async () => {
  const results = Array.from({ length: 60 }, (_, index) => {
    const infoHash = index.toString(16).padStart(40, "0");
    return {
      infoHash,
      name: `Result ${index}`,
      magnet: `magnet:?xt=urn:btih:${infoHash}`,
      url: `https://therarbg.com/post-detail/${index}`,
    };
  });
  const output = await theRarBgProvider.search(
    { query: "test", mode: "keyword" },
    context(async () => jsonResponse({ results })),
  );
  assert.equal(output.length, 50);
  assert.equal(output[0]?.title, "Result 0");
  assert.equal(output[49]?.title, "Result 49");
});

test("drops mismatched magnets and untrusted detail URLs", async () => {
  const fetcher: typeof fetch = async () => jsonResponse({ results: [
    { infoHash: hash, name: "Bad magnet", magnet: "magnet:?xt=urn:btih:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", url: "https://therarbg.com/post-detail/1" },
    { infoHash: hash, name: "Bad host", magnet, url: "https://evil.example/post-detail/1" },
    { infoHash: hash, name: "Noncanonical port", magnet, url: "https://therarbg.com:8443/post-detail/1" },
  ] });
  assert.deepEqual(await theRarBgProvider.search({ query: "test", mode: "keyword" }, context(fetcher)), []);
});
test("uses valid cached JSON without issuing an upstream request", async () => {
  const cached = jsonResponse({ results: [{ infoHash: hash, name: "Cached", magnet, url: "https://therarbg.com/post-detail/123" }] });
  const cache = { match: async () => cached.clone(), put: async () => undefined } as unknown as Cache;
  const results = await theRarBgProvider.search(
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
    const results = await theRarBgProvider.search(
      { query: "ABP-123", mode: "number" },
      createProviderContext(source, async () => {
        upstreamCalls += 1;
        return jsonResponse({ results: [{ infoHash: hash, name: "Fresh", magnet, url: "https://therarbg.com/post-detail/123" }] });
      }, { cache }),
    );
    assert.equal(upstreamCalls, 1);
    assert.equal(results[0]?.title, "Fresh");
  }
});

test("rejects unsupported categories and invalid JSON envelopes", async () => {
  await assert.rejects(theRarBgProvider.search({ query: "test", mode: "keyword" }, context(async () => new Response("{}"), { ...source, contentCategory: "manga" })), /does not support/);
  const invalidFetcher: typeof fetch = async () => jsonResponse({});
  const invalidEnvelope = theRarBgProvider.search({ query: "test", mode: "keyword" }, context(invalidFetcher));
  await assert.rejects(invalidEnvelope, /invalid JSON response/);
});

test("keeps live results when cache lookup and writes fail", async () => {
  let fetchCalls = 0;
  const cache = {
    match: async () => { throw new Error("cache unavailable"); },
    put: async () => { throw new Error("cache write unavailable"); },
  } as unknown as Cache;
  const results = await theRarBgProvider.search(
    { query: "ABP-123", mode: "number" },
    createProviderContext(source, async () => {
      fetchCalls += 1;
      return jsonResponse({ results: [{ infoHash: hash, name: "Fresh", magnet, url: "https://therarbg.com/post-detail/123" }] });
    }, { cache }),
  );
  assert.equal(fetchCalls, 1);
  assert.equal(results.length, 1);
  assert.equal(results[0]?.title, "Fresh");
});
