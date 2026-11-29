import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeXmlText } from "../../src/providers/xml-text.ts";

test("preserves literal entity-like text inside CDATA sections", () => {
  assert.equal(
    decodeXmlText("<![CDATA[Literal &amp; text &lt;tag&gt;]]>"),
    "Literal &amp; text &lt;tag&gt;",
  );
});

test("decodes predefined and numeric XML entities outside CDATA sections", () => {
  assert.equal(
    decodeXmlText("Plain &amp; escaped &lt;tag&gt; &#65; &#x42;"),
    "Plain & escaped <tag> A B",
  );
});

test("replaces invalid numeric XML code points without throwing", () => {
  assert.equal(decodeXmlText("&#xD800; &#x110000;"), "\\uFFFD \\uFFFD");
});
