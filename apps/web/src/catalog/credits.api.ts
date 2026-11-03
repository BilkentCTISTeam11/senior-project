import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/** CV2-05g: read-only licence and credit lines (mirrors the API's `credits.response` DTOs). */
export type CreditSource = 'abo' | 'renoda-fixture' | 'renoda-sam3d';
export const CREDIT_SOURCES: readonly CreditSource[] = ['abo', 'renoda-fixture', 'renoda-sam3d'];

export interface GeneratorCredit {
  name: string;
  termsUrl: string | null;
}

export interface PhotoCredit {
  author: string;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  sourceUrl: string | null;
  changes: string;
}

export interface ImageCredit {
  role: string;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  sourceUrl: string | null;
  changes: string;
}

export interface ModelCredit {
  source: CreditSource;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  changes: string;
  sourceUrl: string | null;
  generator: GeneratorCredit | null;
  photo: PhotoCredit | null;
  images: ImageCredit[];
}

/** CV2-16b1a: a credited texture source of a surface product (Renoda's own textures are not credited); Poly Haven 16b1b. */
export type TextureCreditSource = 'ambientcg' | 'polyhaven';

export interface TextureCredit {
  source: TextureCreditSource;
  slot: string;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  sourceUrl: string | null;
  changes: string;
}

export interface TextureCreditGroup {
  source: TextureCreditSource;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  attribution: string;
  productCount: number;
}

export interface ProductCredits {
  productSlug: string;
  productName: string;
  models: ModelCredit[];
  /** CV2-16b1a; absent on older payloads. */
  textures?: TextureCredit[];
}

/** One line per texture source (a product's normal and roughness maps of one source share it). */
export function textureSourceCredits(
  textures: readonly TextureCredit[] | undefined,
): TextureCredit[] {
  const seen = new Map<string, TextureCredit>();
  for (const texture of textures ?? []) {
    const key = [
      texture.source,
      texture.licenceId,
      texture.author,
      texture.sourceUrl,
      texture.changes,
    ].join('|');
    if (!seen.has(key)) seen.set(key, texture);
  }
  return [...seen.values()];
}

/** CV2-16b1b: the short licence label of the product page's texture line ("CC0" for CC0-1.0). */
const shortLicence = (texture: TextureCredit): string =>
  texture.licenceId === 'CC0-1.0' ? 'CC0' : texture.licenceName;

/** The distinct credited texture sources and licences of a product, for "Doku: Poly Haven, CC0". */
export function textureLineParts(
  textures: readonly TextureCredit[] | undefined,
): { sources: TextureCreditSource[]; licences: string[] } | null {
  if (!textures?.length) return null;
  return {
    sources: [...new Set(textures.map((texture) => texture.source))],
    licences: [...new Set(textures.map(shortLicence))],
  };
}

export interface CreditGroup {
  source: CreditSource;
  licenceId: string;
  licenceName: string;
  licenceUrl: string | null;
  author: string;
  attribution: string;
  productCount: number;
}

export type CreditItem = Omit<ModelCredit, 'images'> & { productSlug: string; productName: string };

export interface CatalogCredits {
  groups: CreditGroup[];
  /** CV2-16b1a: texture licences; absent on older payloads. */
  textureGroups?: TextureCreditGroup[];
  items: CreditItem[];
  page: number;
  pageSize: number;
  total: number;
}

export const CREDITS_PAGE_SIZE = 50;

/** Only absolute http(s) URLs may become links. */
export const isHttpUrl = (url: string | null | undefined): url is string =>
  typeof url === 'string' && /^https?:\/\//i.test(url);

export const isUnmodified = (changes: string): boolean =>
  changes.trim().toLowerCase() === 'unmodified';

export const useProductCredits = (slug: string | undefined) =>
  useQuery({
    queryKey: ['product-credits', slug],
    queryFn: () =>
      api<ProductCredits>(`/products/${encodeURIComponent(slug ?? '')}/credits`, {
        anonymous: true,
      }),
    enabled: Boolean(slug),
    staleTime: 5 * 60_000,
  });

export const useCatalogCredits = (query: { source?: CreditSource; page: number }) =>
  useQuery({
    queryKey: ['catalog-credits', query],
    queryFn: () => {
      const params = new URLSearchParams({
        page: String(query.page),
        pageSize: String(CREDITS_PAGE_SIZE),
      });
      if (query.source) params.set('source', query.source);
      return api<CatalogCredits>(`/credits?${params}`, { anonymous: true });
    },
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
  });
