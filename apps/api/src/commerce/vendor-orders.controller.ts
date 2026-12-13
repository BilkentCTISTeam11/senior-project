import { Controller, ForbiddenException, Get, Header, NotFoundException, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { CommerceFulfillmentMode, CommerceOrderState, Role, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { FinancePageQuery, financePageSize } from './commission.controller';
import { vendorCanReadCommerce } from './panel-access';
import { OrderClaimResponse } from './order-claims.dto';
import { OrderClaimsService } from './order-claims.service';
import { ClaimOutcomeReceipt, claimOutcomeDetail, claimOutcomeReceipt } from './claim-outcome.dto';

const summarySelect = {
  id: true, state: true, currency: true, createdAt: true, subtotalMinor: true, commissionMinor: true, vendorNetMinor: true,
} satisfies Prisma.CommerceOrderSelect;
type Summary = Prisma.CommerceOrderGetPayload<{ select: typeof summarySelect }>;

function summary({ subtotalMinor, commissionMinor, vendorNetMinor, ...order }: Summary) {
  return {
    ...order, grossMinor: subtotalMinor.toString(), commissionMinor: commissionMinor?.toString() ?? null,
    vendorNetMinor: vendorNetMinor?.toString() ?? null,
  };
}

class VendorOrderSummaryResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: CommerceOrderState, enumName: 'CommerceOrderState' }) state!: CommerceOrderState;
  @ApiProperty({ enum: ['TRY'] }) currency!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String }) grossMinor!: string;
  @ApiProperty({ type: String, nullable: true }) commissionMinor!: string | null;
  @ApiProperty({ type: String, nullable: true }) vendorNetMinor!: string | null;
}

class VendorOrderPageResponse {
  @ApiProperty({ type: [VendorOrderSummaryResponse] }) items!: VendorOrderSummaryResponse[];
  @ApiProperty({ type: Boolean }) hasNext!: boolean;
}

class VendorOrderLineResponse {
  @ApiProperty() id!: string;
  @ApiProperty() productName!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty() quantity!: number;
  @ApiProperty({ enum: CommerceFulfillmentMode, enumName: 'CommerceFulfillmentMode' }) fulfillmentMode!: CommerceFulfillmentMode;
  @ApiProperty({ type: String }) grossMinor!: string;
  @ApiProperty({ type: Number, nullable: true }) commissionRateBps!: number | null;
  @ApiProperty({ type: String, nullable: true }) commissionMinor!: string | null;
}

class VendorOrderDetailResponse extends VendorOrderSummaryResponse {
  @ApiProperty({ type: Number }) stateRevision!: number;
  @ApiProperty({ type: Boolean }) hasOpenClaim!: boolean;
  @ApiProperty({ type: ClaimOutcomeReceipt, nullable: true }) verifiedClaimRefund!: ClaimOutcomeReceipt | null;
  @ApiProperty({ type: [VendorOrderLineResponse] }) lines!: VendorOrderLineResponse[];
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft', ownerOnly: true })
@Controller('vendor/commerce/orders')
export class VendorCommerceOrdersController {
  constructor(private readonly prisma: PrismaService, private readonly claims: OrderClaimsService) {}

  private async assertVendor(vendorId: string) {
    const vendor = await this.prisma.vendorProfile.findUnique({
      where: { id: vendorId }, select: { status: true, slug: true },
    });
    if (!vendor || !vendorCanReadCommerce(vendor.status, vendor.slug)) {
      throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
    }
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: VendorOrderPageResponse })
  async orders(@VendorId() vendorId: string, @Query() query: FinancePageQuery) {
    await this.assertVendor(vendorId);
    const orders = await this.prisma.commerceOrder.findMany({
      where: { vendorId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: financePageSize + 1, skip: (query.page - 1) * financePageSize, select: summarySelect,
    });
    return { hasNext: orders.length > financePageSize, items: orders.slice(0, financePageSize).map(summary) };
  }

  @Get(':id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: VendorOrderDetailResponse })
  async detail(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string) {
    await this.assertVendor(vendorId);
    const order = await this.prisma.commerceOrder.findFirst({
      where: { id, vendorId },
      select: {
        ...summarySelect, stateRevision: true,
        claims: { where: { closedAt: null }, select: { id: true }, take: 1 },
        claimSettlementOutcomes: claimOutcomeDetail,
        lines: { orderBy: { id: 'asc' }, select: {
          id: true, productName: true, variantName: true, quantity: true, subtotalMinor: true, fulfillmentMode: true,
          commissionRateBps: true, commissionMinor: true,
        } },
      },
    });
    if (!order) throw new NotFoundException('Order not found.');
    const { lines, stateRevision, claims, claimSettlementOutcomes, ...orderSummary } = order;
    return {
      ...summary(orderSummary), stateRevision, hasOpenClaim: claims.length > 0,
      verifiedClaimRefund: claimOutcomeReceipt(claimSettlementOutcomes),
      lines: lines.map(({ subtotalMinor, commissionMinor, ...line }) => ({
        ...line, grossMinor: subtotalMinor.toString(), commissionMinor: commissionMinor?.toString() ?? null,
      })),
    };
  }

  @Get(':id/claims/open')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: OrderClaimResponse })
  async openClaim(@VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string) {
    await this.assertVendor(vendorId);
    return this.claims.readOpen(id, { vendorId });
  }
}
