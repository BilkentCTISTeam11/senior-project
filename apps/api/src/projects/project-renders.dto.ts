import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsString, IsUUID, Length, Max, Min } from 'class-validator';
import { SAVED_CAMERA_NAME_MAX, SAVED_CAMERAS_MAX } from '@keyif/scene-schema';

/** PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md section 4): the pictures of a project's designs. */

type Raw = { obj: Record<string, unknown>; key: string };
// From the raw form: the implicit conversion of the validation makes 0 of an empty text and one text of several fields.
const wholeNumber = ({ obj, key }: Raw) => (typeof obj[key] === 'string' && /^\d{1,2}$/.test(obj[key]) ? Number(obj[key]) : null);
/** A camera's name can hold a control character that the database or a page cannot show. */
const plainName = ({ obj, key }: Raw) => (typeof obj[key] === 'string' ? obj[key].replace(/\p{Cc}/gu, ' ').trim() : null);

export class UploadProjectRenderDto {
  @ApiProperty({ format: 'uuid', description: 'A live design of a home that is linked to the project' })
  @IsUUID()
  designId!: string;

  @ApiProperty({ format: 'uuid', description: 'Made by the browser, one for each batch. With `position` it is the idempotency key' })
  @IsUUID()
  batchId!: string;

  @ApiProperty({ minimum: 0, maximum: SAVED_CAMERAS_MAX - 1, description: 'The place of the camera in the batch' })
  @Transform(wholeNumber)
  @IsInt()
  @Min(0)
  @Max(SAVED_CAMERAS_MAX - 1)
  position!: number;

  @ApiProperty({ minLength: 1, maxLength: SAVED_CAMERA_NAME_MAX, description: 'The camera’s name' })
  @Transform(plainName)
  @IsString()
  @Length(1, SAVED_CAMERA_NAME_MAX)
  name!: string;
}

export class UploadProjectRenderBodyDoc extends UploadProjectRenderDto {
  @ApiProperty({ type: 'string', format: 'binary', description: 'JPEG by content, at most 10 MB and 10 megapixels' }) image!: unknown;
}

export class ProjectRenderResponse {
  @ApiProperty() id!: string;
  @ApiProperty() batchId!: string;
  @ApiProperty({ description: 'The place of the camera in the batch' }) position!: number;
  @ApiProperty({ description: 'The camera’s name when it was rendered' }) name!: string;
  @ApiProperty({ description: 'The design may be deleted meanwhile' }) designId!: string;
  @ApiProperty() designName!: string;
  @ApiProperty({ description: 'Of the stored picture (longest side 2400 px at most)' }) width!: number;
  @ApiProperty() height!: number;
  @ApiProperty() url!: string;
  @ApiProperty({ description: 'The same picture with a longest side of at most 480 px' }) thumbUrl!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
}
