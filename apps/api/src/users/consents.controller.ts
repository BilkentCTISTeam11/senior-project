import { BadRequestException, Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBearerAuth, ApiConflictResponse, ApiDefaultResponse, ApiForbiddenResponse, ApiNoContentResponse, ApiOkResponse, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { DETECTOR_CONSENT_TYPES, type DetectorConsentType } from './consent';
import { ConsentsService, type GrantResult } from './consents.service';
import { GrantConsentDto, GrantedConsentResponse, WithdrawConsentResponse } from './dto/consents.dto';

/** `detector`, `DETECTOR`, `object_photos` ... (the existing capture route is lower case); anything else is a 400. */
function parseType(raw: string): DetectorConsentType {
  const type = DETECTOR_CONSENT_TYPES.find((t) => t === raw.toUpperCase().replace(/-/g, '_'));
  if (!type) {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', message: `Unknown consent type. Use one of: ${DETECTOR_CONSENT_TYPES.join(', ')}.` });
  }
  return type;
}

const TYPE_PARAM = { name: 'type', enum: [...DETECTOR_CONSENT_TYPES], description: 'Case-insensitive.' } as const;

/**
 * M9-3b (spec M9-3 §3.2): the four optional detector consents. They are granted here, never inside a room POST (CAPTURE is the
 * exception that stays there). The server compares the shown text's version and sha256 with its own table.
 */
@ApiTags('users')
@ApiBearerAuth()
@ApiDefaultResponse({ type: ApiErrorDto })
@CustomerOnly()
@Controller('users/me/consents')
export class ConsentsController {
  constructor(private readonly consents: ConsentsService) {}

  // Declared before `:type/withdraw`: the static route must win. 204 and no body, as the phone has always called it.
  @Post('capture/withdraw')
  @HttpCode(204)
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(30, 3_600_000)
  @ApiOperation({ summary: 'Withdraw active room capture consent; existing rooms remain. The server removes crops and generated models (alias of the CAPTURE withdrawal)' })
  @ApiNoContentResponse()
  async withdrawCapture(@CurrentUser() user: AuthUser): Promise<void> {
    await this.consents.withdrawCapture(user.id);
  }

  @Post(':type')
  @HttpCode(200)
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(30, 3_600_000)
  @ApiOperation({ summary: 'Grant DETECTOR, OBJECT_PHOTOS, OBJECT_PHOTOS_GEN or TRAINING consent (M9-3b). Idempotent; test-only (ROOM_DETECTOR accounts)' })
  @ApiParam(TYPE_PARAM)
  @ApiOkResponse({ type: GrantedConsentResponse })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'DETECTOR_DISABLED: no ROOM_DETECTOR flag.' })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'CONSENT_PREREQUISITE: OBJECT_PHOTOS needs DETECTOR, OBJECT_PHOTOS_GEN needs OBJECT_PHOTOS.' })
  grant(@CurrentUser() user: AuthUser, @Param('type') type: string, @Body() dto: GrantConsentDto): Promise<GrantResult> {
    return this.consents.grant(user.id, parseType(type), dto);
  }

  @Post(':type/withdraw')
  @HttpCode(202)
  @Throttle({ default: { limit: 60, ttl: 3_600_000 } })
  @ThrottlePerUser(30, 3_600_000)
  @ApiOperation({
    summary: 'Withdraw one consent and the ones that depend on it (DETECTOR -> OBJECT_PHOTOS -> OBJECT_PHOTOS_GEN). The server purges crops and generated models; TRAINING calls the training-set hook',
  })
  @ApiParam(TYPE_PARAM)
  @ApiAcceptedResponse({ type: WithdrawConsentResponse })
  withdraw(@CurrentUser() user: AuthUser, @Param('type') type: string): Promise<WithdrawConsentResponse> {
    return this.consents.withdraw(user.id, parseType(type));
  }
}
