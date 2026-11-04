/**
 * CV2-16a (spec §4 "M3 consequences"): the pinned attach planner writes the PINNED default fixture type of a leaf (NONE for
 * `panel-armatur`); it is deliberately not changed, so the committed wave-2 plan keeps its sha. A NEW attach run (an input set
 * other than the committed wave-2 inputs) into a leaf whose CV2-16 importer default differs (`fixtureTypeOverrides`) would
 * create rows the W0b retype has to fix again, so `plan`/`apply` refuse it before any connection: `fixture_type_override_ignored`.
 */
import { cv216FixtureTypeOverrides } from '@keyif/catalog-manifest/cv216-overlays';
import { FAMILY_ATTACH_PINS, type FamilyAttachPins } from '@keyif/catalog-manifest/family-attach';
import { seedCategorySlug } from '@keyif/catalog-manifest/seed-import';
import type { AttachPlanBase } from './attach.js';

/** The committed wave-2 inputs are the reviewed attach pins (a pin still unset is not compared). */
export function isCommittedAttachInputSet(
  base: Pick<AttachPlanBase, 'inputs'>,
  pins: FamilyAttachPins = FAMILY_ATTACH_PINS,
): boolean {
  const pairs: [string | null, string][] = [
    [pins.manifestsSha256, base.inputs.manifestsSha256],
    [pins.registrySha256, base.inputs.registrySha256],
    [pins.reportSha256, base.inputs.reportSha256],
    [pins.selectionR4BulkSha256, base.inputs.selectionR4BulkSha256],
    [pins.selectionR4FamiliesSha256, base.inputs.selectionR4FamiliesSha256],
    [pins.variantLabelsSha256, base.inputs.variantLabelsSha256],
  ];
  return pairs.every(([pin, actual]) => pin === null || pin === actual);
}

/** The leaves a new attach run would write with an ignored CV2-16 fixture-type override (empty: the run may go on). */
export function fixtureOverrideTargets(base: AttachPlanBase): string[] {
  const overrides = cv216FixtureTypeOverrides();
  const sources = new Map(base.members.map((m) => [m.modelKey, m]));
  const hits = new Set<string>();
  for (const family of base.families) {
    if (family.members.length < 2) continue;
    const anchor = sources.get(family.anchor);
    if (!anchor) continue;
    const category = seedCategorySlug(family.productKey, anchor.categorySlug, base.defaults);
    if (Object.hasOwn(overrides, category)) hits.add(category);
  }
  return [...hits].sort();
}

/** Throws `fixture_type_override_ignored` for a new attach run that targets an override leaf; the committed wave-2 set passes. */
export function assertAttachFixtureOverrides(
  base: AttachPlanBase,
  pins: FamilyAttachPins = FAMILY_ATTACH_PINS,
): void {
  if (isCommittedAttachInputSet(base, pins)) return;
  if (fixtureOverrideTargets(base).length) throw new Error('fixture_type_override_ignored');
}
