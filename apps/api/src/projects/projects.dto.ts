import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsEmail, IsEnum, IsInt, IsNotEmptyObject, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateIf, ValidateNested } from 'class-validator';
import { ProjectStatus } from '../generated/prisma/client';
import { PublicPresentationResponse } from './presentations.dto';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** An empty optional field clears it (null); `undefined` leaves it as it is. */
const blankToNull = ({ value }: { value: unknown }) => (typeof value === 'string' && value.trim() === '' ? null : trim({ value }));

/** Digits, spaces and + ( ) - . only: a contact number, nothing else (KVKK minimum). */
const PHONE = /^[0-9+()\-. ]{4,40}$/;

// ───────────────────────── clients ─────────────────────────

/** KVKK minimum (A5): name and optional contact; no address, ID number or birth date. */
export class ClientInputDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 254 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsEmail({}, { message: 'email: not a valid address' })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsString()
  @Matches(PHONE, { message: 'phone: digits, spaces and + ( ) - . only' })
  phone?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class UpdateClientDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @ValidateIf((_o, v: unknown) => v !== undefined) // null is refused: the column is required
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 254 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsEmail({}, { message: 'email: not a valid address' })
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 40 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsString()
  @Matches(PHONE, { message: 'phone: digits, spaces and + ( ) - . only' })
  phone?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 1000 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsString()
  @MaxLength(1000)
  note?: string | null;
}

export class ClientResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ description: 'Projects of this client (any status)' }) projectCount!: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

// ───────────────────────── projects ─────────────────────────

export class CreateProjectDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name!: string;

  @ApiPropertyOptional({ enum: ProjectStatus, default: ProjectStatus.ACTIVE })
  @IsOptional()
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ description: 'An existing client of mine (not with `client`)' })
  @IsOptional()
  @IsUUID()
  clientId?: string;

  @ApiPropertyOptional({ type: ClientInputDto, description: 'A new client, created with the project (not with `clientId`)' })
  @IsOptional()
  @IsObject()
  @IsNotEmptyObject()
  @ValidateNested()
  @Type(() => ClientInputDto)
  client?: ClientInputDto;
}

export class UpdateProjectDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 120 })
  @ValidateIf((_o, v: unknown) => v !== undefined) // null is refused: the column is required
  @Transform(trim)
  @IsString()
  @Length(1, 120)
  name?: string;

  @ApiPropertyOptional({ enum: ProjectStatus })
  @ValidateIf((_o, v: unknown) => v !== undefined) // null is refused: the column is required
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 2000 })
  @IsOptional()
  @Transform(blankToNull)
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsString()
  @MaxLength(2000)
  note?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, description: 'One of my clients; null unlinks the client' })
  @IsOptional()
  @ValidateIf((_o, v: unknown) => v !== null)
  @IsUUID()
  clientId?: string | null;
}

export class ListProjectsQuery {
  @ApiPropertyOptional({ enum: ProjectStatus })
  @IsOptional()
  @IsEnum(ProjectStatus)
  status?: ProjectStatus;
}

export class ProjectClientResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) email!: string | null;
  @ApiProperty({ type: String, nullable: true }) phone!: string | null;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
}

export class ProjectSummaryResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ProjectStatus }) status!: ProjectStatus;
  @ApiProperty({ type: String, nullable: true }) note!: string | null;
  @ApiProperty({ type: ProjectClientResponse, nullable: true }) client!: ProjectClientResponse | null;
  @ApiProperty({ description: 'Linked live homes' }) homeCount!: number;
  @ApiProperty({ description: 'PRO-V1-5: a client answered a presentation after the designer last opened it' }) presentationUnseen!: boolean;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ProjectDesignSetResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ description: 'Live member designs' }) memberCount!: number;
  @ApiProperty({ type: String, nullable: true, description: 'A member design’s thumbnail' }) thumbnailUrl!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ProjectDesignResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty() roomName!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class ProjectHomeResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Home name, or the primary room’s name when none was set' }) name!: string;
  @ApiProperty() levelCount!: number;
  @ApiProperty() spaceCount!: number;
  @ApiProperty({ type: String, nullable: true }) primaryRoomId!: string | null;
  @ApiProperty({ format: 'date-time' }) linkedAt!: string;
  @ApiProperty({ type: ProjectDesignSetResponse, isArray: true, description: 'Live home design sets' }) designSets!: ProjectDesignSetResponse[];
  @ApiProperty({ type: ProjectDesignResponse, isArray: true, description: 'Live standalone designs (not in a set)' }) designs!: ProjectDesignResponse[];
}

export class ProjectFeaturesResponse {
  @ApiProperty({ description: 'PRO-V1-8: off-platform products can be added and edited; while false they can only be read and deleted' }) externalProducts!: boolean;
  @ApiProperty({ description: 'PRO-V1-25: samples can be asked for; while false stored requests can still be read and cancelled' }) sampleRequests!: boolean;
  @ApiProperty({ description: 'PRO-V1-7b: renders can be stored in the project; while false stored ones can still be read, deleted and put into a presentation' }) projectRenders!: boolean;
  @ApiProperty({ description: 'S1-01: camera poses can be saved in a design (SAVED_CAMERAS_ENABLED)' }) savedCameras!: boolean;
  @ApiProperty({ description: 'PRO-V1-24: tiles can be added to the moodboard and edited; while false they can only be read and deleted' }) moodboard!: boolean;
}

export class ProjectDetailResponse extends ProjectSummaryResponse {
  @ApiProperty({ type: ProjectHomeResponse, isArray: true }) homes!: ProjectHomeResponse[];
  @ApiPropertyOptional({ type: ProjectFeaturesResponse }) features?: ProjectFeaturesResponse;
}

// ───────────────────────── share links ─────────────────────────

export class CreateProjectShareDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 90, description: 'Omitted means no expiry.' })
  @ValidateIf((_o, v: unknown) => v !== undefined)
  @IsInt()
  @Min(1)
  @Max(90)
  expiresInDays?: number;
}

export class ProjectShareCreatedResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Shown once; only its hash is stored' }) token!: string;
  @ApiProperty({ description: 'Last 4 characters of the token (for row distinction)' }) tokenHint!: string;
  @ApiProperty() url!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) expiresAt!: string | null;
}

export class ProjectShareResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ description: 'Last 4 characters of the token (shown only while active)' }) tokenHint!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) expiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) revokedAt!: string | null;
  @ApiProperty({ description: 'Not revoked and not expired' }) active!: boolean;
}

export class PublicProjectDesignSetResponse {
  @ApiProperty() name!: string;
  @ApiProperty() memberCount!: number;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

export class PublicProjectDesignResponse {
  @ApiProperty() name!: string;
  @ApiProperty() roomName!: string;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
}

export class PublicProjectHomeResponse {
  @ApiProperty() name!: string;
  @ApiProperty() spaceCount!: number;
  @ApiProperty({ type: PublicProjectDesignSetResponse, isArray: true }) designSets!: PublicProjectDesignSetResponse[];
  @ApiProperty({ type: PublicProjectDesignResponse, isArray: true }) designs!: PublicProjectDesignResponse[];
}

/** A9: what the client sees through a read-only link. No ids, no client contact data, nothing writable. */
export class PublicProjectResponse {
  @ApiProperty() name!: string;
  @ApiProperty({ enum: ProjectStatus }) status!: ProjectStatus;
  @ApiProperty({ description: 'The project owner’s display name' }) designerName!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
  @ApiProperty({ type: PublicProjectHomeResponse, isArray: true }) homes!: PublicProjectHomeResponse[];
  @ApiProperty({ type: PublicPresentationResponse, nullable: true, description: 'PRO-V1-5: the latest presentation, or null' })
  presentation!: PublicPresentationResponse | null;
}
