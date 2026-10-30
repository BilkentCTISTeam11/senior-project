import type { CategoryRoles } from './schema';

/**
 * CV2-05f3a section 7.0: the pure "run-2 anchor check". It states what the live `category_placement_rules` hold after the 05f3a migration
 * (`20261031090000_catalog_mount_widening_bulk`) and counts the anchors a bulk run would place outside them, so a conflict is found in the
 * repository before the owner gate G-M0 instead of as 05f3 `placement_anchor_not_allowed` BLOCKs on live. No database, no file access: the
 * caller passes the committed widened role table (`data/category-roles-bulk-r1.json`, `BULK_ROLES_SHA256`) and the anchors.
 */
export type LiveAnchorType = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
export interface LiveRule {
  /** Allowed anchors in the live order (widened order for the four widened categories). */
  readonly allowed: readonly LiveAnchorType[];
  readonly default: LiveAnchorType;
}

/**
 * The two CV2-12a rules that are NARROWER live than the repository role table (migration `20261028150000_catalog_mount_narrowing`,
 * frozen snapshot `apps/api/prisma/seed/category-mount-narrowing-v2.json`; an API test keeps this constant equal to the snapshot).
 */
export const LIVE_RULE_NARROWINGS: Readonly<Record<string, LiveRule>> = Object.freeze({
  'yatak-basligi': Object.freeze({ allowed: Object.freeze(['FLOOR'] as const), default: 'FLOOR' }),
  televizyon: Object.freeze({
    allowed: Object.freeze(['WALL', 'SURFACE'] as const),
    default: 'SURFACE',
  }),
});

const anchorOf = (mount: string): LiveAnchorType => mount.toUpperCase() as LiveAnchorType;

/**
 * The expected live rule per category after 05f3a: the widened role table (object and opening roles have a rule; material roles do not),
 * with the two CV2-12a narrowings applied. The widened table already carries the 05f3a additions, so the four widened categories need no
 * special case.
 */
export function expectedLiveRules(bulkRoles: CategoryRoles): ReadonlyMap<string, LiveRule> {
  const rules = new Map<string, LiveRule>();
  for (const [slug, role] of Object.entries(bulkRoles)) {
    if (role.role === 'material') continue;
    rules.set(
      slug,
      Object.hasOwn(LIVE_RULE_NARROWINGS, slug)
        ? LIVE_RULE_NARROWINGS[slug]!
        : { allowed: role.mounts.map(anchorOf), default: anchorOf(role.defaultMount) },
    );
  }
  return rules;
}

/** One anchor as the importer sees it: its category and the anchor type of its (corrected) mount. */
export interface PlacementAnchor {
  category: string;
  /** Mount (`floor`, `wall`, ...) or anchor type (`FLOOR`, ...). */
  mount: string;
  /** Optional id for the report (model or source id). */
  id?: string;
}
export interface AnchorsOutsideReport {
  checked: number;
  /** Anchors whose category has no live rule or whose anchor is not in it (the 05f3 strict check would BLOCK these). */
  outside: PlacementAnchor[];
  /** `category|ANCHOR` -> count, sorted keys, for the validation document. */
  outsideByCategoryAnchor: Record<string, number>;
  /** `category|ANCHOR` -> count over every checked anchor, so the report shows what the check covered. */
  checkedByCategoryAnchor: Record<string, number>;
}

/** Anchors outside the expected live rules; pure and linear (a 5,000-anchor set is a single pass). */
export function anchorsOutside(
  anchors: Iterable<PlacementAnchor>,
  rules: ReadonlyMap<string, LiveRule>,
): AnchorsOutsideReport {
  const outside: PlacementAnchor[] = [];
  const out = new Map<string, number>();
  const all = new Map<string, number>();
  let checked = 0;
  for (const anchor of anchors) {
    checked += 1;
    const type = anchorOf(anchor.mount);
    const key = `${anchor.category}|${type}`;
    all.set(key, (all.get(key) ?? 0) + 1);
    const rule = rules.get(anchor.category);
    if (rule && rule.allowed.includes(type)) continue;
    outside.push(anchor);
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  const sorted = (map: Map<string, number>) =>
    Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return {
    checked,
    outside,
    outsideByCategoryAnchor: sorted(out),
    checkedByCategoryAnchor: sorted(all),
  };
}
