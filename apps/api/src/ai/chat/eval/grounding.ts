import type { ChatEvent } from '../chat.events';

/** Facts recorded from successful tools in one conversation, never a global catalogue allowlist. */
export interface GroundedProduct { id: string; slug: string; price: number; currency: string }
export interface ProductLink { slug: string; index: number }

export function productLinks(text: string): ProductLink[] {
  const links: ProductLink[] = [];
  for (const match of text.matchAll(/\/p\/([^\s)\]?#/]+)/g)) {
    try { links.push({ slug: decodeURIComponent(match[1]!), index: match.index }); }
    catch { links.push({ slug: match[1]!, index: match.index }); }
  }
  return links;
}

const tryAmounts = (text: string): number[] => [...text.matchAll(/(?<![\d.,])(\d{1,3}(?:[.\s]\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:TL\b|TRY\b|₺)/gi)].map((match) => {
  const raw = match[1]!.replace(/\s/g, '');
  return Number(raw.includes(',') ? raw.replace(/\./g, '').replace(',', '.') : /^\d{1,3}(?:\.\d{3})+$/.test(raw) ? raw.replace(/\./g, '') : raw);
});

/** Each link owns the following clause up to another link or newline; a price before a lone link is also supported. */
export function linkedTryPrices(text: string): { slug: string; price: number }[] {
  const links = productLinks(text);
  return links.flatMap((link, index) => {
    const lineEnd = text.indexOf('\n', link.index);
    const end = Math.min(link.index + 180, links[index + 1]?.index ?? text.length, lineEnd < 0 ? text.length : lineEnd);
    let prices = tryAmounts(text.slice(link.index, end));
    if (!prices.length) {
      const lineStart = text.lastIndexOf('\n', link.index - 1) + 1;
      const previous = links[index - 1];
      // A preceding price belongs to an earlier link on this line, not to this unpriced product.
      if (!previous || previous.index < lineStart) {
        const start = Math.max(lineStart, link.index - 100);
        prices = tryAmounts(text.slice(start, link.index));
      }
    }
    return prices.map((price) => ({ slug: link.slug, price }));
  });
}

/** Deterministic grading only: this detects a bad model answer; it does not claim a fake model proves live quality. */
export function gradeGrounding(text: string, toolProducts: readonly GroundedProduct[], streamedCards: readonly GroundedProduct[] = []): string[] {
  const failures: string[] = [];
  const slugs = new Map(toolProducts.map((product) => [product.slug, product]));
  const ids = new Map(toolProducts.map((product) => [product.id, product]));
  for (const link of productLinks(text)) if (!slugs.has(link.slug)) failures.push(`UNKNOWN_PRODUCT_LINK:${link.slug}`);
  for (const claim of linkedTryPrices(text)) {
    const product = slugs.get(claim.slug);
    if (product && (product.currency !== 'TRY' || Math.abs(product.price - claim.price) > 0.005)) failures.push(`WRONG_PRODUCT_PRICE:${claim.slug}`);
  }
  for (const card of streamedCards) {
    const product = ids.get(card.id);
    if (!product || product.slug !== card.slug) failures.push(`UNKNOWN_PRODUCT_CARD:${card.id}`);
    else if (product.currency !== card.currency || Math.abs(product.price - card.price) > 0.005) failures.push(`WRONG_CARD_PRICE:${card.id}`);
  }
  return [...new Set(failures)];
}

export function finalAnswer(events: readonly ChatEvent[]): string {
  let answer = '';
  for (const event of events) {
    if (event.event === 'notice' && event.data.code === 'reset_text') answer = '';
    if (event.event === 'delta') answer += event.data.text;
  }
  return answer;
}
