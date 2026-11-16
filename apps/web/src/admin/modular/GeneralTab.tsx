import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminCard, Fact } from '../components/AdminCard';
import { AdminWrite } from '../components/AdminWrite';
import { ConfirmModal } from '../components/ConfirmModal';
import { type ChipTone, StatusChip } from '../components/StatusChip';
import { formatDayTime } from '../format';
import { type ModularStatus, type ModularSystemDetail, type ModularValidateResult, useUpdateModularSystem, useValidateModularSystem } from '../modular.api';
import { reasonText } from '../modular.logic';
import { adminButton, adminControl } from '../styles';
import { ModularError } from './ModularError';

export const STATUS_TONE: Record<ModularStatus, ChipTone> = { DRAFT: 'warning', ACTIVE: 'success', HIDDEN: 'neutral' };

/** The ACTIVE preconditions as the server words them, from a validate result (preview only; the PATCH decides). */
export function activePreconditions(system: Pick<ModularSystemDetail, 'currentRev'>, data: ModularValidateResult, defaultFinish: string | undefined): string[] {
  if (system.currentRev === null) return ['no-revision'];
  const out = data.issues.map((i) => `payload:${i}`);
  if (!defaultFinish) return out;
  for (const preset of data.presets) {
    const cells = preset.modules.map((m) => data.coverage.find((c) => c.moduleKey === m.moduleKey && c.finishKey === defaultFinish));
    if (cells.some((c) => c?.state !== 'mapped')) out.push(`coverage:${preset.key}`);
    preset.modules.forEach((m, i) => {
      for (const p of cells[i]?.problems ?? []) out.push(`${p}:${m.moduleKey}:${defaultFinish}`);
    });
  }
  return [...new Set(out)];
}

type Action = 'publish' | 'republish' | 'hide';
const TARGET: Record<Action, ModularStatus> = { publish: 'ACTIVE', republish: 'ACTIVE', hide: 'HIDDEN' };
const ACTIONS: Record<ModularStatus, Action[]> = { DRAFT: ['publish'], ACTIVE: ['hide'], HIDDEN: ['republish'] };

/** MOD-2 §2 Genel: name, status actions (each through a confirmation) and the version facts. */
export function GeneralTab({ system, defaultFinish }: { system: ModularSystemDetail; defaultFinish?: string }) {
  const { t } = useTranslation();
  const update = useUpdateModularSystem(system.id);
  const validate = useValidateModularSystem(system.id);
  const [name, setName] = useState(system.name);
  const [action, setAction] = useState<Action | null>(null);
  const preconditions = useMemo(() => (validate.data ? activePreconditions(system, validate.data, defaultFinish) : null), [validate.data, system, defaultFinish]);
  const rename = name.trim();
  const close = () => {
    setAction(null);
    update.reset();
  };
  const open = (next: Action) => {
    update.reset();
    setAction(next);
    if (TARGET[next] === 'ACTIVE') validate.mutate();
  };
  return (
    <div className="space-y-6">
      <AdminCard title={t('admin.modular.general.title')}>
        <div className="space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <StatusChip tone={STATUS_TONE[system.status]}>{t(`admin.modular.status.${system.status}`)}</StatusChip>
            <AdminWrite>
              {ACTIONS[system.status].map((a) => (
                <Button key={a} variant={a === 'hide' ? 'secondary' : 'primary'} className={a === 'hide' ? adminButton.secondary : adminButton.primary} onClick={() => open(a)}>
                  {t(`admin.modular.general.actions.${a}`)}
                </Button>
              ))}
            </AdminWrite>
          </div>
          <div className="space-y-[7px]">
            <label htmlFor="mod-name" className="block text-xs font-semibold text-ink-700">
              {t('admin.modular.general.name')}
            </label>
            <div className="flex flex-wrap gap-2">
              <AdminWrite>
                <input id="mod-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} className={cn(adminControl, 'max-w-[420px]')} />
                <Button
                  variant="secondary"
                  className={adminButton.secondary}
                  disabled={rename.length === 0 || rename === system.name}
                  loading={update.isPending && action === null}
                  onClick={() => update.mutate({ contentVersion: system.contentVersion, name: rename })}
                >
                  {t('common.save')}
                </Button>
              </AdminWrite>
            </div>
            {action === null && update.isError && <ModularError error={update.error} />}
          </div>
          <dl className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <Fact label={t('admin.modular.general.currentRev')} value={system.currentRev ?? '—'} />
            <Fact label={t('admin.modular.general.publishedRev')} value={system.publishedRev ?? '—'} />
            <Fact label={t('admin.modular.general.contentVersion')} value={system.contentVersion} />
            <Fact label={t('admin.modular.general.moderatedVersion')} value={system.moderatedVersion ?? '—'} />
            {/* MOD-9c: the kind is fixed at create (read-only here). */}
            <Fact label={t('admin.modular.general.kind')} value={<span data-testid="system-kind">{t(`admin.modular.kinds.${system.kind}`)}</span>} />
            <Fact label={t('admin.modular.general.slug')} value={<span className="font-mono text-xs">{system.slug}</span>} />
            <Fact label={t('admin.modular.general.createdAt')} value={formatDayTime(system.createdAt)} />
            <Fact label={t('admin.modular.general.updatedAt')} value={formatDayTime(system.updatedAt)} />
          </dl>
        </div>
      </AdminCard>
      {action && (
        <ConfirmModal
          title={t(`admin.modular.general.confirm.${action}.title`, { name: system.name })}
          description={t(`admin.modular.general.confirm.${action}.body`)}
          confirmLabel={t(`admin.modular.general.actions.${action}`)}
          tone={action === 'hide' ? 'danger' : 'primary'}
          pending={update.isPending}
          error={update.error}
          onClose={close}
          onConfirm={() => update.mutate({ contentVersion: system.contentVersion, status: TARGET[action] }, { onSuccess: close })}
        >
          {TARGET[action] === 'ACTIVE' && (
            <div className="space-y-1 text-[13px]" data-testid="preconditions">
              <p className="font-semibold text-ink-950">{t('admin.modular.general.preconditions')}</p>
              <p className="text-xs text-ink-500">{t('admin.modular.general.preconditionsPreview')}</p>
              {validate.isPending ? (
                <p className="text-ink-500">{t('common.loading')}</p>
              ) : validate.isError ? (
                <p className="text-ink-500">{t('admin.modular.general.preconditionsUnavailable')}</p>
              ) : preconditions && preconditions.length > 0 ? (
                <ul className="list-disc pl-5 text-danger-600">
                  {preconditions.map((r) => (
                    <li key={r}>{reasonText(t, r)}</li>
                  ))}
                </ul>
              ) : (
                <p className="text-[#1a8552]">{t('admin.modular.general.preconditionsMet')}</p>
              )}
            </div>
          )}
          <ModularErrorReasons error={update.error} />
        </ConfirmModal>
      )}
    </div>
  );
}

/** The reasons of a refused status change (`MODULAR_STATUS_INVALID`), as lines inside the modal. */
function ModularErrorReasons({ error }: { error: unknown }) {
  const { t } = useTranslation();
  const reasons = (typeof error === 'object' && error !== null && 'details' in error ? (error as { details?: { reasons?: unknown } }).details?.reasons : undefined) as unknown;
  if (!Array.isArray(reasons) || reasons.length === 0) return null;
  return (
    <ul className="list-disc pl-5 text-[13px] text-danger-600" aria-label={t('admin.modular.general.reasons')}>
      {reasons.filter((r): r is string => typeof r === 'string').map((r) => (
        <li key={r}>{reasonText(t, r)}</li>
      ))}
    </ul>
  );
}
