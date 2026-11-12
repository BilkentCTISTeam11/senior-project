import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { ProductCard } from './chat.api';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Ids are for the server's card matching only; a stray one ("UUID: …", "(id …)") never reaches the reader. */
export function stripIds(text: string): string {
  return text
    .replace(new RegExp(`\\s*\\((?:UUID|ID)\\s*:?\\s*${UUID}\\)`, 'gi'), '')
    .replace(new RegExp(`,\\s*(?:UUID|ID)\\s*:?\\s*${UUID}`, 'gi'), '')
    .replace(new RegExp(`\\s*(?:UUID|ID)\\s*:?\\s*${UUID}`, 'gi'), '')
    .replace(new RegExp(`\\s*\\(${UUID}\\)`, 'gi'), '')
    .replace(new RegExp(`\\s*${UUID}`, 'gi'), '');
}

/** Markdown-lite without HTML: only links to products grounded in the response's cards are clickable. */
export function ChatText({ text, products, variant = 'default' }: { text: string; products: ProductCard[]; variant?: 'default' | 'user' | 'assistant' }) {
  const user = variant === 'user';
  const assistant = variant === 'assistant';
  function inline(value: string): ReactNode[] {
    return value.split(/(\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^\s)]+\))/g).map((part, index) => {
      if (part.startsWith('**') && part.endsWith('**'))
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      const match = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (match) {
        const product = products.find(
          (item) =>
            match[2] === `/p/${item.slug}` || match[2] === `/p/${encodeURIComponent(item.slug)}`,
        );
        return product ? (
          <Link
            key={index}
            className={`font-medium underline underline-offset-2 ${user ? 'text-white decoration-white hover:decoration-white' : assistant ? 'text-ai-bubble-ink decoration-ai-bubble-ink hover:decoration-ai-bubble-ink' : 'text-emerald-600 decoration-emerald-600/40 hover:decoration-emerald-600'}`}
            to={`/p/${encodeURIComponent(product.slug)}`}
          >
            {match[1]}
          </Link>
        ) : (
          <Fragment key={index}>{match[1]}</Fragment>
        );
      }
      return <Fragment key={index}>{part}</Fragment>;
    });
  }
  // Ids are for the server's card matching only; a stray one ("UUID: …", "(id …)") never reaches the reader.
  const clean = stripIds(text);
  const lines = clean.split('\n');
  const blocks: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:[-*]|\d+\.)\s/.test(lines[i]!)) {
      const ordered = /^\s*\d+\.\s/.test(lines[i]!);
      const marker = ordered ? /^\s*\d+\.\s/ : /^\s*[-*]\s/;
      const items: ReactNode[] = [];
      while (i < lines.length && marker.test(lines[i]!)) {
        items.push(<li key={i}>{inline(lines[i]!.replace(marker, ''))}</li>);
        i++;
      }
      blocks.push(
        ordered ? (
          <ol className={`ml-5 list-decimal space-y-1 ${user ? 'marker:text-white' : assistant ? 'marker:text-ai-bubble-ink' : 'marker:text-ink-500'}`} key={`list-${i}`}>
            {items}
          </ol>
        ) : (
          <ul className={`ml-5 list-disc space-y-1 ${user ? 'marker:text-white' : assistant ? 'marker:text-ai-bubble-ink' : 'marker:text-emerald-500'}`} key={`list-${i}`}>
            {items}
          </ul>
        ),
      );
      i--;
    } else
      blocks.push(
        <p className="min-h-2 whitespace-pre-wrap break-words" key={i}>
          {inline(lines[i]!)}
        </p>,
      );
  }
  return <div className="space-y-2 text-[15px] leading-relaxed">{blocks}</div>;
}
