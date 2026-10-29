import { RoomType } from '../../generated/prisma/client';
import { ApiProperty } from '@nestjs/swagger';
import { type CategoryNode } from '../categories.controller';

export class CategoryResponse implements CategoryNode {
  @ApiProperty({ type: String }) id!: string;
  @ApiProperty({ type: String }) name!: string;
  @ApiProperty({ type: String, nullable: true }) nameEn!: string | null;
  @ApiProperty({ type: String }) slug!: string;
  @ApiProperty({ enum: RoomType, enumName: 'RoomType', isArray: true }) roomTypes!: RoomType[];
  @ApiProperty({ type: Number }) depth!: number;
  @ApiProperty({ type: Number }) productCount!: number;
  @ApiProperty({ type: () => CategoryResponse, isArray: true }) children!: CategoryResponse[];
}
