import { Injectable, NotFoundException } from '@nestjs/common';
import { isSuspended } from '../auth/account-status';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { ConsentType, Role, UserFeature } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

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
  ) {}

  async isAllowed(userId: string): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true, suspendedUntil: true, deletedAt: true, features: true },
    });
    if (!user || user.deletedAt || user.role !== Role.END_USER || isSuspended(user) || !user.features.includes(UserFeature.ROOM_DETECTOR)) {
      return false;
    }
    if (!(await this.entitlements.forUser(userId)).captureEnabled) return false;
    // M9-3W: a withdrawn CAPTURE consent also closes the model download and the crop upload at once (the purge removed the
    // data, so a later upload would bring it back). Deleting one's own crops never goes through this gate.
    return (await this.prisma.userConsent.count({ where: { userId, type: ConsentType.CAPTURE, withdrawnAt: null } })) > 0;
  }

  /** Throws a 404 with `code` when the account may not use the detector features. */
  async assertAllowed(userId: string, code: string, message: string): Promise<void> {
    if (!(await this.isAllowed(userId))) throw new NotFoundException({ code, message });
  }
}
