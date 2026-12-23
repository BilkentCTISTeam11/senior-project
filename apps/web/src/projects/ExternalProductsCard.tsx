import { ExternalLink, ImageOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../api/client';
import { useMe } from '../auth/auth.api';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, Select } from '../components/ui/Field';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import { emptyForm, type ExternalProductForm, formOf, NAME_MAX, readForm, SUPPLIER_MAX, toCm, webLink } from './externalProductForm';
import {
  EXTERNAL_ANCHORS,
  EXTERNAL_KINDS,
  type ExternalAnchor,
  type ExternalKind,
  type ExternalProduct,
  useDeleteExternalPhoto,
  useDeleteExternalProduct,
  useExternalProducts,
  useSaveExternalProduct,
  useUploadExternalPhoto,
} from './externalProducts.api';
import type { ProjectDetail } from './projects.api';

const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const SCOPE = 'projects.external';
/** The order of the fields on the screen, for the focus after a refused save. */
const FIELD_ORDER = ['name', 'width', 'depth', 'height', 'price', 'supplierName', 'link'] as const;

const photoOk = (file: File) => PHOTO_TYPES.includes(file.type) && file.size <= MAX_PHOTO_BYTES;
/** The same request may succeed later; anything else the server refused stays refused. */
const mayRetry = (error: unknown) => !isApiError(error) || error.statusCode >= 500 || error.statusCode === 429;

/** What happens to a photo after its product was saved. `file` null: the photo is being removed. */
interface PhotoJob {
  file: File | null;
  failure: { text: string; retry: boolean } | null;
}

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): products the designer buys outside Renoda. While the feature is off
 * the card appears only when the project already holds some, and only offers deleting them.
 */
export function ExternalProductsCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const editable = project.features?.externalProducts === true;
  const me = useMe();
  const list = useExternalProducts(project.id, project.features !== undefined);
  const upload = useUploadExternalPhoto(project.id);
  const removePhoto = useDeleteExternalPhoto(project.id);
  // When the plan cannot be read the button stays: the server decides, and its refusal has a text.
  const mayAdd = me.data ? me.data.entitlements.proTools === true : me.isError;
  /** The product in the form: 'new', an id, or none. */
  const [open, setOpen] = useState<string | null>(null);
  const [photos, setPhotos] = useState<Record<string, PhotoJob>>({});
  const root = useRef<HTMLDivElement>(null);
  /** Which button gets the focus back when the form closes. */
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null || returnTo.current === null) return;
    root.current?.querySelector<HTMLElement>(`[data-opens="${returnTo.current}"]`)?.focus();
    returnTo.current = null;
  }, [open]);
  // While the feature is off the card is about stored products: shown when there are some, or when the list failed and there may be.
  if (!project.features || (!editable && !list.data?.length && !list.isError)) return null;

  const dropPhotoJob = (id: string) => setPhotos(({ [id]: _done, ...rest }) => rest);
  const failPhoto = (id: string, file: File | null, text: string, retry: boolean) => setPhotos((p) => ({ ...p, [id]: { file, failure: { text, retry } } }));
  const runPhoto = async (id: string, file: File | null) => {
    if (file && !photoOk(file)) return failPhoto(id, file, t(`${SCOPE}.photoHint`), false);
    setPhotos((p) => ({ ...p, [id]: { file, failure: null } }));
    try {
      await (file ? upload.mutateAsync({ id, file }) : removePhoto.mutateAsync(id));
      dropPhotoJob(id);
    } catch (error) {
      failPhoto(id, file, toErrorText(t, error, SCOPE), mayRetry(error));
    }
  };
  const close = (focus: string) => {
    returnTo.current = focus;
    setOpen(null);
  };
  const saved = (product: ExternalProduct, photo: File | 'remove' | null) => {
    close(product.id);
    showToast(t('projects.saved'));
    if (photo) void runPhoto(product.id, photo === 'remove' ? null : photo);
  };
  const form = (product: ExternalProduct | null) => (
    <ProductForm key={product?.id ?? 'new'} projectId={project.id} product={product} onSaved={saved} onCancel={() => close(product?.id ?? 'new')} />
  );

  return (
    <Card className="p-4" data-testid="project-external-products">
      <div ref={root} role="group" aria-label={t(`${SCOPE}.title`)} tabIndex={-1} className="outline-none">
        <SectionLabel>{t(`${SCOPE}.title`)}</SectionLabel>
        <p className="mt-1 text-sm text-ink-500">{t(editable ? `${SCOPE}.hint` : `${SCOPE}.off`)}</p>
        {list.isPending && <p className="mt-3 text-sm text-ink-500">{t('common.loading')}</p>}
        {list.isError && (
          <Alert tone="danger" className="mt-3">
            {t(`${SCOPE}.loadFailed`)}
            <Button size="sm" variant="secondary" className="ml-2" onClick={() => void list.refetch()}>{t('projects.retry')}</Button>
          </Alert>
        )}
        {list.data?.length === 0 && open !== 'new' && <p className="mt-3 text-sm text-ink-500">{t(`${SCOPE}.empty`)}</p>}
        {list.data && list.data.length > 0 && (
          <ul className="mt-3 divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white">
            {list.data.map((p) => (
              <li key={p.id} className="p-3" data-testid={`external-product-${p.id}`}>
                {open === p.id ? form(p) : <ProductRow projectId={project.id} product={p} onEdit={editable ? () => setOpen(p.id) : null} onDeleted={() => root.current?.focus()} />}
                {photos[p.id] && open !== p.id && (
                  <PhotoNotice job={photos[p.id]!} onRun={(file) => void runPhoto(p.id, file)} onClose={() => dropPhotoJob(p.id)} />
                )}
              </li>
            ))}
          </ul>
        )}
        {editable && open === 'new' && <div className="mt-3 rounded-xl border border-ink-200 bg-white p-3">{form(null)}</div>}
        {editable && open !== 'new' && !list.isPending && mayAdd && (
          <Button variant="secondary" className="mt-3" data-opens="new" onClick={() => setOpen('new')}>
            <Plus className="size-4" aria-hidden />
            {t(`${SCOPE}.add`)}
          </Button>
        )}
        {editable && me.data?.entitlements.proTools === false && (
          <p className="mt-3 text-sm text-ink-500">
            {t(`${SCOPE}.errors.FEATURE_NOT_IN_PLAN`)} <Link to="/plans" className="underline">{t('projects.seePlans')}</Link>
          </p>
        )}
      </div>
    </Card>
  );
}

/** The product is saved; this is about its photo only. */
function PhotoNotice({ job, onRun, onClose }: { job: PhotoJob; onRun: (file: File | null) => void; onClose: () => void }) {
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

function ProductRow({ projectId, product: p, onEdit, onDeleted }: {
  projectId: string;
  product: ExternalProduct;
  onEdit: (() => void) | null;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation();
  const remove = useDeleteExternalProduct(projectId);
  const [confirming, setConfirming] = useState(false);
  const bin = useRef<HTMLButtonElement>(null);
  // `mutateAsync`: the callbacks of `mutate` do not run once the row is gone.
  const erase = () => void remove.mutateAsync(p.id).then(onDeleted, () => undefined);
  const keep = () => {
    setConfirming(false);
    bin.current?.focus();
  };
  const link = webLink(p.link);
  const cm = (v: number) => toCm(v).toLocaleString(i18n.language);
  return (
    <>
      <div className="flex items-start gap-3">
        {p.photoUrl ? (
          <img src={p.photoUrl} alt="" loading="lazy" className="size-16 shrink-0 rounded-lg border border-ink-200 object-cover" />
        ) : (
          <span className="flex size-16 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-300">
            <ImageOff className="size-5" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1 text-sm">
          <p className="break-words font-semibold">{p.name}</p>
          <p className="text-ink-500">{t(`${SCOPE}.size`, { width: cm(p.width), depth: cm(p.depth), height: cm(p.height) })}</p>
          <p>{p.price === null ? <span className="text-ink-500">{t(`${SCOPE}.noPrice`)}</span> : formatPrice(p.price)}</p>
          {(p.supplierName || link) && (
            <p className="flex flex-wrap gap-x-2 text-ink-500">
              {p.supplierName && <span className="break-words">{p.supplierName}</span>}
              {link && (
                <a href={link} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex min-w-0 items-center gap-1 text-emerald-600 hover:underline">
                  <span className="truncate">{p.linkHost}</span>
                  <ExternalLink className="size-3.5 shrink-0" aria-hidden />
                </a>
              )}
            </p>
          )}
        </div>
        <div className="flex shrink-0">
          {onEdit && (
            <Button size="sm" variant="ghost" data-opens={p.id} aria-label={t(`${SCOPE}.editNamed`, { name: p.name })} onClick={onEdit}>
              <Pencil className="size-4" aria-hidden />
            </Button>
          )}
          <Button size="sm" variant="ghost" ref={bin} aria-label={t(`${SCOPE}.deleteNamed`, { name: p.name })} onClick={() => setConfirming(true)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
      {confirming && (
        <Alert tone="danger" className="mt-2">
          <p>{t(`${SCOPE}.deleteConfirm`, { name: p.name })}</p>
          {remove.isError && <p className="mt-1 font-semibold">{toErrorText(t, remove.error, SCOPE)}</p>}
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" loading={remove.isPending} onClick={erase}>{t('common.delete')}</Button>
            <Button size="sm" variant="secondary" onClick={keep}>{t('common.cancel')}</Button>
          </div>
        </Alert>
      )}
    </>
  );
}

function ProductForm({ projectId, product, onSaved, onCancel }: {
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
