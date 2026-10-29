import { useTranslation } from 'react-i18next';
import { Select } from '../components/ui/Field';
import { type OpeningSpec } from './products.api';
export function OpeningSpecFields({
  value,
  onChange,
}: {
  value: OpeningSpec;
  onChange: (v: OpeningSpec) => void;
}) {
  const { t } = useTranslation();
  return (
    <div>
      <Select
        label={t('surfaceProducts.operation')}
        value={value.operation}
        onChange={(e) =>
          onChange({ ...value, operation: e.target.value as OpeningSpec['operation'] })
        }
      >
        {(['SINGLE_LEAF', 'DOUBLE_LEAF', 'SLIDING', 'FIXED', 'TILT_TURN'] as const).map((op) => (
          <option key={op} value={op}>
            {t(`surfaceProducts.${op}`)}
          </option>
        ))}
      </Select>
      <p className="mt-2 text-sm text-ink-500">{t('surfaceProducts.frameNote')}</p>
    </div>
  );
}
