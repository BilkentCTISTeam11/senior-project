import { ApiProperty } from '@nestjs/swagger';

export class FavoriteAddedResponse implements Record<'favorited', true> {
  @ApiProperty({ enum: [true] }) favorited!: true;
}
