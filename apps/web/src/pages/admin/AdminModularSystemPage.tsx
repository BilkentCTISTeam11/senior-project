import { useEffect, useState } from 'react';
import { Link, useBlocker, useParams, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminCard } from '../../admin/components/AdminCard';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { ErrorState } from '../../admin/components/StateViews';
import { FilterChips } from '../../admin/components/StatTile';
import { SubNav } from '../../admin/components/SubNav';
import { GeneralTab } from '../../admin/modular/GeneralTab';
import { type PickedInfo, MappingTab } from '../../admin/modular/MappingTab';
import { ModulesTab } from '../../admin/modular/ModulesTab';
import { PreviewTab } from '../../admin/modular/PreviewTab';
import { useModularSystem } from '../../admin/modular.api';
import { type ChangeSet, asFormDraft } from '../../admin/modular.logic';
import { productsNav } from '../../admin/nav';
import { adminLinkButton } from '../../admin/styles';

const TABS = ['general', 'modules', 'mapping', 'preview'] as const;
type Tab = (typeof TABS)[number];

/** MOD-2 §2: one system with its four tabs (Genel, Modüller, Eşleme, Doğrula); the tab lives in `?tab=`. */
export function AdminModularSystemPage() {
  const { id = '' } = useParams();
  // Keyed by id: the pending mapping changes belong to one system.
  return <SystemPage key={id} id={id} />;
}

function SystemPage({ id }: { id: string }) {
  const { t } = useTranslation();
  // The mapping change set lives here so it survives a tab switch; leaving the page with changes pending asks first.
  const [pending, setPending] = useState<ChangeSet>(new Map());
  const [info, setInfo] = useState<Map<string, PickedInfo>>(new Map());
  const dirty = pending.size > 0;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
  const [params, setParams] = useSearchParams();
  const tab = TABS.find((x) => x === params.get('tab')) ?? 'general';
  const detail = useModularSystem(id);
  const system = detail.data;
  return (
    <AdminPage
      title={system?.name ?? t('admin.modular.title')}
      description={t('admin.modular.detailSubtitle')}
      subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}
      actions={
        <Link to="/admin/modular-systems" className={adminLinkButton}>
          {t('common.back')}
        </Link>
      }
    >
      {detail.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : detail.isError || !system ? (
        <AdminCard>
          <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
        </AdminCard>
      ) : (
        <>
          <FilterChips<Tab>
            label={t('admin.modular.tabsLabel')}
            value={tab}
            onChange={(next) => setParams(next === 'general' ? {} : { tab: next }, { replace: true })}
            options={TABS.map((value) => ({ value, label: t(`admin.modular.tabs.${value}`) }))}
          />
          {tab === 'general' && <GeneralTab system={system} defaultFinish={asFormDraft(system.currentRevision?.payload)?.finishes[0]?.key} />}
          {tab === 'modules' && <ModulesTab key={system.id} system={system} />}
          {tab === 'mapping' && <MappingTab system={system} edits={{ pending, setPending, info, setInfo }} />}
          {tab === 'preview' && <PreviewTab system={system} />}
        </>
      )}
      {blocker.state === 'blocked' && (
        <ConfirmModal
          title={t('admin.modular.leave.title')}
          description={t('admin.modular.leave.body', { count: pending.size })}
          confirmLabel={t('admin.modular.leave.confirm')}
          tone="danger"
          onConfirm={() => blocker.proceed()}
          onClose={() => blocker.reset()}
        />
      )}
    </AdminPage>
  );
}
