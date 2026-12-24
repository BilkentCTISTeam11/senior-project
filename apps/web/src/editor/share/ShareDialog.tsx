import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { showToast } from '../../components/ui/Toast';
import { useEditorStore } from '../editor.store';
import { imageErrorKey } from './hostImage';
import { captureImage, deliverImage } from './image';
import { ShareQr } from './ShareQr';
import { shareStatus, useSharing } from './share.api';

type Tab = 'link' | 'invite' | 'image';
export function ShareDialog({
  designId,
  name,
  onClose,
  onSave,
  dirty = false,
  saving = false,
  image = false,
}: {
  designId: string;
  name: string;
  onClose: () => void;
  onSave?: () => Promise<void>;
  dirty?: boolean;
  saving?: boolean;
  image?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const id = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>('link');
  const [expiry, setExpiry] = useState('');
  // The created link is kept with its row id: once that row is revoked or expired, neither the URL nor its QR is shown.
  const [link, setLink] = useState<{ id: string; url: string } | null>(null);
  const [invite, setInvite] = useState('');
  const [error, setError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const mode = useEditorStore((s) => s.cameraMode);
  // The share image is rendered from the live GL scene: never while an unapplied AI preview is shown.
  const previewing = useEditorStore((s) => s.aiPreview !== null);
  const data = useSharing(designId);
  const tabs: Tab[] = image ? ['link', 'invite', 'image'] : ['link', 'invite'];
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
      if (event.key !== 'Tab') return;
      const nodes = [
        ...dialog.current!.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input, select, a[href], [tabindex="0"]',
        ),
      ].filter((el) => !el.hidden && el.tabIndex >= 0);
      const first = nodes[0],
        last = nodes.at(-1);
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === dialog.current)
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !event.shiftKey &&
        (document.activeElement === last || document.activeElement === dialog.current)
      ) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('keydown', key, true);
      if (opener?.isConnected) opener.focus();
    };
  }, [onClose]);
  const act = async (work: () => Promise<unknown>) => {
    setError('');
    try {
      await work();
    } catch (e) {
      setError(
        isApiError(e) && e.code === 'SHARE_LIMIT'
          ? t('share.linkLimit')
          : isApiError(e) && e.code === 'INVITE_LIMIT'
            ? t('share.inviteLimit')
            : t(imageErrorKey(e, 'share.error')),
      );
    }
  };
  const copy = (url: string) =>
    act(async () => {
      await navigator.clipboard.writeText(url);
      showToast(t('share.copied'));
    });
  const date = (value: string | null) =>
    value ? new Date(value).toLocaleDateString(i18n.language) : t('share.forever');
  const linkDead = data.shares.data?.some((row) => row.id === link?.id && !row.active) ?? false;
  const shareUrl = link && !linkDead ? link.url : '';
  const url = tab === 'link' ? shareUrl : invite;
  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-[20px] bg-ink-50 p-5 shadow-xl outline-none"
      >
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 id={`${id}-title`} className="text-lg font-semibold">
            {t('editor.share')} · {name}
          </h2>
          <Button variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
        </div>
        <div role="tablist" aria-label={t('editor.share')} className="mb-4 flex gap-2">
          {tabs.map((value, index) => (
            <button
              key={value}
              role="tab"
              id={`${id}-${value}-tab`}
              aria-controls={`${id}-${value}-panel`}
              aria-selected={tab === value}
              tabIndex={tab === value ? 0 : -1}
              className={`min-h-11 rounded-lg px-3 text-sm ${tab === value ? 'bg-ink-950 text-white' : 'bg-ink-100'}`}
              onClick={() => setTab(value)}
              onKeyDown={(event) => {
                const next =
                  event.key === 'ArrowRight'
                    ? (index + 1) % tabs.length
                    : event.key === 'ArrowLeft'
                      ? (index + tabs.length - 1) % tabs.length
                      : event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? tabs.length - 1
                          : null;
                if (next === null) return;
                event.preventDefault();
                setTab(tabs[next]!);
                document.getElementById(`${id}-${tabs[next]}-tab`)?.focus();
              }}
            >
              {t(`share.tabs.${value}`)}
            </button>
          ))}
        </div>
        <div role="tabpanel" id={`${id}-${tab}-panel`} aria-labelledby={`${id}-${tab}-tab`}>
          {dirty && tab !== 'image' && (
            <div className="mb-4 rounded-lg bg-warning-600/10 p-3 text-sm">
              <p>{t('share.unsaved')}</p>
              <Button
                className="mt-2"
                loading={saving}
                onClick={() => void act(async () => onSave?.())}
              >
                {t('common.save')}
              </Button>
            </div>
          )}
          {tab === 'link' && (
            <>
              <label className="mb-3 block text-sm">
                {t('share.expiry')}
                <select
                  className="ml-3 min-h-11 rounded-lg border border-ink-200 p-2"
                  value={expiry}
                  onChange={(e) => setExpiry(e.target.value)}
                >
                  <option value="">{t('share.forever')}</option>
                  {[1, 7, 30].map((days) => (
                    <option key={days} value={days}>
                      {t('share.days', { count: days })}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                loading={data.createShare.isPending}
                onClick={() =>
                  void act(async () => {
                    const created = await data.createShare.mutateAsync(
                      expiry ? Number(expiry) : undefined,
                    );
                    setLink({ id: created.id, url: created.url });
                  })
                }
              >
                {t('share.createLink')}
              </Button>
              <p className="mt-2 text-xs text-ink-500">{t('share.oneTime')}</p>
            </>
          )}
          {tab === 'invite' && (
            <>
              <p className="mb-3 text-sm">{t('share.inviteInfo')}</p>
              <Button
                loading={data.createInvite.isPending}
                onClick={() =>
                  void act(async () => {
                    const created = await data.createInvite.mutateAsync();
                    setInvite(created.url);
                  })
                }
              >
                {t('share.createInvite')}
              </Button>
              <p className="mt-2 text-xs text-ink-500">{t('share.oneTime')}</p>
            </>
          )}
          {tab !== 'image' && url && (
            <div className="my-4 flex gap-2">
              <input
                aria-label={t('share.url')}
                readOnly
                value={url}
                className="min-w-0 flex-1 rounded-lg border border-ink-200 bg-white p-2 text-sm"
                onFocus={(e) => e.target.select()}
              />
              <Button onClick={() => void copy(url)}>{t('share.copy')}</Button>
            </div>
          )}
          {tab === 'link' && shareUrl && (
            <ShareQr url={shareUrl} name={name} onError={() => setError(t('share.qr.failed'))} />
          )}
          {tab !== 'image' && (
            <>
              <h3 className="mt-4 font-semibold">{t('share.existing')}</h3>
              {(tab === 'link' ? data.shares : data.invites).isPending && (
                <p>{t('common.loading')}</p>
              )}
              {(tab === 'link' ? data.shares : data.invites).isError && (
                <Button
                  variant="ghost"
                  onClick={() => void (tab === 'link' ? data.shares : data.invites).refetch()}
                >
                  {t('share.retry')}
                </Button>
              )}
              <ul className="mt-2 divide-y divide-ink-200">
                {(tab === 'link' ? data.shares.data : data.invites.data)?.map((row) => (
                  <li key={row.id} className="flex items-center gap-3 py-3 text-sm">
                    <div className="flex-1">
                      <p>
                        {date(row.createdAt)} · {t(`share.status.${shareStatus(row)}`)}
                      </p>
                      <p className="text-xs text-ink-500">
                        {t('share.expires', { date: date(row.expiresAt) })}
                      </p>
                    </div>
                    {row.active && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={data.revokeShare.isPending || data.revokeInvite.isPending}
                        onClick={() =>
                          void act(async () => {
                            if (tab !== 'link') return data.revokeInvite.mutateAsync(row.id);
                            await data.revokeShare.mutateAsync(row.id);
                            setLink((current) => (current?.id === row.id ? null : current));
                          })
                        }
                      >
                        {t(tab === 'link' ? 'share.revoke' : 'share.cancelInvite')}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {tab === 'image' && (
            <>
              <p className="mb-3 text-sm">{t('share.imageInfo')}</p>
              <span title={mode === 'FLOOR_PLAN' ? t('share.image3dOnly') : undefined}>
                <Button
                  disabled={mode === 'FLOOR_PLAN' || previewing}
                  loading={capturing}
                  onClick={() =>
                    void act(async () => {
                      setCapturing(true);
                      try {
                        await deliverImage(await captureImage(), name);
                      } finally {
                        setCapturing(false);
                      }
                    })
                  }
                >
                  {t('share.shareImage')}
                </Button>
              </span>
              {mode === 'FLOOR_PLAN' && (
                <p className="mt-2 text-xs text-ink-500">{t('share.image3dOnly')}</p>
              )}
            </>
          )}
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm text-danger-600">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
