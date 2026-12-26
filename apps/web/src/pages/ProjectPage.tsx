import { Copy, Link2, Trash2 } from 'lucide-react';
import { type ComponentType, lazy, Suspense, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, Select, TextArea } from '../components/ui/Field';
import { PageHeader } from '../components/ui/PageHeader';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import {
  PROJECT_STATUSES,
  useClients,
  useCreateClient,
  useCreateProjectShare,
  useDeleteClient,
  useDeleteProject,
  useLinkHome,
  useProject,
  useProjectShares,
  useRevokeProjectShare,
  useUnlinkHome,
  useUpdateClient,
  useUpdateProject,
  type ProjectDetail,
  type ProjectStatus,
} from '../projects/projects.api';
import { ExternalProductsCard } from '../projects/ExternalProductsCard';
import { PresentationCard } from '../projects/PresentationCard';
import { QuoteRequestCard } from '../projects/QuoteRequestCard';
import { RendersCard } from '../projects/RendersCard';
import { SampleRequestCard } from '../projects/SampleRequestCard';
import { useHomes } from '../rooms/homes.api';

/** PRO-V1-24: not in the first load; without it (a chunk that cannot be loaded) the rest of the project still opens. */
const MoodboardCard = lazy<ComponentType<{ projectId: string }>>(() =>
  import('../projects/moodboard/MoodboardCard').then((m) => ({ default: m.MoodboardCard }), () => ({ default: () => null })),
);

/** PRO-V1-2: one client project — its details, client, linked homes with their designs, and the client's read-only links. */
export function ProjectPage() {
  const { t } = useTranslation();
  const { id } = useParams<{ id: string }>();
  const project = useProject(id);
  if (project.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  // B11: 400 (invalid id format) is also not found
  const notFound = project.isError && isApiError(project.error) && (project.error.statusCode === 404 || project.error.statusCode === 400);
  // Keyed: a project that is already cached opens without a loading state, and nothing typed for one project may stay for the next.
  if (project.data && !notFound) return <ProjectBody key={project.data.id} project={project.data} />;
  return (
    <Alert tone="danger">
      {notFound ? t('projects.errors.NOT_FOUND') : t('projects.loadFailed')}
      {!notFound && <Button size="sm" variant="secondary" className="ml-2" onClick={() => void project.refetch()}>{t('projects.retry')}</Button>}
    </Alert>
  );
}

function ProjectBody({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-4">
      <PageHeader title={project.name} subtitle={t(`projects.status.${project.status}`)} back="/projects" />
      <DetailsCard project={project} />
      {/* Remount on a client change: the form's fields start from the new client. */}
      <ClientCard key={project.client?.id ?? 'none'} project={project} />
      {project.features?.moodboard === true && (
        <Suspense fallback={null}>
          <MoodboardCard projectId={project.id} />
        </Suspense>
      )}
      <HomesCard project={project} />
      <ExternalProductsCard project={project} />
      <RendersCard project={project} />
      <SharesCard projectId={project.id} />
      <PresentationCard project={project} />
      <QuoteRequestCard project={project} />
      <SampleRequestCard project={project} />
      <DeleteCard project={project} />
    </div>
  );
}

function DetailsCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const update = useUpdateProject(project.id);
  const [name, setName] = useState(project.name);
  const [status, setStatus] = useState<ProjectStatus>(project.status);
  const [note, setNote] = useState(project.note ?? '');
  const dirty = name.trim() !== project.name || status !== project.status || note.trim() !== (project.note ?? '');
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dirty || !name.trim()) return;
    update.mutate({ name: name.trim(), status, note: note.trim() || null }, { onSuccess: () => showToast(t('projects.saved')) });
  };
  return (
    <Card className="p-4">
      <SectionLabel>{t('projects.details')}</SectionLabel>
      <form className="mt-3 space-y-3" onSubmit={submit} data-testid="project-details">
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
          <Field label={t('projects.fields.name')} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
          <Select label={t('projects.fields.status')} value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus)}>
            {PROJECT_STATUSES.map((s) => <option key={s} value={s}>{t(`projects.status.${s}`)}</option>)}
          </Select>
        </div>
        <TextArea label={t('projects.fields.note')} value={note} maxLength={2000} rows={3} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" disabled={!dirty || !name.trim()} loading={update.isPending}>{t('common.save')}</Button>
      </form>
      {update.isError && <Alert tone="danger" className="mt-3">{toErrorText(t, update.error, 'projects')}</Alert>}
    </Card>
  );
}

const NEW_CLIENT = 'new';
const NO_CLIENT = 'none';

function ClientCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const client = project.client;
  const updateClient = useUpdateClient(project.id);
  const updateProject = useUpdateProject(project.id);
  const createClient = useCreateClient();
  const deleteClient = useDeleteClient(); // B2
  const [changing, setChanging] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false); // B2
  const clients = useClients(changing || !client);
  const [name, setName] = useState(client?.name ?? '');
  const [email, setEmail] = useState(client?.email ?? '');
  const [phone, setPhone] = useState(client?.phone ?? '');
  const [note, setNote] = useState(client?.note ?? '');
  // B5: when changing, default to current or NO_CLIENT so "new client" fields don't open by default
  const [choice, setChoice] = useState<string>(client ? NO_CLIENT : NEW_CLIENT);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');

  // B6: find if the current client is used in other projects
  const clientData = clients.data?.find((c) => c.id === client?.id);
  const sharedClientCount = clientData?.projectCount ?? 0;
  // B2: can delete client if only used in this project
  const canDeleteClient = client && sharedClientCount === 1;

  const dirty = client !== null && (name.trim() !== client.name || email.trim() !== (client.email ?? '') || phone.trim() !== (client.phone ?? '') || note.trim() !== (client.note ?? ''));
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (!client || !dirty || !name.trim()) return;
    updateClient.mutate(
      { id: client.id, body: { name: name.trim(), email: email.trim() || null, phone: phone.trim() || null, note: note.trim() || null } },
      { onSuccess: () => showToast(t('projects.saved')) },
    );
  };
  const assign = (e: React.FormEvent) => {
    e.preventDefault();
    const done = { onSuccess: () => setChanging(false) };
    if (choice === NO_CLIENT) return updateProject.mutate({ clientId: null }, done);
    if (choice !== NEW_CLIENT) return updateProject.mutate({ clientId: choice }, done);
    if (!newName.trim()) return;
    createClient.mutate(
      { name: newName.trim(), email: newEmail.trim() || null, phone: newPhone.trim() || null },
      { onSuccess: (c) => updateProject.mutate({ clientId: c.id }, done) },
    );
  };
  // B2: delete client entirely (removes from project first)
  const handleDeleteClient = () => {
    if (!client) return;
    updateProject.mutate(
      { clientId: null },
      {
        onSuccess: () => {
          deleteClient.mutate(client.id, {
            onSuccess: () => {
              setConfirmDelete(false);
              showToast(t('projects.clientDeleted'));
            },
          });
        },
      },
    );
  };
  const error = updateClient.error ?? updateProject.error ?? createClient.error ?? deleteClient.error;

  return (
    <Card className="p-4" data-testid="project-client">
      <SectionLabel>{t('projects.client')}</SectionLabel>
      {client && !changing && (
        <form className="mt-3 space-y-3" onSubmit={save}>
          {/* B6: warn when editing a client shared across projects */}
          {sharedClientCount > 1 && (
            <p className="text-sm text-amber-600">{t('projects.clientSharedWarning', { count: sharedClientCount })}</p>
          )}
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('projects.fields.clientName')} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            <Field label={t('projects.fields.clientEmail')} type="email" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} />
            <Field label={t('projects.fields.clientPhone')} type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <TextArea label={t('projects.fields.clientNote')} value={note} maxLength={1000} rows={2} onChange={(e) => setNote(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!dirty || !name.trim()} loading={updateClient.isPending}>{t('common.save')}</Button>
            <Button type="button" variant="secondary" onClick={() => setChanging(true)}>{t('projects.changeClient')}</Button>
            {/* B2: delete button for clients used only in this project */}
            {canDeleteClient && !confirmDelete && (
              <Button type="button" variant="ghost" className="text-red-600" onClick={() => setConfirmDelete(true)}>
                <Trash2 className="size-4 mr-1" aria-hidden />
                {t('projects.deleteClient')}
              </Button>
            )}
            {confirmDelete && (
              <div className="flex items-center gap-2 rounded border border-red-200 bg-red-50 px-3 py-1">
                <span className="text-sm text-red-700">{t('projects.confirmDeleteClient')}</span>
                <Button type="button" size="sm" variant="danger" loading={deleteClient.isPending || updateProject.isPending} onClick={handleDeleteClient}>{t('common.delete')}</Button>
                <Button type="button" size="sm" variant="secondary" onClick={() => setConfirmDelete(false)}>{t('common.cancel')}</Button>
              </div>
            )}
          </div>
        </form>
      )}
      {(!client || changing) && (
        <form className="mt-3 space-y-3" onSubmit={assign}>
          {!client && <p className="text-sm text-ink-500">{t('projects.noClientYet')}</p>}
          <Select label={t('projects.fields.client')} value={choice} onChange={(e) => setChoice(e.target.value)}>
            {/* B5: when changing, put NO_CLIENT first so it's the default and the form is cleaner */}
            {client && <option value={NO_CLIENT}>{t('projects.noClient')}</option>}
            <option value={NEW_CLIENT}>{t('projects.newClient')}</option>
            {clients.data?.filter((c) => c.id !== client?.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          {choice === NEW_CLIENT && (
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label={t('projects.fields.clientName')} value={newName} maxLength={120} onChange={(e) => setNewName(e.target.value)} />
              <Field label={t('projects.fields.clientEmail')} type="email" value={newEmail} maxLength={254} onChange={(e) => setNewEmail(e.target.value)} />
              <Field label={t('projects.fields.clientPhone')} type="tel" value={newPhone} maxLength={40} onChange={(e) => setNewPhone(e.target.value)} />
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={choice === NEW_CLIENT && !newName.trim()} loading={updateProject.isPending || createClient.isPending}>
              {/* B5: show "Remove client" when removing, "Assign client" when assigning */}
              {choice === NO_CLIENT ? t('projects.removeClient') : t('projects.assignClient')}
            </Button>
            {changing && <Button type="button" variant="secondary" onClick={() => setChanging(false)}>{t('common.cancel')}</Button>}
          </div>
        </form>
      )}
      <p className="mt-3 text-xs text-ink-500">{t('projects.clientPrivacy')}</p>
      {error != null && <Alert tone="danger" className="mt-3">{toErrorText(t, error, 'projects')}</Alert>}
    </Card>
  );
}

function HomesCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const homes = useHomes();
  const link = useLinkHome(project.id);
  const unlink = useUnlinkHome(project.id);
  const linked = new Set(project.homes.map((h) => h.id));
  const candidates = homes.data?.filter((h) => !linked.has(h.id)) ?? [];
  const [homeId, setHomeId] = useState('');
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (!homeId) return;
    link.mutate(homeId, { onSuccess: () => setHomeId('') });
  };
  const error = link.error ?? unlink.error;
  // B4: extract projectName from HOME_IN_OTHER_PROJECT error
  const errorText = (() => {
    if (!error) return null;
    if (isApiError(error) && error.code === 'HOME_IN_OTHER_PROJECT') {
      const body = error as { projectName?: string };
      if (body.projectName) {
        return t('projects.errors.HOME_IN_OTHER_PROJECT_NAMED', { projectName: body.projectName });
      }
    }
    return toErrorText(t, error, 'projects');
  })();
  return (
    <Card className="p-4" data-testid="project-homes">
      <SectionLabel>{t('projects.homes')}</SectionLabel>
      {project.homes.length === 0 && <p className="mt-2 text-sm text-ink-500">{t('projects.noHomes')}</p>}
      <ul className="mt-3 space-y-3">
        {project.homes.map((h) => (
          <li key={h.id} className="rounded-xl border border-ink-200 bg-white p-3" data-testid={`project-home-${h.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <Link to={`/homes/${h.id}`} className="block truncate font-semibold hover:underline">{h.name}</Link>
                <p className="text-xs text-ink-500">{t('projects.homeMeta', { levels: h.levelCount, rooms: h.spaceCount })}</p>
              </div>
              <Button size="sm" variant="ghost" loading={unlink.isPending && unlink.variables === h.id} onClick={() => unlink.mutate(h.id)}>
                {t('projects.unlinkHome')}
              </Button>
            </div>
            {h.designSets.length === 0 && h.designs.length === 0 && <p className="mt-2 text-sm text-ink-500">{t('projects.noDesigns')}</p>}
            {(h.designSets.length > 0 || h.designs.length > 0) && (
              <ul className="mt-2 space-y-1 text-sm">
                {h.designSets.map((s) => (
                  <li key={s.id}>
                    <Link to={`/homes/${h.id}/designs/${s.id}`} className="hover:underline">{s.name}</Link>
                    <span className="text-ink-500"> · {t('projects.setMeta', { count: s.memberCount })}</span>
                  </li>
                ))}
                {h.designs.map((d) => (
                  <li key={d.id}>
                    <Link to={`/editor/${d.id}`} className="hover:underline">{d.name}</Link>
                    <span className="text-ink-500"> · {d.roomName}</span>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
      <form className="mt-3 grid items-end gap-3 sm:grid-cols-[1fr_auto]" onSubmit={add}>
        <Select label={t('projects.addHome')} value={homeId} onChange={(e) => setHomeId(e.target.value)} disabled={candidates.length === 0}>
          <option value="">{candidates.length === 0 ? t('projects.noCandidateHomes') : t('projects.pickHome')}</option>
          {candidates.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
        </Select>
        <Button type="submit" variant="secondary" disabled={!homeId} loading={link.isPending}>{t('projects.linkHome')}</Button>
      </form>
      <p className="mt-2 text-xs text-ink-500">{t('projects.homesHint')}</p>
      {errorText && <Alert tone="danger" className="mt-3">{errorText}</Alert>}
    </Card>
  );
}

const EXPIRY_OPTIONS = ['', '7', '30', '90'] as const;

function SharesCard({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const shares = useProjectShares(projectId);
  const create = useCreateProjectShare(projectId);
  const revoke = useRevokeProjectShare(projectId);
  const [expiry, setExpiry] = useState<string>('');
  // B1: track both url and hint so we know which row was just created
  const [created, setCreated] = useState<{ url: string; hint: string } | null>(null);
  const date = (v: string | null) => (v ? new Date(v).toLocaleDateString(i18n.language) : t('projects.shareForever'));
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast(t('projects.copied'));
    } catch {
      showToast(t('projects.copyFailed'));
    }
  };
  const active = shares.data?.filter((s) => s.active) ?? [];
  // B13: show expired/revoked links too with their status
  const inactive = shares.data?.filter((s) => !s.active) ?? [];
  const error = create.error ?? revoke.error;
  return (
    <Card className="p-4" data-testid="project-shares">
      <SectionLabel>{t('projects.shares')}</SectionLabel>
      <p className="mt-1 text-sm text-ink-500">{t('projects.sharesHint')}</p>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Select className="w-48" label={t('projects.shareExpiry')} value={expiry} onChange={(e) => setExpiry(e.target.value)}>
          {EXPIRY_OPTIONS.map((v) => <option key={v} value={v}>{v ? t('projects.shareDays', { count: Number(v) }) : t('projects.shareForever')}</option>)}
        </Select>
        <Button
          variant="secondary"
          loading={create.isPending}
          onClick={() => create.mutate(expiry ? { expiresInDays: Number(expiry) } : {}, {
            onSuccess: (s) => setCreated({ url: s.url, hint: s.url.slice(-4) }),
          })}
        >
          <Link2 className="size-4" aria-hidden />
          {t('projects.createShare')}
        </Button>
      </div>
      {created && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-white p-2 text-sm">
          <span className="min-w-0 flex-1 truncate" data-testid="project-share-url">{created.url}</span>
          <Button size="sm" variant="secondary" onClick={() => void copy(created.url)}>
            <Copy className="size-4" aria-hidden />
            {t('projects.copy')}
          </Button>
        </div>
      )}
      {active.length > 0 && (
        <ul className="mt-3 space-y-2 text-sm">
          {active.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2">
              {/* B1: show tokenHint to distinguish rows */}
              <span>
                <code className="mr-2 rounded bg-ink-100 px-1.5 py-0.5 font-mono text-xs">…{s.tokenHint}</code>
                {t('projects.shareRow', { created: date(s.createdAt), expires: date(s.expiresAt) })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                loading={revoke.isPending && revoke.variables === s.id}
                onClick={() => {
                  // B1: clear the "created" box if we're revoking the just-created link
                  if (created && s.tokenHint === created.hint) setCreated(null);
                  revoke.mutate(s.id);
                }}
              >
                {t('projects.revokeShare')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {/* B13: show inactive links with status */}
      {inactive.length > 0 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-sm text-ink-500">{t('projects.inactiveShares', { count: inactive.length })}</summary>
          <ul className="mt-2 space-y-1 text-sm text-ink-500">
            {inactive.map((s) => (
              <li key={s.id}>
                <code className="mr-2 rounded bg-ink-100 px-1.5 py-0.5 font-mono text-xs">…{s.tokenHint}</code>
                {s.revokedAt ? t('projects.shareRevoked', { date: date(s.revokedAt) }) : t('projects.shareExpired', { date: date(s.expiresAt) })}
              </li>
            ))}
          </ul>
        </details>
      )}
      {/* B13: empty state when no shares exist */}
      {shares.data?.length === 0 && <p className="mt-3 text-sm text-ink-500">{t('projects.noShares')}</p>}
      {error != null && <Alert tone="danger" className="mt-3">{toErrorText(t, error, 'projects')}</Alert>}
    </Card>
  );
}

function DeleteCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const remove = useDeleteProject(project.id);
  const [confirming, setConfirming] = useState(false);
  const deleting = useRef(false);
  return (
    <Card className="space-y-2 p-4">
      {confirming ? (
        <Alert tone="danger">
          <p>{t('projects.deleteConfirm', { name: project.name })}</p>
          {project.features?.moodboard === true && <p className="mt-1">{t('projects.moodboard.goesWithProject')}</p>}
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" loading={remove.isPending}
              onClick={() => {
                if (deleting.current) return;
                deleting.current = true;
                remove.mutate(undefined, {
                  onSuccess: () => void navigate('/projects', { replace: true }), // replace: back does not return to the deleted project
                  onSettled: () => { deleting.current = false; },
                });
              }}>
              {t('projects.deleteYes')}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>{t('common.cancel')}</Button>
          </div>
        </Alert>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          <Trash2 className="size-4" aria-hidden />
          {t('projects.delete')}
        </Button>
      )}
      <p className="text-xs text-ink-500">{t('projects.deleteNote')}</p>
      {remove.isError && <Alert tone="danger">{toErrorText(t, remove.error, 'projects')}</Alert>}
    </Card>
  );
}
