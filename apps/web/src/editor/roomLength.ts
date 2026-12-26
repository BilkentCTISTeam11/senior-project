import { mmOf, type LengthUnit } from '@keyif/scene-engine';
import { useLengthUnit } from '../lib/lengthUnit';
import { formatCm } from './measure';

/** PRO-V2-14: how a length of the room (walls, ceiling, spacing, doors and windows) stands on a label. Products are always in cm (`formatDims`). */
export function useRoomLength(): { unit: LengthUnit; text: (metres: number) => string } {
  const { unit } = useLengthUnit();
  return { unit, text: unit === 'mm' ? (metres) => `${mmOf(metres)} mm` : formatCm };
}
