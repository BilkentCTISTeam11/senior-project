import { Fragment, type ReactNode } from 'react';

/**
 * A deliberately tiny Markdown renderer for the legal texts: headings (#, ##, ###), paragraphs, nested "- " lists,
 * **bold**, `code` and [links](url). It builds React elements only (never raw HTML), so everything is escaped by React.
 * A link target must be https:, http:, mailto: or a same-site path; anything else renders as plain text.
 */

const SAFE_HREF = /^(https?:\/\/|mailto:|\/(?![/\\]))/i;
const INLINE = /\*\*(.{1,500}?)\*\*|`([^`\n]{1,500})`|\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g;

export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) {
      out.push(<strong key={key++}>{renderInline(m[1])}</strong>);
    } else if (m[2] !== undefined) {
      out.push(
        <code key={key++} className="rounded bg-ink-100 px-1 py-0.5 text-[0.9em]">
          {m[2]}
        </code>,
      );
    } else {
      const label = m[3] ?? '';
      const href = m[4] ?? '';
      if (SAFE_HREF.test(href)) {
        const external = !href.startsWith('/');
        out.push(
          <a
            key={key++}
            href={href}
            className="text-accent-600 underline"
            {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
          >
            {label}
          </a>,
        );
      } else {
        out.push(label);
      }
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface ListItem {
  text: string;
  children: ListItem[];
}
type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'paragraph'; text: string }
  | { kind: 'list'; items: ListItem[] };

const HEADING = /^(#{1,3})\s+(.*\S)\s*$/;
const BULLET = /^( *)[-*]\s+(.*)$/;

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  // The open list: a flat stack of [indent, item] pairs resolved into a tree as items arrive.
  let list: { items: ListItem[]; stack: { indent: number; item: ListItem }[] } | null = null;

  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
    paragraph = [];
  };
  const flushList = () => {
    if (list) blocks.push({ kind: 'list', items: list.items });
    list = null;
  };

  for (const raw of source.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = HEADING.exec(raw);
    const bullet = BULLET.exec(raw);
    if (!raw.trim()) {
      flushParagraph();
      flushList();
    } else if (heading) {
      flushParagraph();
      flushList();
      blocks.push({ kind: 'heading', level: heading[1]!.length as 1 | 2 | 3, text: heading[2]! });
    } else if (bullet) {
      flushParagraph();
      const indent = bullet[1]!.length;
      const item: ListItem = { text: bullet[2]!.trim(), children: [] };
      list ??= { items: [], stack: [] };
      while (list.stack.length && list.stack[list.stack.length - 1]!.indent >= indent)
        list.stack.pop();
      const parent = list.stack[list.stack.length - 1];
      (parent ? parent.item.children : list.items).push(item);
      list.stack.push({ indent, item });
    } else if (list && /^\s/.test(raw)) {
      // An indented continuation line belongs to the last list item.
      const open = list.stack[list.stack.length - 1];
      if (open) open.item.text += ` ${raw.trim()}`;
    } else {
      flushList();
      paragraph.push(raw.trim());
    }
  }
  flushParagraph();
  flushList();
  return blocks;
}

function ListView({ items, depth }: { items: ListItem[]; depth: number }) {
  return (
    <ul
      className={
        depth === 0 ? 'my-3 list-disc space-y-2 pl-5' : 'mt-2 list-[circle] space-y-1 pl-5'
      }
    >
      {items.map((item, i) => (
        <li key={i}>
          {renderInline(item.text)}
          {item.children.length > 0 && <ListView items={item.children} depth={depth + 1} />}
        </li>
      ))}
    </ul>
  );
}

/** `afterTitle` is rendered right after the first level-1 heading, so the heading stays first in the DOM. */
export function Markdown({ source, afterTitle }: { source: string; afterTitle?: ReactNode }) {
  return (
    <div className="text-[15px] leading-relaxed text-ink-900">
      {parseMarkdown(source).map((block, i) => {
        if (block.kind === 'heading') {
          if (block.level === 1) {
            return (
              <Fragment key={i}>
                <h1 className="text-2xl font-semibold tracking-tight">
                  {renderInline(block.text)}
                </h1>
                {afterTitle}
              </Fragment>
            );
          }
          return block.level === 2 ? (
            <h2 key={i} className="mt-8 text-lg font-semibold tracking-tight">
              {renderInline(block.text)}
            </h2>
          ) : (
            <h3 key={i} className="mt-5 font-semibold">
              {renderInline(block.text)}
            </h3>
          );
        }
        if (block.kind === 'list') return <ListView key={i} items={block.items} depth={0} />;
        return (
          <p key={i} className="my-3">
            {renderInline(block.text)}
          </p>
        );
      })}
    </div>
  );
}
