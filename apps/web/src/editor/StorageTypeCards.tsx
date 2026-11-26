/**
 * CV3-09m (09m1) — the wardrobe type cards of step 2: a mini front drawing, the type's name, "Yakında" when the line has no template
 * for it. The drawings are simple placeholders (09m3 replaces them with the real thumbnails).
 */
import { useTranslation } from 'react-i18next';
import { CardRadios } from './StoragePresetCards';
import { WARDROBE_PRESETS, type StoragePresetKey } from './storage';

const C = { stroke: 'currentColor', strokeWidth: 2, fill: 'none', strokeLinejoin: 'round', strokeLinecap: 'round' } as const;

function TypeGlyph({ type }: { type: StoragePresetKey }) {
  return (
    <svg width="72" height="100" viewBox="0 0 72 100" className="text-ink-950" aria-hidden focusable="false">
      <rect x="6" y="4" width="60" height="88" rx="2" {...C} />
      {type === 'wardrobe-hinged' && (
        <>
          <line x1="36" y1="4" x2="36" y2="92" {...C} />
          <circle cx="31" cy="50" r="1.8" fill="currentColor" />
          <circle cx="41" cy="50" r="1.8" fill="currentColor" />
        </>
      )}
      {type === 'wardrobe-sliding' && (
        <>
          <rect x="6" y="4" width="34" height="88" {...C} opacity={0.7} />
          <rect x="32" y="4" width="34" height="88" {...C} fill="rgba(0,0,0,0.06)" />
          <path d="M14 46 l-5 0 m5 0 l-3 -3 m3 3 l-3 3" {...C} />
        </>
      )}
      {type === 'wardrobe-open' && (
        <>
          <line x1="12" y1="26" x2="60" y2="26" {...C} />
          <path d="M26 26 l-5 18 h10 z M46 26 l-5 18 h10 z" {...C} opacity={0.6} />
          <line x1="12" y1="62" x2="60" y2="62" {...C} />
          <line x1="12" y1="78" x2="60" y2="78" {...C} />
        </>
      )}
    </svg>
  );
}

export function StorageTypeCards({ value, available, onChange }: { value: StoragePresetKey; available: ReadonlySet<StoragePresetKey>; onChange: (p: StoragePresetKey) => void }) {
  const { t } = useTranslation();
  return (
    <CardRadios<StoragePresetKey>
      label={t('editor.storage.row.type')}
      value={value}
      onChange={onChange}
      testId="storage-type"
      cardTestId={(p) => `storage-type-${p}`}
      options={WARDROBE_PRESETS.map((p) => ({
        value: p,
        title: t(`editor.storage.type.${p}`),
        picture: <TypeGlyph type={p} />,
        disabled: available.has(p) ? null : t('editor.customDesign.soon'),
      }))}
    />
  );
}
