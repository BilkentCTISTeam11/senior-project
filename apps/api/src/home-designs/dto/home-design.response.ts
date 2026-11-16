import { ApiProperty } from '@nestjs/swagger';

export class HomeDesignMemberResponse {
  @ApiProperty({ format: 'uuid' }) roomId!: string;
  @ApiProperty({ format: 'uuid', description: 'The room’s home space' }) spaceId!: string;
  @ApiProperty({ format: 'uuid', description: 'The member design (open it with /editor/<designId>)' }) designId!: string;
  @ApiProperty({ description: 'The design’s version (compare-and-set base of a write)' }) version!: number;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

export class HomeDesignResponse {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ format: 'uuid' }) homeId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: [HomeDesignMemberResponse], description: 'Live member designs of live rooms, by room creation; rooms without a member are not listed (no scenes in this answer)' })
  members!: HomeDesignMemberResponse[];
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time', description: 'Moves on a rename only; a member save does not move it' }) updatedAt!: string;
}
