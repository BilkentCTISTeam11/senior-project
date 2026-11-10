import type { ProductDetail } from '@keyif/api-client';
import { isValidDesignId, mapWebPathToRoute, parseWebToHost } from '../editor/bridge';

const SYSTEM_SLUG = /^[a-z0-9][a-z0-9_-]{0,99}$/i;

/** MOD-4: the modular system a product opens in the configurator; `null` unless the whole shape is valid. */
export type ProductModular = NonNullable<ProductDetail['modular']>;
export function productModular(product: Pick<ProductDetail, 'modular'> | null | undefined): ProductModular | null {
  const value = product?.modular;
  return value && isValidDesignId(value.systemId) && SYSTEM_SLUG.test(value.slug) && typeof value.name === 'string' ? value : null;
}

/** `null` when either input is not a plausible slug / UUID, so nothing untrusted reaches the URL. */
export function configureUrl(webUrl: string, systemSlug: unknown, productId: unknown, locale: string): string | null {
  if (typeof systemSlug !== 'string' || !SYSTEM_SLUG.test(systemSlug) || !isValidDesignId(productId)) return null;
  return `${webUrl.replace(/\/+$/, '')}/embed/configure/${encodeURIComponent(systemSlug)}?host=app&lng=${locale.startsWith('en') ? 'en' : 'tr'}&from=${productId}`;
}

export type ConfigureEvent =
  | { kind: 'ready' }
  | { kind: 'error' }
  | { kind: 'placeCompose'; compose: string }
  | { kind: 'product'; slug: string }
  | null;

/** Only `ready`, `error` and `nav` count; a nav is accepted for placing this product's draft or opening a product. */
export function configureEvent(raw: unknown): ConfigureEvent {
  const message = parseWebToHost(raw);
  if (message?.type === 'ready') return { kind: 'ready' };
  if (message?.type === 'error') return { kind: 'error' };
  if (message?.type !== 'nav') return null;
  const target = mapWebPathToRoute(message.path, message.state);
  // `place` is the chain's first module, often not the product this page was opened from. The web editor
  // ignores `place` when `compose` is present (MOD-3b), so any valid UUID is fine and the room chooser keeps
  // using the loaded product's own id.
  if (target.kind === 'placeCompose') return { kind: 'placeCompose', compose: target.compose };
  if (target.kind === 'route' && target.action === 'product' && target.param) return { kind: 'product', slug: target.param };
  return null;
}

