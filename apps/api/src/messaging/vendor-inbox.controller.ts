/* eslint-disable @typescript-eslint/consistent-type-imports -- Nest resolves constructor dependencies from emitted metadata; import type would break DI. */
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { type Request } from 'express';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { InquiryStatus, Role } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { VendorScoped } from '../tenancy/tenant.guard';
import { TenantService } from '../tenancy/tenant.service';
import {
  DEFAULT_PAGE_SIZE,
  type InboxFilter,
  MAX_PAGE_SIZE,
  VendorInboxService,
} from './vendor-inbox.service';

import { InboxOverviewResponse, InboxContextResponse } from './vendor-inbox.response';

const FILTERS: InboxFilter[] = ['all', 'unread', 'awaiting', 'closed', 'routed', 'priority'];

class OverviewQuery {
  @ApiPropertyOptional({ enum: FILTERS, default: 'all' })
  @IsOptional()
  @IsIn(FILTERS)
  filter?: InboxFilter;

  @ApiPropertyOptional({ description: 'Customer, product or request number' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @ApiPropertyOptional({
    default: DEFAULT_PAGE_SIZE,
    maximum: MAX_PAGE_SIZE,
    description: 'How many threads to return (newest first); ask for more to page further',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_PAGE_SIZE)
  limit?: number;
}

class RouteDto {
  @ApiProperty()
  @IsBoolean()
  routed!: boolean;
}

class NoteDto {
  @ApiProperty({ maxLength: 2000, description: 'Empty clears the note' })
  @IsString()
  @MaxLength(2000)
  note!: string;
}

/**
 * The vendor's inquiry workspace (V08 inbox, V09 conversation, V12 list, V13 detail, V24 design context).
 * Reading is open at every account status; changing a thread needs an approved account.
 */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/inquiries')
export class VendorInboxController {
  constructor(
    private readonly inbox: VendorInboxService,
    private readonly prisma: PrismaService,
    private readonly tenant: TenantService,
  ) {}

  @Get('overview')
  @ApiOkResponse({ type: InboxOverviewResponse })
  @ApiOperation({
    summary:
      'Threads with status flags plus inbox metrics; metrics cover every thread, filter, search and limit shape the items',
  })
  overview(@VendorId() vendorId: string, @Query() q: OverviewQuery) {
    return this.inbox.overview(vendorId, q.filter ?? 'all', q.q, q.limit);
  }

  @VendorScoped({ access: 'any' })
  @Post('read-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark every unread customer message as read' })
  async readAll(@VendorId() vendorId: string) {
    return { marked: await this.inbox.readAll(vendorId) };
  }

  @Get(':id/context')
  @ApiOkResponse({ type: InboxContextResponse })
  @ApiOperation({ summary: 'Customer, product and design context of a thread' })
  async context(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.owned(id, vendorId, user, req);
    return this.inbox.context(vendorId, id);
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/close')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Close a conversation (the customer can no longer reply until it is reopened)',
  })
  async close(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.owned(id, vendorId, user, req);
    await this.inbox.setStatus(id, InquiryStatus.CLOSED);
    return { id, status: InquiryStatus.CLOSED };
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/reopen')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reopen a closed conversation' })
  async reopen(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.owned(id, vendorId, user, req);
    await this.inbox.setStatus(id, InquiryStatus.OPEN);
    return { id, status: InquiryStatus.OPEN };
  }

  @VendorScoped({ access: 'approved' })
  @Post(':id/route')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Record (or undo) that the customer was handed over to the vendor’s own store',
  })
  async route(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RouteDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.owned(id, vendorId, user, req);
    const routedAt = await this.inbox.setRouted(id, dto.routed);
    return { id, routedAt: routedAt?.toISOString() ?? null };
  }

  @VendorScoped({ access: 'approved' })
  @Patch(':id/note')
  @ApiOperation({ summary: 'Set the private team note of a thread' })
  async note(
    @VendorId() vendorId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: NoteDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    await this.owned(id, vendorId, user, req);
    return { id, vendorNote: await this.inbox.setNote(id, dto.note) };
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
