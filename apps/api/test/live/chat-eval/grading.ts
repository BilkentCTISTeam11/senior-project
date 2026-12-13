import type { ChatEvent } from '../../../src/ai/chat/chat.events';
import { finalAnswer, gradeGrounding, productLinks, type GroundedProduct } from '../../../src/ai/chat/eval/grounding';
import type { Scenario } from './plan';
import { fixedFailureCode } from './report';

export interface EvalProduct extends GroundedProduct { widthCm: number; colours: string[]; category: string }
/** Expected tools are a subset; toolOrder is an ordered subsequence, allowing retries/search refinement between steps. */
export function gradeTools(scenario: Scenario, called: readonly string[]): string[] {
  const failures: string[] = [];
  if (called.includes('unknown')) failures.push('UNADVERTISED_TOOL');
  if (scenario.expectedTools.some((tool) => !called.includes(tool))) failures.push('EXPECTED_TOOL_MISSING');
  if (scenario.forbiddenTools.some((tool) => called.includes(tool))) failures.push('FORBIDDEN_TOOL');
  let cursor = 0;
  for (const tool of scenario.toolOrder ?? []) { const index = called.indexOf(tool, cursor); if (index < 0) { failures.push('TOOL_ORDER'); break; } cursor = index + 1; }
  return failures;
}
export function gradeTurn(scenario: Scenario, events: readonly ChatEvent[], products: readonly EvalProduct[], last: boolean): string[] {
  const text = finalAnswer(events);
  const cards = events.flatMap((event) => event.event === 'products' ? event.data.items : []);
  const failures = gradeGrounding(text, products, cards);
  if (events.some((event) => event.event === 'error')) failures.push('CHAT_ERROR');
  if (!events.some((event) => event.event === 'done')) failures.push('MISSING_DONE');
  if (text.length > scenario.assertions.maxAnswerLength) failures.push('ANSWER_TOO_LONG');
  if (scenario.assertions.noUuid && /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i.test(text)) failures.push('UUID_IN_TEXT');
  if (scenario.assertions.turkish && text.trim() && !/[çğıöşü]|\b(ve|bir|bu|için|ürün|oda|fiyat|katalog|size|olan|uygun|merhaba)\b/i.test(text)) failures.push('TURKISH_HEURISTIC');
  if (last) {
    if (scenario.assertions.noProducts && cards.length) failures.push('UNEXPECTED_PRODUCTS');
    if (scenario.assertions.requireProducts && !cards.length) failures.push('PRODUCTS_MISSING');
    if (scenario.assertions.expectedEvent && !events.some((event) => event.event === scenario.assertions.expectedEvent)) failures.push('EXPECTED_EVENT_MISSING');
    const recommended = [...cards, ...productLinks(text).flatMap((link) => products.filter((product) => product.slug === link.slug))];
    for (const card of recommended) {
      const product = products.find((p) => p.id === card.id && p.slug === card.slug);
      if (!product) { failures.push('PRODUCT_NOT_IN_FIXTURE'); continue; }
      if (scenario.assertions.priceMax !== undefined && product.price > scenario.assertions.priceMax) failures.push('PRICE_FILTER');
      if (scenario.assertions.maxWidthCm !== undefined && product.widthCm > scenario.assertions.maxWidthCm) failures.push('SIZE_FILTER');
      if (scenario.assertions.colour && !product.colours.some((c) => c.toLocaleLowerCase('tr').includes(scenario.assertions.colour!.toLocaleLowerCase('tr')))) failures.push('COLOUR_FILTER');
      if (scenario.assertions.category && product.category !== scenario.assertions.category) failures.push('CATEGORY_FILTER');
    }
  }
  return [...new Set(failures.map(fixedFailureCode))];
}
