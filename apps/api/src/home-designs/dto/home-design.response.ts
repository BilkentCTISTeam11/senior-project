import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CostResponse } from '../../rooms/dto/room.response';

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

const OBJECTS = { type: 'array', items: { type: 'object', additionalProperties: true } } as const;

export class HomeDesignRoomCostResponse {
  @ApiProperty({ format: 'uuid' }) roomId!: string;
  @ApiProperty({ format: 'uuid' }) spaceId!: string;
  @ApiProperty({ format: 'uuid', description: 'The member design' }) designId!: string;
  @ApiProperty() itemCount!: number;
  @ApiProperty() total!: number;
  @ApiProperty({ type: CostResponse, description: 'The member’s own cost: exactly what `GET /designs/:id` answers as `cost` (vendors carry `acceptsInquiries`)' }) cost!: CostResponse;
}

export class HomeDesignFurnitureItemResponse {
  @ApiProperty({ format: 'uuid', description: 'The item’s home space (room)' }) spaceId!: string;
  @ApiProperty() itemId!: string;
  @ApiProperty({ description: 'uuid, or `external:<uuid>` for an off-platform product (PRO-V1-8)' }) productId!: string;
  @ApiProperty({ type: String, nullable: true }) variantId!: string | null;
  @ApiProperty({ description: 'Product name as the cost sheet names it' }) name!: string;
  @ApiProperty({ type: String, nullable: true, description: 'null without a variant or when the variant is no longer in the catalogue' }) variantName!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Vendor company name; null for a configurable template' }) vendorName!: string | null;
  @ApiProperty({ description: 'Footprint centre x, room frame, metres' }) x!: number;
  @ApiProperty({ description: 'Bottom, metres above the room floor' }) y!: number;
  @ApiProperty({ description: 'Footprint centre z, room frame, metres' }) z!: number;
  @ApiProperty({ description: 'Width (local x), metres, the product size (not clamped to the ceiling)' }) w!: number;
  @ApiProperty({ description: 'Depth (local z), metres' }) d!: number;
  @ApiProperty({ description: 'Height, metres' }) h!: number;
  @ApiProperty({ description: 'Yaw about +Y, radians (a WALL item faces into the room); the model’s front is +Z' }) r!: number;
  @ApiPropertyOptional({ enum: [true], description: 'PRO-V1-8: an off-platform product: no vendor, and an empty name once the product is deleted. The client writes both labels.' }) external?: true;
}

export class HomeDesignFurnitureSkippedResponse {
  @ApiProperty({ description: 'Items whose product is no longer in the catalogue (not drawn)' }) unknownProduct!: number;
}

export class HomeDesignFurnitureResponse {
  @ApiProperty({ format: 'uuid' }) homeDesignId!: string;
  @ApiProperty({ type: [HomeDesignFurnitureItemResponse] }) items!: HomeDesignFurnitureItemResponse[];
  @ApiProperty({ type: HomeDesignFurnitureSkippedResponse }) skipped!: HomeDesignFurnitureSkippedResponse;
}

export class HomeDesignCostResponse {
  @ApiProperty({ format: 'uuid' }) homeDesignId!: string;
  @ApiProperty() currency!: string;
  @ApiProperty({ description: 'The sum of the rooms’ own totals (so it equals the sum of each member’s `GET /designs/:id` total)' }) total!: number;
  @ApiProperty({ description: 'Priced item and door/window lines over all rooms' }) itemCount!: number;
  @ApiProperty({ type: [HomeDesignRoomCostResponse], description: 'One entry per member design of the (requested) rooms, by member creation; a room without a member is omitted' }) rooms!: HomeDesignRoomCostResponse[];
  @ApiProperty({ ...OBJECTS, description: 'Vendors merged over the rooms {vendorId, vendorSlug, companyName, itemCount, subtotal, acceptsInquiries}, largest subtotal first' }) vendors!: Record<string, unknown>[];
  @ApiProperty({ ...OBJECTS, description: 'Product lines merged by product and variant {productId, name, variantName, vendorId, unitPrice, quantity, subtotal, roomIds}' }) lines!: Record<string, unknown>[];
  @ApiProperty({ ...OBJECTS, description: 'Finish lines merged by product, variant and target {target, productId, name, variantName, vendorId, unit, unitPrice, area, quantity, total, roomIds}; wall indexes stay in each room’s own cost' }) surfaceLines!: Record<string, unknown>[];
  @ApiProperty({ ...OBJECTS, description: 'Configured modules for a quote (no price), each with its roomId' }) configuredLines!: Record<string, unknown>[];
  @ApiProperty({ ...OBJECTS, description: 'Kitchen run quantities for a quote (no price, never in the total), each with its roomId' }) runLines!: Record<string, unknown>[];
  @ApiProperty({ type: [String] }) unpriced!: string[];
  @ApiPropertyOptional({
    type: 'object', additionalProperties: true,
    description:
      'PRO-V1-8: off-platform products merged over the rooms {lines: [{productId, name|null, quantity, unitPrice|null, total|null, roomIds}], subtotal, ' +
      'unpricedCount}. Never part of total, vendors, lines or itemCount; absent when no room has one.',
  })
  external?: Record<string, unknown>;
}

export class HomeDesignKeptResponse {
  @ApiProperty({ description: 'Design zones of the op’s family (floor / ceiling / wall zones) with their own finish' }) zones!: number;
  @ApiProperty({ description: 'Explicit per-wall finishes (default-wall op)' }) walls!: number;
  @ApiProperty({ description: 'Column / interior wall finishes (default-wall op)' }) structures!: number;
  @ApiProperty({ description: 'Per-wall baseboard overrides with their own style (baseboard op)' }) baseboardOverrides!: number;
}

export class HomeDesignApplyBlockResponse {
  @ApiProperty() code!: string;
  @ApiProperty() message!: string;
}

export class HomeDesignApplyPreviewRoomResponse {
  @ApiProperty({ format: 'uuid' }) roomId!: string;
  @ApiProperty({ format: 'uuid', nullable: true, description: 'The room’s member design; null when it has none' }) designId!: string | null;
  @ApiProperty({ description: 'The op would change the room’s value (false: it already holds it, nothing would be written)' }) changed!: boolean;
  @ApiProperty({ description: 'A member design would be created (only for a changed room without one)' }) created!: boolean;
  @ApiProperty({ type: () => HomeDesignKeptResponse }) kept!: HomeDesignKeptResponse;
  @ApiProperty({ type: () => HomeDesignApplyBlockResponse, nullable: true, description: 'Why the room cannot take the finish (the write would be 400 PLACEMENT_BLOCKED); null when it can' }) block!: HomeDesignApplyBlockResponse | null;
}

export class HomeDesignApplyRoomResponse {
  @ApiProperty({ format: 'uuid' }) roomId!: string;
  @ApiProperty({ format: 'uuid' }) designId!: string;
  @ApiProperty({ description: 'The design’s NEW version (the base version of an undo)' }) version!: number;
  @ApiProperty({ description: 'The member was created by this call (it had none); an undo restores its previous values, it does not delete it' }) created!: boolean;
  @ApiProperty({
    type: 'object',
    nullable: true,
    additionalProperties: true,
    description: 'The value the touched field had before (a `MaterialRef`, or the whole baseboard; `null` = the field was absent): send it back under `restore[roomId]` to undo.',
  })
  previous!: Record<string, unknown> | null;
  @ApiProperty({ description: 'Sum of `kept` (zone finishes, wall finishes, structure finishes, baseboard overrides that kept their own look)' }) zonesKept!: number;
  @ApiProperty({ type: () => HomeDesignKeptResponse, description: 'What the op left untouched in this room because it has its own finish' }) kept!: HomeDesignKeptResponse;
}

export class HomeDesignApplyResponse {
  @ApiProperty({ format: 'uuid' }) homeDesignId!: string;
  @ApiProperty({ enum: ['SET_FLOOR', 'SET_DEFAULT_WALL', 'SET_CEILING', 'SET_BASEBOARD'] }) op!: string;
  @ApiProperty({ type: [HomeDesignApplyRoomResponse], description: 'One entry per target room, by design id' }) rooms!: HomeDesignApplyRoomResponse[];
  @ApiProperty({ description: 'Zone finishes kept over all rooms (for the confirmation text)' }) zonesKept!: number;
  @ApiProperty({ type: [String], format: 'uuid', description: 'Target rooms whose value would not change: not written, no version bump, not in `rooms`, not part of an undo' }) unchanged!: string[];
  @ApiProperty({ description: 'true: nothing was written; see `preview`' }) dryRun!: boolean;
  @ApiPropertyOptional({ type: [HomeDesignApplyPreviewRoomResponse], description: 'dryRun only: one entry per target room' }) preview?: HomeDesignApplyPreviewRoomResponse[];
}
