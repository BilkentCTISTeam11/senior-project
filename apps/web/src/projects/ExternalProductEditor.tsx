import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Field, Select } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { emptyForm, type ExternalProductForm, formOf, NAME_MAX, readForm, SUPPLIER_MAX } from './externalProductForm';
import { EXTERNAL_ANCHORS, EXTERNAL_KINDS, type ExternalAnchor, type ExternalKind, type ExternalProduct, useSaveExternalProduct } from './externalProducts.api';
import { PHOTO_TYPES, type PhotoJob, photoOk } from './useProductPhotos';

const SCOPE = 'projects.external';
/** The order of the fields on the screen, for the focus after a refused save. */
const FIELD_ORDER = ['name', 'width', 'depth', 'height', 'price', 'supplierName', 'link'] as const;

/** PRO-V1-8: adds or edits an off-platform product, on the project page and in the editor. */
export function ProductForm({ projectId, product, onSaved, onCancel }: {
  projectId: string;
  product: ExternalProduct | null;
  onSaved: (product: ExternalProduct, photo: File | 'remove' | null) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const save = useSaveExternalProduct(projectId);
  const [form, setForm] = useState<ExternalProductForm>(() => (product ? formOf(product) : emptyForm));
  const [photo, setPhoto] = useState<File | null>(null);
  const [badPhoto, setBadPhoto] = useState(false);
  const [dropPhoto, setDropPhoto] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);
  const [checked, setChecked] = useState(false);
  const { body, errors } = readForm(form);
  const set = (field: keyof ExternalProductForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [field]: e.target.value }));
  const input = (field: Exclude<keyof ExternalProductForm, 'kind' | 'anchor'>) => ({
    name: field,
    label: t(`${SCOPE}.fields.${field}`),
    value: form[field],
    onChange: set(field),
    error: checked && errors[field] ? t(`${SCOPE}.invalid.${field}`) : undefined,
  });
  const pick = (file: File | undefined) => {
    const bad = file !== undefined && !photoOk(file);
    setBadPhoto(bad);
    setPhoto(bad ? null : (file ?? null));
  };
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setChecked(true);
    const wrong = FIELD_ORDER.find((f) => errors[f]) ?? (badPhoto ? 'photo' : undefined);
    if (wrong) (e.currentTarget.elements.namedItem(wrong) as HTMLElement | null)?.focus();
    if (!body || badPhoto) return;
    save.mutate({ id: product?.id ?? null, body }, { onSuccess: (p) => onSaved(p, photo ?? (dropPhoto ? 'remove' : null)) });
  };
  const floorOnly = form.kind !== 'GENERAL';
  // The boxes in the designs take the new size, so a larger one may no longer fit where it stands.
  const grows = Boolean(product && body && (['width', 'depth', 'height'] as const).some((side) => body[side] > product[side]));

  return (
    <form className="space-y-3" onSubmit={submit} noValidate>
      <Field ref={first} {...input('name')} maxLength={NAME_MAX} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Select label={t(`${SCOPE}.fields.kind`)} value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value as ExternalKind }))}>
          {EXTERNAL_KINDS.map((k) => <option key={k} value={k}>{t(`${SCOPE}.kinds.${k}`)}</option>)}
        </Select>
        <Select
          label={t(`${SCOPE}.fields.anchor`)}
          value={floorOnly ? 'FLOOR' : form.anchor}
          disabled={floorOnly}
          onChange={(e) => setForm((f) => ({ ...f, anchor: e.target.value as ExternalAnchor }))}
        >
          {EXTERNAL_ANCHORS.map((a) => <option key={a} value={a}>{t(`${SCOPE}.anchors.${a}`)}</option>)}
        </Select>
      </div>
      <div className="grid grid-cols-3 items-end gap-3">
        <Field {...input('width')} inputMode="decimal" />
        <Field {...input('depth')} inputMode="decimal" />
        <Field {...input('height')} inputMode="decimal" />
      </div>
      {grows && <p role="status" className="text-xs text-warning-600">{t(`${SCOPE}.grows`)}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field {...input('price')} inputMode="decimal" />
        <Field {...input('supplierName')} maxLength={SUPPLIER_MAX} />
      </div>
      <p className="text-xs text-ink-500">{t(`${SCOPE}.privacy`)}</p>
      <Field {...input('link')} inputMode="url" />
      <div className="text-sm">
        <label className="block">
          <span className="mb-1 block font-medium text-ink-700">{t(`${SCOPE}.fields.photo`)}</span>
          <input type="file" name="photo" accept={PHOTO_TYPES.join(',')} aria-invalid={badPhoto || undefined} onChange={(e) => pick(e.target.files?.[0])} className="max-w-full" />
        </label>
        {badPhoto ? (
          <p role="alert" className="mt-1 text-danger-600">{t(`${SCOPE}.photoHint`)}</p>
        ) : (
          <p className="mt-1 text-xs text-ink-500">{t(`${SCOPE}.photoHint`)}</p>
        )}
        {product?.photoUrl && !photo && (
          <p className="mt-1 flex flex-wrap items-center gap-x-2">
            {dropPhoto && <span role="status">{t(`${SCOPE}.photoWillGo`)}</span>}
            <Button type="button" size="sm" variant="ghost" onClick={() => setDropPhoto((d) => !d)}>
              {t(dropPhoto ? `${SCOPE}.keepPhoto` : `${SCOPE}.removePhoto`)}
            </Button>
          </p>
        )}
      </div>
      {save.isError && <Alert tone="danger">{toErrorText(t, save.error, SCOPE)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
        <Button type="button" variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

/** The product is saved; this is about its photo only. */
export function PhotoNotice({ job, onRun, onClose }: { job: PhotoJob; onRun: (file: File | null) => void; onClose: () => void }) {
  const { t } = useTranslation();
  const picker = useRef<HTMLInputElement>(null);
  if (!job.failure) return <p role="status" className="mt-2 text-sm text-ink-500">{t(job.file ? `${SCOPE}.photoUploading` : `${SCOPE}.photoRemoving`)}</p>;
  return (
    <Alert tone="warning" className="mt-2">
      <p>{t(job.file ? `${SCOPE}.photoFailed` : `${SCOPE}.photoRemoveFailed`)} {job.failure.text}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {job.failure.retry && <Button size="sm" variant="secondary" onClick={() => onRun(job.file)}>{t('projects.retry')}</Button>}
        {!job.failure.retry && job.file && (
          <>
            <input
              ref={picker}
              type="file"
              accept={PHOTO_TYPES.join(',')}
              className="hidden"
              aria-label={t(`${SCOPE}.chooseAnother`)}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onRun(file);
              }}
            />
            <Button size="sm" variant="secondary" onClick={() => picker.current?.click()}>{t(`${SCOPE}.chooseAnother`)}</Button>
          </>
        )}
        <Button size="sm" variant="secondary" onClick={onClose}>{t(`${SCOPE}.closeNotice`)}</Button>
      </div>
    </Alert>
  );
}
