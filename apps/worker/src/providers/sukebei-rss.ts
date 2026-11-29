import type { ProviderAdapter, ProviderContext } from "./types";
import { decodeXmlText } from "./xml-text";

const FEED_ENDPOINT = "https://sukebei.nyaa.net/feed/magnet";
const MAX_FEED_BYTES = 2 * 1024 * 1024;

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason ?? new DOMException("Provider request was cancelled.", "AbortError");
  }
}

function readTag(xml: string, tagName: string): string {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    `<(?:[\\w.-]+:)?${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w.-]+:)?${escaped}\\s*>`,
    "i",
  ).exec(xml);
  return match ? decodeXmlText(match[1]) : "";
}

async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel("RSS response exceeded size limit.");
        throw new Error("Sukebei RSS response exceeded the size limit.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    reader.releaseLock();
  }
}

function detailUrl(guid: string, itemId: string): string | null {
  const canonicalUrl = (id: string) => `https://sukebei.nyaa.net/view/${id}`;

  if (guid && /^\d+$/.test(guid)) return canonicalUrl(guid);

  if (guid) {
    try {
      const parsed = new URL(guid, "https://sukebei.nyaa.net/");
      if (
        parsed.protocol === "https:" &&
        ["sukebei.nyaa.net", "sukebei.nyaa.si"].includes(parsed.hostname) &&
        !parsed.port && !parsed.username && !parsed.password &&
        /^\/view\/\d+\/?$/.test(parsed.pathname)
      ) {
        // The feed has historically emitted the official .si alias; normalize
        // it to the current .net host while preserving any path suffix/query.
        return new URL(parsed.pathname + parsed.search + parsed.hash, "https://sukebei.nyaa.net").toString();
      }
      // An absolute or protocol-relative URL with an invalid authority must
      // not fall back to a numeric ID extracted from that untrusted URL.
      return null;
    } catch {
      return null;
    }
  }

  if (/^\d+$/.test(itemId)) return canonicalUrl(itemId);
  return null;
}

function parseItems(xml: string, query: string, source: ProviderContext["source"]) {
  if (!/<rss\b[^>]*>[\s\S]*<channel\b[^>]*>/i.test(xml) || !/<\/channel\s*>[\s\S]*<\/rss\s*>/i.test(xml)) {
    throw new Error("Sukebei returned an invalid RSS document.");
  }

  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  const searchUrl = new URL("https://sukebei.nyaa.net/");
  searchUrl.searchParams.set("q", query);

  return items.flatMap((item) => {
    const title = readTag(item, "title");
    const guid = readTag(item, "guid");
    const rawLink = readTag(item, "link");
    const magnetUri = rawLink.startsWith("magnet:")
      ? rawLink
      : readTag(item, "magnet");
    const stableId = guid.match(/\/(\d+)\/?$/)?.[1] ?? guid;
    const url = detailUrl(guid, stableId);

    if (!title || !magnetUri.startsWith("magnet:") || !url) return [];

    return [{
      id: stableId || magnetUri,
      sourceId: source.id,
      sourceName: source.name,
      category: "torrent" as const,
      title,
      url,
      magnetUri,
      ...(readTag(item, "pubDate") ? { releaseDate: readTag(item, "pubDate") } : {}),
      externalLinks: [{ label: "原站搜索", url: searchUrl.toString() }],
    }];
  });
}

/**
 * Uses Sukebei's documented public RSS magnet feed. No HTML scraping,
 * cookies, browser emulation, CAPTCHA handling, or access-control bypass.
 */
export const sukebeiRssProvider: ProviderAdapter = {
  id: "sukebei-rss",
  version: "1.0.1",
  mechanism: "rss",
  contentCategories: ["jav"],
  categories: ["torrent"],
  capabilities: ["metadata", "magnet"],
  searchModes: ["number", "keyword"],
  async search(input, context) {
    const url = new URL(FEED_ENDPOINT);
    url.searchParams.set("q", input.query);
    url.searchParams.set("limit", "50");

    throwIfAborted(context.signal);
    const response = await context.fetch(url.toString(), {
      method: "GET",
      headers: { Accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8" },
      redirect: "manual",
      signal: context.signal,
    });
    throwIfAborted(context.signal);
    if (!response.ok) {
      throw new Error(`Sukebei RSS returned HTTP ${response.status}.`);
    }

    const finalUrl = response.url;
    if (finalUrl) {
      const parsedFinalUrl = new URL(finalUrl);
      if (parsedFinalUrl.protocol !== "https:" || parsedFinalUrl.hostname !== "sukebei.nyaa.net") {
        throw new Error("Sukebei RSS redirected to an unexpected host.");
      }
    }

    const declaredLength = Number(response.headers.get("Content-Length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_FEED_BYTES) {
      throw new Error("Sukebei RSS response exceeded the size limit.");
    }

    const xml = await readTextLimited(response, MAX_FEED_BYTES);
    throwIfAborted(context.signal);
    if (!/<rss\b/i.test(xml)) {
      throw new Error("Sukebei returned an unexpected feed format.");
    }

    return parseItems(xml, input.query, context.source);
  },
};
