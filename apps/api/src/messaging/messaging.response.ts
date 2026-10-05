import { ApiProperty } from '@nestjs/swagger';
import { InquiryStatus } from '../generated/prisma/client';
import type { MessageView, ThreadSummary } from './messaging.service';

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
  @ApiProperty({ type: InquiryProductResponse, nullable: true }) product!: ThreadSummary['product'];
  @ApiProperty({ type: InquiryVendorResponse }) vendor!: ThreadSummary['vendor'];
  @ApiProperty({ type: InquiryUserResponse }) user!: ThreadSummary['user'];
  @ApiProperty({ type: InquiryLastMessageResponse, nullable: true }) lastMessage!: ThreadSummary['lastMessage'];
  @ApiProperty() unreadCount!: number;
  @ApiProperty({ format: 'date-time' }) lastMessageAt!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}

class AttachedDesignResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  // Historical snapshots are JSON, including null. Preserve the service contract.
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true }) summary!: unknown;
}

export class MessageResponse implements MessageView {
  @ApiProperty() id!: string;
  @ApiProperty() body!: string;
  @ApiProperty() senderId!: string;
  @ApiProperty() senderName!: string;
  @ApiProperty() mine!: boolean;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) readAt!: string | null;
  @ApiProperty({ type: AttachedDesignResponse, nullable: true }) attachedDesign!: MessageView['attachedDesign'];
}

type ThreadDetail = Awaited<ReturnType<import('./messaging.service').MessagingService['threadDetail']>>;

export class ThreadDetailResponse implements ThreadDetail {
  @ApiProperty({ type: ThreadSummaryResponse }) thread!: ThreadSummary;
  @ApiProperty({ type: [MessageResponse] }) messages!: MessageView[];
}

export class InquiryUnreadResponse {
  @ApiProperty() unread!: number;
}
