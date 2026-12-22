// Build-time flags (handoff §2.4, spec §2.3). Read once from the environment by vite.config.ts; tests pass their own.

export type CtaMode = 'early-access' | 'app';

export interface Flags {
  /** Renders the pricing blocks on the homeowner and Studio pages. Off until paid plans open (D8). */
  showPricing: boolean;
  /** `early-access`: every CTA is a mailto; `app`: CTAs open APP_URL / PARTNER_URL. */
  ctaMode: CtaMode;
  /** Off: noindex meta, `Disallow: /` robots.txt, no sitemap. */
  indexing: boolean;
  /** Absolute origin used for canonical, hreflang and Open Graph URLs (no trailing slash). */
  origin: string;
  appUrl: string;
  partnerUrl: string;
}

export const DEFAULT_FLAGS: Flags = {
  showPricing: false,
  ctaMode: 'early-access',
  indexing: false,
  origin: 'https://www.renoda.app',
  appUrl: 'https://renoda.app',
  partnerUrl: 'https://partner.renoda.app',
};

function bool(value: string | undefined): boolean {
  return ['true', '1', 'on'].includes((value ?? '').trim().toLowerCase());
}

function httpsUrl(name: string, value: string | undefined, fallback: string): string {
  const raw = (value ?? '').trim();
  if (!raw) return fallback;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute https:// URL, got "${raw}"`);
  }
  if (url.protocol !== 'https:')
    throw new Error(`${name} must be an absolute https:// URL, got "${raw}"`);
  return raw.replace(/\/+$/, '');
}

export function readFlags(env: Record<string, string | undefined>): Flags {
  const mode = (env.LANDING_CTA_MODE ?? '').trim() || DEFAULT_FLAGS.ctaMode;
  if (mode !== 'early-access' && mode !== 'app') {
    throw new Error(`LANDING_CTA_MODE must be "early-access" or "app", got "${mode}"`);
  }
  return {
    showPricing: bool(env.LANDING_SHOW_PRICING),
    ctaMode: mode,
    indexing: bool(env.LANDING_INDEXING),
    origin: httpsUrl('LANDING_ORIGIN', env.LANDING_ORIGIN, DEFAULT_FLAGS.origin),
    appUrl: httpsUrl('APP_URL', env.APP_URL, DEFAULT_FLAGS.appUrl),
    partnerUrl: httpsUrl('PARTNER_URL', env.PARTNER_URL, DEFAULT_FLAGS.partnerUrl),
  };
}
