import { useTranslation } from 'react-i18next';
import { type LengthUnitChoice } from '../../lib/lengthUnit';
import { Chip } from './Chip';

/** PRO-V2-14: "mm | cm", for Pro accounts only; for everybody else there is nothing to choose. */
export function LengthUnitSwitch({ choice }: { choice: LengthUnitChoice }) {
  const { t } = useTranslation();
  if (!choice.canChoose) return null;
  return (
    <div role="group" aria-label={t('lengthField.unit')} className="flex gap-2">
      {(['mm', 'cm'] as const).map((unit) => (
        <Chip key={unit} active={choice.unit === unit} className="h-11 min-w-11 justify-center" onClick={() => choice.setUnit(unit)}>
          {unit}
        </Chip>
      ))}
    </div>
  );
}
