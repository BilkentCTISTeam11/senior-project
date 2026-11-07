import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRecessDepthInRange, parseMetres } from '../../lib/parseMetres';
import { Button } from '../ui/Button';

type Mode = 'inherit' | 'ordinary' | 'recessed';

export interface RecessAssetFields {
  id: string;
  updatedAt: string;
  recessDepth: number | null;
  recessShape: string | null;
  boundsHeight: number | null;
}

export interface RecessPayload {
  recessDepth: number | null;
  recessShape: 'RECTANGLE' | 'CIRCLE' | null;
  expectedUpdatedAt: string;
}

const modeOf = (depth: number | null): Mode => (depth === null ? 'inherit' : depth === 0 ? 'ordinary' : 'recessed');

/**
 * CV2-09a1 recess depth and shape of one model version (vendor while it waits for review, admin always):
 * null inherits the category default, 0 is explicitly ordinary, a positive depth recesses. Saving needs the
 * version's `updatedAt` so a stale form is refused by the API (409). The draft follows the server row until edited.
 */
export function AssetRecessControls({
  asset,
  editable,
  readOnlyReason = 'status',
  pending,
  error,
  saved,
  onSave,
  controlClassName = 'h-[42px] w-full rounded-[9px] border border-ink-200 bg-white px-3 text-sm text-ink-950 focus:outline-none focus:ring-2 focus:ring-copper-500/40',
}: {
  asset: RecessAssetFields;
  editable: boolean;
  /** Why the form is read-only: the version's status (admin-only) or the caller's account. */
  readOnlyReason?: 'status' | 'role';
  pending: boolean;
  error?: string | null;
  saved?: boolean;
  onSave: (payload: RecessPayload) => void;
  controlClassName?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const key = `${asset.id}:${asset.updatedAt}`;
  const server = {
    mode: modeOf(asset.recessDepth),
    depth: asset.recessDepth && asset.recessDepth > 0 ? String(asset.recessDepth) : '',
    rect: asset.recessShape === 'RECTANGLE',
    // CV2-04g: a circular flange (recessed ceiling spot); mutually exclusive with the rectangle.
    circle: asset.recessShape === 'CIRCLE',
  };
  const [draft, setDraft] = useState<(typeof server & { key: string; touched: boolean }) | undefined>();
  // The form follows the chosen version until it is edited.
  const form = draft && draft.key === key ? draft : { key, ...server, touched: false };
  const edit = (patch: Partial<typeof server> & { touched?: boolean }) => setDraft({ ...form, ...patch });

  const depth = form.mode === 'inherit' ? null : form.mode === 'ordinary' ? 0 : parseMetres(form.depth);
  const height = asset.boundsHeight;
  const depthInvalid =
    form.mode === 'recessed' &&
    (height === null || !(typeof depth === 'number' && isRecessDepthInRange(depth) && depth < height));
  const rectMissing = form.mode === 'recessed' && !form.rect && !form.circle;
  const valid = !depthInvalid && !rectMissing;
  // No complaint before the user has typed or left the field; the save button stays disabled meanwhile.
  const depthError = depthInvalid && (height === null || form.touched || form.depth !== '')
    ? height === null ? t('assetRecess.noBounds') : t('assetRecess.invalidDepth')
    : null;
  const rectError = rectMissing && form.depth !== '' ? t('assetRecess.needsRectangle') : null;
  const shape = form.rect ? 'RECTANGLE' : form.circle ? 'CIRCLE' : null;
  const dirty =
    depth !== asset.recessDepth ||
    shape !== (asset.recessShape === 'RECTANGLE' || asset.recessShape === 'CIRCLE' ? asset.recessShape : null);

  const summary =
    asset.recessDepth === null
      ? t('assetRecess.summary.inherit')
      : asset.recessDepth === 0
        ? t('assetRecess.summary.ordinary')
        : t(asset.recessShape === 'CIRCLE' ? 'assetRecess.summary.recessedCircle' : 'assetRecess.summary.recessed', { depth: asset.recessDepth });

  return (
    <div className="space-y-3" data-testid="asset-recess">
      <div>
        <h3 className="text-sm font-semibold text-ink-950">{t('assetRecess.title')}</h3>
        <p className="text-xs text-ink-500">{t('assetRecess.hint')}</p>
        <p className="mt-1 text-xs text-ink-700">{t('assetRecess.current', { value: summary })}</p>
      </div>
      {!editable ? (
        <p className="text-xs text-ink-500">{t(readOnlyReason === 'role' ? 'assetRecess.noPermission' : 'assetRecess.adminOnly')}</p>
      ) : (
        <>
          <div role="radiogroup" aria-label={t('assetRecess.title')} className="space-y-1.5 text-sm text-ink-700">
            {(['inherit', 'ordinary', 'recessed'] as const).map((mode) => (
              <label key={mode} className="flex items-center gap-2">
                <input type="radio" name={`${id}-mode`} value={mode} checked={form.mode === mode} disabled={pending} onChange={() => edit({ mode, touched: false })} />
                <span>{t(`assetRecess.${mode}`)}</span>
              </label>
            ))}
          </div>
          {form.mode === 'recessed' && (
            <div className="space-y-[7px]">
              <label htmlFor={`${id}-depth`} className="block text-xs font-semibold text-ink-700">
                {t('assetRecess.depth')}
              </label>
              <input
                id={`${id}-depth`}
                inputMode="decimal"
                value={form.depth}
                disabled={pending}
                aria-invalid={depthError ? true : undefined}
                aria-describedby={[height !== null ? `${id}-depth-hint` : '', depthError ? `${id}-depth-error` : ''].filter(Boolean).join(' ') || undefined}
                onChange={(e) => edit({ depth: e.target.value, touched: true })}
                onBlur={() => edit({ touched: true })}
                className={controlClassName}
              />
              {height !== null && <p id={`${id}-depth-hint`} className="text-xs text-ink-500">{t('assetRecess.boundsHint', { height: height.toFixed(3) })}</p>}
              <div aria-live="polite">{depthError && <p id={`${id}-depth-error`} className="text-xs text-danger-600">{depthError}</p>}</div>
            </div>
          )}
          <div>
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input
                type="checkbox"
                checked={form.rect}
                disabled={pending}
                aria-describedby={[`${id}-rect-hint`, rectError ? `${id}-rect-error` : ''].filter(Boolean).join(' ')}
                onChange={(e) => edit({ rect: e.target.checked, circle: e.target.checked ? false : form.circle })}
                className="mt-1"
              />
              <span>{t('assetRecess.rectangle')}</span>
            </label>
            <p id={`${id}-rect-hint`} className="ml-6 text-xs text-ink-500">{t('assetRecess.rectangleHint')}</p>
            <label className="mt-2 flex items-start gap-2 text-sm text-ink-700">
              <input
                type="checkbox"
                checked={form.circle}
                disabled={pending}
                aria-describedby={`${id}-circle-hint`}
                onChange={(e) => edit({ circle: e.target.checked, rect: e.target.checked ? false : form.rect })}
                className="mt-1"
              />
              <span>{t('assetRecess.circle')}</span>
            </label>
            <p id={`${id}-circle-hint`} className="ml-6 text-xs text-ink-500">{t('assetRecess.circleHint')}</p>
            <div aria-live="polite">{rectError && <p id={`${id}-rect-error`} className="ml-6 text-xs text-danger-600">{rectError}</p>}</div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-danger-600">
              {error}
            </p>
          )}
          {saved && !error && !dirty && (
            <p role="status" className="text-sm text-success-600">
              {t('assetRecess.saved')}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" size="sm" disabled={!dirty || pending} onClick={() => setDraft(undefined)}>
              {t('assetRecess.reset')}
            </Button>
            <Button
              size="sm"
              disabled={!valid || !dirty || pending}
              loading={pending}
              onClick={() => onSave({ recessDepth: depth, recessShape: shape, expectedUpdatedAt: asset.updatedAt })}
            >
              {t('common.save')}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
