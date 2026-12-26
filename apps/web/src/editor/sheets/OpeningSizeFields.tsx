import { useTranslation } from 'react-i18next';
import { type LengthUnit } from '@keyif/scene-engine';
import { type RoomOpening } from '@keyif/scene-schema';
import { LengthField } from '../../components/ui/LengthField';
import { useLengthUnit } from '../../lib/lengthUnit';
import { useSay } from '../../rooms/draw/useSay';

export type OpeningSizeField = 'width' | 'height' | 'offset' | 'sillHeight';
/** The limits of `validateOpeningResize`; whether it fits its wall is asked when the card is saved. */
const SIZE_M = { min: 0.3, max: 6 };

interface Props {
  type: RoomOpening['type'];
  inInteriorWall: boolean;
  /** Metres; null while the text is no good length. */
  value: (field: OpeningSizeField) => number | null;
  /** A product gives the width and the height. */
  fitted: boolean;
  wallLength: number;
  ceilingHeight: number;
  /** Another number fills the fields again, also over a text that was refused. */
  filled: number;
  onChange: (field: OpeningSizeField, metres: number | null) => void;
}

/** PRO-V2-14: size and place of a door or window in mm or cm, instead of the cm fields of its card. */
export function OpeningSizeFields({ type, inInteriorWall, value, fitted, wallLength, ceilingHeight, filled, onChange }: Props) {
  const { t } = useTranslation();
  const { unit } = useLengthUnit();
  const { say, region } = useSay();
  const field = (name: OpeningSizeField, label: string, limits: { min: number; max: number }, disabled = false) => (
    <LengthField
      key={`${name}-${filled}-${disabled}`}
      className="min-w-0"
      name={name}
      label={(shown: LengthUnit) => t(`editor.lengths.${label}`, { unit: shown })}
      value={value(name)}
      unit={unit}
      {...limits}
      disabled={disabled}
      onDraft={(metres) => onChange(name, metres)}
      onCommit={() => undefined}
      onSay={say}
    />
  );
  return (
    <div className="mt-2 grid grid-cols-2 items-start gap-2">
      {field('width', 'openingWidth', SIZE_M, fitted)}
      {field('height', 'openingHeight', SIZE_M, fitted)}
      {field('offset', inInteriorWall ? 'openingOffsetInterior' : 'openingOffset', { min: 0, max: wallLength })}
      {type === 'WINDOW' && field('sillHeight', 'openingSillHeight', { min: 0, max: ceilingHeight })}
      {region}
    </div>
  );
}
