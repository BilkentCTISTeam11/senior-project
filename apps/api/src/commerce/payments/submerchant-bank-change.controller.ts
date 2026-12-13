import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Headers, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { type AuthUser } from '../../auth/auth.types';
import { StepUp } from '../../auth/step-up/step-up.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { VendorId } from '../../common/decorators/vendor-id.decorator';
import { Role } from '../../generated/prisma/client';
import { VendorScoped } from '../../tenancy/tenant.guard';
import { claimIdempotencyKey } from '../claim-access';
import { SubmerchantBankChangeService } from './submerchant-bank-change.service';
import { turkishIban } from './submerchant-bank-contract';

const input = z.strictObject({ iban: turkishIban });
const states = ['NOT_STARTED', 'DISPATCHING', 'VERIFIED'] as const;

class BankChangeStatusResponse {
  @ApiProperty({ enum: states, enumName: 'BankChangeState' }) state!: typeof states[number];
  @ApiProperty({ type: String, format: 'date-time', nullable: true }) verifiedAt!: Date | null;
  @ApiProperty({ type: Boolean }) canSubmit!: boolean;
  @ApiProperty({ type: Boolean }) canRecheck!: boolean;
}

function assertStore(vendorId: string, intended: string | undefined) {
  if (vendorId !== intended) throw new ForbiddenException({ code: 'COMMERCE_VENDOR_UNAVAILABLE' });
}

@ApiTags('commerce')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved', ownerOnly: true })
@Controller('vendor/commerce/submerchant/bank-change')
export class SubmerchantBankChangeController {
  constructor(private readonly service: SubmerchantBankChangeService) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  @ApiOkResponse({ type: BankChangeStatusResponse })
  status(@VendorId() vendorId: string) {
    return this.service.status(vendorId);
  }

  @Post()
  @HttpCode(200)
  @StepUp('vendor.commerce.submerchant.bank-change')
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiHeader({ name: 'X-Commerce-Vendor-Id', required: true })
  @ApiBody({ schema: { type: 'object', additionalProperties: false, required: ['iban'], properties: { iban: { type: 'string', pattern: '^TR[0-9]{24}$' } } } })
  @ApiOkResponse({ type: BankChangeStatusResponse })
  submit(@CurrentUser() user: AuthUser, @VendorId() vendorId: string, @Headers('x-commerce-vendor-id') intended: string | undefined,
    @Headers('idempotency-key') key: string | undefined, @Body() body: unknown) {
    assertStore(vendorId, intended);
    const parsed = input.safeParse(body);
    if (!parsed.success) throw new BadRequestException({ code: 'COMMERCE_BANK_IBAN_INVALID' });
    return this.service.submit(user, vendorId, claimIdempotencyKey(key), parsed.data.iban);
  }

  @Post('recheck')
  @HttpCode(200)
  @StepUp('vendor.commerce.submerchant.bank-change')
  @Header('Cache-Control', 'private, no-store')
  @ApiHeader({ name: 'X-Commerce-Vendor-Id', required: true })
  @ApiOkResponse({ type: BankChangeStatusResponse })
  recheck(@CurrentUser() user: AuthUser, @VendorId() vendorId: string, @Headers('x-commerce-vendor-id') intended: string | undefined) {
    assertStore(vendorId, intended);
    return this.service.recheck(user, vendorId);
  }
}
