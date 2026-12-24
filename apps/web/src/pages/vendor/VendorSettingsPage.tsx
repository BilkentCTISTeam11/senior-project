import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import {
  type NotificationChannel,
  type NotificationEvent,
  type TeamInvite,
  type TeamMember,
  useInviteMember,
  useNotificationPrefs,
  useRemoveMember,
  useResendInvite,
  useRevokeInvite,
  useSaveNotificationPrefs,
  useTeam,
} from '../../vendor/account.api';
import { Panel } from '../../vendor/components/ReviewParts';
import { useMfaStatus } from '../../auth/mfa.api';
import { SessionsList } from '../../auth/SessionsList';
import { isEmbedded } from '../../embed/host';
import { toErrorText } from '../../lib/errorText';

const pill = 'inline-flex h-[26px] shrink-0 items-center rounded-full px-3 text-xs font-semibold';
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]!.toLocaleUpperCase('tr'))
    .join('');

/**
 * V19 Ekip & Ayarlar [FR-MOB-14]: who works in the vendor account, invitations, the member's own notification
 * preferences and the account security links. The OWNER manages the team; everyone edits their own preferences.
 */
export function VendorSettingsPage() {
  const { t } = useTranslation();
  const { isOwner, canWrite, vendor } = useVendorAccess();
  const team = useTeam();
  const [inviting, setInviting] = useState(false);
  const canManage = isOwner && canWrite;
  const count = (team.data?.members.length ?? 0) + (team.data?.invites.length ?? 0);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorTeam.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorTeam.subtitle')}</p>
        </div>
        {!vendor.entitlements.planHidden && (
          <Link
            to="/vendor/plan"
            className="inline-flex h-[38px] items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100"
          >
            {t('vendorTeam.planLink')}
          </Link>
        )}
        {canManage && (
          <Button size="sm" onClick={() => setInviting((v) => !v)}>
            {t('vendorTeam.add')}
          </Button>
        )}
      </div>

      {!isOwner && <Alert tone="info">{t('vendorTeam.ownerOnly')}</Alert>}

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_540px]">
        <Panel
          title={t('vendorTeam.members')}
          action={
            <span className="text-xs font-medium text-emerald-600">
              {t('vendorTeam.users', { count })}
            </span>
          }
        >
          {inviting && canManage && <InviteForm onDone={() => setInviting(false)} />}
          {team.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
          {team.isError && (
            <div className="space-y-3" role="alert">
              <Alert tone="danger">{t('common.error')}</Alert>
              <Button variant="secondary" size="sm" onClick={() => void team.refetch()}>
                {t('common.retry')}
              </Button>
            </div>
          )}
          <ul className="divide-y divide-ink-200">
            {team.data?.members.map((member) => (
              <MemberRow key={member.id} member={member} canManage={canManage} />
            ))}
            {team.data?.invites.map((invite) => (
              <InviteRow key={invite.id} invite={invite} canManage={canManage} />
            ))}
          </ul>
        </Panel>

        <div className="space-y-4">
          <ProfilePanel />
          <NotificationsPanel />
          <SecurityPanel />
          <SessionsList
            frame={(title, _hint, body) => (
              <Panel title={title}>
                <p className="mb-3 text-sm text-ink-500">{t('vendorTeam.sessionsHint')}</p>
                {body}
              </Panel>
            )}
          />
        </div>
      </div>
    </section>
  );
}

function InviteForm({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const invite = useInviteMember();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [jobTitle, setJobTitle] = useState('');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    invite.mutate(
      { name: name.trim(), email: email.trim(), jobTitle: jobTitle.trim() || undefined },
      {
        onSuccess: () => {
          showToast(t('vendorTeam.invited', { email: email.trim() }));
          onDone();
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      className="mb-5 space-y-3 rounded-xl border border-ink-200 bg-ink-50 p-4"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('vendorTeam.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={80}
        />
        <Field
          label={t('vendorTeam.email')}
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </div>
      <Field
        label={t('vendorTeam.jobTitle')}
        hint={t('vendorTeam.jobTitleHint')}
        value={jobTitle}
        onChange={(e) => setJobTitle(e.target.value)}
        maxLength={60}
      />
      {invite.isError && (
        <Alert tone="danger">
          {isApiError(invite.error)
            ? toErrorText(t, invite.error, 'vendorTeam')
            : t('common.error')}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={invite.isPending}>
          {t('vendorTeam.sendInvite')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function Avatar({ name, tone }: { name: string; tone: 'green' | 'copper' }) {
  return (
    <span
      className={cn(
        'flex size-10 shrink-0 items-center justify-center rounded-full text-xs font-bold',
        tone === 'green' ? 'bg-emerald-100 text-emerald-600' : 'bg-copper-100 text-copper-600',
      )}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}

function MemberRow({ member, canManage }: { member: TeamMember; canManage: boolean }) {
  const { t } = useTranslation();
  const remove = useRemoveMember();
  const removable = canManage && member.role !== 'OWNER' && !member.self;
  return (
    <li className="flex flex-wrap items-center gap-3 py-4" data-testid="team-member">
      <Avatar name={member.name} tone={member.role === 'OWNER' ? 'green' : 'copper'} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-ink-950">
          {member.name}
          {member.self && (
            <span className="ml-2 text-xs font-normal text-ink-500">{t('vendorTeam.you')}</span>
          )}
        </p>
        <p className="truncate text-xs text-ink-500">{member.email}</p>
      </div>
      <span className={cn(pill, 'bg-ink-100 text-ink-700')}>
        {member.role === 'OWNER'
          ? t('vendorTeam.owner')
          : (member.jobTitle ?? t('vendorTeam.member'))}
      </span>
      <span className={cn(pill, 'bg-emerald-100 text-emerald-600')}>{t('vendorTeam.active')}</span>
      {removable && (
        <Button
          size="sm"
          variant="secondary"
          loading={remove.isPending}
          onClick={() => {
            if (window.confirm(t('vendorTeam.confirmRemove', { name: member.name })))
              remove.mutate(member.id);
          }}
        >
          {t('vendorTeam.remove')}
        </Button>
      )}
    </li>
  );
}

function InviteRow({ invite, canManage }: { invite: TeamInvite; canManage: boolean }) {
  const { t } = useTranslation();
  const resend = useResendInvite();
  const revoke = useRevokeInvite();
  return (
    <li className="flex flex-wrap items-center gap-3 py-4" data-testid="team-invite">
      <Avatar name={invite.name} tone="copper" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold text-ink-950">{invite.name}</p>
        <p className="truncate text-xs text-ink-500">{invite.email}</p>
      </div>
      <span className={cn(pill, 'bg-ink-100 text-ink-700')}>
        {invite.jobTitle ?? t('vendorTeam.member')}
      </span>
      <span
        className={cn(
          pill,
          invite.expired ? 'bg-danger-600/10 text-danger-600' : 'bg-copper-100 text-copper-600',
        )}
      >
        {invite.expired ? t('vendorTeam.expired') : t('vendorTeam.invitedBadge')}
      </span>
      {canManage && (
        <>
          <Button
            size="sm"
            variant="secondary"
            loading={resend.isPending}
            onClick={() =>
              resend.mutate(invite.id, {
                onSuccess: () => showToast(t('vendorTeam.resent')),
                onError: (error) => showToast(toErrorText(t, error, 'vendorTeam')),
              })
            }
          >
            {t('vendorTeam.resend')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            loading={revoke.isPending}
            onClick={() => revoke.mutate(invite.id)}
          >
            {t('vendorTeam.revoke')}
          </Button>
        </>
      )}
    </li>
  );
}

function NotificationsPanel() {
  const { t } = useTranslation();
  const query = useNotificationPrefs();
  const save = useSaveNotificationPrefs();
  const [edits, setEdits] = useState<Partial<Record<NotificationEvent, NotificationChannel>>>({});
  const { readOnly } = useVendorAccess();

  const draft = query.data ? { ...query.data.prefs, ...edits } : null;
  const dirty = draft && query.data && JSON.stringify(draft) !== JSON.stringify(query.data.prefs);

  return (
    <Panel
      title={t('vendorTeam.notifications')}
      action={
        <Button
          size="sm"
          variant="secondary"
          disabled={!dirty}
          loading={save.isPending}
          onClick={() =>
            draft &&
            save.mutate(draft, {
              onSuccess: () => {
                setEdits({});
                showToast(t('vendorTeam.saved'));
              },
            })
          }
        >
          {t('vendorTeam.save')}
        </Button>
      }
    >
      {query.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {query.isError && <Alert tone="danger">{t('common.error')}</Alert>}
      {draft && query.data && (
        <ul className="divide-y divide-ink-100">
          {query.data.events.map((event) => (
            <li key={event} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <label htmlFor={`notif-${event}`} className="text-ink-500">
                {t(`vendorTeam.event.${event}`)}
              </label>
              <select
                id={`notif-${event}`}
                value={draft[event]}
                disabled={readOnly}
                onChange={(e) =>
                  setEdits({ ...edits, [event]: e.target.value as NotificationChannel })
                }
                className="h-9 rounded-lg border border-ink-200 bg-white px-2 text-sm font-medium text-ink-950"
              >
                {query.data.channels.map((channel) => (
                  <option key={channel} value={channel}>
                    {t(`vendorTeam.channel.${channel}`)}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
      )}
      {save.isError && <p className="mt-2 text-xs text-danger-600">{t('common.error')}</p>}
      <p className="mt-3 text-xs text-ink-500">{t('vendorTeam.notificationsNote')}</p>
    </Panel>
  );
}

/** z8tj1j04hq: the entry to the user's own profile settings (interface language), also behind the top-bar avatar. */
function ProfilePanel() {
  const { t } = useTranslation();
  return (
    <Panel title={t('vendorProfile.title')}>
      <p className="text-sm text-ink-500">{t('vendorProfile.openHint')}</p>
      <Link
        to="/vendor/profile"
        className="mt-4 inline-flex h-10 items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100"
      >
        {t('vendorProfile.open')}
      </Link>
    </Panel>
  );
}

/**
 * The password and, only while the server offers it, the two-step verification (GENEL-12). The signed-in devices are a panel of their
 * own below, shown on the same condition.
 */
function SecurityPanel() {
  const { t } = useTranslation();
  const mfa = useMfaStatus().data;
  return (
    <Panel title={t('vendorTeam.security')}>
      {mfa && mfa.mode !== 'off' && (
        <div className="mb-4 flex flex-wrap items-center gap-3 border-b border-ink-100 pb-4 text-sm" data-testid="two-step-row">
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink-950">{t('vendorTwoStep.title')}</p>
            {mfa.enabled ? (
              <p className="text-ink-500">{t('vendorTwoStep.codesLeft', { count: mfa.recoveryCodesLeft })}</p>
            ) : (
              isEmbedded() && <p className="text-ink-500">{t('vendorTwoStep.inBrowser')}</p>
            )}
          </div>
          <span className={cn(pill, mfa.enabled ? 'bg-emerald-100 text-emerald-600' : 'bg-ink-100 text-ink-700')}>
            {t(mfa.enabled ? 'vendorTwoStep.on' : 'vendorTwoStep.off')}
          </span>
          {!mfa.enabled && !isEmbedded() && (
            <Link
              to="/vendor/settings/two-step"
              className="inline-flex h-10 items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100"
            >
              {t('vendorTwoStep.setUp')}
            </Link>
          )}
        </div>
      )}
      <Link
        to="/vendor/settings/password"
        className="inline-flex h-10 items-center rounded-[9px] bg-emerald-500 px-4 text-sm font-semibold text-white hover:bg-emerald-600"
      >
        {t('settings.changePassword')}
      </Link>
    </Panel>
  );
}
