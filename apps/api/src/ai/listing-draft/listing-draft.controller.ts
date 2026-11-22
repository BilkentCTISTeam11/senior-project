import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post, Res, UseFilters } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Roles } from '../../common/decorators/roles.decorator';
import { VendorId } from '../../common/decorators/vendor-id.decorator';
import { Role } from '../../generated/prisma/client';
import { VendorScoped } from '../../tenancy/tenant.guard';
import { AiErrorFilter } from '../ai-http';
import { ListingDraftDto, ListingDraftResponseDto } from './listing-draft.dto';
import { ListingDraftService } from './listing-draft.service';

@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@UseFilters(AiErrorFilter)
@Controller('vendor/products')
export class ListingDraftController {
  constructor(private readonly service: ListingDraftService) {}

  @Post(':id/ai/listing-draft')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Draft a Turkish listing description and tags; nothing is saved to the product' })
  @ApiOkResponse({ type: ListingDraftResponseDto })
  draft(
    @VendorId() vendorId: string, @Param('id', ParseUUIDPipe) id: string,
    @Body() _dto: ListingDraftDto, @Res({ passthrough: true }) res: Response,
  ) {
    const close = new AbortController();
    res.on('close', () => { if (!res.writableFinished) close.abort(); });
    return this.service.draft(vendorId, id, close.signal);
  }
}
