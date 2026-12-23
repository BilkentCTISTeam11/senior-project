import { ImageOff, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '../../auth/auth.api';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { PhotoNotice, ProductForm } from '../../projects/ExternalProductEditor';
import { toCm } from '../../projects/externalProductForm';
import type { ExternalProduct } from '../../projects/externalProducts.api';
import { useProductPhotos } from '../../projects/useProductPhotos';
import { useEditorStore } from '../editor.store';
import { externalEditorProduct, useDesignExternalProducts } from './externalItems';

/**
 * PRO-V1-8 §9: what the catalogue sheet is wrapped in: with a project to take products from, two chips choose between the catalogue
 * (`children`, with every filter of its own) and the off-platform list; otherwise only the catalogue, as it was.
 */
export function ExternalCatalogSwitch({ offered, open, onOpenChange, count, limit, onPlaced, children }: {
  /** The plain add mode of the sheet. */
  offered: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Placements in the design, and the plan's limit (null: none). */
  count: number;
  limit: number | null;
  onPlaced: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const project = useEditorStore((s) => (s.readOnly ? null : s.externalProject));
  if (!offered || !project) return children;
  return (
    <>
      <ChipRow className="mb-3 -mx-5 px-5">
        <Chip active={!open} onClick={() => onOpenChange(false)}>{t('editor.external.catalogChip')}</Chip>
        <Chip active={open} onClick={() => onOpenChange(true)}>{t('editor.external.vendor')}</Chip>
      </ChipRow>
      {open ? <ExternalCatalogPanel project={project} count={count} limit={limit} onPlaced={onPlaced} /> : children}
    </>
  );
}

/**
 * PRO-V1-8 §9: the "Platform dışı" part of the add catalogue: the project's own products, placed as boxes of their size, and the same
 * form as on the project page. Shown only when the home of the design is in a project and the feature is on.
 */
function ExternalCatalogPanel({ project, count, limit, onPlaced }: { project: { id: string; name: string }; count: number; limit: number | null; onPlaced: () => void }) {
  const { t, i18n } = useTranslation();
  const designId = useEditorStore((s) => s.designId);
  const addExternalItem = useEditorStore((s) => s.addExternalItem);
  const list = useDesignExternalProducts(designId ?? undefined, true);
  const { photos, runPhoto, dropPhotoJob } = useProductPhotos(project.id, () => void list.refetch());
  const me = useMe();
  const mayAdd = me.data ? me.data.entitlements.proTools === true : me.isError;
  const atLimit = limit !== null && count >= limit;
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (adding || !refocus.current) return;
    refocus.current = false;
    addButton.current?.focus();
  }, [adding]);
  const closeForm = () => {
    refocus.current = true;
    setAdding(false);
  };
  const saved = (product: ExternalProduct, photo: File | 'remove' | null) => {
    closeForm();
    void list.refetch();
    if (photo instanceof File) void runPhoto(product.id, photo);
  };
  const place = (product: ExternalProduct) => {
    const result = addExternalItem(externalEditorProduct(product));
    if (result.ok) onPlaced();
    else setNotice(t(result.reason));
  };
  const cm = (v: number) => toCm(v).toLocaleString(i18n.language);
  const products = list.data?.placeable ?? [];
  return (
    <div data-testid="external-catalog">
      <p className="mb-3 text-xs text-ink-500">{t('editor.external.catalogHint', { project: project.name })}</p>
      <p className="mb-3 text-xs text-ink-500">
        {limit === null ? t('editor.placements', { count }) : t('editor.placementsOf', { count, limit })}
        {atLimit && <span className="ml-1 text-warning-600">{t('editor.placementLimit')}</span>}
      </p>
      {notice && <p role="status" className="mb-3 text-xs text-warning-600">{notice}</p>}
      {adding ? (
        <div className="mb-3 rounded-xl bg-white p-3 ring-1 ring-ink-200">
          <ProductForm projectId={project.id} product={null} onSaved={saved} onCancel={closeForm} />
        </div>
      ) : (
        mayAdd && (
          <Button ref={addButton} variant="secondary" className="mb-3" onClick={() => setAdding(true)}>
            <Plus className="size-4" aria-hidden />
            {t('projects.external.add')}
          </Button>
        )
      )}
      {list.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {list.isError && (
        <Alert tone="danger" className="mb-3">
          {t('projects.external.loadFailed')}
          <Button size="sm" variant="secondary" className="ml-2" onClick={() => void list.refetch()}>{t('projects.retry')}</Button>
        </Alert>
      )}
      {list.data && products.length === 0 && !adding && (
        <p className="text-sm text-ink-500">
          {t('projects.external.empty')}{' '}
          <Link to={`/projects/${project.id}`} className="font-semibold text-emerald-600 hover:underline">{t('editor.external.toProject')}</Link>
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {products.map((p) => (
          <li key={p.id} className="overflow-hidden rounded-xl bg-white ring-1 ring-ink-200 transition-shadow hover:ring-emerald-500">
            <button type="button" disabled={atLimit} onClick={() => place(p)} data-testid="external-card" className="flex w-full flex-col text-left disabled:opacity-50">
              <span className="flex aspect-[4/3] w-full items-center justify-center bg-ink-100 text-ink-300">
                {p.photoUrl ? <img src={p.photoUrl} alt="" loading="lazy" className="size-full object-cover" /> : <ImageOff className="size-6" aria-hidden />}
              </span>
              <span className="block w-full p-2">
                <span className="line-clamp-2 break-words text-[13px] font-medium leading-snug">{p.name}</span>
                <span className="mt-1 block text-[13px] font-semibold">
                  {p.price === null ? <span className="font-normal text-ink-500">{t('editor.external.noPrice')}</span> : formatPrice(p.price)}
                </span>
                <span className="block text-[11px] text-ink-500">{t('projects.external.size', { width: cm(p.width), depth: cm(p.depth), height: cm(p.height) })}</span>
              </span>
            </button>
            {photos[p.id] && (
              <div className="p-2 pt-0">
                <PhotoNotice job={photos[p.id]!} onRun={(file) => void runPhoto(p.id, file)} onClose={() => dropPhotoJob(p.id)} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
