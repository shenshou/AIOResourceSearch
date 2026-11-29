/** Decode XML text and entity references without interpreting references inside CDATA sections. */
export function decodeXmlText(value: string): string {
  return value.replace(
    /<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|&(?:amp|lt|gt|quot|apos|#\\d+|#x[\\da-f]+);/gi,
    (match, cdata: string | undefined) => {
      if (cdata !== undefined) return cdata;
      switch (match.toLowerCase()) {
        case "&amp;": return "&";
        case "&lt;": return "<";
        case "&gt;": return ">";
        case "&quot;": return '"';
        case "&apos;": return "'";
      }
      const decimal = /^&#(\\d+);$/.exec(match);
      const hexadecimal = /^&#x([\\da-f]+);$/i.exec(match);
      const codePoint = decimal
        ? Number.parseInt(decimal[1], 10)
        : hexadecimal ? Number.parseInt(hexadecimal[1], 16) : Number.NaN;
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff &&
        !(codePoint >= 0xd800 && codePoint <= 0xdfff)
        ? String.fromCodePoint(codePoint)
        : "\\uFFFD";
    },
  ).trim();
}
