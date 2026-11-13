import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { isSuspended } from '../auth/account-status';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ConsentType, Role, UserFeature } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { type ConsentKey, consentChain } from '../users/consent';
import { ConsentStateService } from '../users/consent-state.service';

/** M9-3b (§3.2): the 403 each gated feature answers without its consent; re-read from the database on every call. */
export const CONSENT_GATE_CODES = {
  DETECTOR: { code: 'DETECTOR_CONSENT_REQUIRED', message: 'Object detection consent is required.' },
  OBJECT_PHOTOS: { code: 'CROPS_CONSENT_REQUIRED', message: 'Object photo consent is required.' },
  OBJECT_PHOTOS_GEN: { code: 'GEN_CONSENT_REQUIRED', message: '3D model generation consent is required.' },
} as const satisfies Partial<Record<ConsentKey, { code: string; message: string }>>;

/**
 * M9-1a/1b3: the one place that decides whether an account may use the room detector's test features (the model download
 * and the object-crop upload). The account, its flag, its status and the plan's capture entitlement are read from the
 * database on every call; neither the client's `/me` copy nor the access token is trusted, so removing the flag takes effect
 * on the next call. It knows nothing about registered models: "no model" is the model endpoint's own error.
 */
@Injectable()
export class DetectorAccountGate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly consents: ConsentStateService,
  ) {}

  /** The account itself: an active customer with the ROOM_DETECTOR flag. The consent grant endpoints use only this. */
  async isFlagged(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true, suspendedUntil: true, deletedAt: true, features: true },
    });
    return !!user && !user.deletedAt && user.role === Role.END_USER && !isSuspended(user) && user.features.includes(UserFeature.ROOM_DETECTOR);
  }

  /**
   * `captureConsent: false` is for the model download: it needs the flag, the plan and the DETECTOR consent (assertConsent), but not
   * a CAPTURE row, which only the first room POST writes (a fresh account could never download the model it needs to scan).
   */
  async isAllowed(userId: string, opts: { captureConsent?: boolean } = {}): Promise<boolean> {
    if (!(await this.isFlagged(userId))) return false;
    if (!(await this.entitlements.forUser(userId)).captureEnabled) return false;
    if (opts.captureConsent === false) return true;
    // M9-3W: a withdrawn CAPTURE consent also closes the crop upload at once (the purge removed the data, so a later upload would
    // bring it back); a room, and so the CAPTURE row, exists before any crop. Deleting one's own crops never goes through this gate.
    return (await this.prisma.userConsent.count({ where: { userId, type: ConsentType.CAPTURE, withdrawnAt: null } })) > 0;
  }

  /** Throws a 404 with `code` when the account may not use the detector features. */
  async assertAllowed(userId: string, code: string, message: string, opts: { captureConsent?: boolean } = {}): Promise<void> {
    if (!(await this.isAllowed(userId, opts))) throw new NotFoundException({ code, message });
  }

  /**
   * M9-3b: 403 unless `type` has an active row at the server's required text version (only while DETECTOR_CONSENT_ENFORCED; otherwise
   * the missing consent is counted and the call is allowed). Call it after `assertAllowed` (the 404 that
   * hides the feature from unflagged accounts comes first). Never used for deleting one's own crops.
   */
  async assertConsent(userId: string, type: keyof typeof CONSENT_GATE_CODES): Promise<void> {
    // The whole chain must be current (a stale OBJECT_PHOTOS_GEN row under a withdrawn DETECTOR does not open anything); the first
    // missing link, root first, names the error.
    for (const link of consentChain(type) as (keyof typeof CONSENT_GATE_CODES)[]) {
      if (await this.consents.allows(userId, link)) continue;
      const { code, message } = CONSENT_GATE_CODES[link];
      throw new ForbiddenException({ code, message, details: { type: link, requiredVersion: this.consents.required(link) } });
    }
  }
}
