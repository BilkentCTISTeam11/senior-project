import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { InquiryStatus, MessageReportStatus } from '../generated/prisma/client';
import type { MessageView, MessagingService, ThreadSummary } from './messaging.service';

class InquiryProductResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

class InquiryVendorResponse {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() companyName!: string;
}

class InquiryUserResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

class InquiryLastMessageResponse {
  @ApiProperty() body!: string;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
  @ApiProperty() mine!: boolean;
}

export class ThreadSummaryResponse implements ThreadSummary {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: InquiryStatus }) status!: InquiryStatus;
  @ApiProperty({ type: String, nullable: true }) designName!: string | null;
  @ApiProperty({ type: InquiryProductResponse, nullable: true }) product!: ThreadSummary['product'];
  @ApiProperty({ type: InquiryVendorResponse }) vendor!: ThreadSummary['vendor'];
  @ApiProperty({ type: InquiryUserResponse }) user!: ThreadSummary['user'];
  @ApiProperty({ type: InquiryLastMessageResponse, nullable: true })
  lastMessage!: ThreadSummary['lastMessage'];
  @ApiProperty() vendorAvailable!: boolean;
  @ApiProperty() unreadCount!: number;
  @ApiProperty({ format: 'date-time' }) lastMessageAt!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ description: 'A28: the team restricted the conversation; it stays readable, nobody can write.' }) restricted!: boolean;
}

class DesignSnapshotVendorResponse {
  @ApiPropertyOptional() vendorId?: string;
  @ApiPropertyOptional() vendorSlug?: string;
  @ApiPropertyOptional() companyName?: string;
  @ApiPropertyOptional({ type: 'integer', minimum: 0 }) itemCount?: number;
  @ApiPropertyOptional() subtotal?: number;
}

class DesignSnapshotLineResponse {
  @ApiPropertyOptional() productId?: string;
  @ApiPropertyOptional() name?: string;
  @ApiPropertyOptional({ type: String, nullable: true }) variantName?: string | null;
  @ApiPropertyOptional() unitPrice?: number;
  @ApiPropertyOptional() vendorId?: string;
}

class DesignSnapshotResponse {
  // All fields are optional for historical snapshots; stored JSON is never migrated.
  @ApiPropertyOptional() designName?: string;
  @ApiPropertyOptional() roomName?: string;
  @ApiPropertyOptional({ type: 'integer' }) version?: number;
  @ApiPropertyOptional({ format: 'date-time' }) capturedAt?: string;
  @ApiPropertyOptional() currency?: string;
  @ApiPropertyOptional() total?: number;
  @ApiPropertyOptional({ type: [DesignSnapshotVendorResponse] })
  vendors?: DesignSnapshotVendorResponse[];
  @ApiPropertyOptional({ type: [DesignSnapshotLineResponse] }) lines?: DesignSnapshotLineResponse[];
  @ApiPropertyOptional({
    minimum: 0,
    type: 'integer',
    description:
      'Number of other vendors in the design; their identities and products are excluded.',
  })
  otherVendorCount?: number;
}

class AttachedDesignResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: DesignSnapshotResponse, nullable: true })
  summary!: DesignSnapshotResponse | null;
}

export class MessageResponse implements MessageView {
  @ApiProperty() id!: string;
  @ApiProperty() body!: string;
  @ApiProperty() senderId!: string;
  @ApiProperty() senderName!: string;
  @ApiProperty() mine!: boolean;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) readAt!: string | null;
  @ApiProperty({ type: AttachedDesignResponse, nullable: true })
  attachedDesign!: MessageView['attachedDesign'];
}

type ThreadDetail = Awaited<ReturnType<MessagingService['threadDetail']>>;

export class ThreadDetailResponse implements ThreadDetail {
  @ApiProperty({ type: ThreadSummaryResponse }) thread!: ThreadSummary;
  @ApiProperty({ type: [MessageResponse] }) messages!: MessageView[];
}

export class InquiryUnreadResponse {
  @ApiProperty() unread!: number;
}

type InquiryReport = Awaited<ReturnType<MessagingService['report']>>;

export class InquiryReportResponse implements InquiryReport {
  @ApiProperty() id!: string;
  @ApiProperty() number!: number;
  @ApiProperty({ enum: MessageReportStatus }) status!: MessageReportStatus;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
