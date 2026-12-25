import { formatLength, wallsOf, type LengthUnit } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Select } from '../../components/ui/Field';
import { LengthField } from '../../components/ui/LengthField';
import { MAX_WALL_M, MIN_WALL_M } from './limits';
import { usePress } from './usePress';

interface WallToolsProps {
  outline: readonly Vec2[];
  /** The chosen wall, 0-based. */
  wall: number;
  onWall: (wall: number) => void;
  unit: LengthUnit;
  /** A sentence in return refuses the length. */
  onLength: (wall: number, metres: number) => string | undefined;
  onRefused: (name: string, refused: boolean) => void;
  /** Adds the door or window that is chosen above the plan. */
  onAdd: (wall: number) => void;
}

/** PRO-V2-14: everything a wall of a closed outline needs, reachable by keyboard: choose it, type its length, put a door or window on it. */
export function WallTools({ outline, wall, onWall, unit, onLength, onRefused, onAdd }: WallToolsProps) {
  const { t, i18n } = useTranslation();
  const walls = wallsOf(outline);
  const add = usePress(() => onAdd(wall));
  const length = (metres: number) => formatLength(metres, unit, i18n.resolvedLanguage ?? 'tr');
  return (
    <div data-testid="wall-tools" className="space-y-3">
      <div className="grid grid-cols-2 items-start gap-3">
        <Select label={t('rooms.wallTools.wall')} value={wall} onChange={(event) => onWall(Number(event.target.value))}>
          {walls.map((w) => (
            <option key={w.index} value={w.index}>
              {t('rooms.wallTools.option', { wall: w.index + 1, length: length(w.length), unit })}
            </option>
          ))}
        </Select>
        <LengthField
          key={wall}
          name="wall"
          label={(shown) => t('rooms.lengths.wall', { unit: shown })}
          value={walls[wall]?.length ?? 0}
          unit={unit}
          min={MIN_WALL_M}
          max={MAX_WALL_M}
          onCommit={(metres) => onLength(wall, metres)}
          onRefused={onRefused}
        />
      </div>
      <Button type="button" size="sm" variant="secondary" className="h-11" {...add}>
        {t('rooms.wallTools.add')}
      </Button>
    </div>
  );
}
