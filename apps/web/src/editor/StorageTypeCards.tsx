/**
 * CV3-09m (09m1) — the wardrobe type cards of step 2: a mini front drawing, the type's name, "Yakında" when the line has no template
 * for it. The pictures are `TypePicture` (09m3).
 */
import { useTranslation } from 'react-i18next';
import { CardRadios } from './StoragePresetCards';
import { TypePicture } from './StoragePictures';
import { WARDROBE_PRESETS, type StoragePresetKey } from './storage';

export function StorageTypeCards({ value, available, onChange }: { value: StoragePresetKey; available: ReadonlySet<StoragePresetKey>; onChange: (p: StoragePresetKey) => void }) {
  const { t } = useTranslation();
  return (
    <CardRadios<StoragePresetKey>
      label={t('editor.storage.row.type')}
      value={value}
      onChange={onChange}
      testId="storage-type"
      compact
      cardTestId={(p) => `storage-type-${p}`}
      options={WARDROBE_PRESETS.map((p) => ({
        value: p,
        title: t(`editor.storage.type.${p}`),
        picture: <TypePicture type={p} />,
        disabled: available.has(p) ? null : t('editor.customDesign.soon'),
      }))}
    />
  );
}
