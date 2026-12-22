import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiDownload } from '../../api/client';
import { type ReasonCode } from '../../admin/api';
import { ADMIN_ROLES, type AdminRole, useAdminMe } from '../../admin/access.api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { StatTile } from '../../admin/components/StatTile';
import { StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDate, formatDayTime } from '../../admin/format';
import { usersNav } from '../../admin/nav';
import { type TeamInvite, type TeamMember, type TeamOverview, useChangeRole, useClearUndeliverable, useInviteAction, useInviteAdmin, useMemberAction, useTeam } from '../../admin/people.api';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const DISABLE_REASONS: readonly ReasonCode[] = ['POLICY_VIOLATION', 'OTHER'];

/**
 * A14 Admin Kullanıcıları ve Roller [FR-ADM-08]: the admin team, the five fixed roles and the areas each covers,
 * invitations and sessions. Only a super admin changes the team; the API refuses everyone else and protects the
 * last super admin. 2FA and IP restriction are not part of the platform (K7), so they are not shown.
 */
export function AdminTeamPage() {
  const { t } = useTranslation();
  const team = useTeam();
  const me = useAdminMe();
  const canManage = me.data?.role === 'SUPER_ADMIN';
  const [inviting, setInviting] = useState(false);
  const [managing, setManaging] = useState<TeamMember | null>(null);

  return (
    <AdminPage
      title={t('admin.team.title')}
      description={t('admin.team.subtitle')}
      subNav={<SubNav items={usersNav} label={t('admin.nav.users')} />}
      actions={
        <>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => void apiDownload('/admin/admins/export.csv', 'renoda-admin-yetkileri.csv')}>
            {t('admin.team.export')}
          </Button>
          {canManage && (
            <AdminWrite>
              <Button variant="primary" className={adminButton.primary} onClick={() => setInviting(true)}>
                {t('admin.team.invite')}
              </Button>
            </AdminWrite>
          )}
        </>
      }
    >
      {team.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : team.isError ? (
        <AdminCard>
          <ErrorState error={team.error} onRetry={() => void team.refetch()} />
        </AdminCard>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <StatTile label={t('admin.team.cards.active')} value={team.data.counts.active} tone="neutral" hint={t('admin.team.cards.superAdmins', { count: team.data.counts.superAdmins })} />
            <StatTile label={t('admin.team.cards.invites')} value={team.data.counts.pendingInvites} hint={t('admin.team.cards.invitesWeek', { count: team.data.counts.invitesLastWeek })} />
            <StatTile label={t('admin.team.cards.disabled')} value={team.data.counts.disabled} tone="neutral" />
            <StatTile label={t('admin.team.cards.sessions')} value={team.data.counts.activeSessions} hint={t('admin.team.cards.sessionsHint')} />
          </div>
          <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
            <div className="space-y-6">
              <Members members={team.data.members} selfId={me.data?.id} canManage={canManage} onManage={setManaging} />
              <Invites invites={team.data.invites} canManage={canManage} />
            </div>
            <div className="space-y-6">
              <Roles roles={team.data.roles} />
              <Security security={team.data.security} />
            </div>
          </div>
        </>
      )}
      {inviting && <InviteModal onClose={() => setInviting(false)} />}
      {managing && <ManageModal member={managing} onClose={() => setManaging(null)} />}
    </AdminPage>
  );
}

function Members({ members, selfId, canManage, onManage }: { members: TeamMember[]; selfId?: string; canManage: boolean; onManage: (m: TeamMember) => void }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.team.members')} actions={<span className="text-xs font-semibold text-copper-600">{t('admin.team.membersHint')}</span>}>
      {members.length === 0 ? (
        <EmptyState title={t('admin.team.noMembers')} />
      ) : (
        <ul className="divide-y divide-ink-100">
          {members.map((m) => (
            <li key={m.userId} className="grid items-center gap-3 py-3.5 text-[13px] sm:grid-cols-[1.4fr_1fr_1.2fr_96px_76px]">
              <div className="min-w-0">
                <p className="truncate font-semibold text-ink-950">
                  {m.name}
                  {m.userId === selfId && <span className="ml-1 font-normal text-ink-500">({t('admin.team.you')})</span>}
                </p>
                <p className="truncate text-xs text-ink-500">{m.email}</p>
                {m.undeliverable && <Undeliverable kind="member" id={m.userId} canManage={canManage} />}
              </div>
              <span className="text-ink-700">{t(`admin.roles.${m.role}`)}</span>
              <span className="text-xs text-ink-500">
                {m.activeSessions > 0 ? t('admin.team.sessions', { count: m.activeSessions }) : t('admin.team.noSession')}
                {m.lastSignIn && <span className="block">{t('admin.team.lastSignIn', { time: formatDayTime(m.lastSignIn) })}</span>}
              </span>
              <StatusChip tone={m.status === 'ACTIVE' ? 'info' : 'neutral'}>{t(`admin.team.status.${m.status}`)}</StatusChip>
              {canManage && m.userId !== selfId ? (
                <AdminWrite>
                  <Button variant="secondary" size="sm" className="rounded-[10px]" onClick={() => onManage(m)}>
                    {t('admin.team.manage')}
                  </Button>
                </AdminWrite>
              ) : (
                <span />
              )}
            </li>
          ))}
        </ul>
      )}
    </AdminCard>
  );
}

function Invites({ invites, canManage }: { invites: TeamInvite[]; canManage: boolean }) {
  const { t } = useTranslation();
  const action = useInviteAction();
  if (invites.length === 0) return null;
  return (
    <AdminCard title={t('admin.team.openInvites')}>
      <ul className="divide-y divide-ink-100">
        {invites.map((i) => (
          <li key={i.id} className="grid items-center gap-3 py-3 text-[13px] sm:grid-cols-[1.4fr_1fr_1fr_auto]">
            <div className="min-w-0">
              <p className="truncate font-semibold text-ink-950">{i.name}</p>
              <p className="truncate text-xs text-ink-500">{i.email}</p>
              {i.undeliverable && <Undeliverable kind="invite" id={i.id} canManage={canManage} />}
            </div>
            <span className="text-ink-700">{t(`admin.roles.${i.role}`)}</span>
            <StatusChip tone={i.expired ? 'danger' : 'warning'}>{i.expired ? t('admin.team.inviteExpired') : t('admin.team.inviteUntil', { date: formatDate(i.expiresAt) })}</StatusChip>
            {canManage && (
              <span className="flex gap-3">
                <AdminWrite>
                  <button type="button" className="text-xs font-semibold text-copper-600 hover:underline" disabled={action.isPending} onClick={() => action.mutate({ id: i.id, action: 'resend' })}>
                    {t('admin.team.resend')}
                  </button>
                </AdminWrite>
                <AdminWrite>
                  <button type="button" className="text-xs font-semibold text-danger-600 hover:underline" disabled={action.isPending} onClick={() => action.mutate({ id: i.id, action: 'revoke' })}>
                    {t('admin.team.revoke')}
                  </button>
                </AdminWrite>
              </span>
            )}
          </li>
        ))}
      </ul>
      {action.isError && (
        <p role="alert" className="mt-2 text-sm text-danger-600">
          {apiErrorMessage(t, action.error)}
        </p>
      )}
      {action.isSuccess && (
        <p role="status" className="mt-2 text-sm text-[#1a8552]">
          {t('admin.team.inviteUpdated')}
        </p>
      )}
    </AdminCard>
  );
}

/** Bounce tracking: "bu adrese mail ulaşmıyor", and for a super admin the audited "İşareti kaldır". */
function Undeliverable({ kind, id, canManage }: { kind: 'invite' | 'member'; id: string; canManage: boolean }) {
  const { t } = useTranslation();
  const clear = useClearUndeliverable();
  return (
    <div className="mt-1 text-xs">
      <p className="font-semibold text-danger-600" title={t('admin.team.undeliverableHint')}>
        {t('admin.team.undeliverable')}
      </p>
      {canManage && (
        <AdminWrite>
          <button
            type="button"
            className="font-semibold text-copper-600 hover:underline"
            disabled={clear.isPending}
            onClick={() => window.confirm(t('admin.team.undeliverableConfirm')) && clear.mutate({ kind, id })}
          >
            {t('admin.team.undeliverableClear')}
          </button>
        </AdminWrite>
      )}
      {clear.isError && (
        <p role="alert" className="text-danger-600">
          {apiErrorMessage(t, clear.error)}
        </p>
      )}
    </div>
  );
}

function Roles({ roles }: { roles: TeamOverview['roles'] }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.team.roles')} subtitle={t('admin.team.rolesHint')}>
      <dl className="divide-y divide-ink-100 text-[13px]">
        {roles.map((r) => (
          <div key={r.role} className="py-3">
            <div className="flex items-center gap-3">
              <dt className="flex-1 font-semibold text-ink-950">{t(`admin.roles.${r.role}`)}</dt>
              <dd className="text-ink-700">{t('admin.team.people', { count: r.members })}</dd>
            </div>
            <dd className="mt-1 text-xs text-ink-500">{t(`admin.team.roleScope.${r.role}`)}</dd>
          </div>
        ))}
      </dl>
    </AdminCard>
  );
}

function Security({ security }: { security: TeamOverview['security'] }) {
  const { t } = useTranslation();
  return (
    <AdminCard title={t('admin.team.security')}>
      <dl className="divide-y divide-ink-100 text-[13px]">
        <div className="grid grid-cols-[1fr_auto] py-3">
          <dt className="font-semibold text-ink-950">{t('admin.team.sessionTtl')}</dt>
          <dd className="text-ink-700">{security.sessionTtl}</dd>
        </div>
        <div className="grid grid-cols-[1fr_auto] py-3">
          <dt className="font-semibold text-ink-950">{t('admin.team.accessTtl')}</dt>
          <dd className="text-ink-700">{security.accessTokenTtl}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-ink-500">{t('admin.team.securityHint')}</p>
    </AdminCard>
  );
}

function InviteModal({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const invite = useInviteAdmin();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<AdminRole>('ANALYST');
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && name.trim().length >= 2;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="invite-title"
        className="w-full max-w-[520px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
        onKeyDown={(e) => e.key === 'Escape' && !invite.isPending && onClose()}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) invite.mutate({ email: email.trim(), name: name.trim(), role }, { onSuccess: onClose });
        }}
      >
        <h2 id="invite-title" className="text-[17px] font-semibold text-ink-950">
          {t('admin.team.invite')}
        </h2>
        <div className="space-y-[7px]">
          <label htmlFor="inv-name" className="block text-xs font-semibold text-ink-700">
            {t('admin.team.inviteName')}
          </label>
          <input id="inv-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={adminControl} />
        </div>
        <div className="space-y-[7px]">
          <label htmlFor="inv-email" className="block text-xs font-semibold text-ink-700">
            {t('admin.team.inviteEmail')}
          </label>
          <input id="inv-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className={adminControl} />
        </div>
        <div className="space-y-[7px]">
          <label htmlFor="inv-role" className="block text-xs font-semibold text-ink-700">
            {t('admin.team.role')}
          </label>
          <select id="inv-role" value={role} onChange={(e) => setRole(e.target.value as AdminRole)} className={adminControl}>
            {ADMIN_ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`admin.roles.${r}`)}
              </option>
            ))}
          </select>
          <p className="text-xs text-ink-500">{t(`admin.team.roleScope.${role}`)}</p>
        </div>
        <p className="text-xs text-ink-500">{t('admin.team.inviteHint')}</p>
        {invite.isError && (
          <p role="alert" className="text-sm text-danger-600">
            {apiErrorMessage(t, invite.error)}
          </p>
        )}
        <div className="flex justify-end gap-2.5">
          <Button type="button" variant="secondary" className={adminButton.secondary} onClick={onClose} disabled={invite.isPending}>
            {t('common.cancel')}
          </Button>
          <AdminWrite>
            <Button type="submit" variant="primary" className={adminButton.primary} disabled={!valid} loading={invite.isPending}>
              {t('admin.team.sendInvite')}
            </Button>
          </AdminWrite>
        </div>
      </form>
    </div>
  );
}

function ManageModal({ member, onClose }: { member: TeamMember; onClose: () => void }) {
  const { t } = useTranslation();
  const changeRole = useChangeRole();
  const action = useMemberAction();
  const [role, setRole] = useState<AdminRole>(member.role);
  const [confirm, setConfirm] = useState<'disable' | 'enable' | 'sessions' | 'mfa' | null>(null);
  const error = changeRole.error ?? (confirm ? null : action.error);

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="manage-title"
        className="w-full max-w-[520px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
        onKeyDown={(e) => e.key === 'Escape' && !confirm && onClose()}
      >
        <div>
          <h2 id="manage-title" className="text-[17px] font-semibold text-ink-950">
            {member.name}
          </h2>
          <p className="text-xs text-ink-500">{member.email}</p>
        </div>
        <div className="space-y-[7px]">
          <label htmlFor="mng-role" className="block text-xs font-semibold text-ink-700">
            {t('admin.team.role')}
          </label>
          <div className="flex gap-2.5">
            <select id="mng-role" value={role} onChange={(e) => setRole(e.target.value as AdminRole)} className={adminControl}>
              {ADMIN_ROLES.map((r) => (
                <option key={r} value={r}>
                  {t(`admin.roles.${r}`)}
                </option>
              ))}
            </select>
            <AdminWrite>
              <Button
                variant="primary"
                className={cn(adminButton.primary, 'shrink-0')}
                disabled={role === member.role}
                loading={changeRole.isPending}
                onClick={() => changeRole.mutate({ userId: member.userId, role }, { onSuccess: onClose })}
              >
                {t('common.save')}
              </Button>
            </AdminWrite>
          </div>
          <p className="text-xs text-ink-500">{t(`admin.team.roleScope.${role}`)}</p>
        </div>
        <div className="flex flex-wrap gap-2.5 border-t border-ink-100 pt-4">
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} onClick={() => setConfirm('sessions')}>
              {t('admin.team.closeSessions')}
            </Button>
          </AdminWrite>
          {member.mfaEnabled && (
            <AdminWrite>
              <Button variant="secondary" className={adminButton.secondary} onClick={() => setConfirm('mfa')}>
                {t('admin.team.resetMfa')}
              </Button>
            </AdminWrite>
          )}
          {member.status === 'ACTIVE' ? (
            <AdminWrite>
              <Button variant="danger" className={adminButton.danger} onClick={() => setConfirm('disable')}>
                {t('admin.team.disable')}
              </Button>
            </AdminWrite>
          ) : (
            <AdminWrite>
              <Button variant="secondary" className={adminButton.secondary} onClick={() => setConfirm('enable')}>
                {t('admin.team.enable')}
              </Button>
            </AdminWrite>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger-600">
            {apiErrorMessage(t, error)}
          </p>
        )}
        <div className="flex justify-end">
          <Button variant="secondary" className={adminButton.secondary} onClick={onClose}>
            {t('common.close')}
          </Button>
        </div>
      </div>
      {confirm === 'disable' && (
        <DecisionModal
          title={t('admin.team.disableTitle', { name: member.name })}
          description={t('admin.team.disableBody')}
          confirmLabel={t('admin.team.disable')}
          reasons={DISABLE_REASONS}
          pending={action.isPending}
          error={action.error}
          onClose={() => setConfirm(null)}
          onConfirm={(d) => action.mutate({ userId: member.userId, action: 'disable', reasonCode: d.reasonCode, note: d.note }, { onSuccess: onClose })}
        />
      )}
      {confirm === 'enable' && (
        <DecisionModal
          title={t('admin.team.enableTitle', { name: member.name })}
          confirmLabel={t('admin.team.enable')}
          tone="primary"
          reasons={[]}
          optional
          pending={action.isPending}
          error={action.error}
          onClose={() => setConfirm(null)}
          onConfirm={(d) => action.mutate({ userId: member.userId, action: 'enable', note: d.note || t('admin.team.enabledNote') }, { onSuccess: onClose })}
        />
      )}
      {confirm === 'sessions' && (
        <ConfirmModal
          title={t('admin.team.closeSessionsTitle', { name: member.name })}
          description={t('admin.team.closeSessionsBody')}
          confirmLabel={t('admin.team.closeSessions')}
          pending={action.isPending}
          error={action.error}
          onClose={() => setConfirm(null)}
          onConfirm={() => action.mutate({ userId: member.userId, action: 'sessions/revoke' }, { onSuccess: onClose })}
        />
      )}
      {confirm === 'mfa' && (
        <ConfirmModal
          title={t('admin.team.resetMfaTitle', { name: member.name })}
          description={t('admin.team.resetMfaBody')}
          confirmLabel={t('admin.team.resetMfa')}
          pending={action.isPending}
          error={action.error}
          onClose={() => setConfirm(null)}
          onConfirm={() => action.mutate({ userId: member.userId, action: 'mfa/reset' }, { onSuccess: onClose })}
        />
      )}
    </div>
  );
}
