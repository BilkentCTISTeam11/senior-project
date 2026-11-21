import { useTranslation } from 'react-i18next';
import { Select } from '../components/ui/Field';
import { CURTAIN_TYPES, type CurtainType } from './products.api';

/**
 * CV2-21 21a0: "Perde türü" of a curtain (perde) listing: Tül (SHEER), Fon (DRAPE) or Karartma (BLACKOUT). Shown only for the perde leaf
 * (the vendor form decides); the empty choice means "not set" (a draft may stay untyped, publishing needs a type).
 */
export function CurtainTypeField({
  value,
  onChange,
  error,
}: {
  value: CurtainType | '';
  onChange: (value: CurtainType | '') => void;
  error?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      <Select
        label={t('vendorProducts.curtain.label')}
        value={value}
        error={error}
        onChange={(e) => onChange(e.target.value as CurtainType | '')}
      >
        <option value="">{t('vendorProducts.curtain.placeholder')}</option>
        {CURTAIN_TYPES.map((type) => (
          <option key={type} value={type}>
            {t(`vendorProducts.curtain.${type}`)}
          </option>
        ))}
      </Select>
      <p className="text-sm text-ink-500">{t('vendorProducts.curtain.help')}</p>
    </div>
  );
}
