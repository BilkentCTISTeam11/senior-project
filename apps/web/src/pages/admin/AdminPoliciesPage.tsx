import { X } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { type ChipTone, StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import {
  type PolicyRow,
  type PolicyRule,
  type PolicyVersion,
  useCreatePolicy,
  useEditPolicyDraft,
  useNewPolicyDraft,
  usePolicies,
  usePolicy,
  usePublishPolicy,
} from '../../admin/content.api';
import { formatDate, formatDayTime } from '../../admin/format';
import { settingsNav } from '../../admin/nav';
import { adminButton, adminControl, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const VERSION_TONE: Record<PolicyVersion['status'], ChipTone> = { ACTIVE: 'info', DRAFT: 'warning', ARCHIVED: 'neutral' };
const linkAction = 'text-xs font-semibold text-copper-600 hover:underline disabled:text-ink-300 disabled:no-underline';

/**
 * A17 Politikalar ve Kurallar [FR-ADM-04]: versioned policy sets. A change is a draft; publishing makes it the
 * live version and archives the previous one. The rules say what the team checks; they are not enforced in the
 * vendor editor (?C).
 */
export function AdminPoliciesPage() {
  const { t } = useTranslation();
  const list = usePolicies();
  const [selectedId, setSelectedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const current = selectedId ?? list.data?.[0]?.id;

  return (
    <AdminPage
      title={t('admin.policies.title')}
      description={t('admin.policies.subtitle')}
      subNav={<SubNav items={settingsNav} label={t('admin.nav.settings')} />}
      actions={
        <>
          <Link to="/admin/audit-log?group=platform" className={adminLinkButton}>
            {t('admin.policies.history')}
          </Link>
          <AdminWrite>
            <Button variant="primary" className={adminButton.primary} onClick={() => setCreating(true)}>
              {t('admin.policies.new')}
            </Button>
          </AdminWrite>
        </>
      }
    >
      {list.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : list.isError ? (
        <AdminCard>
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        </AdminCard>
      ) : list.data.length === 0 ? (
        <AdminCard>
          <EmptyState title={t('admin.policies.empty')} />
        </AdminCard>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[1fr_1.9fr]">
          <PolicyList rows={list.data} selectedId={current} onSelect={setSelectedId} />
          {current && <PolicyPanel key={current} id={current} />}
        </div>
      )}
      {creating && (
        <CreatePolicyModal
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setSelectedId(id);
          }}
        />
      )}
    </AdminPage>
  );
}

function PolicyList({ rows, selectedId, onSelect }: { rows: PolicyRow[]; selectedId?: string; onSelect: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.policies.sets')} actions={<span className="text-xs font-semibold text-copper-600">{t('admin.policies.count', { count: rows.length })}</span>}>
      <ul className="space-y-1.5">
        {rows.map((p) => {
          const shown = p.active ?? p.draft;
          return (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => onSelect(p.id)}
                aria-current={p.id === selectedId ? 'true' : undefined}
                className={cn('flex w-full items-center gap-3 rounded-[10px] px-3 py-3 text-left transition-colors', p.id === selectedId ? 'bg-copper-100' : 'hover:bg-ink-50')}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-semibold text-ink-950">{p.title}</span>
                  <span className="block text-xs text-ink-500">
                    {shown ? `v${shown.version} · ${t(`admin.policies.status.${shown.status}`)}` : '—'}
                    {p.active && p.draft && ` · ${t('admin.policies.draftOpen', { version: p.draft.version })}`}
                  </span>
                </span>
                {shown && <StatusChip tone={VERSION_TONE[shown.status]}>{t(`admin.policies.status.${shown.status}`)}</StatusChip>}
              </button>
            </li>
          );
        })}
      </ul>
    </AdminCard>
  );
}

function PolicyPanel({ id }: { id: string }) {
  const { t } = useTranslation();
  const detail = usePolicy(id);
  const newDraft = useNewPolicyDraft();
  const [showVersion, setShowVersion] = useState<string>();
  if (detail.isPending) {
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  }
  if (detail.isError) {
    return (
      <AdminCard>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </AdminCard>
    );
  }
  const versions = detail.data.versions;
  const draft = versions.find((v) => v.status === 'DRAFT');
  const active = versions.find((v) => v.status === 'ACTIVE');
  const shown = versions.find((v) => v.id === showVersion) ?? draft ?? active ?? versions[0];
  if (!shown) return null;
  return (
    <div className="space-y-6">
      <AdminCard
        title={detail.data.title}
        actions={
          <span className="text-xs font-semibold text-copper-600">
            v{shown.version} · {t(`admin.policies.status.${shown.status}`)}
          </span>
        }
      >
        {shown.status === 'DRAFT' ? (
          <DraftEditor key={shown.id} version={shown} />
        ) : (
          <>
            <p className="text-[13px] text-ink-700">{shown.summary}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              <StatusChip tone="neutral">{t('admin.policies.updated', { date: formatDate(shown.publishedAt ?? shown.createdAt) })}</StatusChip>
              <span className="flex-1" />
              {shown.status === 'ACTIVE' && !draft && (
                <AdminWrite>
                  <Button variant="secondary" size="sm" className="rounded-[10px]" loading={newDraft.isPending} onClick={() => newDraft.mutate(id, { onSuccess: (v) => setShowVersion(v.id) })}>
                    {t('admin.policies.newVersion')}
                  </Button>
                </AdminWrite>
              )}
              {draft && shown.id !== draft.id && (
                <button type="button" className={linkAction} onClick={() => setShowVersion(draft.id)}>
                  {t('admin.policies.openDraft', { version: draft.version })}
                </button>
              )}
            </div>
            {newDraft.isError && (
              <p role="alert" className="mt-2 text-sm text-danger-600">
                {apiErrorMessage(t, newDraft.error)}
              </p>
            )}
          </>
        )}
      </AdminCard>
      {shown.status !== 'DRAFT' && <RulesCard rules={shown.rules} />}
      <AdminCard title={t('admin.policies.versions')}>
        <ul className="divide-y divide-ink-100 text-[13px]">
          {versions.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-3 py-2.5">
              <button type="button" className={cn('font-semibold', v.id === shown.id ? 'text-ink-950' : 'text-copper-600 hover:underline')} onClick={() => setShowVersion(v.id)} aria-current={v.id === shown.id ? 'true' : undefined}>
                v{v.version}
              </button>
              <StatusChip tone={VERSION_TONE[v.status]}>{t(`admin.policies.status.${v.status}`)}</StatusChip>
              <span className="text-xs text-ink-500">{v.publishedAt ? t('admin.policies.publishedAt', { time: formatDayTime(v.publishedAt) }) : t('admin.policies.createdAt', { time: formatDayTime(v.createdAt) })}</span>
            </li>
          ))}
        </ul>
      </AdminCard>
    </div>
  );
}

function RulesCard({ rules }: { rules: PolicyRule[] }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.policies.rules')}>
      {rules.length === 0 ? (
        <EmptyState title={t('admin.policies.noRules')} />
      ) : (
        <dl className="divide-y divide-ink-100 text-[13px]">
          {rules.map((r, i) => (
            <div key={i} className="grid items-center gap-2 py-3 sm:grid-cols-[160px_1fr_auto]">
              <dt className="font-semibold text-ink-950">{r.title}</dt>
              <dd className="text-ink-700">{r.detail}</dd>
              <dd>
                <StatusChip tone={r.required ? 'info' : 'neutral'}>{r.required ? t('admin.categories.required') : t('admin.categories.optional')}</StatusChip>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <p className="mt-3 text-xs text-ink-500">{t('admin.policies.enforcementNote')}</p>
    </AdminCard>
  );
}

function RulesEditor({ rules, onChange }: { rules: PolicyRule[]; onChange: (r: PolicyRule[]) => void }) {
  const { t } = useTranslation();
  const set = (i: number, patch: Partial<PolicyRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="space-y-2">
      <p className="text-xs font-semibold text-ink-700">{t('admin.policies.rules')}</p>
      {rules.map((r, i) => (
        <div key={i} className="grid items-center gap-2 sm:grid-cols-[160px_1fr_auto_auto]">
          <input value={r.title} maxLength={60} aria-label={t('admin.policies.ruleTitle')} placeholder={t('admin.policies.ruleTitle')} onChange={(e) => set(i, { title: e.target.value })} className={adminControl} />
          <input value={r.detail} maxLength={200} aria-label={t('admin.policies.ruleDetail')} placeholder={t('admin.policies.ruleDetail')} onChange={(e) => set(i, { detail: e.target.value })} className={adminControl} />
          <label className="flex items-center gap-1.5 whitespace-nowrap text-xs text-ink-950">
            <input type="checkbox" checked={r.required} onChange={(e) => set(i, { required: e.target.checked })} className="size-4 accent-copper-500" />
            {t('admin.categories.required')}
          </label>
          <Button variant="ghost" size="sm" onClick={() => onChange(rules.filter((_, j) => j !== i))} aria-label={t('admin.policies.removeRule', { name: r.title || i + 1 })}>
            <X className="size-4" aria-hidden />
          </Button>
        </div>
      ))}
      {rules.length < 40 && (
        <button type="button" className={linkAction} onClick={() => onChange([...rules, { title: '', detail: '', required: true }])}>
          {t('admin.policies.addRule')}
        </button>
      )}
    </div>
  );
}

const rulesValid = (rules: PolicyRule[]) => rules.every((r) => r.title.trim() && r.detail.trim());
const cleanRules = (rules: PolicyRule[]) => rules.map((r) => ({ title: r.title.trim(), detail: r.detail.trim(), required: r.required }));

function DraftEditor({ version }: { version: PolicyVersion }) {
  const { t } = useTranslation();
  const edit = useEditPolicyDraft();
  const publish = usePublishPolicy();
  const [summary, setSummary] = useState(version.summary);
  const [rules, setRules] = useState<PolicyRule[]>(version.rules);
  const [confirm, setConfirm] = useState(false);
  const dirty = summary !== version.summary || JSON.stringify(rules) !== JSON.stringify(version.rules);
  const valid = summary.trim().length >= 3 && rulesValid(rules);
  return (
    <div className="space-y-4">
      <p className="rounded-[10px] bg-[#fcf0cc] px-3 py-2 text-xs font-semibold text-[#b86e14]">{t('admin.policies.draftNote')}</p>
      <div className="space-y-[7px]">
        <label htmlFor="pol-summary" className="block text-xs font-semibold text-ink-700">
          {t('admin.policies.summary')}
        </label>
        <textarea id="pol-summary" value={summary} maxLength={400} rows={3} onChange={(e) => setSummary(e.target.value)} className={cn(adminControl, 'h-auto py-2.5')} />
      </div>
      <RulesEditor rules={rules} onChange={setRules} />
      {(edit.isError || publish.isError) && (
        <p role="alert" className="text-sm text-danger-600">
          {apiErrorMessage(t, edit.error ?? publish.error)}
        </p>
      )}
      {edit.isSuccess && !dirty && (
        <p role="status" className="text-sm text-[#1a8552]">
          {t('admin.policies.draftSaved')}
        </p>
      )}
      <div className="flex justify-end gap-2.5">
        <AdminWrite>
          <Button
            variant="secondary"
            className={adminButton.secondary}
            disabled={!dirty || !valid}
            loading={edit.isPending}
            onClick={() => edit.mutate({ versionId: version.id, summary: summary.trim(), rules: cleanRules(rules) })}
          >
            {t('admin.policies.saveDraft')}
          </Button>
        </AdminWrite>
        <AdminWrite>
          <Button variant="primary" className={adminButton.primary} disabled={dirty || !valid} onClick={() => setConfirm(true)}>
            {t('admin.policies.publish')}
          </Button>
        </AdminWrite>
      </div>
      {dirty && <p className="text-right text-xs text-ink-500">{t('admin.policies.saveBeforePublish')}</p>}
      {confirm && (
        <ConfirmModal
          title={t('admin.policies.publishTitle', { version: version.version })}
          description={t('admin.policies.publishBody')}
          confirmLabel={t('admin.policies.publish')}
          pending={publish.isPending}
          error={publish.error}
          onClose={() => setConfirm(false)}
          onConfirm={() => publish.mutate(version.id, { onSuccess: () => setConfirm(false) })}
        />
      )}
    </div>
  );
}

const keyFrom = (title: string) =>
  title
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşü]/g, (c) => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' })[c] ?? c)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

function CreatePolicyModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const create = useCreatePolicy();
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [rules, setRules] = useState<PolicyRule[]>([{ title: '', detail: '', required: true }]);
  const key = keyFrom(title);
  const valid = title.trim().length >= 3 && key.length >= 3 && summary.trim().length >= 3 && rulesValid(rules);
  return (
    <div className="fixed inset-0 z-40 overflow-y-auto bg-ink-950/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-policy-title"
        className="mx-auto w-full max-w-[640px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
        onKeyDown={(e) => e.key === 'Escape' && !create.isPending && onClose()}
      >
        <h2 id="new-policy-title" className="text-[17px] font-semibold text-ink-950">
          {t('admin.policies.new')}
        </h2>
        <div className="space-y-[7px]">
          <label htmlFor="np-title" className="block text-xs font-semibold text-ink-700">
            {t('admin.policies.policyTitle')}
          </label>
          <input id="np-title" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} className={adminControl} />
          {key && <p className="font-mono text-xs text-ink-500">{key}</p>}
        </div>
        <div className="space-y-[7px]">
          <label htmlFor="np-summary" className="block text-xs font-semibold text-ink-700">
            {t('admin.policies.summary')}
          </label>
          <textarea id="np-summary" value={summary} maxLength={400} rows={3} onChange={(e) => setSummary(e.target.value)} className={cn(adminControl, 'h-auto py-2.5')} />
        </div>
        <RulesEditor rules={rules} onChange={setRules} />
        <p className="text-xs text-ink-500">{t('admin.policies.createsDraft')}</p>
        {create.isError && (
          <p role="alert" className="text-sm text-danger-600">
            {apiErrorMessage(t, create.error)}
          </p>
        )}
        <div className="flex justify-end gap-2.5">
          <Button variant="secondary" className={adminButton.secondary} onClick={onClose} disabled={create.isPending}>
            {t('common.cancel')}
          </Button>
          <AdminWrite>
            <Button
              variant="primary"
              className={adminButton.primary}
              disabled={!valid}
              loading={create.isPending}
              onClick={() => create.mutate({ key, title: title.trim(), summary: summary.trim(), rules: cleanRules(rules) }, { onSuccess: (p) => onCreated(p.id) })}
            >
              {t('admin.policies.create')}
            </Button>
          </AdminWrite>
        </div>
      </div>
    </div>
  );
}
