import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MonitorSmartphone } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api/client';
import { Button } from '../components/ui/Button';
import { cn } from '../lib/cn';

/** M3 (docs/architecture/mobile-admin-vendor-access.md O6): one open session of the signed-in account. */
export interface MySession {
  id: string;
  current: boolean;
  device: string;
  surface: string | null;
  country: string | null;
  signedInAt: string | null;
  lastActiveAt: string;
}

export const mySessionsKey = ['auth', 'sessions'] as const;

/** `off` while the server has the session list switched off (404 SESSIONS_OFF): the section is not shown at all. */
export function useMySessions() {
  return useQuery({
    queryKey: mySessionsKey,
    queryFn: async () => {
      try {
        return { off: false as const, sessions: (await api<{ sessions: MySession[] }>('/auth/sessions')).sessions };
      } catch (err) {
        if (err instanceof ApiError && err.statusCode === 404) return { off: true as const, sessions: [] as MySession[] };
        throw err;
      }
    },
    retry: false,
    staleTime: 30_000,
  });
}

/**
 * "Signed-in devices": every open session, newest sign-in first, with its device, where it came from and when it was last used, a
 * sign-out per session and, above the list, "sign out everywhere else". The current session is marked and has no button of its own (signing out here is
 * the ordinary sign-out; inside the phone app the app owns that session). Renders nothing while the server has it switched off.
 * `frame` wraps the list in the host page's own card.
 */
export function SessionsList({ frame }: { frame?: (title: string, hint: string, body: ReactNode) => ReactNode }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const query = useMySessions();
  const [notice, setNotice] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: mySessionsKey });
  const closeOne = useMutation({
    mutationFn: (id: string) => api<{ closed: number }>(`/auth/sessions/${encodeURIComponent(id)}/close`, { method: 'POST' }),
    onSuccess: () => {
      setNotice(t('mySessions.closed'));
      void refresh();
    },
  });
  const closeOthers = useMutation({
    mutationFn: () => api<{ closed: number }>('/auth/sessions/others/close', { method: 'POST' }),
    onSuccess: (res) => {
      setNotice(t('mySessions.closedOthers', { count: res.closed }));
      void refresh();
    },
  });

  if (query.data?.off) return null;
  const title = t('mySessions.title');
  const hint = t('mySessions.hint');
  const fmt = (iso: string) =>
    new Date(iso).toLocaleString(i18n.resolvedLanguage?.startsWith('en') ? 'en-GB' : 'tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
  const sessions = query.data?.sessions ?? [];
  const others = sessions.filter((s) => !s.current);
  const failed = closeOne.isError || closeOthers.isError;

  const body = (
    <div className="space-y-3" data-testid="my-sessions">
      {query.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {query.isError && (
        <p role="alert" className="text-sm text-danger-600">
          {t('mySessions.error')}
        </p>
      )}
      {others.length > 0 && (
        <Button variant="secondary" size="sm" loading={closeOthers.isPending} disabled={closeOne.isPending} onClick={() => closeOthers.mutate()}>
          {t('mySessions.closeOthers')}
        </Button>
      )}
      {sessions.length > 0 && (
        <ul className="divide-y divide-ink-200 overflow-hidden rounded-[12px] border border-ink-200 bg-white">
          {sessions.map((s) => (
            <li
              key={s.id}
              aria-current={s.current || undefined}
              className={cn('grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-3 text-sm', s.current && 'bg-emerald-100/50')}
            >
              <MonitorSmartphone className="size-4 text-ink-500" aria-hidden />
              <p className="font-semibold text-ink-950">
                {s.device}
                {s.surface && s.surface !== 'all' && <span className="font-normal text-ink-500"> · {t(`mySessions.surface.${s.surface}`, { defaultValue: s.surface })}</span>}
                {s.current && (
                  <span className="ml-2 inline-block rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white">{t('mySessions.thisDevice')}</span>
                )}
              </p>
              {!s.current && (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={closeOne.isPending && closeOne.variables === s.id}
                  disabled={closeOne.isPending || closeOthers.isPending}
                  onClick={() => closeOne.mutate(s.id)}
                  aria-label={`${t('mySessions.close')}: ${s.device}`}
                >
                  {t('mySessions.close')}
                </Button>
              )}
              <p className="col-span-2 col-start-2 mt-1 text-ink-500">
                {s.signedInAt && <span>{t('mySessions.signedIn', { date: fmt(s.signedInAt) })} · </span>}
                <span>{t('mySessions.lastActive', { date: fmt(s.lastActiveAt) })}</span>
                {s.country && <span> · {t('mySessions.country', { country: s.country })}</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
      {query.isSuccess && others.length === 0 && <p className="text-sm text-ink-500">{t('mySessions.onlyThis')}</p>}
      {notice && !failed && (
        <p role="status" className="text-sm text-emerald-700">
          {notice}
        </p>
      )}
      {failed && (
        <p role="alert" className="text-sm text-danger-600">
          {t('common.error')}
        </p>
      )}
    </div>
  );

  if (frame) return <>{frame(title, hint, body)}</>;
  return (
    <section className="space-y-2">
      <h2 className="text-base font-semibold text-ink-950">{title}</h2>
      <p className="text-sm text-ink-500">{hint}</p>
      {body}
    </section>
  );
}
