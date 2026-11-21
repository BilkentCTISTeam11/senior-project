import { ApiProperty } from '@nestjs/swagger';
import { RoomResponse } from '../../../rooms/dto/room.response';
import { HomeDetailResponse } from '../../dto/home.response';
import type { CaptureHomeRoomView, CaptureLayoutView, CaptureSkippedView } from '../home-capture.service';

export class CaptureHomeRefResponse {
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class CaptureHomeRoomResponse implements CaptureHomeRoomView {
  @ApiProperty() homeId!: string;
  @ApiProperty() levelId!: string;
  @ApiProperty() spaceId!: string;
  @ApiProperty({ type: RoomResponse }) room!: RoomResponse;
  @ApiProperty({ type: CaptureHomeRefResponse }) home!: CaptureHomeRefResponse;
}

export class CaptureSkippedResponse implements CaptureSkippedView {
  @ApiProperty({ enum: ['connection', 'space'], enumName: 'CaptureSkippedKind', description: 'Clients must tolerate kinds added later' })
  kind!: CaptureSkippedView['kind'];
  @ApiProperty({ description: 'space: its captureKey; connection: "connections[<index in the body>]"' }) ref!: string;
  @ApiProperty({ enum: ['OPENING_IN_USE', 'OPENING_UNKNOWN', 'USER_EDITED', 'STAIR_FLOOR_HEIGHT'], enumName: 'CaptureSkippedCode', description: 'Clients must tolerate codes added later (log and ignore)' })
  code!: CaptureSkippedView['code'];
}

export class CaptureLayoutResponse extends HomeDetailResponse implements CaptureLayoutView {
  @ApiProperty({ type: [CaptureSkippedResponse], description: 'Entries not applied; the rest of the layout was' })
  skipped!: CaptureSkippedResponse[];
}
