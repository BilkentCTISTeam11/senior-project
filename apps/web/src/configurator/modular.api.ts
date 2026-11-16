import { api } from '../api/client';

/**
 * MOD-3 §2.1: the public reads of a modular system (`GET /modular-systems/:slug`, `/by-product/:productId`). Guest-readable,
 * ACTIVE systems only, 404 while the flag is off. The interfaces are hand-written; `modular.api.test.ts` asserts that their
 * keys match the generated schema.
 */
export interface ModularPublicSystem {
  id: string;
  slug: string;
  name: string;
  kind: 'SOFA' | 'WARDROBE' | 'STORAGE';
  currentRev: number;
}

export interface ModularPublicProduct {
  id: string;
  name: string;
  price: number;
  /** MOD-9a: catalogue dimensions, metres. */
  width: number;
  depth: number;
  height: number;
  thumbnail: string | null;
  glb: string | null;
  mobileGlb: string | null;
}

export interface ModularPublicVariant {
  id: string;
  name: string;
  priceDelta: number;
  available: boolean;
}

export interface ModularPublicMapping {
  moduleKey: string;
  finishKey: string;
  product: ModularPublicProduct;
  variant: ModularPublicVariant | null;
}

export interface ModularPublicView {
  system: ModularPublicSystem;
  payload: Record<string, unknown>;
  mapping: ModularPublicMapping[];
}

export const fetchModularBySlug = (slug: string, signal?: AbortSignal): Promise<ModularPublicView> =>
  api<ModularPublicView>(`/modular-systems/${encodeURIComponent(slug)}`, { auth: false, ...(signal ? { signal } : {}) });

export const fetchModularByProduct = (productId: string, signal?: AbortSignal): Promise<ModularPublicView> =>
  api<ModularPublicView>(`/modular-systems/by-product/${encodeURIComponent(productId)}`, { auth: false, ...(signal ? { signal } : {}) });

/** `GET /modular-systems/by-id/:id`: the same view as the slug read (ACTIVE only), for a `?compose=` draft that names the system by id. */
export const fetchModularById = (id: string, signal?: AbortSignal): Promise<ModularPublicView> =>
  api<ModularPublicView>(`/modular-systems/by-id/${encodeURIComponent(id)}`, { auth: false, ...(signal ? { signal } : {}) });
