import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PrivateStorageService } from '../storage/private-storage.service';
import { DetectorAccountGate } from './detector-account-gate';
import { DETECTOR_URL_TTL_SECONDS, type DetectorComputeUnits } from './detector-registry';
import { type DetectorModelResponse } from './dto/detector-model.response';

/** `caps` is a short comma-separated list of tokens (any other shape is just "no capabilities"). */
export const hasCapability = (caps: string | undefined, token: string): boolean =>
  typeof caps === 'string' && caps.length <= 200 && caps.split(',').some((part) => part.trim() === token);

const none = () => new NotFoundException({ code: 'DETECTOR_NONE', message: 'No room detector model is available.' });

@Injectable()
export class DetectorModelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gate: DetectorAccountGate,
    private readonly privateStorage: PrivateStorageService,
  ) {}

  /**
   * M9-1a §5 (and Part 1a security review F2): the account gate (DetectorAccountGate) reads the account, its flag, its status
   * and the plan's capture entitlement from the database on every call, so removing the flag takes effect on the next call. `licenceStatus` is informational and never returned: the gate is the account flag.
   */
  async activeFor(userId: string, caps?: string): Promise<DetectorModelResponse> {
    await this.gate.assertAllowed(userId, 'DETECTOR_DISABLED', 'The room detector is not enabled for this account.', { captureConsent: false });
    // M9-3b: the download also needs the DETECTOR consent (403, re-read on every call).
    await this.gate.assertConsent(userId, 'DETECTOR');
    if (!this.privateStorage.enabled) throw none();
    const model = await this.prisma.detectorModel.findFirst({
      where: { active: true },
      select: { version: true, sha256: true, bytes: true, classOrderSha256: true, storageKey: true, computeUnits: true },
    });
    if (!model) throw none();
    // M9-1g: a model that must not run on the default compute units is only served to a build that announced it applies them
    // (`?caps=computeUnits`). An older build gets the "none" answer it already handles (it clears its cache); the old model, whose
    // row has no computeUnits, is served to every build as before.
    if (model.computeUnits && !hasCapability(caps, 'computeUnits')) throw none();
    // SigV4 dates have whole seconds: sign at a second boundary, so expiresAt is exactly X-Amz-Date + X-Amz-Expires.
    const signedAt = Math.floor(Date.now() / 1000) * 1000;
    const url = await this.privateStorage.presignGet(model.storageKey, DETECTOR_URL_TTL_SECONDS, new Date(signedAt));
    return {
      version: model.version,
      sha256: model.sha256,
      bytes: model.bytes,
      classOrderSha256: model.classOrderSha256,
      // Additive (M9-1g): only models that need a specific setting say so; older phones ignore the field.
      ...(model.computeUnits ? { computeUnits: model.computeUnits as DetectorComputeUnits } : {}),
      url,
      expiresAt: new Date(signedAt + DETECTOR_URL_TTL_SECONDS * 1000).toISOString(),
    };
  }
}
