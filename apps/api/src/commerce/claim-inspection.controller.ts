import { applyDecorators, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Equals, IsEnum } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly, Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { CommerceClaimInspectionOutcome, Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { claimIdempotencyKey } from './claim-access';
import { ClaimInspectionService } from './claim-inspection.service';

class RecordClaimInspectionDto {
  // Keep the raw value for validation. Implicit boolean conversion would also accept strings.
  @ApiProperty({ type: Boolean, enum: [true] }) @Equals(true) received!: unknown;
  @ApiProperty({ enum: CommerceClaimInspectionOutcome, enumName: 'CommerceClaimInspectionOutcome' })
  @IsEnum(CommerceClaimInspectionOutcome) outcome!: CommerceClaimInspectionOutcome;
}

class ClaimInspectionReceipt {
  @ApiProperty({ type: String, format: 'uuid' }) claimId!: string;
  @ApiProperty({ enum: CommerceClaimInspectionOutcome, enumName: 'CommerceClaimInspectionOutcome' }) outcome!: CommerceClaimInspectionOutcome;
  @ApiProperty({ type: String, format: 'date-time' }) recordedAt!: Date;
}

class ClaimInspectionResponse {
  @ApiProperty({ type: ClaimInspectionReceipt, nullable: true }) inspection!: ClaimInspectionReceipt | null;
  @ApiProperty({ type: Boolean }) canRecord!: boolean;
}

const ReadInspection = applyDecorators(Get(), Header('Cache-Control', 'private, no-store'), ApiOkResponse({ type: ClaimInspectionResponse }));

@ApiTags('commerce')
@ApiBearerAuth()
@CustomerOnly()
@Controller('commerce/orders/:orderId/claims/:claimId/inspection')
export class BuyerClaimInspectionController {
  constructor(private readonly inspections: ClaimInspectionService) {}

  @ReadInspection
  read(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string) {
    return this.inspections.read({ orderId, claimId }, { buyerId: user.id });
  }
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft', ownerOnly: true })
@Controller('vendor/commerce/orders/:orderId/claims/:claimId/inspection')
export class VendorClaimInspectionController {
  constructor(private readonly inspections: ClaimInspectionService) {}

  @ReadInspection
  read(@VendorId() vendorId: string, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string) {
    return this.inspections.read({ orderId, claimId }, { vendorId });
  }

  @Post()
  @VendorScoped({ access: 'approved', ownerOnly: true })
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: ClaimInspectionReceipt })
  record(@VendorId() vendorId: string, @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() dto: RecordClaimInspectionDto) {
    return this.inspections.record({ orderId, claimId }, { vendorId, ownerId: user.id }, claimIdempotencyKey(key), dto.outcome);
  }
}
