import { Box } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice, type ProductCard, useProducts } from '../../catalog/catalog.api';
import { useCategoryTree } from '../../catalog/categories.api';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { useMe } from '../../auth/auth.api';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Sheet } from './Sheet';

/** Screen 11 — in-editor catalog sheet [UC-17 · FR-DSN-02/14 · FR-SUB-10]. Placement quota shown inline. */
export function CatalogSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState<string | undefined>();
  const [only3d, setOnly3d] = useState(true);
  const categories = useCategoryTree();
  const products = useProducts({ q: q || undefined, category, has3d: only3d || undefined, pageSize: 40 });
  const addItem = useEditorStore((s) => s.addItem);
  const itemCount = useEditorStore((s) => s.scene?.items.length ?? 0);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
  const atLimit = limit !== null && itemCount >= limit;
  const [adding, setAdding] = useState<string | null>(null);

  const add = async (card: ProductCard) => {
    if (atLimit) return;
    setAdding(card.id);
    try {
      const [full] = await fetchProductsBatch([card.id]);
      if (full) {
        addItem(full);
        onClose();
      }
    } finally {
      setAdding(null);
    }
  };

  return (
    <Sheet title={t('editor.addProduct')} onClose={onClose} wide>
      <input
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('catalog.searchPlaceholder')}
        aria-label={t('nav.search')}
        className="mb-3 h-11 w-full rounded-xl border border-ink-300 bg-white px-4 text-[15px]"
      />
      <ChipRow className="mb-3">
        <Chip active={only3d} onClick={() => setOnly3d((v) => !v)}>
          <Box className="mr-1 size-3.5" aria-hidden /> {t('editor.only3d')}
        </Chip>
        <Chip active={!category} onClick={() => setCategory(undefined)}>
          {t('catalog.all')}
        </Chip>
        {categories.data?.map((c) => (
          <Chip key={c.id} active={category === c.slug} onClick={() => setCategory(c.slug)}>
            {c.name}
          </Chip>
        ))}
      </ChipRow>
      <p className="mb-3 text-xs text-ink-500">
        {limit === null ? t('editor.placements', { count: itemCount }) : t('editor.placementsOf', { count: itemCount, limit })}
        {atLimit && <span className="ml-1 text-warning-600">{t('editor.placementLimit')}</span>}
      </p>
      {products.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {products.data?.items.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={atLimit || adding === p.id}
            onClick={() => void add(p)}
            className="flex flex-col overflow-hidden rounded-card border border-ink-200 bg-white text-left hover:border-ink-950 disabled:opacity-50"
          >
            <div className="relative aspect-[4/3] bg-ink-100">
              {p.thumbnailUrl && <img src={p.thumbnailUrl} alt="" className="size-full object-cover" loading="lazy" />}
              {p.has3d && (
                <span className="absolute right-2 top-2 rounded-md bg-ink-950/80 px-1.5 py-0.5 text-[11px] font-semibold text-ink-50">3D</span>
              )}
            </div>
            <div className="p-2.5">
              <p className="line-clamp-2 text-sm font-medium leading-snug">{p.name}</p>
              <p className="text-xs text-ink-500">{p.vendor.companyName}</p>
              <p className="mt-1 text-sm font-semibold">{formatPrice(p.price, p.currency)}</p>
              <p className="text-[11px] text-ink-500">
                {Math.round(p.width * 100)}×{Math.round(p.depth * 100)}×{Math.round(p.height * 100)} cm
              </p>
            </div>
          </button>
        ))}
      </div>
      {products.data && products.data.items.length === 0 && <p className="text-ink-500">{t('catalog.empty')}</p>}
    </Sheet>
  );
}
