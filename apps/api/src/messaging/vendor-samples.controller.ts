import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { ApiErrorDto } from '../common/dto/api-error.response';
import { Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import { CloseSampleDto, SampleAddressResponse, SampleViewResponse } from './vendor-samples.dto';
import { VendorSamplesService } from './vendor-samples.service';

/**
 * PRO-V1-25: the address and the outcome of a sample request. Only an approved vendor, also for reading (the inbox itself stays readable
 * at every status). Both work with SAMPLE_REQUESTS_ENABLED off: stored requests must be able to end.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'approved' })
@Controller('vendor/inquiries/:id/sample')
export class VendorSamplesController {
  constructor(
    private readonly samples: VendorSamplesService,
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  @Get('address')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'The delivery address of an open sample request; a call of its own, never part of the conversation',
  })
  @ApiOkResponse({ type: SampleAddressResponse })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'VENDOR_NOT_APPROVED' })
  @ApiNotFoundResponse({
    type: ApiErrorDto,
    description: 'SAMPLE_ADDRESS_GONE once the request ended; NOT_FOUND for any other conversation',
  })
  async address(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<SampleAddressResponse> {
    await this.owned(id, vendorId, user, req);
    return this.samples.address(vendorId, id);
  }

  @Post('close')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Samples sent, or cannot be sent: ends the request and deletes the address; the conversation stays open',
  })
  @ApiOkResponse({ type: SampleViewResponse })
  @ApiForbiddenResponse({ type: ApiErrorDto, description: 'VENDOR_NOT_APPROVED' })
  @ApiNotFoundResponse({ type: ApiErrorDto })
  @ApiConflictResponse({ type: ApiErrorDto, description: 'SAMPLE_REQUEST_CLOSED' })
  async close(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CloseSampleDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ): Promise<SampleViewResponse> {
    await this.owned(id, vendorId, user, req);
    return this.samples.close(user, vendorId, id, dto.outcome);
  }

  private async owned(id: string, vendorId: string, user: AuthUser, req: Request) {
    const row = await this.prisma.inquiryThread.findUnique({
      where: { id },
      select: { id: true, vendorId: true },
    });
    return this.tenant.assertOwned(row, vendorId, {
      user,
      resourceType: 'InquiryThread',
      method: req.method,
      path: req.originalUrl,
    });
  }
}
