import { Injectable, NotFoundException } from '@nestjs/common';
import { isSuspended } from '../auth/account-status';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { Role, UserFeature } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { DETECTOR_URL_TTL_SECONDS } from './detector-registry';
import { type DetectorModelResponse } from './dto/detector-model.response';

const disabled = () =>
  new NotFoundException({ code: 'DETECTOR_DISABLED', message: 'The room detector is not enabled for this account.' });
const none = () => new NotFoundException({ code: 'DETECTOR_NONE', message: 'No room detector model is available.' });

@Injectable()
export class DetectorModelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly privateStorage: PrivateStorageService,
  ) {}

  /**
   * M9-1a §5 (and Part 1a security review F2): the account, its flag, its status and the plan's capture entitlement are read
   * from the database on every call; neither the client's `/me` copy nor the access token is trusted, so removing the flag
   * takes effect on the next call. `licenceStatus` is informational and never returned: the gate is the account flag.
   */
  async activeFor(userId: string): Promise<DetectorModelResponse> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { role: true, status: true, suspendedUntil: true, deletedAt: true, features: true },
    });
    if (!user || user.deletedAt || user.role !== Role.END_USER || isSuspended(user) || !user.features.includes(UserFeature.ROOM_DETECTOR)) {
      throw disabled();
    }
    if (!(await this.entitlements.forUser(userId)).captureEnabled) throw disabled();
    if (!this.privateStorage.enabled) throw none();
    const model = await this.prisma.detectorModel.findFirst({
      where: { active: true },
      select: { version: true, sha256: true, bytes: true, classOrderSha256: true, storageKey: true },
    });
    if (!model) throw none();
    // SigV4 dates have whole seconds: sign at a second boundary, so expiresAt is exactly X-Amz-Date + X-Amz-Expires.
    const signedAt = Math.floor(Date.now() / 1000) * 1000;
    const url = await this.privateStorage.presignGet(model.storageKey, DETECTOR_URL_TTL_SECONDS, new Date(signedAt));
    return {
      version: model.version,
      sha256: model.sha256,
      bytes: model.bytes,
      classOrderSha256: model.classOrderSha256,
      url,
      expiresAt: new Date(signedAt + DETECTOR_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }
}
