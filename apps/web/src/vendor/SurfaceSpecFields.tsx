import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { Field, Select } from '../components/ui/Field';
import { type SurfaceSpec, useUploadSurfaceTexture, useDeleteSurfaceTexture } from './products.api';
export function SurfaceSpecFields({
  value,
  onChange,
  productId,
  textures,
}: {
  value: SurfaceSpec;
  onChange: (v: SurfaceSpec) => void;
  productId?: string;
  textures?: SurfaceSpec | null;
}) {
  const { t } = useTranslation();
  const upload = useUploadSurfaceTexture();
  const remove = useDeleteSurfaceTexture();
  const [error, setError] = useState('');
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
              : { priceUnit: 'M2', paintHex: undefined, coverageM2PerLitre: undefined },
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
      {!productId && value.priceUnit === 'M2' && <p>{t('surfaceProducts.saveFirst')}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
