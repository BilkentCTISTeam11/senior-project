import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice, type ProductCard, useProducts } from '../../catalog/catalog.api';
import { useCategoryTree } from '../../catalog/categories.api';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { useMe } from '../../auth/auth.api';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Sheet } from './Sheet';

interface Props {
  onClose: () => void;
  /** Panel title; defaults to "Katalog" (Figma screen 11). */
  title?: string;
  /** Lock the panel to one top-level category (the rail's "Dekorasyon" tool). */
  category?: string;
}

/** Screen 11 — in-editor catalog panel [UC-17 · FR-DSN-02/14 · FR-SUB-10]. Placement quota shown inline. */
export function CatalogSheet({ onClose, title, category: fixedCategory }: Props) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string | undefined>(fixedCategory);
  const categories = useCategoryTree();
  const products = useProducts({
    q: q || undefined,
    category,
    has3d: true, // only products with a 3D model can be placed in the editor
    pageSize: 40,
  });
  const addItem = useEditorStore((s) => s.addItem);
  const itemCount = useEditorStore((s) => s.scene?.items.length ?? 0);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  const atLimit = limit !== null && itemCount >= limit;
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const add = async (card: ProductCard) => {
    if (atLimit) return;
    setAdding(card.id);
    setNotice(null);
    try {
      const [full] = await fetchProductsBatch([card.id]);
      if (full && !full.asset?.glbUrl) {
        setNotice(t('editor.no3dModel'));
      } else if (full) {
        addItem(full);
        onClose();
      }
    } finally {
      setAdding(null);
    }
  };

  // Chips: with a fixed category show its children; otherwise the top level.
  const chipNodes = fixedCategory
    ? (categories.data?.find((c) => c.slug === fixedCategory)?.children ?? [])
    : (categories.data ?? []);

  return (
    <Sheet title={title ?? t('editor.catalog')} onClose={onClose}>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        className="mb-3 h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
      />
      <ChipRow className="mb-3 -mx-5 px-5">
        <Chip
          active={!category || category === fixedCategory}
          onClick={() => setCategory(fixedCategory)}
        >
          {t('catalog.all')}
        </Chip>
        {chipNodes.map((c) => (
          <Chip key={c.id} active={category === c.slug} onClick={() => setCategory(c.slug)}>
            {c.name}
          </Chip>
        ))}
      </ChipRow>
      <p className="mb-3 text-xs text-ink-500">
        {limit === null
          ? t('editor.placements', { count: itemCount })
          : t('editor.placementsOf', { count: itemCount, limit })}
        {atLimit && <span className="ml-1 text-warning-600">{t('editor.placementLimit')}</span>}
      </p>
      {notice && (
        <p role="status" className="mb-3 text-xs text-warning-600">
          {notice}
        </p>
      )}
      {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        {products.data?.items.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={atLimit || adding === p.id}
            onClick={() => void add(p)}
            className="flex flex-col overflow-hidden rounded-xl bg-white text-left ring-1 ring-ink-200 transition-shadow hover:ring-emerald-500 disabled:opacity-50"
          >
            <div className="relative aspect-[4/3] bg-ink-100">
              {p.thumbnailUrl && (
                <img
                  src={p.thumbnailUrl}
                  alt=""
                  className="size-full object-cover"
                  loading="lazy"
                />
              )}
              {p.has3d && (
                <span className="absolute right-1.5 top-1.5 rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[10px] font-semibold text-ink-50">
                  3D
                </span>
              )}
            </div>
            <div className="p-2">
              <p className="line-clamp-2 text-[13px] font-medium leading-snug">{p.name}</p>
              <p className="truncate text-xs text-ink-500">{p.vendor.companyName}</p>
              <p className="mt-1 text-[13px] font-semibold">{formatPrice(p.price, p.currency)}</p>
              <p className="text-[11px] text-ink-500">
                {Math.round(p.width * 100)}×{Math.round(p.depth * 100)}×{Math.round(p.height * 100)}{' '}
                cm
              </p>
            </div>
          </button>
        ))}
      </div>
      {products.data && products.data.items.length === 0 && (
        <p className="text-ink-500">{t('catalog.empty')}</p>
      )}
    </Sheet>
  );
}
