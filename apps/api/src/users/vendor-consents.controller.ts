import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBadRequestResponse, ApiBearerAuth, ApiDefaultResponse, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Role } from '../generated/prisma/client';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { VendorScoped } from '../tenancy/tenant.guard';
import { OBJECT_CAPTURE_CONSENT } from './consent';
import { ConsentsService, type GrantResult, type ObjectCaptureWithdrawal } from './consents.service';
import { GrantConsentDto, GrantedConsentResponse, ObjectCaptureWithdrawResponse } from './dto/consents.dto';

/**
 * OC-08 part 4 (OC-06 06b): a vendor user's OBJECT_CAPTURE consent, the one write path for it. A prefix of its own: a path under
 * `users/me/consents` would be caught by the customer-only `:type` route. The consent belongs to the person, not to the vendor
 * account. Granting needs an approved vendor; withdrawing needs only the vendor role, so a suspended or rejected vendor (or a
 * person removed from the team) can always take the consent back. `@VendorScoped` therefore sits on the grant handler only: the
 * tenant guard falls back to class metadata, which would also bind the withdrawal.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@Roles(Role.VENDOR_USER)
@Controller('vendor/consents/object-capture')
export class VendorConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  @Post('grant')
  @HttpCode(200)
  @VendorScoped({ access: 'approved' })
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(30, 3_600_000)
  @ApiOperation({
    summary:
      'Grant OBJECT_CAPTURE consent (scan photos kept beside a scan and sent to the AI check) for the latest text. Idempotent. ' +
      'Approved vendors only; production refuses a draft text (CONSENT_TEXT_NOT_APPROVED)',
  })
  @ApiOkResponse({ type: GrantedConsentResponse })
  @ApiBadRequestResponse({ type: ApiErrorDto, description: 'VALIDATION_FAILED (unknown version or locale, hash mismatch), CONSENT_OUTDATED, CONSENT_TEXT_NOT_APPROVED.' })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'VENDOR_NOT_APPROVED, VENDOR_MEMBERSHIP_ENDED, ROLE_FORBIDDEN.' })
  grant(@CurrentUser() user: AuthUser, @Body() dto: GrantConsentDto): Promise<GrantResult> {
    return this.consents.grant(user.id, OBJECT_CAPTURE_CONSENT, dto);
  }

  @Post('withdraw')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(30, 3_600_000)
  @ApiOperation({
    summary:
      'Withdraw OBJECT_CAPTURE consent. Every live photo set the caller uploaded expires at once (the evidence sweep deletes the ' +
      'photos). Repeating it is fine. Allowed for every vendor status',
  })
  @ApiOkResponse({ type: ObjectCaptureWithdrawResponse })
  withdraw(@CurrentUser() user: AuthUser): Promise<ObjectCaptureWithdrawal> {
    return this.consents.withdrawObjectCapture(user.id);
  }
}
