import { FolderKanban, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { isApiError } from '../api/client';
import { useMe } from '../auth/auth.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Chip, ChipRow } from '../components/ui/Chip';
import { Field, Select } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { toErrorText } from '../lib/errorText';
import { PROJECT_STATUSES, useClients, useCreateProject, useProjects, type CreateProjectBody, type ProjectStatus } from '../projects/projects.api';

/** The value of the client select that means "a new client from the fields below". */
const NEW_CLIENT = 'new';
const NO_CLIENT = 'none';

/** PRO-V1-2: an interior designer's client projects. Creating needs Pro tools; existing projects stay after a downgrade. */
export function ProjectsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  // B12: status filter persisted in URL
  const [searchParams, setSearchParams] = useSearchParams();
  const me = useMe();
  const proTools = me.data?.entitlements.proTools === true;
  // B10: back button respects referrer (profile vs rooms)
  const backTo = (location.state as { from?: string } | null)?.from === 'profile' ? '/profile' : '/rooms';
  // B12: read status from URL param
  const statusParam = searchParams.get('status') as ProjectStatus | null;
  const status = statusParam && PROJECT_STATUSES.includes(statusParam) ? statusParam : undefined;
  const setStatus = (s: ProjectStatus | undefined) => {
    const next = new URLSearchParams(searchParams);
    if (s) next.set('status', s);
    else next.delete('status');
    setSearchParams(next, { replace: true });
  };
  const projects = useProjects(status);
  const [formOpen, setFormOpen] = useState(false);
  const clients = useClients(formOpen);
  const create = useCreateProject();
  const [name, setName] = useState('');
  const [clientChoice, setClientChoice] = useState<string>(NEW_CLIENT);
  const [clientName, setClientName] = useState('');
  const [clientEmail, setClientEmail] = useState('');
  const [clientPhone, setClientPhone] = useState('');

  const newClient = clientChoice === NEW_CLIENT;
  const canSubmit = name.trim() !== '' && (!newClient || clientName.trim() !== '');

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    const body: CreateProjectBody = { name: name.trim() };
    if (newClient) body.client = { name: clientName.trim(), email: clientEmail.trim() || null, phone: clientPhone.trim() || null };
    else if (clientChoice !== NO_CLIENT) body.clientId = clientChoice;
    create.mutate(body, { onSuccess: (detail) => void navigate(`/projects/${detail.id}`) });
  };

  return (
    <div className="space-y-4">
      <PageHeader
        title={t('projects.title')}
        back={backTo}
        actions={
          proTools && (
            <Button size="sm" onClick={() => setFormOpen((o) => !o)} aria-expanded={formOpen}>
              <Plus className="size-4" aria-hidden />
              {t('projects.new')}
            </Button>
          )
        }
      />
      {me.data && !proTools && (
        <Alert>
          {t('projects.proOnly')}{' '}
          <Link to="/plans" className="underline">{t('projects.seePlans')}</Link>
        </Alert>
      )}
      {formOpen && proTools && (
        <Card className="p-4">
          <form className="space-y-3" onSubmit={submit} data-testid="project-form">
            <Field label={t('projects.fields.name')} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} autoFocus />
            <Select label={t('projects.fields.client')} value={clientChoice} onChange={(e) => setClientChoice(e.target.value)}>
              <option value={NEW_CLIENT}>{t('projects.newClient')}</option>
              <option value={NO_CLIENT}>{t('projects.noClient')}</option>
              {clients.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
            {newClient && (
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label={t('projects.fields.clientName')} value={clientName} maxLength={120} onChange={(e) => setClientName(e.target.value)} />
                <Field label={t('projects.fields.clientEmail')} type="email" value={clientEmail} maxLength={254} onChange={(e) => setClientEmail(e.target.value)} />
                <Field label={t('projects.fields.clientPhone')} type="tel" value={clientPhone} maxLength={40} onChange={(e) => setClientPhone(e.target.value)} />
              </div>
            )}
            <p className="text-xs text-ink-500">{t('projects.clientPrivacy')}</p>
            <Button type="submit" disabled={!canSubmit} loading={create.isPending}>{t('projects.create')}</Button>
          </form>
          {create.isError && (
            <Alert tone="danger" className="mt-3">
              {toErrorText(t, create.error, 'projects')}{' '}
              {isApiError(create.error) && create.error.code === 'FEATURE_NOT_IN_PLAN' && <Link to="/plans" className="underline">{t('projects.seePlans')}</Link>}
            </Alert>
          )}
        </Card>
      )}
      {/* B3: hide filters for free users who can't create projects and have none */}
      {(proTools || (projects.data?.length ?? 0) > 0) && (
        <ChipRow>
          <Chip active={status === undefined} onClick={() => setStatus(undefined)}>{t('projects.filterAll')}</Chip>
          {PROJECT_STATUSES.map((s) => (
            <Chip key={s} active={status === s} onClick={() => setStatus(s)}>{t(`projects.status.${s}`)}</Chip>
          ))}
        </ChipRow>
      )}
      {projects.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {projects.isError && <Alert tone="danger">{t('common.error')}</Alert>}
      {projects.data?.length === 0 && (
        <div className="flex flex-col items-center rounded-xl border border-ink-200 bg-ink-50 p-10 text-center">
          <FolderKanban className="size-10 text-ink-300" aria-hidden />
          <h2 className="mt-3 text-lg font-semibold">{status ? t('projects.emptyFiltered') : t('projects.empty')}</h2>
          {!status && me.data && (
            <p className="mt-1 text-sm text-ink-500">
              {t(proTools ? 'projects.emptyBodyPro' : 'projects.emptyBody')}
            </p>
          )}
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {projects.data?.map((p) => (
          <li key={p.id}>
            <Link to={`/projects/${p.id}`} className="block rounded-xl border border-ink-200 bg-white p-4 hover:bg-ink-50" data-testid={`project-card-${p.id}`}>
              <h2 className="truncate text-base font-semibold">{p.name}</h2>
              <p className="mt-0.5 text-sm text-ink-500">
                {[t(`projects.status.${p.status}`), p.client?.name ?? t('projects.noClient')].join(' · ')}
              </p>
              <p className="mt-2 text-xs text-ink-500">{t('projects.homeCount', { count: p.homeCount })}</p>
              {p.presentationUnseen && (
                <p className="mt-2 inline-block rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">{t('projects.presentation.newAnswers')}</p>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
