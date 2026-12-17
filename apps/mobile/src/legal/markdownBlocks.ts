// OC-06 06b: the small part of Markdown the legal documents use: `#` headings, paragraphs, `-` lists (nested by two
// spaces), `**bold**` and `code` spans. Anything else is shown as its plain text; nothing is dropped, because the text
// shown must be the text whose hash is sent.

export type MarkdownSpan = { text: string; bold?: boolean; code?: boolean };
export type MarkdownBlock =
  | { kind: 'heading'; level: number; spans: MarkdownSpan[] }
  | { kind: 'paragraph'; spans: MarkdownSpan[] }
  | { kind: 'item'; depth: number; spans: MarkdownSpan[] };

export function markdownSpans(text: string): MarkdownSpan[] {
  const spans: MarkdownSpan[] = [];
  const pattern = /\*\*(.+?)\*\*|`([^`]+)`/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) spans.push({ text: text.slice(last, match.index) });
    if (match[1] !== undefined) spans.push({ text: match[1], bold: true });
    else if (match[2] !== undefined) spans.push({ text: match[2], code: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) spans.push({ text: text.slice(last) });
  return spans;
}

export function markdownBlocks(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', spans: markdownSpans(paragraph.join(' ')) });
    paragraph = [];
  };
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^(\s*)[-*]\s+(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (heading) { flush(); blocks.push({ kind: 'heading', level: heading[1]!.length, spans: markdownSpans(heading[2]!.trim()) }); }
    else if (item) { flush(); blocks.push({ kind: 'item', depth: Math.floor(item[1]!.length / 2), spans: markdownSpans(item[2]!.trim()) }); }
    else {
      const previous = blocks[blocks.length - 1];
      // A wrapped line continues the list item above it.
      if (!paragraph.length && previous?.kind === 'item' && /^\s+/.test(line)) previous.spans.push(...markdownSpans(` ${line.trim()}`));
      else paragraph.push(line.trim());
    }
  }
  flush();
  return blocks;
}
