import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Min, ValidateBy, ValidateNested } from 'class-validator';
import type { ChatMode } from './chat.events';

export class ChatMessageDto {
  @ApiProperty({ minLength: 1, maxLength: 4000 })
  @IsString() @Length(1, 4000) text!: string;
  @ApiPropertyOptional({ format: 'uuid', description: 'Open design context, validated against the authenticated owner.' })
  @IsOptional() @IsUUID() designId?: string;
  @ApiPropertyOptional({ enum: ['auto', 'fast', 'balanced', 'strong'], default: 'auto' })
  @IsOptional() @IsIn(['auto', 'fast', 'balanced', 'strong']) mode?: ChatMode;
}
export class ChatPageDto {
  @ApiPropertyOptional({ default: 1 }) @IsOptional() @IsInt() @Min(1) page?: number;
}
export class AnonymousHistoryDto {
  @ApiProperty({ enum: ['user', 'assistant'] }) @IsIn(['user', 'assistant']) role!: 'user' | 'assistant';
  @ApiProperty({ minLength: 1, maxLength: 32000, description: 'User history is limited to 4000 characters; assistant history to 32000.' })
  @IsString() @Length(1, 32000)
  @ValidateBy({ name: 'historyTextLength', validator: { validate: (value: unknown, args) => typeof value === 'string' && value.length <= ((args?.object as AnonymousHistoryDto).role === 'assistant' ? 32000 : 4000) } })
  text!: string;
}
export class AnonymousChatDto extends ChatMessageDto {
  @ApiPropertyOptional({ type: [AnonymousHistoryDto], maxItems: 20 })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => AnonymousHistoryDto) history?: AnonymousHistoryDto[];
}
