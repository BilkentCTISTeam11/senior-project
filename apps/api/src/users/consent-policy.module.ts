import { Module } from '@nestjs/common';
import {
  CAPTURE_CONSENT_REQUIRED_VERSION,
  CONSENT_POLICY,
  CONSENT_TEXTS,
  type ConsentPolicy,
  DEFAULT_CONSENT_POLICY,
  legalConsentTexts,
} from './consent';
import { ConsentStateService } from './consent-state.service';

/**
 * M9-3b: a leaf module (it imports nothing of the app) so the capture gate, rooms and the consent API share one policy without a
 * module cycle (UsersModule imports CaptureModule). A test overrides `CONSENT_POLICY` / `CONSENT_TEXTS` here, once.
 */
@Module({
  providers: [
    { provide: CONSENT_POLICY, useValue: DEFAULT_CONSENT_POLICY },
    { provide: CONSENT_TEXTS, useValue: legalConsentTexts },
    // The CAPTURE alias is derived from the policy, so overriding either token reaches every consumer.
    { provide: CAPTURE_CONSENT_REQUIRED_VERSION, inject: [CONSENT_POLICY], useFactory: (policy: ConsentPolicy) => policy.required.CAPTURE },
    ConsentStateService,
  ],
  exports: [CONSENT_POLICY, CONSENT_TEXTS, CAPTURE_CONSENT_REQUIRED_VERSION, ConsentStateService],
})
export class ConsentPolicyModule {}
