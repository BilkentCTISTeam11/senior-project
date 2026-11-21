import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { SubNav } from '../../admin/components/SubNav';
import { ModularError } from '../../admin/modular/ModularError';
import { type VendorChoice, VendorPicker } from '../../admin/modular/VendorPicker';
import { useCreateModularSystem } from '../../admin/modular.api';
import { slugValid, slugify } from '../../admin/modular.logic';
import { productsNav } from '../../admin/nav';
import { adminButton, adminControl, adminLinkButton } from '../../admin/styles';
import { type CategoryNode, useCategoryTree } from '../../catalog/categories.api';
import { Button } from '../../components/ui/Button';

export const MODULAR_ROOT_SLUG = 'moduler-kanepe';

/** MOD-9c: the kinds a new system can be created as (WARDROBE is reserved) and each kind's root category (the API's rule). */
export type CreatableKind = 'SOFA' | 'STORAGE';
export const CREATABLE_KINDS: readonly CreatableKind[] = ['SOFA', 'STORAGE'];
export const MODULAR_ROOT_SLUGS: Readonly<Record<CreatableKind, string>> = { SOFA: MODULAR_ROOT_SLUG, STORAGE: 'depolama' };

/** The kind's root category (`moduler-kanepe` / `depolama`) and its descendants, flattened with their depth (the API accepts exactly these). */
export function modularCategories(tree: CategoryNode[] | undefined, kind: CreatableKind = 'SOFA'): { id: string; name: string; depth: number }[] {
  const rootSlug = MODULAR_ROOT_SLUGS[kind];
  const find = (nodes: CategoryNode[]): CategoryNode | undefined => {
    for (const n of nodes) {
      if (n.slug === rootSlug) return n;
      const hit = find(n.children);
      if (hit) return hit;
    }
    return undefined;
  };
  const root = find(tree ?? []);
  const out: { id: string; name: string; depth: number }[] = [];
  const walk = (n: CategoryNode, depth: number) => {
    out.push({ id: n.id, name: n.name, depth });
    n.children.forEach((c) => walk(c, depth + 1));
  };
  if (root) walk(root, 0);
  return out;
}

/** MOD-2 §2 create form: vendor, kind (MOD-9c), name, slug (from the name, editable) and category. Then the detail page opens. */
export function AdminModularNewPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const create = useCreateModularSystem();
  const tree = useCategoryTree({ sparse: true });
  const [kind, setKind] = useState<CreatableKind>('SOFA');
  const categories = useMemo(() => modularCategories(tree.data, kind), [tree.data, kind]);
  const [vendor, setVendor] = useState<VendorChoice | null>(null);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [categoryId, setCategoryId] = useState('');
  // A category of the other kind's tree is dropped when the kind changes (the first of the new tree is then preselected).
  const category = (categories.some((c) => c.id === categoryId) ? categoryId : '') || categories[0]?.id || '';
  const valid = vendor !== null && name.trim().length > 0 && slugValid(slug) && category !== '';
  return (
    <AdminPage
      title={t('admin.modular.create.title')}
      description={t('admin.modular.create.subtitle')}
      subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}
      actions={
        <Link to="/admin/modular-systems" className={adminLinkButton}>
          {t('common.back')}
        </Link>
      }
    >
      <AdminCard>
        <form
          className="max-w-[520px] space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!valid || !vendor) return;
            create.mutate({ vendorId: vendor.id, name: name.trim(), slug, categoryId: category, kind }, { onSuccess: (system) => navigate(`/admin/modular-systems/${system.id}`) });
          }}
        >
          <AdminWrite>
            <div className="space-y-[7px]">
              <label htmlFor="mod-vendor" className="block text-xs font-semibold text-ink-700">
                {t('admin.modular.create.vendor')}
              </label>
              <VendorPicker id="mod-vendor" value={vendor} onChange={setVendor} />
            </div>
            <fieldset className="space-y-[7px]">
              <legend className="block text-xs font-semibold text-ink-700">{t('admin.modular.create.kind')}</legend>
              <div className="flex flex-wrap gap-4">
                {CREATABLE_KINDS.map((k) => (
                  <label key={k} className="flex min-h-9 items-center gap-2 text-sm text-ink-900">
                    <input type="radio" name="mod-new-kind" value={k} data-testid={`kind-${k}`} checked={kind === k} onChange={() => setKind(k)} />
                    {t(k === 'SOFA' ? 'admin.modular.create.kindSofa' : 'admin.modular.create.kindStorage')}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="space-y-[7px]">
              <label htmlFor="mod-new-name" className="block text-xs font-semibold text-ink-700">
                {t('admin.modular.create.name')}
              </label>
              <input
                id="mod-new-name"
                className={adminControl}
                value={name}
                maxLength={120}
                onChange={(e) => {
                  setName(e.target.value);
                  if (!slugTouched) setSlug(slugify(e.target.value));
                }}
              />
            </div>
            <div className="space-y-[7px]">
              <label htmlFor="mod-new-slug" className="block text-xs font-semibold text-ink-700">
                {t('admin.modular.create.slug')}
              </label>
              <input
                id="mod-new-slug"
                className={`${adminControl} font-mono`}
                value={slug}
                maxLength={80}
                aria-invalid={slug !== '' && !slugValid(slug)}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(e.target.value);
                }}
              />
              {slug !== '' && !slugValid(slug) && <p className="text-xs text-danger-600">{t('admin.modular.create.slugInvalid')}</p>}
            </div>
            <div className="space-y-[7px]">
              <label htmlFor="mod-new-cat" className="block text-xs font-semibold text-ink-700">
                {t('admin.modular.create.category')}
              </label>
              <select id="mod-new-cat" className={adminControl} value={category} onChange={(e) => setCategoryId(e.target.value)}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {'— '.repeat(c.depth)}
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            {create.isError && <ModularError error={create.error} />}
            <div className="flex justify-end">
              <Button type="submit" variant="primary" className={adminButton.primary} disabled={!valid} loading={create.isPending}>
                {t('admin.modular.create.submit')}
              </Button>
            </div>
          </AdminWrite>
        </form>
      </AdminCard>
    </AdminPage>
  );
}
