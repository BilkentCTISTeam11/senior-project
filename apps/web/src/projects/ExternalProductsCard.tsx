import { ExternalLink, ImageOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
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

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): products the designer buys outside Renoda. While the feature is off
 * the card appears only when the project already holds some, and only offers deleting them.
 */
export function ExternalProductsCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const editable = project.features?.externalProducts === true;
  const list = useExternalProducts(project.id, project.features !== undefined);
  const upload = useUploadExternalPhoto(project.id);
  /** The product in the form: 'new', an id, or none. */
  const [open, setOpen] = useState<string | null>(null);
  /** Photos that did not reach the server; the products themselves are saved. */
  const [failed, setFailed] = useState<Record<string, File>>({});
  if (!project.features || (!editable && !list.data?.length)) return null;

  const sendPhoto = async (id: string, file: File) => {
    try {
      await upload.mutateAsync({ id, file });
      setFailed(({ [id]: _sent, ...rest }) => rest);
    } catch {
      setFailed((f) => ({ ...f, [id]: file }));
    }
  };
  const saved = async (product: ExternalProduct, photo: File | null) => {
    setOpen(null);
    showToast(t('projects.saved'));
    if (photo) await sendPhoto(product.id, photo);
  };
  const form = (product: ExternalProduct | null) => (
    <ProductForm key={product?.id ?? 'new'} projectId={project.id} product={product} onSaved={saved} onCancel={() => setOpen(null)} />
  );

  return (
    <Card className="p-4" data-testid="project-external-products">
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
              {open === p.id ? form(p) : <ProductRow projectId={project.id} product={p} onEdit={editable ? () => setOpen(p.id) : null} />}
              {failed[p.id] && open !== p.id && (
                <Alert tone="warning" className="mt-2">
                  {t(`${SCOPE}.photoFailed`)}
                  <Button size="sm" variant="secondary" className="ml-2" loading={upload.isPending} onClick={() => void sendPhoto(p.id, failed[p.id]!)}>
                    {t('projects.retry')}
                  </Button>
                </Alert>
              )}
            </li>
          ))}
        </ul>
      )}
      {editable && open === 'new' && <div className="mt-3 rounded-xl border border-ink-200 bg-white p-3">{form(null)}</div>}
      {editable && open !== 'new' && !list.isPending && (
        <Button variant="secondary" className="mt-3" onClick={() => setOpen('new')}>
          <Plus className="size-4" aria-hidden />
          {t(`${SCOPE}.add`)}
        </Button>
      )}
    </Card>
  );
}

function ProductRow({ projectId, product: p, onEdit }: { projectId: string; product: ExternalProduct; onEdit: (() => void) | null }) {
  const { t, i18n } = useTranslation();
  const remove = useDeleteExternalProduct(projectId);
  const [confirming, setConfirming] = useState(false);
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
            <Button size="sm" variant="ghost" aria-label={t(`${SCOPE}.editNamed`, { name: p.name })} onClick={onEdit}>
              <Pencil className="size-4" aria-hidden />
            </Button>
          )}
          <Button size="sm" variant="ghost" aria-label={t(`${SCOPE}.deleteNamed`, { name: p.name })} onClick={() => setConfirming(true)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      </div>
      {confirming && (
        <Alert tone="danger" className="mt-2">
          <p>{t(`${SCOPE}.deleteConfirm`, { name: p.name })}</p>
          {remove.isError && <p className="mt-1 font-semibold">{toErrorText(t, remove.error, SCOPE)}</p>}
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" loading={remove.isPending} onClick={() => remove.mutate(p.id)}>{t('common.delete')}</Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
          </div>
        </Alert>
      )}
    </>
  );
}

function ProductForm({ projectId, product, onSaved, onCancel }: {
  projectId: string;
  product: ExternalProduct | null;
  onSaved: (product: ExternalProduct, photo: File | null) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const save = useSaveExternalProduct(projectId);
  const removePhoto = useDeleteExternalPhoto(projectId);
  const [form, setForm] = useState<ExternalProductForm>(() => (product ? formOf(product) : emptyForm));
  const [photo, setPhoto] = useState<File | null>(null);
  const [badPhoto, setBadPhoto] = useState(false);
  const [checked, setChecked] = useState(false);
  const { body, errors } = readForm(form);
  const set = (field: keyof ExternalProductForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [field]: e.target.value }));
  const input = (field: Exclude<keyof ExternalProductForm, 'kind' | 'anchor'>) => ({
    label: t(`${SCOPE}.fields.${field}`),
    value: form[field],
    onChange: set(field),
    error: checked && errors[field] ? t(`${SCOPE}.invalid.${field}`) : undefined,
  });
  const pick = (file: File | undefined) => {
    const bad = file !== undefined && (!PHOTO_TYPES.includes(file.type) || file.size > MAX_PHOTO_BYTES);
    setBadPhoto(bad);
    setPhoto(bad ? null : (file ?? null));
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setChecked(true);
    if (!body || badPhoto) return;
    save.mutate({ id: product?.id ?? null, body }, { onSuccess: (p) => void onSaved(p, photo) });
  };
  const error = save.error ?? removePhoto.error;
  const floorOnly = form.kind !== 'GENERAL';

  return (
    <form className="space-y-3" onSubmit={submit} noValidate>
      <Field {...input('name')} maxLength={NAME_MAX} />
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
          <input type="file" accept={PHOTO_TYPES.join(',')} onChange={(e) => pick(e.target.files?.[0])} className="max-w-full" />
        </label>
        <p className={badPhoto ? 'mt-1 text-danger-600' : 'mt-1 text-xs text-ink-500'}>{t(`${SCOPE}.photoHint`)}</p>
        {product?.photoUrl && (
          <Button type="button" size="sm" variant="ghost" className="mt-1" loading={removePhoto.isPending} onClick={() => removePhoto.mutate(product.id)}>
            {t(`${SCOPE}.removePhoto`)}
          </Button>
        )}
      </div>
      {error && <Alert tone="danger">{toErrorText(t, error, SCOPE)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>{t('common.save')}</Button>
        <Button type="button" variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}
