import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsObject, IsString, IsUUID, Length, Min, ValidateBy, ValidateNested } from 'class-validator';
import type { ChatMode } from './chat.events';
import { CHAT_IMAGE_MAX_BASE64 } from './visual-images';
import { InteractionContextSchema, type InteractionContext } from '../propose/interaction-context';

export class ChatImageDto {
  @ApiProperty({ enum: ['image/jpeg', 'image/png', 'image/webp'] })
  @IsIn(['image/jpeg', 'image/png', 'image/webp']) mediaType!: string;
  @ApiProperty({ maxLength: CHAT_IMAGE_MAX_BASE64, description: 'Base64 bytes only, no data URL. Maximum 4 MiB decoded.' })
  @IsString() @Length(1, CHAT_IMAGE_MAX_BASE64) data!: string;
}

export class ChatMessageDto {
  @ApiPropertyOptional({ type: ChatImageDto, description: 'One request-only inspiration photo, never stored.' })
  @IsOptional() @IsObject() @ValidateNested() @Type(() => ChatImageDto) image?: ChatImageDto;
  @ApiPropertyOptional({ description: 'Explicit consent to send the photo to Anthropic; true required when image exists.' })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.imageConsent)
  @IsOptional() @IsBoolean() imageConsent?: boolean;
  @ApiProperty({ minLength: 1, maxLength: 4000 })
  // D6: the global pipe's implicit conversion would turn {"text": 5} into "5" and start a paid turn; keep the raw value so @IsString rejects it.
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.text)
  @IsString() @Length(1, 4000) text!: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Open design context, validated against the authenticated owner.' })
  @IsOptional() @IsUUID() designId?: string;
  @ApiPropertyOptional({ description: 'S1.3: what the user selected and which movements they applied, previewed or rejected in the editor (max 5 operations, newest last). Validated strictly; ignored unless its designId is the open design. The API keeps no copy.' })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.interaction)
  @IsOptional() @IsObject()
  @ValidateBy({ name: 'interactionContext', validator: { validate: (value: unknown) => InteractionContextSchema.safeParse(value).success } })
  interaction?: InteractionContext;
  @ApiPropertyOptional({ enum: ['auto', 'fast', 'balanced', 'strong'], default: 'auto' })
  @IsOptional() @IsIn(['auto', 'fast', 'balanced', 'strong']) mode?: ChatMode;
  @ApiPropertyOptional({ format: 'uuid', description: 'R-091: idempotency key of this message. Repeating it with the same content never charges twice and replays a finished answer; different content answers AI_IDEMPOTENCY_CONFLICT. Ignored in anonymous chat.' })
  @IsOptional() @IsUUID() requestKey?: string;
}
export class ChatPageDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @IsInt() @Min(1) page?: number;
}
export class AnonymousHistoryDto {
  @ApiProperty({ enum: ['user', 'assistant'] }) @IsIn(['user', 'assistant']) role!: 'user' | 'assistant';
  @ApiProperty({ minLength: 1, maxLength: 32000, description: 'User history is limited to 4000 characters; assistant history to 32000.' })
  @Transform(({ obj }: { obj: Record<string, unknown> }) => obj.text)
  @IsString() @Length(1, 32000)
  @ValidateBy({ name: 'historyTextLength', validator: { validate: (value: unknown, args) => typeof value === 'string' && value.length <= ((args?.object as AnonymousHistoryDto).role === 'assistant' ? 32000 : 4000) } })
  text!: string;
}
export class AnonymousChatDto extends ChatMessageDto {
  @ApiPropertyOptional({ type: [AnonymousHistoryDto], maxItems: 20 })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => AnonymousHistoryDto) history?: AnonymousHistoryDto[];
}
