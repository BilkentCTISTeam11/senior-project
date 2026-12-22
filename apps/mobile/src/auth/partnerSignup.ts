/**
 * P9 (docs/architecture/subdomains-partner-admin.md): "Satıcı ol" hands off to the partner site.
 * Only `lng` and a fixed `src=app` marker are carried (section 3.5): no returnTo, e-mail or token.
 * Returns null when the base is unset or not http(s), which keeps today's in-app registration.
 */
export function partnerSignupUrl(base: string | undefined, language: string): string | null {
  const trimmed = base?.trim();
  if (!trimmed || !/^https?:\/\/[^/?#\s]+/i.test(trimmed) || /[?#\s]/.test(trimmed)) return null;
  const root = trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
  const lng = language === 'en' ? 'en' : 'tr';
  return `${root}?lng=${encodeURIComponent(lng)}&src=app`;
}
