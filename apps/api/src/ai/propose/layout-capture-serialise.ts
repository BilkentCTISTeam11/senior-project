import type { FixtureDims, LayoutInput, ProductDims } from '@keyif/scene-engine';

/**
 * AI-07 E9a / AI-19 F (rev 2 item 11): the JSON form of a solver input, shared by the eval layout capture
 * (`test/live/eval/layout-capture.ts` re-exports it) and the env-gated dev/phone layout capture (`layout-capture-observer.ts`).
 * `LayoutInput` with its two `Map`s as id-sorted entry arrays; every `ProductDims`/`FixtureDims` field is kept (heightMap, recess,
 * support).
 */
export type SerialisedLayoutInput = Omit<LayoutInput, 'products' | 'fixtures'> & {
  products: [string, ProductDims][];
  fixtures: [string, FixtureDims][];
};

const byKey = <T>(entries: Iterable<[string, T]>): [string, T][] => [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** A detached JSON copy (no shared references with the live pipeline objects). */
export function serialiseLayoutInput(input: LayoutInput): SerialisedLayoutInput {
  const { products, fixtures, ...rest } = input;
  return JSON.parse(JSON.stringify({ ...rest, products: byKey(products), fixtures: byKey(fixtures) })) as SerialisedLayoutInput;
}

export function deserialiseLayoutInput(input: SerialisedLayoutInput): LayoutInput {
  return { ...input, products: new Map(input.products), fixtures: new Map(input.fixtures) };
}
