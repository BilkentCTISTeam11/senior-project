import { ApiProperty } from '@nestjs/swagger';
import { CommerceClaimKind } from '../generated/prisma/client';

export class OrderClaimResponse {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid' }) orderId!: string;
  @ApiProperty({ enum: CommerceClaimKind, enumName: 'CommerceClaimKind' }) kind!: CommerceClaimKind;
  @ApiProperty({ type: Number }) openedRevision!: number;
  @ApiProperty({ type: Number, nullable: true }) disputeRevision!: number | null;
  @ApiProperty({ type: String, format: 'date-time' }) openedAt!: Date;
}
