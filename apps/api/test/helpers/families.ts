import { expect } from 'vitest';

/** A response card as parsed JSON (`id`, optional `family.id`). */
type Card = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * CV2-05v-2b: no two cards of one response share a family id, and (when the representatives are given) a non-representative
 * member of a collapsed family never appears.
 */
export function expectNoDuplicateFamilies(cards: readonly Card[], nonRepresentatives: readonly string[] = []): void {
  const families = cards.map((c) => c.family?.id as unknown).filter((id): id is string => typeof id === 'string');
  expect(new Set(families).size, 'a family appears on two cards').toBe(families.length);
  const ids = cards.map((c) => c.id as string);
  expect(new Set(ids).size, 'a product appears on two cards').toBe(ids.length);
  for (const id of nonRepresentatives) expect(ids, `non-representative ${id} must not be a card`).not.toContain(id);
}
