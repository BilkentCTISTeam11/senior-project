import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { type ServiceState, type SettingsResponse, type SettingValues, useSaveSettings, useSettings, useSystemStatus } from '../../admin/content.api';
import { formatDayTime } from '../../admin/format';
import { settingsNav } from '../../admin/nav';
import { adminButton, adminControl, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { AdminWrite } from '../../admin/components/AdminWrite';

type Key = keyof SettingValues;

const OPERATIONS: Key[] = ['sla.vendorApplicationHours', 'sla.productReviewHours', 'sla.reportHours', 'risk.highFailedChecks', 'locale.default'];
const NOTIFICATIONS: Key[] = ['notify.newVendorApplication', 'notify.newAppeal'];
/** A26 unit prices (TRY); 0 = not set, and the cost screen then shows usage only. */
const COSTS: Key[] = ['cost.visualSearchPer1000', 'cost.aiPer1000', 'cost.modelJob', 'budget.aiMonthly'];
/** Things the platform connects to (A18 "Entegrasyonlar") and its own moving parts ("Sistem durumu"). */
const INTEGRATIONS = ['mail', 'storage', 'worker', 'analytics', 'webhook'];
const SYSTEM = ['api', 'database', 'worker', 'search', 'backup'];

const STATE_TONE: Record<ServiceState, ChipTone> = { ok: 'success', configured: 'info', degraded: 'warning', down: 'danger', not_configured: 'neutral' };

/**
 * A18 Sistem Ayarları ve Entegrasyonlar [FR-ADM-05]: the settings that change how the console and sign-up behave,
 * and a live view of what the platform depends on. Services Renoda does not have (webhooks, backups, an analytics
 * service) are shown as "not configured" rather than invented.
 */
export function AdminSettingsPage() {
  const { t } = useTranslation();
  const settings = useSettings();
  return (
    <AdminPage title={t('admin.settings.title')} description={t('admin.settings.subtitle')} subNav={<SubNav items={settingsNav} label={t('admin.nav.settings')} />}>
      {settings.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : settings.isError ? (
        <AdminCard>
          <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />
        </AdminCard>
      ) : (
        <SettingsForm key={JSON.stringify(settings.data.values)} data={settings.data} />
      )}
    </AdminPage>
  );
}

function SettingsForm({ data }: { data: SettingsResponse }) {
  const { t } = useTranslation();
  const save = useSaveSettings();
  const [values, setValues] = useState<SettingValues>(data.values);
  const changed = (Object.keys(values) as Key[]).filter((k) => values[k] !== data.values[k]);
  const invalid = (k: Key) => {
    const def = data.definitions[k];
    return def.kind === 'int' && (!Number.isInteger(values[k]) || (values[k] as number) < def.min || (values[k] as number) > def.max);
  };
  const valid = changed.every((k) => !invalid(k));
  const set = <K extends Key>(k: K, v: SettingValues[K]) => setValues((s) => ({ ...s, [k]: v }));
  const lastUpdate = data.updated.reduce<string | null>((max, u) => (!max || u.updatedAt > max ? u.updatedAt : max), null);

  const control = (k: Key) => {
    const def = data.definitions[k];
    const id = `set-${k.replace('.', '-')}`;
    if (def.kind === 'int') {
      return (
        <div>
          <div className="flex items-center gap-2">
            <input
              id={id}
              type="number"
              min={def.min}
              max={def.max}
              value={Number.isNaN(values[k]) ? '' : (values[k] as number)}
              onChange={(e) => set(k, e.target.valueAsNumber as never)}
              aria-invalid={invalid(k) || undefined}
              className={`${adminControl} max-w-[120px] ${invalid(k) ? 'border-danger-600' : ''}`}
            />
            <span className="text-[13px] text-ink-500">{t(`admin.settings.units.${k}`)}</span>
          </div>
          {invalid(k) && <p className="mt-1 text-xs text-danger-600">{t('admin.settings.range', { min: def.min, max: def.max })}</p>}
        </div>
      );
    }
    return (
      <select id={id} value={values[k] as string} onChange={(e) => set(k, e.target.value as never)} className={`${adminControl} max-w-[220px]`}>
        {def.values.map((v) => (
          <option key={v} value={v}>
            {t(`admin.settings.options.${k}.${v}`)}
          </option>
        ))}
      </select>
    );
  };
  const rows = (keys: Key[]) => (
    <dl className="divide-y divide-ink-100 text-[13px]">
      {keys.map((k) => (
        <div key={k} className="grid items-center gap-2 py-3 sm:grid-cols-[1fr_1fr]">
          <dt>
            <label htmlFor={`set-${k.replace('.', '-')}`} className="font-semibold text-ink-950">
              {t(`admin.settings.keys.${k}`)}
            </label>
            <p className="text-xs text-ink-500">{t(`admin.settings.hints.${k}`)}</p>
          </dt>
          <dd>{control(k)}</dd>
        </div>
      ))}
    </dl>
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-end gap-2.5">
        <span className="mr-auto text-[13px] text-ink-500">{lastUpdate ? t('admin.settings.lastUpdate', { time: formatDayTime(lastUpdate) }) : t('admin.settings.defaults')}</span>
        <Link to="/admin/audit-log?group=platform" className={adminLinkButton}>
          {t('admin.settings.history')}
        </Link>
        <AdminWrite>
          <Button
            variant="primary"
            className={adminButton.primary}
            disabled={changed.length === 0 || !valid}
            loading={save.isPending}
            onClick={() => save.mutate(Object.fromEntries(changed.map((k) => [k, values[k]])) as Partial<SettingValues>)}
          >
            {t('common.save')}
          </Button>
        </AdminWrite>
      </div>
      {save.isError && (
        <p role="alert" className="text-sm text-danger-600">
          {apiErrorMessage(t, save.error)}
        </p>
      )}
      {save.isSuccess && changed.length === 0 && (
        <p role="status" className="text-sm text-[#1a8552]">
          {t('admin.settings.saved')}
        </p>
      )}
      <div className="grid items-start gap-6 lg:grid-cols-[1.7fr_1fr]">
        <div className="space-y-6">
          <AdminCard title={t('admin.settings.operations')}>{rows(OPERATIONS)}</AdminCard>
          <AdminCard title={t('admin.settings.notifications')} subtitle={t('admin.settings.notificationsHint')}>
            {rows(NOTIFICATIONS)}
          </AdminCard>
          <AdminCard title={t('admin.settings.costs')} subtitle={t('admin.settings.costsHint')}>
            {rows(COSTS)}
          </AdminCard>
        </div>
        <StatusCards />
      </div>
    </>
  );
}

function StatusCards() {
  const { t } = useTranslation();
  const status = useSystemStatus();
  const card = (title: string, keys: string[], hint?: string) => (
    <AdminCard
      title={title}
      actions={
        <button type="button" className="text-xs font-semibold text-copper-600 hover:underline" onClick={() => void status.refetch()} disabled={status.isFetching}>
          {status.isFetching ? t('common.loading') : t('admin.settings.recheck')}
        </button>
      }
    >
      {status.isPending ? (
        <p className="text-sm text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : status.isError ? (
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <>
          <dl className="divide-y divide-ink-100 text-[13px]">
            {keys.map((k) => {
              const s = status.data.services.find((x) => x.key === k);
              if (!s) return null;
              return (
                <div key={k} className="grid grid-cols-[1fr_auto] items-center gap-2 py-3">
                  <dt>
                    <span className="font-semibold text-ink-950">{t(`admin.settings.services.${k}`)}</span>
                    {s.metrics && <span className="block truncate text-xs text-ink-500">{t(`admin.settings.details.${k}`, s.metrics)}</span>}
                  </dt>
                  <dd>
                    <StatusChip tone={STATE_TONE[s.state]}>{t(`admin.settings.states.${s.state}`)}</StatusChip>
                  </dd>
                </div>
              );
            })}
          </dl>
          {hint && <p className="mt-2 text-xs text-ink-500">{hint}</p>}
        </>
      )}
    </AdminCard>
  );
  return (
    <div className="space-y-6">
      {card(t('admin.settings.integrations'), INTEGRATIONS, t('admin.settings.integrationsHint'))}
      {card(t('admin.settings.system'), SYSTEM, status.data ? t('admin.settings.checkedAt', { time: formatDayTime(status.data.checkedAt) }) : undefined)}
    </div>
  );
}
