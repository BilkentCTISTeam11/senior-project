import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { Field, Select } from '../components/ui/Field';
import { CATEGORY_WASTE_DEFAULTS } from '@keyif/scene-engine';
import { type SurfaceSpec, useUploadSurfaceTexture, useDeleteSurfaceTexture } from './products.api';
/** CV2-18: field-level problems of the waste override and the pack size (same ranges as the API; at most 2 decimals for the pack). */
export function surfaceWasteProblems(value: Pick<SurfaceSpec, 'priceUnit' | 'wastePct' | 'packM2'>): {
  wastePct?: 'wasteRange';
  packM2?: 'packRange';
} {
  if (value.priceUnit !== 'M2') return {};
  const out: { wastePct?: 'wasteRange'; packM2?: 'packRange' } = {};
  const w = value.wastePct;
  if (w != null && !(Number.isFinite(w) && w >= 0 && w <= 30)) out.wastePct = 'wasteRange';
  const p = value.packM2;
  if (p != null && !(Number.isFinite(p) && p >= 0.1 && p <= 50 && Math.abs(p * 100 - Math.round(p * 100)) < 1e-9))
    out.packM2 = 'packRange';
  return out;
}
export function SurfaceSpecFields({
  value,
  onChange,
  productId,
  textures,
  categorySlug,
}: {
  value: SurfaceSpec;
  onChange: (v: SurfaceSpec) => void;
  productId?: string;
  textures?: SurfaceSpec | null;
  /** CV2-18: the product's category, to show its default waste in the placeholder. */
  categorySlug?: string;
}) {
  const { t } = useTranslation();
  const upload = useUploadSurfaceTexture();
  const remove = useDeleteSurfaceTexture();
  const [error, setError] = useState('');
  const problems = surfaceWasteProblems(value);
  const set = (patch: Partial<SurfaceSpec>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <fieldset>
        <legend>{t('surfaceProducts.targets')}</legend>
        {(['FLOOR', 'WALL', 'CEILING'] as const).map((target) => (
          <label className="mr-4 inline-flex gap-2" key={target}>
            <input
              type="checkbox"
              checked={value.targets.includes(target)}
              onChange={(e) =>
                set({
                  targets: e.target.checked
                    ? [...value.targets, target]
                    : value.targets.filter((v) => v !== target),
                })
              }
            />
            {t(`surfaceProducts.${target}`)}
          </label>
        ))}
      </fieldset>
      <Select
        label={t('surfaceProducts.priceUnit')}
        value={value.priceUnit}
        onChange={(e) =>
          set(
            e.target.value === 'LITRE'
              ? { priceUnit: 'LITRE', paintHex: '#ffffff', coverageM2PerLitre: 10, coats: 2 }
              : { priceUnit: 'M2', paintHex: undefined, coverageM2PerLitre: undefined, wastePct: null, packM2: null },
          )
        }
      >
        <option value="M2">m²</option>
        <option value="LITRE">{t('surfaceProducts.litre')}</option>
      </Select>
      {(['repeatWidth', 'repeatHeight'] as const).map((k) => (
        <Field
          key={k}
          label={t(`surfaceProducts.${k}`)}
          type="number"
          min={5}
          max={500}
          step={1}
          value={value[k] * 100}
          onChange={(e) => set({ [k]: Number(e.target.value) / 100 })}
        />
      ))}
      {value.priceUnit === 'LITRE' ? (
        <>
          <Field
            label={t('surfaceProducts.paintHex')}
            type="color"
            value={value.paintHex ?? '#ffffff'}
            onChange={(e) => set({ paintHex: e.target.value })}
          />
          <Field
            label={t('surfaceProducts.paintCode')}
            maxLength={40}
            value={value.paintCode ?? ''}
            onChange={(e) => set({ paintCode: e.target.value })}
          />
          <Field
            label={t('surfaceProducts.coverage')}
            type="number"
            min={1}
            max={30}
            value={value.coverageM2PerLitre ?? 10}
            onChange={(e) => set({ coverageM2PerLitre: Number(e.target.value) })}
          />
          <Field
            label={t('surfaceProducts.coats')}
            type="number"
            min={1}
            max={3}
            value={value.coats ?? 2}
            onChange={(e) => set({ coats: Number(e.target.value) })}
          />
        </>
      ) : (
        (['color', 'normal', 'roughness'] as const).map((slot) => {
          const url = textures?.[`${slot}MapUrl`];
          return (
            <div key={slot}>
              {url && (
                <img
                  className="h-24 w-24 object-cover"
                  src={url}
                  alt={t(`surfaceProducts.${slot}`)}
                />
              )}
              <Field
                label={t(`surfaceProducts.${slot}`)}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                disabled={!productId || upload.isPending}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file && productId) {
                    setError('');
                    void upload
                      .mutateAsync({ id: productId, slot, file })
                      .catch(() => setError(t('surfaceProducts.uploadError')));
                  }
                }}
              />
              {url && (
                <button
                  type="button"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (productId)
                      void remove
                        .mutateAsync({ id: productId, slot })
                        .catch(() => setError(t('surfaceProducts.uploadError')));
                  }}
                >
                  {t('surfaceProducts.remove')}
                </button>
              )}
            </div>
          );
        })
      )}
      {value.priceUnit === 'M2' && (
        <>
          <Field
            label={t('surfaceProducts.wastePct')}
            type="number"
            step={0.01}
            error={problems.wastePct ? t('surfaceProducts.wasteRange') : undefined}
            placeholder={
              categorySlug && CATEGORY_WASTE_DEFAULTS[categorySlug] !== undefined
                ? t('surfaceProducts.wasteDefault', { pct: CATEGORY_WASTE_DEFAULTS[categorySlug] })
                : undefined
            }
            value={value.wastePct ?? ''}
            onChange={(e) => set({ wastePct: e.target.value === '' ? null : Number(e.target.value) })}
          />
          <Field
            label={t('surfaceProducts.packM2')}
            type="number"
            step={0.01}
            error={problems.packM2 ? t('surfaceProducts.packRange') : undefined}
            value={value.packM2 ?? ''}
            onChange={(e) => set({ packM2: e.target.value === '' ? null : Number(e.target.value) })}
          />
        </>
      )}
      {!productId && value.priceUnit === 'M2' && <p>{t('surfaceProducts.saveFirst')}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
