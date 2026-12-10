export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeAttr(input: string): string {
  return escapeHtml(input).replace(/"/g, "&quot;");
}

export function markdownToTelegramHtml(markdown: string): string {
  if (!markdown) return "";

  const codeBlocks: string[] = [];
  const inlineCodes: string[] = [];

  // 1. Extract fenced code blocks before escaping.
  let text = markdown.replace(
    /```([a-zA-Z0-9_+-]*)\r?\n([\s\S]*?)```/g,
    (_match, lang: string, body: string) => {
      const idx = codeBlocks.length;
      const safeBody = escapeHtml(body.replace(/\r?\n$/, ""));
      const classAttr = lang ? ` class="language-${escapeAttr(lang)}"` : "";
      codeBlocks.push(`<pre><code${classAttr}>${safeBody}</code></pre>`);
      return `\u0000CODEBLOCK_${idx}\u0000`;
    }
  );

  // 2. Extract inline code spans.
  text = text.replace(/`([^`\n]+)`/g, (_match, body: string) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${escapeHtml(body)}</code>`);
    return `\u0000INLINECODE_${idx}\u0000`;
  });

  // 3. Escape remaining HTML characters.
  text = escapeHtml(text);

  // 4. Headings (# ... -> bold line).
  text = text.replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>");

  // 5. Blockquotes (> ...).
  text = text.replace(/(?:^&gt;\s?.*(?:\r?\n|$))+/gm, (block) => {
    const inner = block
      .trimEnd()
      .split(/\r?\n/)
      .map((line) => line.replace(/^&gt;\s?/, ""))
      .join("\n");
    return `<blockquote>${inner}</blockquote>\n`;
  });

  // 6. Links [label](https://...).
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    (_m, label: string, url: string) => `<a href="${escapeAttr(url)}">${label}</a>`
  );

  // 7. Bold **text** and __text__.
  text = text.replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>");
  text = text.replace(/__([^_\n]+?)__/g, "<b>$1</b>");

  // 8. Italic *text* (avoid bullet lists starting with "* ").
  text = text.replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\w)/g, "$1<i>$2</i>");

  // 9. Strikethrough ~~text~~.
  text = text.replace(/~~([^~\n]+?)~~/g, "<s>$1</s>");

  // 10. Restore inline code and fenced code blocks.
  text = text.replace(/\u0000INLINECODE_(\d+)\u0000/g, (_m, idxStr: string) => {
    return inlineCodes[Number(idxStr)] ?? "";
  });
  text = text.replace(/\u0000CODEBLOCK_(\d+)\u0000/g, (_m, idxStr: string) => {
    return codeBlocks[Number(idxStr)] ?? "";
  });

  return text.trim();
}

/**
 * Splits markdown text safely into chunks <= maxLen characters before HTML conversion
 * so each chunk is self-contained with balanced code fences.
 */
export function splitMarkdownForTelegram(markdown: string, maxLen = 3600): string[] {
  const trimmed = markdown.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const lines = trimmed.split(/\r?\n/);
  const chunks: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  let openFenceLang: string | null = null;

  const flush = () => {
    if (current.length === 0) return;
    let body = current.join("\n");
    if (openFenceLang !== null) {
      body += "\n```";
    }
    chunks.push(body);
    current = [];
    currentLen = 0;
    if (openFenceLang !== null) {
      const reopen = "```" + openFenceLang;
      current.push(reopen);
      currentLen = reopen.length + 1;
    }
  };

  for (const rawLine of lines) {
    // Handle single ultra-long lines safely.
    const subLines =
      rawLine.length > maxLen - 40
        ? chunkLongLine(rawLine, maxLen - 40)
        : [rawLine];

    for (const line of subLines) {
      const fenceMatch = line.match(/^```([a-zA-Z0-9_+-]*)\s*$/);

      if (currentLen + line.length + 12 > maxLen && current.length > 0) {
        flush();
      }

      current.push(line);
      currentLen += line.length + 1;

      if (fenceMatch) {
        if (openFenceLang === null) {
          openFenceLang = fenceMatch[1] ?? "";
        } else {
          openFenceLang = null;
        }
      }
    }
  }

  if (current.length > 0) {
    let body = current.join("\n");
    if (openFenceLang !== null) {
      body += "\n```";
    }
    chunks.push(body);
  }

  return chunks;
}

function chunkLongLine(line: string, limit: number): string[] {
  const out: string[] = [];
  let pos = 0;
  while (pos < line.length) {
    out.push(line.slice(pos, pos + limit));
    pos += limit;
  }
  return out;
}
