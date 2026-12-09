/**
 * A14: the console areas, in a file without imports so the environment schema can validate `APP_ADMIN_AREAS` against the
 * same list (admin-access.ts re-exports it).
 */
export const ADMIN_AREAS = ['vendors', 'catalog', 'moderation', 'content', 'users', 'settings', 'admins', 'audit'] as const;
export type AdminArea = (typeof ADMIN_AREAS)[number];

/**
 * M1 / MD1 (docs/architecture/mobile-admin-vendor-access.md): the areas an admin may use on the phone (`app` surface) when
 * `APP_ADMIN_AREAS` is unset. Admin team management (`admins`) and platform settings and plans (`settings`) stay on the
 * computer, behind Access. Costs and exports are refused on the phone by the per-route `@NotOnPhone()` marker, because they
 * are reachable through allowed areas too.
 */
export const DEFAULT_APP_ADMIN_AREAS: readonly AdminArea[] = ['vendors', 'catalog', 'moderation', 'content', 'users', 'audit'];

/** Parses a comma-separated list of areas; returns the unknown names (empty when all are valid). */
export function parseAdminAreas(raw: string): { areas: AdminArea[]; unknown: string[] } {
  const names = raw.split(',').map((s) => s.trim()).filter(Boolean);
  const unknown = names.filter((n) => !(ADMIN_AREAS as readonly string[]).includes(n));
  const areas = [...new Set(names.filter((n): n is AdminArea => (ADMIN_AREAS as readonly string[]).includes(n)))];
  return { areas, unknown };
}
