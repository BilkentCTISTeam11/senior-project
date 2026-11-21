import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { type ProductDetail, useUpdateCurtainType } from '../products.api';
import { adminButton, adminControl } from '../styles';
import { AdminCard } from './AdminCard';
import { AdminWrite } from './AdminWrite';

type CurtainType = NonNullable<ProductDetail['curtain']>['curtainType'];
const TYPES: readonly CurtainType[] = ['SHEER', 'DRAPE', 'BLACKOUT'];

/**
 * CV2-21 21a0: the admin edit of a curtain's type (A11 detail, `perde` products only). Audited by the API
 * (`product.curtain_type_update`), and the product stays reviewed or pending exactly as it was (R9).
 */
export function CurtainTypePanel({ product }: { product: ProductDetail }) {
  const { t } = useTranslation();
  const update = useUpdateCurtainType();
  const stored = product.curtain?.curtainType ?? '';
  const [draft, setDraft] = useState<CurtainType | ''>(stored);
  const [savedFor, setSavedFor] = useState<string | null>(null);
  const dirty = draft !== stored;
  return (
    <AdminCard title={t('admin.products.detail.curtain.title')} subtitle={t('admin.products.detail.curtain.help')} className="min-w-0">
      <div data-testid="admin-curtain-type" className="space-y-3">
        <label className="block text-[13px] font-semibold text-ink-950">
          {t('admin.products.detail.curtain.title')}
          <AdminWrite>
            <select
              className={`${adminControl} mt-1 font-normal`}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value as CurtainType | '');
                setSavedFor(null);
              }}
            >
              <option value="">{t('admin.products.detail.curtain.none')}</option>
              {TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`admin.products.detail.curtain.${type}`)}
                </option>
              ))}
            </select>
          </AdminWrite>
        </label>
        {update.isError && (
          <p role="alert" className="text-sm text-danger-600">
            {t('admin.products.detail.curtain.failed')}
          </p>
        )}
        <p role="status" className="min-h-[1.25rem] text-[13px] font-semibold text-success-600">
          {savedFor === draft && !dirty ? t('admin.products.detail.curtain.saved') : ''}
        </p>
        <AdminWrite>
          <Button
            variant="primary"
            className={adminButton.primary}
            disabled={!dirty}
            loading={update.isPending}
            onClick={() =>
              update.mutate(
                { id: product.id, curtain: draft ? { curtainType: draft } : null },
                { onSuccess: () => setSavedFor(draft) },
              )
            }
          >
            {t('admin.products.detail.curtain.save')}
          </Button>
        </AdminWrite>
      </div>
    </AdminCard>
  );
}
