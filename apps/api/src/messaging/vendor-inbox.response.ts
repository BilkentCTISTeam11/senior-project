import { ApiProperty } from '@nestjs/swagger';
import { AnchorType, InquiryStatus, ProductStatus } from '../generated/prisma/client';
import type { InboxContext, InboxItem, InboxMetrics, InboxOverview } from './vendor-inbox.service';

export class InboxProductResponse implements InboxProductResponseShape {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

export class InboxCustomerResponse implements InboxCustomerResponseShape {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'PRO-V1-1: verified-professional badge (admin-approved; never the plan)' }) verifiedProfessional!: boolean;
}

export class InboxLastMessageResponse implements InboxLastMessageResponseShape {
  @ApiProperty() body!: string;
  @ApiProperty({ format: 'date-time' }) sentAt!: string;
  @ApiProperty() fromCustomer!: boolean;
}

export class InboxItemResponse implements InboxItem {
  @ApiProperty() id!: string;
  @ApiProperty() number!: number;
  @ApiProperty({ enum: InquiryStatus }) status!: InquiryStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) routedAt!: string | null;
  @ApiProperty() awaitingReply!: boolean;
  @ApiProperty() priority!: boolean;
  @ApiProperty({ enum: ['DESIGN', 'PRODUCT', 'STORE', 'QUOTE'] }) source!: InboxItem['source'];
  @ApiProperty({ type: InboxProductResponse, nullable: true })
  product!: InboxProductResponse | null;
  @ApiProperty({ type: InboxCustomerResponse }) customer!: InboxCustomerResponse;
  @ApiProperty({ required: false, description: 'PRO-V1-6: professional request label, frozen at opening' })
  professionalRequest!: boolean;
  @ApiProperty({ required: false, description: 'PRO-V1-25: carries a sample request (its `source` stays STORE)' })
  sampleRequest!: boolean;
  @ApiProperty({ type: InboxLastMessageResponse, nullable: true })
  lastMessage!: InboxLastMessageResponse | null;
  @ApiProperty() unreadCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) lastMessageAt!: string;
}

export class InboxMetricsResponse implements InboxMetrics {
  @ApiProperty() total!: number;
  @ApiProperty() today!: number;
  @ApiProperty() unread!: number;
  @ApiProperty() awaiting!: number;
  @ApiProperty() priority!: number;
  @ApiProperty() routed!: number;
  @ApiProperty() closed!: number;
  @ApiProperty({
    required: false,
    description: 'PRO-V1-6: new inquiry threads this calendar month (Europe/Istanbul)',
  })
  requestsThisMonth!: number;
  @ApiProperty({ required: false, description: 'PRO-V1-6: of those, with the professional label' })
  requestsThisMonthProfessional!: number;
  @ApiProperty({ required: false }) requestsLastMonth!: number;
  @ApiProperty({ required: false }) requestsTotal!: number;
  @ApiProperty({
    required: false,
    description:
      'PRO-V1-25: samples asked for this calendar month (Europe/Istanbul), whatever became of them. The four sample numbers are absent while samples are switched off and none was ever asked for.',
  })
  samplesThisMonth?: number;
  @ApiProperty({ required: false, description: 'PRO-V1-25: of those, cancelled by the customer' })
  samplesThisMonthCancelled?: number;
  @ApiProperty({ required: false }) samplesLastMonth?: number;
  @ApiProperty({ required: false }) samplesTotal?: number;
}

export class InboxOverviewResponse implements InboxOverview {
  @ApiProperty({ type: [InboxItemResponse] }) items!: InboxItemResponse[];
  @ApiProperty({ type: InboxMetricsResponse }) metrics!: InboxMetricsResponse;
  @ApiProperty() total!: number;
  @ApiProperty() limit!: number;
  @ApiProperty() hasMore!: boolean;
}

export class InboxContextThreadResponse implements InboxContextThreadResponseShape {
  @ApiProperty() id!: string;
  @ApiProperty() number!: number;
  @ApiProperty({ enum: InquiryStatus }) status!: InquiryStatus;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) routedAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) vendorNote!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() awaitingReply!: boolean;
  @ApiProperty({ enum: ['DESIGN', 'PRODUCT', 'STORE', 'QUOTE'] })
  source!: InboxContext['thread']['source'];
  @ApiProperty({ required: false }) professionalRequest!: boolean;
  @ApiProperty({ required: false, description: 'PRO-V1-25: carries a sample request' }) sampleRequest!: boolean;
}

export class InboxContextCustomerResponse implements InboxContextCustomerResponseShape {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() inquiryCount!: number;
  @ApiProperty({ description: 'PRO-V1-1: verified-professional badge (admin-approved; never the plan)' }) verifiedProfessional!: boolean;
}

export class InboxVariantResponse implements InboxVariantResponseShape {
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: Number, nullable: true }) stock!: number | null;
  @ApiProperty({ type: Number, nullable: true }) leadTimeDays!: number | null;
  @ApiProperty() available!: boolean;
  @ApiProperty() priceDelta!: number;
}

export class InboxContextProductResponse implements InboxContextProductResponseShape {
  @ApiProperty() id!: string;
  @ApiProperty() slug!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty() price!: number;
  @ApiProperty() currency!: string;
  @ApiProperty({ enum: ProductStatus }) status!: ProductStatus;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: Number, nullable: true }) stock!: number | null;
  @ApiProperty({ type: Number, nullable: true }) leadTimeDays!: number | null;
  @ApiProperty({ type: [InboxVariantResponse] }) variants!: InboxVariantResponse[];
}

export class InboxDesignLineResponse implements InboxDesignLineResponseShape {
  @ApiProperty() productId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) variantName!: string | null;
  @ApiProperty() unitPrice!: number;
  @ApiProperty({ type: String, nullable: true }) sku!: string | null;
  @ApiProperty({ type: String, nullable: true }) slug!: string | null;
  @ApiProperty({ type: Number, nullable: true }) priceDelta!: number | null;
  @ApiProperty({ type: Number, nullable: true }) leadTimeDays!: number | null;
  @ApiProperty({ enum: AnchorType, nullable: true }) anchorType!: AnchorType | null;
}

export class InboxDesignResponse implements InboxDesignResponseShape {
  @ApiProperty() name!: string;
  @ApiProperty() roomName!: string;
  @ApiProperty() currency!: string;
  @ApiProperty() total!: number;
  @ApiProperty({ format: 'date-time' }) capturedAt!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: [InboxDesignLineResponse] }) lines!: InboxDesignLineResponse[];
}

export class InboxContextResponse implements InboxContext {
  @ApiProperty({ type: InboxContextThreadResponse }) thread!: InboxContextThreadResponse;
  @ApiProperty({ type: InboxContextCustomerResponse }) customer!: InboxContextCustomerResponse;
  @ApiProperty({ type: InboxContextProductResponse, nullable: true }) product!: InboxContextProductResponse | null;
  @ApiProperty({ type: InboxDesignResponse, nullable: true }) design!: InboxDesignResponse | null;
}


type InboxProductResponseShape = NonNullable<InboxItem['product']>;
type InboxCustomerResponseShape = InboxItem['customer'];
type InboxLastMessageResponseShape = NonNullable<InboxItem['lastMessage']>;
type InboxContextThreadResponseShape = InboxContext['thread'];
type InboxContextCustomerResponseShape = InboxContext['customer'];
type InboxVariantResponseShape = NonNullable<InboxContext['product']>['variants'][number];
type InboxContextProductResponseShape = NonNullable<InboxContext['product']>;
type InboxDesignLineResponseShape = NonNullable<InboxContext['design']>['lines'][number];
type InboxDesignResponseShape = NonNullable<InboxContext['design']>;
