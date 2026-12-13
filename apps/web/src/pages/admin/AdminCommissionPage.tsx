import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import { useAdminMe } from '../../admin/access.api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { SubNav } from '../../admin/components/SubNav';
import { useAdminCategories } from '../../admin/content.api';
import { useVendorSearch } from '../../admin/modular.api';
import { settingsNav } from '../../admin/nav';
import { adminControl } from '../../admin/styles';
import { api, isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { usePrincipal } from '../../auth/auth.store';

type Rule = {
  id: string | null;
  vendorId: string | null;
  categoryId: string | null;
  rateBps: number | null;
  revision: number;
};
type NamedRule = Rule & { vendorName: string | null; categoryName: string | null };
type RuleList = { defaultRateBps: number; items: NamedRule[]; hasNext: boolean };
type History = {
  items: { id: string; note: string | null; createdAt: string; previousRateBps: number | null; rateBps: number | null }[];
  hasNext: boolean;
};

const endpoint = '/admin/commerce/commission-rules';
const key = ['admin', 'commission-rules'] as const;

function CommissionForm({ rule, onSave }: { rule: NamedRule | null; onSave: (rule: NamedRule) => void }) {
  const { t, i18n } = useTranslation();
  const [scope, setScope] = useState<'pair' | 'vendor' | 'category'>('pair');
  const [vendorId, setVendorId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [vendorSearch, setVendorSearch] = useState('');
  const [percent, setPercent] = useState(rule?.rateBps != null ? String(rule.rateBps / 100) : '');
  const [note, setNote] = useState('');
  const [reset, setReset] = useState(false);
  const vendors = useVendorSearch(vendorSearch.trim());
  const categories = useAdminCategories();
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: (body: { vendorId?: string; categoryId?: string; rateBps: number | null; expectedRevision: number; note: string }) =>
      api<Rule>(endpoint, { method: 'PUT', body }),
    onSuccess: async (saved) => {
      setNote('');
      setReset(false);
      if (saved.rateBps === null) setPercent('');
      onSave({
        ...saved,
        vendorName: rule?.vendorName ?? vendors.data?.items.find(({ id }) => id === saved.vendorId)?.companyName ?? null,
        categoryName: rule?.categoryName ?? categories.data?.find(({ id }) => id === saved.categoryId)?.name ?? null,
      });
      await cache.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      if (isApiError(error) && error.code === 'COMMERCE_COMMISSION_CHANGED') void cache.invalidateQueries({ queryKey: key });
    },
  });

  const percentMatch = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(percent.trim());
  const rateBps = percentMatch ? Number(percentMatch[1]) * 100 + Number((percentMatch[2] ?? '').padEnd(2, '0')) : null;
  const selectedVendor = rule ? rule.vendorId : scope !== 'category' ? vendorId : null;
  const selectedCategory = rule ? rule.categoryId : scope !== 'vendor' ? categoryId : null;
  const scopeValid = rule || ((scope === 'category' || selectedVendor) && (scope === 'vendor' || selectedCategory));
  const valid = scopeValid && note.trim().length >= 3 && (reset || (rateBps !== null && rateBps >= 800 && rateBps <= 1200));
  const stale = isApiError(save.error) && save.error.code === 'COMMERCE_COMMISSION_CHANGED';
  const reload = useMutation({
    mutationFn: async () => {
      const query = new URLSearchParams();
      if (selectedVendor) query.set('vendorId', selectedVendor);
      if (selectedCategory) query.set('categoryId', selectedCategory);
      const updated = await api<RuleList>(`${endpoint}?${query}`);
      const current = updated.items.find((item) => item.vendorId === (selectedVendor || null) && item.categoryId === (selectedCategory || null));
      if (!current) throw new Error('Missing commission rule');
      return current;
    },
    onSuccess: (current) => { onSave(current); save.reset(); },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || save.isPending || stale) return;
    save.mutate({
      vendorId: selectedVendor || undefined, categoryId: selectedCategory || undefined,
      rateBps: reset ? null : rateBps, expectedRevision: rule?.revision ?? 0, note: note.trim(),
    });
  }

  return (
    <form className="grid gap-4" onSubmit={submit}>
      <h2 className="font-semibold">{t(rule ? 'commerce.editRule' : 'commerce.newRule')}</h2>
      {rule ? (
        <div className="text-sm">
          <p>{[rule.vendorName ?? rule.vendorId, rule.categoryName ?? rule.categoryId].filter(Boolean).join(' · ')}</p>
          <p>{t('commerce.currentRate')} · {rule.rateBps === null ? t('commerce.inherited') : new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 2 }).format(rule.rateBps / 10000)}</p>
        </div>
      ) : <>
        <label className="grid gap-1 text-sm">
          {t('commerce.scope')}
          <select value={scope} className={adminControl} onChange={(event) => setScope(event.target.value as typeof scope)}>
            <option value="pair">{t('commerce.scopePair')}</option>
            <option value="vendor">{t('commerce.scopeVendor')}</option>
            <option value="category">{t('commerce.scopeCategory')}</option>
          </select>
        </label>
        {scope !== 'category' && <div className="grid gap-2">
          <label className="grid gap-1 text-sm">
            {t('commerce.findVendor')}
            <input className={adminControl} value={vendorSearch} onChange={(event) => { setVendorSearch(event.target.value); setVendorId(''); }} />
          </label>
          <label className="grid gap-1 text-sm">
            {t('commerce.scopeVendor')}
            <select className={adminControl} value={vendorId} onChange={(event) => setVendorId(event.target.value)}>
              <option value="">{t('commerce.chooseVendor')}</option>
              {vendors.data?.items.map((vendor) => <option key={vendor.id} value={vendor.id}>{vendor.companyName}</option>)}
            </select>
          </label>
        </div>}
        {scope !== 'vendor' && <label className="grid gap-1 text-sm">
          {t('commerce.scopeCategory')}
          <select className={adminControl} value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
            <option value="">{t('commerce.chooseCategory')}</option>
            {categories.data?.filter((category) => category.children === 0)
              .map((category) => <option key={category.id} value={category.id}>{category.name} · {category.slug}</option>)}
          </select>
        </label>}
      </>}
      <label className="grid gap-1 text-sm">
        {t('commerce.ratePercent')}
        <input inputMode="decimal" className={adminControl} value={percent} disabled={reset} onChange={(event) => setPercent(event.target.value)} />
      </label>
      {rule?.rateBps != null && <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={reset} onChange={(event) => setReset(event.target.checked)} />
        {t('commerce.resetRate')}
      </label>}
      <label className="grid gap-1 text-sm">
        {t('commerce.note')}
        <textarea className={adminControl} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
      </label>
      {save.isError && <p className="text-danger-600" role="alert">{t(stale ? 'commerce.staleRule' : 'commerce.ruleError')}</p>}
      {stale && <Button type="button" variant="secondary" disabled={reload.isPending} onClick={() => reload.mutate()}>{t('commerce.reloadRule')}</Button>}
      {reload.isError && <p className="text-danger-600" role="alert">{t('commerce.loadError')}</p>}
      <Button type="submit" disabled={!valid || save.isPending || stale}>{t('common.save')}</Button>
    </form>
  );
}

function CommissionRules({ principalId }: { principalId: string }) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(1);
  const [historyPage, setHistoryPage] = useState(1);
  const [selected, setSelected] = useState<NamedRule | null>(null);
  const [editVersion, setEditVersion] = useState(0);
  const activeEditor = useRef(0);
  const select = (rule: NamedRule | null) => { setHistoryPage(1); setSelected(rule); setEditVersion(++activeEditor.current); };
  const rules = useQuery({ queryKey: [...key, principalId, page], queryFn: () => api<RuleList>(`${endpoint}?page=${page}`) });
  const history = useQuery({
    queryKey: [...key, principalId, 'history', selected?.id, historyPage],
    queryFn: () => api<History>(`${endpoint}/${selected?.id}/history?page=${historyPage}`),
    enabled: !!selected?.id,
  });
  const format = new Intl.NumberFormat(i18n.language, { style: 'percent', maximumFractionDigits: 2 });
  const rate = (value: number | null) => value === null ? t('commerce.inherited') : format.format(value / 10000);

  return (
    <AdminPage title={t('commerce.commissionRules')} subNav={<SubNav items={settingsNav} label={t('admin.nav.settings')} />}>
      <p className="mb-3 text-sm">{t('commerce.precedence', { rate: rate(rules.data?.defaultRateBps ?? 1200) })}</p>
      <div className="grid gap-4 xl:grid-cols-2">
        <AdminCard>
          {rules.isPending && <p role="status">{t('common.loading')}</p>}
          {rules.isError && <p role="alert">{t('commerce.loadError')}</p>}
          {rules.data?.items.length === 0 && <p>{t('commerce.noRules')}</p>}
          <ul className="divide-y divide-ink-100">
            {rules.data?.items.map((rule) => (
              <li key={rule.id} className="flex items-center justify-between gap-3 py-3">
                <span>{[rule.vendorName ?? rule.vendorId, rule.categoryName ?? rule.categoryId].filter(Boolean).join(' · ')} · {rate(rule.rateBps)}</span>
                <Button size="sm" variant="secondary" onClick={() => select(rule)}>{t('commerce.editRule')}</Button>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            {page > 1 && <Button size="sm" variant="secondary" onClick={() => setPage(page - 1)}>{t('commerce.previous')}</Button>}
            {rules.data?.hasNext && <Button size="sm" variant="secondary" onClick={() => setPage(page + 1)}>{t('commerce.next')}</Button>}
            {selected && <Button size="sm" variant="secondary" onClick={() => select(null)}>{t('commerce.newRule')}</Button>}
          </div>
        </AdminCard>
        <AdminCard>
          <CommissionForm
            key={editVersion}
            rule={selected}
            onSave={(saved) => {
              if (activeEditor.current !== editVersion) return;
              setHistoryPage(1);
              setSelected(saved);
            }}
          />
          {selected?.id && <div className="mt-6">
            <h2 className="font-semibold">{t('commerce.history')}</h2>
            {history.isPending && <p role="status">{t('common.loading')}</p>}
            {history.isError && <p role="alert">{t('commerce.loadError')}</p>}
            <ul className="mt-2 space-y-2 text-sm">
              {history.data?.items.map((entry) => <li key={entry.id}>
                <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString(i18n.language)}</time>
                {' · '}{rate(entry.previousRateBps)} → {rate(entry.rateBps)}
                {entry.note && <p>{entry.note}</p>}
              </li>)}
            </ul>
            <div className="mt-3 flex gap-2">
              {historyPage > 1 && <Button size="sm" variant="secondary" onClick={() => setHistoryPage(historyPage - 1)}>{t('commerce.previous')}</Button>}
              {history.data?.hasNext && <Button size="sm" variant="secondary" onClick={() => setHistoryPage(historyPage + 1)}>{t('commerce.next')}</Button>}
            </div>
          </div>}
        </AdminCard>
      </div>
    </AdminPage>
  );
}

export function AdminCommissionPage() {
  const me = useAdminMe();
  const principal = usePrincipal();
  const { t } = useTranslation();
  if (me.isPending) return <p role="status">{t('common.loading')}</p>;
  if (!me.data?.commerceAvailable || me.data.role !== 'SUPER_ADMIN' || principal?.id !== me.data.id) return <Navigate replace to="/admin/settings" />;
  return <CommissionRules key={principal.id} principalId={principal.id} />;
}
