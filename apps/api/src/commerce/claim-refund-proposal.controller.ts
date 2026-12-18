import { applyDecorators, BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly, Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { CommerceClaimRefundDecision, CommerceClaimRefundProposalKind, Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { claimIdempotencyKey } from './claim-access';
import { ClaimRefundProposalService } from './claim-refund-proposal.service';

const minorPattern = /^[1-9][0-9]{0,18}(?![\s\S])/;
const minor = z.string().regex(minorPattern).refine((value) => value.length < 19 || value <= '9223372036854775807');
const proposal = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('FULL'), limitMinor: minor }),
  z.strictObject({ kind: z.literal('PARTIAL'), limitMinor: minor, amountMinor: minor }),
]);
const minorProperty = { type: 'string' as const, pattern: minorPattern.source };
const decision = z.strictObject({ decision: z.enum(CommerceClaimRefundDecision), kind: z.enum(CommerceClaimRefundProposalKind), amountMinor: minor });

class ClaimRefundProposalReceipt {
  @ApiProperty({ type: String, format: 'uuid' }) claimId!: string;
  @ApiProperty({ enum: CommerceClaimRefundProposalKind, enumName: 'CommerceClaimRefundProposalKind' }) kind!: CommerceClaimRefundProposalKind;
  @ApiProperty(minorProperty) amountMinor!: string;
  @ApiProperty(minorProperty) limitMinor!: string;
  @ApiProperty({ type: String, enum: ['TRY'] }) currency!: 'TRY';
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

class ClaimRefundDecisionReceipt {
  @ApiProperty({ type: String, format: 'uuid' }) claimId!: string;
  @ApiProperty({ enum: CommerceClaimRefundDecision, enumName: 'CommerceClaimRefundDecision' }) decision!: CommerceClaimRefundDecision;
  @ApiProperty({ type: String, format: 'date-time' }) recordedAt!: Date;
}

class ClaimRefundProposalResponse {
  @ApiProperty({ type: ClaimRefundProposalReceipt, nullable: true }) proposal!: ClaimRefundProposalReceipt | null;
  @ApiProperty({ type: Boolean }) canPropose!: boolean;
  @ApiProperty({ ...minorProperty, nullable: true }) limitMinor!: string | null;
  @ApiProperty({ type: ClaimRefundDecisionReceipt, nullable: true }) response!: ClaimRefundDecisionReceipt | null;
  @ApiProperty({ type: Boolean }) canAccept!: boolean;
  @ApiProperty({ type: Boolean }) canDecline!: boolean;
}

const ReadProposal = applyDecorators(Get(), Header('Cache-Control', 'private, no-store'), ApiOkResponse({ type: ClaimRefundProposalResponse }));

@ApiTags('commerce')
@ApiBearerAuth()
@CustomerOnly()
@Controller('commerce/orders/:orderId/claims/:claimId/proposal')
export class BuyerClaimRefundProposalController {
  constructor(private readonly proposals: ClaimRefundProposalService) {}

  @ReadProposal
  read(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string) {
    return this.proposals.read({ orderId, claimId }, { buyerId: user.id });
  }

  @Post('response')
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: ClaimRefundDecisionReceipt })
  @ApiBody({ schema: { type: 'object', additionalProperties: false, required: ['decision', 'kind', 'amountMinor'], properties: {
    decision: { type: 'string', enum: Object.values(CommerceClaimRefundDecision) },
    kind: { type: 'string', enum: Object.values(CommerceClaimRefundProposalKind) },
    amountMinor: minorProperty,
  } } })
  respond(@CurrentUser() user: AuthUser, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown) {
    const parsed = decision.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ code: 'COMMERCE_CLAIM_PROPOSAL_RESPONSE_INVALID' });
    return this.proposals.respond({ orderId, claimId }, user.id, claimIdempotencyKey(key), parsed.data);
  }
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft', ownerOnly: true })
@Controller('vendor/commerce/orders/:orderId/claims/:claimId/proposal')
export class VendorClaimRefundProposalController {
  constructor(private readonly proposals: ClaimRefundProposalService) {}

  @ReadProposal
  read(@VendorId() vendorId: string, @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string) {
    return this.proposals.read({ orderId, claimId }, { vendorId });
  }

  @Post()
  @VendorScoped({ access: 'approved', ownerOnly: true })
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: ClaimRefundProposalReceipt })
  @ApiBody({ schema: { oneOf: [
    { type: 'object', additionalProperties: false, required: ['kind', 'limitMinor'], properties: { kind: { type: 'string', enum: ['FULL'] }, limitMinor: minorProperty } },
    { type: 'object', additionalProperties: false, required: ['kind', 'limitMinor', 'amountMinor'], properties: { kind: { type: 'string', enum: ['PARTIAL'] }, limitMinor: minorProperty, amountMinor: minorProperty } },
  ] } })
  propose(@VendorId() vendorId: string, @CurrentUser() user: AuthUser,
    @Param('orderId', ParseUUIDPipe) orderId: string, @Param('claimId', ParseUUIDPipe) claimId: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown) {
    const parsed = proposal.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ code: 'COMMERCE_CLAIM_PROPOSAL_INVALID' });
    return this.proposals.propose({ orderId, claimId }, { vendorId, ownerId: user.id }, claimIdempotencyKey(key), parsed.data);
  }
}
