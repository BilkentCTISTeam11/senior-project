import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, BadRequestException } from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Transform } from 'class-transformer';
import { IsEnum, IsInt, IsUUID, Matches, Max, Min } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly } from '../common/decorators/roles.decorator';
import { CommerceClaimKind, CommerceFulfillmentMode, CommerceOrderState } from '../generated/prisma/client';
import { OptionalNotNull, Raw } from '../homes/dto/optional-fields';
import { CommerceService } from './commerce.service';
import { SandboxOrdersService } from './payments/sandbox-orders.service';
import { BuyerDeliveryService } from './buyer-delivery.service';
import { OrderClaimResponse } from './order-claims.dto';
import { OrderClaimsService } from './order-claims.service';
import { ClaimOutcomeReceipt } from './claim-outcome.dto';

const MaxRevision = 2147483647;

const QueryInteger = () => Transform(({ obj, key }: { obj: Record<string, unknown>; key: string }) => {
  const raw = obj[key];
  return typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
});

class ExpectedRevisionDto {
  @ApiProperty({ type: Number, minimum: 0, maximum: MaxRevision })
  @Raw()
  @IsInt()
  @Min(0)
  @Max(MaxRevision)
  revision!: number;
}

class CartLineDto extends ExpectedRevisionDto {
  @ApiProperty({ type: String, format: 'uuid' }) @Raw() @IsUUID() productId!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid' }) @OptionalNotNull() @IsUUID() variantId?: string;
  @ApiProperty({ type: Number, minimum: 1, maximum: 99 }) @Raw() @IsInt() @Min(1) @Max(99) quantity!: number;
}

class OpenOrderClaimDto extends ExpectedRevisionDto {
  @ApiProperty({ enum: CommerceClaimKind, enumName: 'CommerceClaimKind' })
  @Raw()
  @IsEnum(CommerceClaimKind)
  kind!: CommerceClaimKind;
}

class DeleteCartLineQuery {
  @ApiProperty({ type: Number, minimum: 0, maximum: MaxRevision })
  @QueryInteger()
  @IsInt()
  @Min(0)
  @Max(MaxRevision)
  revision!: number;
}

class CheckoutDto extends ExpectedRevisionDto {
  @ApiProperty({ type: String, pattern: '^[a-f0-9]{64}$' }) @Raw() @Matches(/^[a-f0-9]{64}$/) quoteToken!: string;
  @ApiPropertyOptional({ type: Number, minimum: 1, description: 'The quoted made-to-order consent version explicitly accepted by the buyer.' })
  @OptionalNotNull()
  @IsInt()
  @Min(1)
  @Max(MaxRevision)
  madeToOrderConsentVersion?: number;
}

class OrdersQuery {
  @ApiPropertyOptional({ type: Number, default: 1, minimum: 1, maximum: 1000 })
  @QueryInteger()
  @IsInt()
  @Min(1)
  @Max(1000)
  page = 1;
}

class LinePriceResponse {
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String }) productName!: string;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty({ type: String, format: 'uuid' }) categoryId!: string;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: Number }) quantity!: number;
  @ApiProperty({ type: String, description: 'Unit price in kuruş.' }) unitMinor!: string;
  @ApiProperty({ type: String, description: 'Line subtotal in kuruş.' }) subtotalMinor!: string;
  @ApiProperty({ enum: CommerceFulfillmentMode, enumName: 'CommerceFulfillmentMode' }) fulfillmentMode!: CommerceFulfillmentMode;
}

class LineQuoteResponse extends LinePriceResponse {
  @ApiProperty({ type: String, format: 'uuid' }) vendorId!: string;
}

class CartLineResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid' }) productId!: string;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty({ type: Number }) quantity!: number;
  @ApiProperty({ type: LineQuoteResponse, nullable: true }) quote!: LineQuoteResponse | null;
}

class CartResponse {
  @ApiProperty({ type: Number }) revision!: number;
  @ApiProperty({ type: String, enum: ['TRY'] }) currency!: string;
  @ApiProperty({ type: [CartLineResponse] }) lines!: CartLineResponse[];
  @ApiProperty({ type: String, nullable: true }) quoteToken!: string | null;
  @ApiPropertyOptional({ type: Number }) madeToOrderConsentVersion?: number;
}

class OrderSummaryResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, nullable: true }) vendorId!: string | null;
  @ApiProperty({ enum: CommerceOrderState, enumName: 'CommerceOrderState' }) state!: CommerceOrderState;
  @ApiProperty({ type: String, enum: ['TRY'] }) currency!: string;
  @ApiProperty({ type: String, description: 'Order subtotal in kuruş.' }) subtotalMinor!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

class OrderLineResponse extends LinePriceResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
}

class OrderResponse extends OrderSummaryResponse {
  @ApiProperty({ type: Number }) stateRevision!: number;
  @ApiProperty({ type: Boolean }) canConfirmDelivery!: boolean;
  @ApiProperty({ type: Boolean }) hasOpenClaim!: boolean;
  @ApiProperty({ type: ClaimOutcomeReceipt, nullable: true }) verifiedClaimRefund!: ClaimOutcomeReceipt | null;
  @ApiProperty({ enum: CommerceClaimKind, enumName: 'CommerceClaimKind', isArray: true }) eligibleClaimKinds!: CommerceClaimKind[];
  @ApiProperty({ type: [OrderLineResponse] }) lines!: OrderLineResponse[];
}

class DeliveryConfirmationResponse {
  @ApiProperty({ type: String, format: 'uuid' }) orderId!: string;
  @ApiProperty({ type: Number }) confirmedRevision!: number;
  @ApiProperty({ type: String, format: 'date-time' }) confirmedAt!: Date;
}

class CheckoutResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: [OrderResponse] }) orders!: OrderResponse[];
}

class CheckoutSummaryResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String }) subtotalMinor!: string;
}

class CheckoutHistoryResponse {
  @ApiProperty({ type: [CheckoutSummaryResponse] }) items!: CheckoutSummaryResponse[];
  @ApiProperty({ type: Boolean }) hasNext!: boolean;
}

class CheckoutReadinessResponse {
  @ApiProperty({ type: Boolean }) ready!: boolean;
}

@ApiTags('commerce')
@ApiBearerAuth()
@CustomerOnly()
@Controller('commerce')
export class CommerceController {
  constructor(
    private readonly commerce: CommerceService,
    private readonly payment: SandboxOrdersService,
    private readonly delivery: BuyerDeliveryService,
    private readonly claims: OrderClaimsService,
  ) {}

  @Get('cart')
  @ApiOkResponse({ type: CartResponse })
  cart(@CurrentUser() user: AuthUser) {
    return this.commerce.getCart(user.id);
  }

  @Put('cart/lines')
  @ApiOkResponse({ type: CartResponse })
  putLine(@CurrentUser() user: AuthUser, @Body() body: CartLineDto) {
    return this.commerce.putLine(user.id, body);
  }

  @Delete('cart/lines/:id')
  @ApiOkResponse({ type: CartResponse })
  deleteLine(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() query: DeleteCartLineQuery) {
    return this.commerce.deleteLine(user.id, id, query.revision);
  }

  @Post('checkouts')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'A unique opaque key of 16–128 ASCII letters, digits, dots, underscores, colons or hyphens.' })
  @ApiCreatedResponse({ type: CheckoutResponse })
  checkout(@CurrentUser() user: AuthUser, @Headers('idempotency-key') key: string | undefined, @Body() body: CheckoutDto) {
    if (!key || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) {
      throw new BadRequestException({ code: 'COMMERCE_IDEMPOTENCY_KEY_INVALID', message: 'Supply a valid Idempotency-Key.' });
    }
    return this.commerce.createCheckout(user.id, key, body.revision, body.quoteToken, body.madeToOrderConsentVersion);
  }

  @Get('checkout-readiness')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: CheckoutReadinessResponse })
  checkoutReadiness() {
    return { ready: this.payment.checkoutReady };
  }

  @Get('checkouts')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: CheckoutHistoryResponse })
  checkouts(@CurrentUser() user: AuthUser, @Query() query: OrdersQuery) {
    return this.commerce.checkouts(user.id, query.page);
  }

  @Get('checkouts/:id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: CheckoutResponse })
  checkoutDetail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.commerce.checkout(user.id, id);
  }

  @Get('orders')
  @ApiOkResponse({ type: [OrderSummaryResponse] })
  orders(@CurrentUser() user: AuthUser, @Query() query: OrdersQuery) {
    return this.commerce.orders(user.id, query.page);
  }

  @Get('orders/:id')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: OrderResponse })
  order(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.commerce.order(user.id, id);
  }

  @Post('orders/:id/confirm-delivery')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: DeliveryConfirmationResponse })
  confirmDelivery(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() body: ExpectedRevisionDto) {
    return this.delivery.confirm(id, user.id, body.revision);
  }

  @Get('orders/:id/claims/open')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: OrderClaimResponse })
  openClaim(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.claims.readOpen(id, { buyerId: user.id });
  }

  @Post('orders/:id/claims')
  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: OrderClaimResponse })
  createClaim(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string,
    @Headers('idempotency-key') key: string | undefined, @Body() body: OpenOrderClaimDto) {
    if (!key || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new BadRequestException({ code: 'COMMERCE_IDEMPOTENCY_KEY_INVALID' });
    return this.claims.open(id, user.id, key, body);
  }
}
