import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Ip, Param, ParseUUIDPipe, Post, Put, Redirect } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOkResponse, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { type SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import { z } from 'zod';
import { type AuthUser } from '../../auth/auth.types';
import { StepUp } from '../../auth/step-up/step-up.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { CustomerOnly, Roles } from '../../common/decorators/roles.decorator';
import { VendorId } from '../../common/decorators/vendor-id.decorator';
import { AppConfigService } from '../../config/app-config.service';
import { CommercePaymentAttemptState, CommerceSubmerchantState, Role } from '../../generated/prisma/client';
import { VendorScoped } from '../../tenancy/tenant.guard';
import { token } from './iyzico-wire';
import { checkoutBilling, vendorEnrollment } from './payment-input';
import { SandboxOrdersService } from './sandbox-orders.service';

function openApiInput(input: z.ZodType): SchemaObject {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(input, { target: 'openapi-3.0', io: 'input' }) as Record<string, unknown>;
  return schema as SchemaObject;
}

class PaymentStatusResponse {
  @ApiProperty({ enum: ['NOT_STARTED', ...Object.values(CommercePaymentAttemptState)] }) state!: string;
  @ApiProperty({ type: String, nullable: true }) hostedUrl!: string | null;
}

class PaymentStateResponse {
  @ApiProperty({ enum: ['NOT_STARTED', ...Object.values(CommercePaymentAttemptState)] }) state!: string;
  @ApiProperty({ type: Boolean }) canStart!: boolean;
  @ApiProperty({ type: Boolean }) canResume!: boolean;
}

class EnrollmentStatusResponse {
  @ApiProperty({ enum: ['NOT_STARTED', ...Object.values(CommerceSubmerchantState)] }) state!: string;
  @ApiProperty({ type: String, nullable: true }) legalType!: string | null;
}

@ApiTags('commerce')
@ApiBearerAuth()
@CustomerOnly()
@Controller('commerce/checkouts/:id/payment')
export class CheckoutPaymentController {
  constructor(private readonly orders: SandboxOrdersService) {}

  @Get('state')
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: PaymentStateResponse })
  state(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) checkoutId: string) {
    return this.orders.paymentState(checkoutId, user.id);
  }

  @Post('cancel-preparation')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: PaymentStateResponse })
  cancelPreparation(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) checkoutId: string) {
    return this.orders.cancelPreparation(checkoutId, user.id);
  }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: PaymentStatusResponse })
  status(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) checkoutId: string) {
    return this.orders.status(checkoutId, user.id);
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiBody({ schema: openApiInput(checkoutBilling) })
  @ApiOkResponse({ type: PaymentStatusResponse })
  initialize(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) checkoutId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Ip() ip: string,
    @Body() body: unknown,
  ) {
    if (!key || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) throw new BadRequestException({ code: 'COMMERCE_IDEMPOTENCY_KEY_INVALID' });
    const parsed = checkoutBilling.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ code: 'COMMERCE_BILLING_INVALID', message: 'Check the buyer and billing fields.' });
    return this.orders.initialize(checkoutId, user.id, key, parsed.data, ip);
  }
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved', ownerOnly: true })
@Controller('vendor/commerce/submerchant')
export class SubmerchantController {
  constructor(private readonly orders: SandboxOrdersService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: EnrollmentStatusResponse })
  status(@VendorId() vendorId: string) {
    return this.orders.enrollment(vendorId);
  }

  @Put()
  @StepUp('vendor.commerce.submerchant')
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'X-Commerce-Vendor-Id', required: false })
  @ApiBody({ schema: openApiInput(vendorEnrollment) })
  @ApiOkResponse({ type: EnrollmentStatusResponse })
  enroll(@VendorId() vendorId: string, @Headers('x-commerce-vendor-id') intendedVendor: string | undefined, @Body() body: unknown) {
    if (intendedVendor !== undefined && intendedVendor !== vendorId) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
    const parsed = vendorEnrollment.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ code: 'COMMERCE_ENROLLMENT_INVALID', message: 'Check the submerchant enrollment fields.' });
    return this.orders.enroll(vendorId, parsed.data);
  }

  @Post('recheck')
  @HttpCode(200)
  @StepUp('vendor.commerce.submerchant')
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'X-Commerce-Vendor-Id', required: false })
  @ApiOkResponse({ type: EnrollmentStatusResponse })
  recheck(@VendorId() vendorId: string, @Headers('x-commerce-vendor-id') intendedVendor: string | undefined) {
    if (intendedVendor !== undefined && intendedVendor !== vendorId) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
    return this.orders.recheckEnrollment(vendorId);
  }
}

const hostedReturn = z.strictObject({ token });

@ApiTags('commerce')
@Controller('commerce/iyzico')
export class HostedCheckoutReturnController {
  constructor(private readonly orders: SandboxOrdersService, private readonly config: AppConfigService) {}

  @Post('callback')
  @Public()
  @HttpCode(303)
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @Redirect(undefined, 303)
  @ApiConsumes('application/x-www-form-urlencoded')
  @ApiBody({ schema: openApiInput(hostedReturn) })
  @ApiResponse({ status: 303, description: 'Redirect to the fixed checkout return page.' })
  async returned(@Body() body: unknown) {
    const parsed = hostedReturn.safeParse(body);
    if (parsed.success) await this.orders.recordHostedReturn(parsed.data.token);
    return { url: new URL('/checkout/payment', this.config.get('WEB_PUBLIC_URL')).href };
  }
}
