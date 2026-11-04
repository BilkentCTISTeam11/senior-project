import { unwrap, type CatalogCredits, type ModelCredit, type ProductCredits, type TextureCredit } from '@keyif/api-client';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { client } from '../api/client';

/** CV2-05g: read-only licence and credit lines (public endpoints, no auth needed). */
export const CREDITS_PAGE_SIZE = 50;
export type CreditSource = 'abo' | 'renoda-fixture' | 'renoda-sam3d';
export const CREDIT_SOURCES: readonly CreditSource[] = ['abo', 'renoda-fixture', 'renoda-sam3d'];

export function useProductCredits(slug?: string) {
  return useQuery({
    queryKey: ['product-credits', slug],
    enabled: !!slug,
    staleTime: 5 * 60_000,
    queryFn: () => unwrap<ProductCredits>(client.GET('/api/v1/products/{slug}/credits', { params: { path: { slug: slug ?? '' } } })),
  });
}

export function useCatalogCredits(query: { source?: CreditSource; page: number }) {
  return useQuery({
    queryKey: ['catalog-credits', query],
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
    queryFn: () => unwrap<CatalogCredits>(client.GET('/api/v1/credits', { params: { query: { page: query.page, pageSize: CREDITS_PAGE_SIZE, ...(query.source ? { source: query.source } : {}) } } })),
  });
}

export const isUnmodified = (changes: string) => changes.trim().toLowerCase() === 'unmodified';

/** Only http(s) links are ever opened from a credit. */
export const isHttpUrl = (url: string | null | undefined): url is string => !!url && /^https?:\/\//i.test(url);

/** CV2-16b1a: one line per texture source (a paint's normal and roughness maps of one source share it). */
export function textureSourceCredits(textures: readonly TextureCredit[] | undefined): TextureCredit[] {
  const seen = new Map<string, TextureCredit>();
  for (const texture of textures ?? []) {
    const key = [texture.source, texture.licenceId, texture.author, texture.sourceUrl, texture.changes].join('|');
    if (!seen.has(key)) seen.set(key, texture);
  }
  return [...seen.values()];
}

type ImageCredit = ModelCredit['images'][number];
/** Photos of one product that share author, licence and change note are credited together. */
export function groupImageCredits(images: readonly ImageCredit[]) {
  const groups = new Map<string, { key: string; first: ImageCredit; items: ImageCredit[] }>();
  for (const image of images) {
    const key = [image.licenceId, image.author, image.changes, image.licenceUrl].join('|');
    const group = groups.get(key);
    if (group) group.items.push(image); else groups.set(key, { key, first: image, items: [image] });
  }
  return [...groups.values()];
}

