import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  markdownToTelegramHtml,
  splitMarkdownForTelegram
} from "../src/telegram/formatter.js";

describe("Telegram HTML formatter", () => {
  it("escapes HTML special chars safely", () => {
    expect(escapeHtml("<script>&\"test\"</script>")).toBe(
      "&lt;script&gt;&amp;\"test\"&lt;/script&gt;"
    );
  });

  it("converts markdown headings, bold, italic, links, inline code, and fenced code blocks", () => {
    const md = [
      "# Title",
      "Hello **world** and *italic* with `a < b` and [docs](https://antigravity.google).",
      "```ts",
      "const x = a < b && c > d;",
      "```"
    ].join("\n");

    const html = markdownToTelegramHtml(md);
    expect(html).toContain("<b>Title</b>");
    expect(html).toContain("<b>world</b>");
    expect(html).toContain("<i>italic</i>");
    expect(html).toContain("<code>a &lt; b</code>");
    expect(html).toContain('<a href="https://antigravity.google">docs</a>');
    expect(html).toContain(
      '<pre><code class="language-ts">const x = a &lt; b &amp;&amp; c &gt; d;</code></pre>'
    );
  });

  it("splits long markdown across chunks while keeping fenced code blocks balanced", () => {
    const codeLines = Array.from({ length: 120 }, (_, i) => `console.log(${i});`).join("\n");
    const md = "Intro line\n\n```js\n" + codeLines + "\n```\n\nFooter";
    const chunks = splitMarkdownForTelegram(md, 600);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(650);
      const fenceCount = (chunk.match(/^```/gm) ?? []).length;
      expect(fenceCount % 2).toBe(0);
    }
  });
});
