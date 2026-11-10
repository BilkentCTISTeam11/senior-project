import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DETECTOR_COMPUTE_UNITS } from '../detector-registry';

/** M9-1a §5: the active detector model, pinned by version and sha256, with a short-lived private download link. */
export class DetectorModelResponse {
  @ApiProperty({ example: 'm42-2026-10-30', pattern: '^[a-z0-9][a-z0-9.-]{0,63}$' }) version!: string;
  @ApiProperty({ description: 'sha256 of the archive (lower-case hex); the phone verifies it before unpacking.', pattern: '^[0-9a-f]{64}$' })
  sha256!: string;
  @ApiProperty({ type: 'integer', description: 'Exact archive size in bytes (at most 64 MB).' }) bytes!: number;
  @ApiProperty({ description: "sha256 of the model's label order; the phone compares it with the model metadata.", pattern: '^[0-9a-f]{64}$' })
  classOrderSha256!: string;
  @ApiPropertyOptional({
    enum: DETECTOR_COMPUTE_UNITS,
    description:
      'Core ML compute units this model must be loaded with (M9-1g). Absent: the phone default (`all`). A model that fails parity on the Neural Engine says `cpuAndGPU`.',
  })
  computeUnits?: (typeof DETECTOR_COMPUTE_UNITS)[number];
  @ApiProperty({ description: 'Presigned GET of the Apple Archive (.aar), valid until expiresAt (at most 300 s).' }) url!: string;
  @ApiProperty({ type: String, format: 'date-time' }) expiresAt!: string;
}
