import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDebouncedValue } from '../../lib/useDebouncedValue';
import { cn } from '../../lib/cn';
import { useVendorSearch } from '../modular.api';
import { adminControl } from '../styles';

export interface VendorChoice {
  id: string;
  name: string;
}

/** Vendor search by name (the admin vendors list): type two letters, pick one. */
export function VendorPicker({ value, onChange, id, className }: { value: VendorChoice | null; onChange: (v: VendorChoice | null) => void; id?: string; className?: string }) {
  const { t } = useTranslation();
  const [q, setQ] = useState('');
  const debounced = useDebouncedValue(q.trim(), 250);
  const search = useVendorSearch(debounced);
  if (value) {
    return (
      <div className={cn('flex h-[42px] items-center justify-between gap-2 rounded-[9px] border border-ink-200 bg-white px-3 text-sm', className)}>
        <span className="truncate text-ink-950">{value.name}</span>
        <button type="button" className="text-xs font-semibold text-copper-600 hover:underline" onClick={() => onChange(null)}>
          {t('admin.modular.vendor.clear')}
        </button>
      </div>
    );
  }
  return (
    <div className={cn('relative', className)}>
      <input id={id} className={adminControl} value={q} placeholder={t('admin.modular.vendor.search')} aria-label={t('admin.modular.vendor.search')} onChange={(e) => setQ(e.target.value)} />
      {debounced.length >= 2 && (
        <ul className="absolute inset-x-0 top-[46px] z-20 max-h-56 overflow-y-auto rounded-[9px] border border-ink-200 bg-white shadow-lg" role="listbox">
          {search.isPending ? (
            <li className="px-3 py-2 text-sm text-ink-500">{t('common.loading')}</li>
          ) : (search.data?.items.length ?? 0) === 0 ? (
            <li className="px-3 py-2 text-sm text-ink-500">{t('admin.modular.vendor.none')}</li>
          ) : (
            search.data!.items.map((v) => (
              <li key={v.id} role="option" aria-selected={false}>
                <button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-ink-100" onClick={() => onChange({ id: v.id, name: v.companyName })}>
                  {v.companyName}
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
