import type { ExternalProduct } from '../generated/prisma/client';
import type { ExternalAnchor, ExternalProductResponse } from './external-products.dto';

/** One day, not the year other assets get: a deleted photo should leave the edge caches soon. Also for the copy in a presentation. */
export const PHOTO_CACHE = 'public, max-age=86400';

/** PRO-V1-8: a product as its owner sees it, on the project page and in the editor. Never sent to anyone else. */
export const externalProductView = (p: ExternalProduct): ExternalProductResponse => ({
  id: p.id,
  name: p.name,
  kind: p.kind,
  anchor: p.anchor as ExternalAnchor,
  width: p.width,
  depth: p.depth,
  height: p.height,
  price: p.price === null ? null : Number(p.price),
  supplierName: p.supplierName,
  link: p.link,
  linkHost: p.linkHost,
  photoUrl: p.photoUrl,
  createdAt: p.createdAt.toISOString(),
  updatedAt: p.updatedAt.toISOString(),
});
