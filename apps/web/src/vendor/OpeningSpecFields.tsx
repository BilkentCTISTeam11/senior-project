import { useTranslation } from 'react-i18next';
import { Field, Select } from '../components/ui/Field';
import { type OpeningSpec } from './products.api';

/** CV2-16d0c: where a field-level problem of an opening spec is shown, and which Turkish text it gets. */
export type OpeningSpecProblem =
  | 'POSITIVE'
  | 'CLEAR_EXCEEDS_OUTER'
  | 'SILL_RANGE'
  | 'DOOR_SILL_ZERO'
  | 'SLIDE_DEPTH_RANGE'
  | 'SLIDING_ONLY';
export type OpeningSpecField = 'clearWidth' | 'clearHeight' | 'sillHeight' | 'slideDepth' | 'stackHint';

const cm = (metres: number | null | undefined): string => (metres == null ? '' : String(Math.round(metres * 10000) / 100));
const metres = (text: string): number | null => (text === '' ? null : Math.round(Number(text) * 100) / 10000);

/**
 * CV2-16d0c: the field-level rules of the five opening columns, the same as the API's (`openingSpecProblem` and the DTO bounds), so the
 * vendor sees them next to the field. `outer` is the product's frame-inclusive size in metres (null while unknown or invalid).
 */
export function openingSpecProblems(
  spec: OpeningSpec,
  outer: { width: number | null; height: number | null },
): Partial<Record<OpeningSpecField, OpeningSpecProblem>> {
  const out: Partial<Record<OpeningSpecField, OpeningSpecProblem>> = {};
  const clear = (field: 'clearWidth' | 'clearHeight', limit: number | null) => {
    const v = spec[field];
    if (v == null) return;
    if (!Number.isFinite(v) || v <= 0 || v > 10) out[field] = 'POSITIVE';
    else if (limit != null && v > limit + 1e-9) out[field] = 'CLEAR_EXCEEDS_OUTER';
  };
  clear('clearWidth', outer.width);
  clear('clearHeight', outer.height);
  const sill = spec.sillHeight;
  if (sill != null) {
    if (!Number.isFinite(sill) || sill < 0 || sill > 10) out.sillHeight = 'SILL_RANGE';
    else if (spec.openingType === 'DOOR' && sill !== 0) out.sillHeight = 'DOOR_SILL_ZERO';
  }
  const sliding = spec.operation === 'SLIDING';
  if (spec.slideDepth != null) {
    if (!sliding) out.slideDepth = 'SLIDING_ONLY';
    else if (!Number.isFinite(spec.slideDepth) || spec.slideDepth <= 0 || spec.slideDepth > 0.3 + 1e-9) out.slideDepth = 'SLIDE_DEPTH_RANGE';
  }
  if (spec.stackHint != null && !sliding) out.stackHint = 'SLIDING_ONLY';
  return out;
}

/**
 * CV2-16g1b-1a-i: the body a vendor may send for an opening spec. The form is hydrated from the API row, which also carries `productId`
 * and the importer-only `slideMode`; the API refuses both from a vendor (forbidNonWhitelisted), so only the seven vendor fields go out.
 * A null clears a column and is kept; the importer's `slideMode` is never sent back.
 */
export function openingSpecBody(spec: OpeningSpec): OpeningSpec {
  const { openingType, operation, clearWidth, clearHeight, sillHeight, slideDepth, stackHint } = spec;
  return {
    openingType,
    operation,
    ...(clearWidth !== undefined ? { clearWidth } : {}),
    ...(clearHeight !== undefined ? { clearHeight } : {}),
    ...(sillHeight !== undefined ? { sillHeight } : {}),
    ...(slideDepth !== undefined ? { slideDepth } : {}),
    ...(stackHint !== undefined ? { stackHint } : {}),
  };
}

export function OpeningSpecFields({
  value,
  onChange,
  outer = { width: null, height: null },
}: {
  value: OpeningSpec;
  onChange: (v: OpeningSpec) => void;
  /** The product's outer size in metres, for "net ölçü dış ölçüden büyük olamaz". */
  outer?: { width: number | null; height: number | null };
}) {
  const { t } = useTranslation();
  const problems = openingSpecProblems(value, outer);
  const error = (field: OpeningSpecField) => (problems[field] ? t(`surfaceProducts.openingProblem.${problems[field]}`) : undefined);
  const number = (field: 'clearWidth' | 'clearHeight' | 'sillHeight' | 'slideDepth') => (
    <Field
      label={t(`surfaceProducts.opening.${field}`)}
      type="number"
      inputMode="decimal"
      step={0.1}
      min={0}
      value={cm(value[field])}
      error={error(field)}
      onChange={(e) => onChange({ ...value, [field]: metres(e.target.value) })}
    />
  );
  const sliding = value.operation === 'SLIDING';
  return (
    <div className="space-y-4">
      <Select
        label={t('surfaceProducts.operation')}
        value={value.operation}
        onChange={(e) => {
          const operation = e.target.value as OpeningSpec['operation'];
          // The track depth and the stack side exist only for a sliding product; leaving "Sürgülü" clears them.
          onChange(operation === 'SLIDING' ? { ...value, operation } : { ...value, operation, slideDepth: null, stackHint: null });
        }}
      >
        {(['SINGLE_LEAF', 'DOUBLE_LEAF', 'SLIDING', 'FIXED', 'TILT_TURN'] as const).map((op) => (
          <option key={op} value={op}>
            {t(`surfaceProducts.${op}`)}
          </option>
        ))}
      </Select>
      <p className="text-sm text-ink-500">{t('surfaceProducts.frameNote')}</p>
      <div className="grid gap-4 md:grid-cols-2">
        {number('clearWidth')}
        {number('clearHeight')}
        {number('sillHeight')}
        {sliding && number('slideDepth')}
        {sliding && (
          <Select
            label={t('surfaceProducts.opening.stackHint')}
            value={value.stackHint ?? ''}
            error={error('stackHint')}
            onChange={(e) => onChange({ ...value, stackHint: (e.target.value || null) as OpeningSpec['stackHint'] })}
          >
            <option value="">{t('surfaceProducts.opening.stackNone')}</option>
            <option value="LEFT">{t('surfaceProducts.opening.stackLeft')}</option>
            <option value="RIGHT">{t('surfaceProducts.opening.stackRight')}</option>
          </Select>
        )}
      </div>
      <p className="text-sm text-ink-500">{t('surfaceProducts.opening.note')}</p>
    </div>
  );
}
