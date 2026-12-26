import { ExternalLink, ImageOff, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { useMe } from '../auth/auth.api';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import { PhotoNotice, ProductForm } from './ExternalProductEditor';
import { toCm, webLink } from './externalProductForm';
import { type ExternalProduct, useDeleteExternalProduct, useExternalProducts } from './externalProducts.api';
import type { ProjectDetail } from './projects.api';
import { useProductPhotos } from './useProductPhotos';

const SCOPE = 'projects.external';

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md): products the designer buys outside Renoda. While the feature is off
 * the card appears only when the project already holds some, and only offers deleting them.
 */
export function ExternalProductsCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const editable = project.features?.externalProducts === true;
  const me = useMe();
  const list = useExternalProducts(project.id, project.features !== undefined);
  const { photos, runPhoto, dropPhotoJob } = useProductPhotos(project.id);
  // When the plan cannot be read the button stays: the server decides, and its refusal has a text.
  const mayAdd = me.data ? me.data.entitlements.proTools === true : me.isError;
  /** The product in the form: 'new', an id, or none. */
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** Which button gets the focus back when the form closes. */
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null || returnTo.current === null) return;
    root.current?.querySelector<HTMLElement>(`[data-opens="${returnTo.current}"]`)?.focus();
    returnTo.current = null;
  }, [open]);
  // The moodboard links here (PRO-V1-24); the router does not scroll to an anchor itself.
  const { hash, key: visit } = useLocation();
  const ready = !list.isPending;
  useEffect(() => {
    if (!ready || hash !== '#platform-disi') return;
    root.current?.focus({ preventScroll: true });
    root.current?.scrollIntoView?.({ block: 'start' });
  }, [ready, hash, visit]);
  // While the feature is off the card is about stored products: shown when there are some, or when the list failed and there may be.
  if (!project.features || (!editable && !list.data?.length && !list.isError)) return null;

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
      <div ref={root} role="group" aria-label={t(`${SCOPE}.title`)} tabIndex={-1} className="scroll-mt-24 outline-none">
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
                {open === p.id ? form(p) : <ProductRow projectId={project.id} product={p} onEdit={editable ? () => setOpen(p.id) : null} onDeleted={() => root.current?.focus()} onBoard={project.features?.moodboard === true} />}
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

function ProductRow({ projectId, product: p, onEdit, onDeleted, onBoard }: {
  projectId: string;
  product: ExternalProduct;
  onEdit: (() => void) | null;
  onDeleted: () => void;
  /** The project may have a moodboard with a card of this product (PRO-V1-24). */
  onBoard: boolean;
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
          <p>{t(`${SCOPE}.deleteConfirm`, { name: p.name })}{onBoard && ` ${t('projects.moodboard.goesWithProduct')}`}</p>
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
