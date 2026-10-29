/**
 * CV2-05b-3 `derive-mobile` (D7, F8): the records whose mobile file A deferred (`{derivation:'worker'}`) get a
 * derivative built here from the verified primary, measured and put through the gate's own asset checks.
 * The result gates `stage`; a failure is reported and the owner decides (never a NULL mobile URL).
 */
import { createHash } from 'node:crypto';
import {
  assetFactsViolations,
  boundsSize,
  DEFAULT_LIMITS,
  dimsMatch,
  type AssetFacts,
  type OriginRule,
} from '@keyif/catalog-manifest';
import type { VerifiedSeedInputs } from '@keyif/catalog-manifest/seed-import';
import { buildMobileDerivative, readGlb } from '../glb.js';
import { DEFAULT_READ_CAP, inspectModelBuffer } from '../catalog/inspect-core.js';
import { readMember, type Bundle } from './bundle.js';

export const MOBILE_DERIVATION_BUDGET = { maxTriangles: 25_000, maxTexturePx: 1024 } as const;

export interface DerivedMobile {
  modelKey: string;
  modelId: string;
  buffer: Buffer;
  sha256: string;
  bytes: number;
  triangles: number;
  maxTexturePx: number;
  bounds: AssetFacts['bounds'];
}
export type MobileBuilder = (
  primary: Buffer,
  budget: typeof MOBILE_DERIVATION_BUDGET,
) => Promise<Buffer>;
/** Default: the production derivative, exactly as `mobile-backfill.ts` builds it. */
export const buildMobile: MobileBuilder = async (primary, budget) =>
  (await buildMobileDerivative(await readGlb(primary), budget, primary.length)).buffer;

const safe = (modelId: string) => modelId.replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80);

/** Origin rule exactly as the gate selects it: a bound origin policy, else the role table. */
export function originRuleOf(
  verified: VerifiedSeedInputs,
  record: VerifiedSeedInputs['selected'][number]['record'],
): OriginRule | null {
  if (record.originPolicy) return 'bottom-centre';
  const mapping = Object.hasOwn(verified.roles, record.categorySlug)
    ? verified.roles[record.categorySlug]
    : undefined;
  return mapping?.originRules[record.mount]?.[record.source] ?? null;
}

export async function deriveMobiles(
  bundle: Bundle,
  verified: VerifiedSeedInputs,
  build: MobileBuilder = buildMobile,
): Promise<DerivedMobile[]> {
  const result: DerivedMobile[] = [];
  for (const selected of verified.selected) {
    if (!selected.mobilePending) continue;
    const { record } = selected;
    const fail = (reason: string): never => {
      throw new Error(`mobile_derivation_failed:${safe(record.modelId)}:${reason}`);
    };
    let buffer: Buffer;
    try {
      buffer = await build(
        await readMember(bundle, record.primary!.sha256),
        MOBILE_DERIVATION_BUDGET,
      );
    } catch {
      return fail('build_failed');
    }
    let facts: AssetFacts;
    try {
      facts = await inspectModelBuffer(buffer, `derived/${safe(record.modelId)}.mobile.glb`, {
        hardReadCap: DEFAULT_READ_CAP,
      });
    } catch {
      return fail('measure_failed');
    }
    const violations = assetFactsViolations(
      facts,
      'mobile',
      originRuleOf(verified, record),
      DEFAULT_LIMITS,
      record.primary,
    );
    // The gate also requires every asset to match the record's declared dimensions.
    if (!dimsMatch(boundsSize(facts), record.dimensions!, DEFAULT_LIMITS))
      violations.push('mobile_dimensions_mismatch');
    if (violations.length) fail(violations[0]!);
    result.push({
      modelKey: selected.modelKey,
      modelId: record.modelId,
      buffer,
      sha256: createHash('sha256').update(buffer).digest('hex'),
      bytes: buffer.length,
      triangles: facts.triangles,
      maxTexturePx: facts.maxTexturePx,
      bounds: facts.bounds,
    });
  }
  return result;
}
