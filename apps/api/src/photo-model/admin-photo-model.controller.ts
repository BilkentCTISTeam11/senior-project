import { Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { StepUp } from '../auth/step-up/step-up.guard';
import { AdminAreas } from '../admin/admin-access';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { Role } from '../generated/prisma/client';
import { ThrottlePerUser } from '../rate-limit/per-user-throttle';
import { PhotoModelService } from './photo-model.service';

export class PhotoModelCapsResetResponse {
  @ApiProperty({ format: 'uuid' }) productId!: string;
  @ApiProperty({ type: 'integer', description: 'Runs of the product whose use was forgiven' }) runs!: number;
  @ApiProperty({ type: 'integer', description: 'Correction rounds the product may start after the reset' }) roundsLeft!: number;
}

/** Resets per admin and minute. */
export const CAP_RESETS_PER_MINUTE = 10;

/**
 * OC-10a part 9 (spec D11, orchestrator's choice 4 of part 2b): an admin resets a product's photo-model caps (6 rounds
 * and 6 USD over all of its runs). For the admin roles that may decide on models (the catalog area's writers: SUPER_ADMIN,
 * MODERATOR, VENDOR_OPS); a read-only role is refused by `RolesGuard` (POST). Audited as `photo_model.caps_reset` in the
 * transaction of the reset. The ledger is not touched: each run records what it had used as forgiven.
 */
@ApiTags('admin')
@ApiBearerAuth()
@Roles(Role.ADMIN)
@AdminAreas('catalog')
@Controller('admin/products/:productId/photo-model')
export class AdminPhotoModelController {
  constructor(private readonly photoModel: PhotoModelService) {}

  @Post('reset-caps')
  @HttpCode(200)
  @StepUp('admin.photo-model.reset-caps')
  @ThrottlePerUser(CAP_RESETS_PER_MINUTE, 60_000)
  @ApiOperation({
    summary:
      'OC-10a: resets the product\'s photo-model caps (rounds and spend over all of its runs) to zero. Catalog admins that may decide on models; audited ' +
      '(`photo_model.caps_reset`). 403 ADMIN_AREA_FORBIDDEN for a read-only role; 404 for an unknown product.',
  })
  @ApiOkResponse({ type: PhotoModelCapsResetResponse })
  reset(@Param('productId', ParseUUIDPipe) productId: string, @CurrentUser() admin: AuthUser): Promise<PhotoModelCapsResetResponse> {
    return this.photoModel.resetCaps({ productId, adminId: admin.id });
  }
}
