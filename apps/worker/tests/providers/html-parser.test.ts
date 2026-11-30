import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHtmlResults } from "../../src/providers/html-parser.ts";

class FixtureHTMLRewriter {
  private readonly handlers = new Map<string, {
    element?: (element: { getAttribute(name: string): string | null }) => void;
    text?: (text: { text: string }) => void;
    end?: () => void;
  }>();

  on(selector: string, handlers: {
    element?: (element: { getAttribute(name: string): string | null }) => void;
    text?: (text: { text: string }) => void;
    end?: () => void;
  }) {
    this.handlers.set(selector, handlers);
    return this;
  }

  transform(_response: Response): Response {
    const result = this.handlers.get(".result");
    const title = this.handlers.get(".title");
    const link = this.handlers.get("a.detail");
    for (let index = 1; index <= 51; index += 1) {
      const href = index <= 50
        ? `https://evil.example/detail/${index}`
        : "/detail/51";
      result?.element?.({ getAttribute: () => null });
      title?.text?.({ text: index <= 50 ? `External ${index}` : "Valid result" });
      link?.element?.({ getAttribute: (name) => name === "href" ? href : null });
      result?.end?.();
    }
    return new Response("");
  }
}

test("counts only same-origin HTTPS result pages toward the parser limit", async () => {
  const globalObject = globalThis as typeof globalThis & { HTMLRewriter?: typeof FixtureHTMLRewriter };
  const previous = globalObject.HTMLRewriter;
  globalObject.HTMLRewriter = FixtureHTMLRewriter;
  try {
    const results = await parseHtmlResults(
      new Response("<html>fixture</html>"),
      { result: ".result", title: ".title", link: "a.detail" },
      "https://example.test",
    );
    assert.equal(results.length, 1);
    assert.equal(results[0]?.title, "Valid result");
    assert.equal(results[0]?.url, "https://example.test/detail/51");
  } finally {
    if (previous) globalObject.HTMLRewriter = previous;
    else delete globalObject.HTMLRewriter;
  }
});
