import { BullModule } from '@nestjs/bullmq';
import { ROOM_MATCH_QUEUE } from '@keyif/jobs';
import { Module } from '@nestjs/common';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { DetectorAccountGate } from './detector-account-gate';
import { DetectorModelController } from './detector-model.controller';
import { DetectorModelService } from './detector-model.service';
import { GeneratedModelsPurge } from './generated-models-purge';
import { ObjectCropsController } from './object-crops.controller';
import { ObjectCropsService } from './object-crops.service';
import { RoomMatchController } from './room-match/room-match.controller';
import { RoomMatchEnqueuer } from './room-match/room-match-enqueuer';
import { RoomMatchService } from './room-match/room-match.service';

/** M9-1a/1b3: capture-side services that are not room documents (the detector model download, object crops, the M9-4 matcher queue and read route). */
@Module({
  imports: [ConsentPolicyModule, BullModule.registerQueue({ name: ROOM_MATCH_QUEUE })],
  controllers: [DetectorModelController, ObjectCropsController, RoomMatchController],
  providers: [DetectorModelService, DetectorAccountGate, ObjectCropsService, GeneratedModelsPurge, RoomMatchEnqueuer, RoomMatchService],
  // Rooms purge crops and generated models on delete; the admin feature route and CAPTURE withdrawal purge them too.
  // M9-4: rooms queue the matcher after a save through RoomMatchEnqueuer (a no-op unless ROOM_MATCH_ENABLED).
  exports: [ObjectCropsService, DetectorAccountGate, RoomMatchEnqueuer],
})
export class CaptureModule {}
