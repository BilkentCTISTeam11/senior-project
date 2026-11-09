import { Fragment, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { ProductCard } from './chat.api';

/** Markdown-lite without HTML: only links to products grounded in the response's cards are clickable. */
export function ChatText({ text, products }: { text: string; products: ProductCard[] }) {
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
            className="text-emerald-700 underline"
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
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:[-*]|\d+\.)\s/.test(lines[i]!)) {
      const items: ReactNode[] = [];
      while (i < lines.length && /^\s*(?:[-*]|\d+\.)\s/.test(lines[i]!)) {
        items.push(<li key={i}>{inline(lines[i]!.replace(/^\s*(?:[-*]|\d+\.)\s/, ''))}</li>);
        i++;
      }
      blocks.push(
        <ul className="ml-5 list-disc space-y-1" key={`list-${i}`}>
          {items}
        </ul>,
      );
      i--;
    } else
      blocks.push(
        <p className="min-h-2 whitespace-pre-wrap break-words" key={i}>
          {inline(lines[i]!)}
        </p>,
      );
  }
  return <div className="space-y-2 text-sm leading-6">{blocks}</div>;
}
