import type { AppConfigService } from '../../config/app-config.service';
import { type ConsentPolicy, type ConsentTexts, DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../../users/consent';
import { objectCaptureTextSha } from '../../../test/helpers/object-capture-texts';
import { CaptureEvidenceService } from '../capture-evidence.service';

/** One OBJECT_CAPTURE grant as a fixture states it. Without `textSha256` it is the shipped text's of its version and locale. */
export interface FixtureConsentRow { textVersion: number; locale?: 'tr' | 'en'; textSha256?: string; withdrawnAt?: Date | null }

/**
 * OC-08d consent review: the REAL `objectCaptureConsentVersion` (the one check every OBJECT_CAPTURE use goes through) over an
 * in-memory `user_consents`, keyed by user id. A caller's spec wires these two methods in place of its stub, so a test of that
 * caller's refusal fails if the version/locale/sha256 match were removed from the central check. The transaction a caller
 * passes is ignored: the rows are always these.
 */
export function realConsentCheck(rowsOf: Record<string, FixtureConsentRow[]>, options: { policy?: ConsentPolicy; texts?: ConsentTexts; production?: boolean } = {}) {
  const prisma = {
    userConsent: {
      findMany: async ({ where }: { where: { userId: string } }) => (rowsOf[where.userId] ?? [])
        .filter((row) => !row.withdrawnAt)
        .map((row) => ({
          textVersion: row.textVersion, withdrawnAt: null, locale: row.locale ?? 'tr',
          textSha256: row.textSha256 ?? objectCaptureTextSha(row.textVersion, row.locale ?? 'tr'),
        })),
    },
  };
  const service = new CaptureEvidenceService(
    prisma as never, {} as never, {} as never, options.policy ?? DEFAULT_CONSENT_POLICY, options.texts ?? legalConsentTexts,
    { isProduction: options.production ?? false } as AppConfigService,
  );
  return {
    assertObjectCaptureConsent: (userId: string, purpose?: 'SCAN_FRAMES' | 'PRODUCT_PHOTOS') => service.assertObjectCaptureConsent(userId, purpose),
    objectCaptureConsentVersion: (_db: unknown, userId: string, purpose?: 'SCAN_FRAMES' | 'PRODUCT_PHOTOS') => service.objectCaptureConsentVersion(prisma as never, userId, purpose),
  };
}
