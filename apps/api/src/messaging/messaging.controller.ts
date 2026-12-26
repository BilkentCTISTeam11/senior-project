import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsEnum, IsOptional, IsString, IsUUID, Length, MaxLength } from 'class-validator';
import { type AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { CustomerOnly, Roles } from '../common/decorators/roles.decorator';
import { VendorId } from '../common/decorators/vendor-id.decorator';
import { MessageReportReason, Role } from '../generated/prisma/client';
import { VendorScoped } from '../tenancy/tenant.guard';
import { MessagingService } from './messaging.service';
import {
  InquiryUnreadResponse,
  InquiryBlockResponse,
  InquiryReportResponse,
  MessageResponse,
  ThreadDetailResponse,
  ThreadSummaryResponse,
} from './messaging.response';

class OpenThreadDto {
  @ApiPropertyOptional({ description: 'Product the question is about (FR-MSG-01)' })
  @IsOptional()
  @IsUUID()
  productId?: string;
  @ApiPropertyOptional({
    description: 'Vendor, when not about one product (e.g. from a design cost summary)',
  })
  @IsOptional()
  @IsUUID()
  vendorId?: string;
  @ApiProperty({ minLength: 1, maxLength: 4000 }) @IsString() @Length(1, 4000) body!: string;
  @ApiPropertyOptional({ description: 'Attach a saved design snapshot (FR-MSG-04)' })
  @IsOptional()
  @IsUUID()
  designId?: string;
}

class InquiryReplyDto {
  @ApiProperty({ minLength: 1, maxLength: 4000 }) @IsString() @Length(1, 4000) body!: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() designId?: string;
}

class ReportThreadDto {
  @ApiProperty({ enum: MessageReportReason }) @IsEnum(MessageReportReason) reason!: MessageReportReason;
  @ApiPropertyOptional({ maxLength: 1000 }) @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @ApiPropertyOptional({ description: 'One message of the other side' }) @IsOptional() @IsUUID() messageId?: string;
}

/** End-user side (FR-MSG-01/02/04/05). */
@ApiTags('messaging')
@ApiBearerAuth()
@Roles(Role.END_USER, Role.VENDOR_USER, Role.ADMIN)
@Controller('inquiries')
export class InquiriesController {
  constructor(private readonly messaging: MessagingService) {}

  @Get()
  @CustomerOnly()
  @ApiOkResponse({ type: [ThreadSummaryResponse] })
  @ApiOperation({
    summary: 'My inquiry threads with unread counts (customer side; vendors use vendor/inquiries)',
  })
  list(@CurrentUser() user: AuthUser) {
    return this.messaging.listForUser(user.id);
  }

  @Get('unread-count')
  @ApiOkResponse({ type: InquiryUnreadResponse })
  @ApiOperation({ summary: 'Unread messages addressed to me (badge)' })
  async unread(@CurrentUser() user: AuthUser) {
    return { unread: await this.messaging.unreadCount(user) };
  }

  @Post()
  @CustomerOnly()
  @ApiCreatedResponse({ type: ThreadDetailResponse })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Open a thread about a product (or vendor), optionally attaching a design',
  })
  open(@CurrentUser() user: AuthUser, @Body() dto: OpenThreadDto) {
    return this.messaging.openThread(user, dto);
  }

  @Get(':id')
  @ApiOkResponse({ type: ThreadDetailResponse })
  @ApiOperation({ summary: 'Thread with messages (both parties)' })
  detail(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.threadDetail(user, id);
  }

  @Post(':id/messages')
  @ApiCreatedResponse({ type: MessageResponse })
  @ApiForbiddenResponse({ description: 'VENDOR_READ_ONLY: the acting vendor is not approved. VENDOR_UNAVAILABLE: this store is not taking customer messages right now. THREAD_CLOSED or THREAD_RESTRICTED: sending is disabled for this conversation.' })
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({ summary: 'Reply (both parties)' })
  reply(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InquiryReplyDto,
  ) {
    return this.messaging.reply(user, id, dto);
  }

  @Post(':id/report')
  @ApiCreatedResponse({ type: InquiryReportResponse })
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: '"Raporla": report the conversation or one message to the Renoda team (FR-MSG-06, both parties)' })
  report(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReportThreadDto) {
    return this.messaging.report(user, id, dto);
  }

  @Post(':id/block')
  @HttpCode(200)
  @Roles(Role.END_USER)
  @ApiOkResponse({ type: InquiryBlockResponse })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: '"Engelle": the customer blocks the store in this conversation; nobody can write until unblocked (TF-11, App Review 1.2)' })
  block(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.setBlocked(user, id, true);
  }

  @Post(':id/unblock')
  @HttpCode(200)
  @Roles(Role.END_USER)
  @ApiOkResponse({ type: InquiryBlockResponse })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @ApiOperation({ summary: 'Undo "Engelle" (TF-11)' })
  unblock(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.setBlocked(user, id, false);
  }

  @Post(':id/read')
  @HttpCode(204)
  @ApiNoContentResponse()
  @ApiOperation({ summary: 'Mark the other party’s messages as read' })
  read(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.messaging.markRead(user, id);
  }
}

/** Vendor inbox (FR-VND-12) — the phone-friendly reply path in the First Increment demo. */
@ApiTags('vendor')
@ApiBearerAuth()
@Roles(Role.VENDOR_USER)
@VendorScoped({ access: 'draft' })
@Controller('vendor/inquiries')
export class VendorInquiriesController {
  constructor(private readonly messaging: MessagingService) {}

  @Get()
  @ApiOkResponse({ type: [ThreadSummaryResponse] })
  @ApiOperation({ summary: 'Threads addressed to my store, newest first' })
  list(@VendorId() vendorId: string, @CurrentUser() user: AuthUser) {
    return this.messaging.listForVendor(vendorId, user.id);
  }
}
