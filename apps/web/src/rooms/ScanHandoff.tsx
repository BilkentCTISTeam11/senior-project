import { useQueryClient } from '@tanstack/react-query';
import { House, ScanLine } from 'lucide-react';
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isEmbedded } from '../embed/host';
import { isIOSDevice, scanLink, type ScanMode } from './scanLink';

/** How long the page may stay visible after a tap before the soft "app didn't open" hint shows (P3-2i A5). */
const NOT_OPENED_MS = 4000;

/** P3-2i: hands a room or home scan off to the app (links on iOS, a QR elsewhere on wide/non-touch screens). */
export function ScanHandoff({ placeId }: { placeId?: string }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [view] = useState<'links' | 'qr' | 'none'>(() => {
    if (isEmbedded() || typeof navigator === 'undefined') return 'none';
    if (isIOSDevice(navigator)) return 'links';
    return navigator.maxTouchPoints === 0 || window.innerWidth >= 768 ? 'qr' : 'none';
  });
  const [qrMode, setQrMode] = useState<ScanMode>('room');
  const [tapped, setTapped] = useState(false);
  const [notOpened, setNotOpened] = useState(false);
  const handedOff = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const cancel = () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') cancel();
      // Back from the app: show a newly saved scan without a manual reload.
      else if (handedOff.current) {
        void queryClient.invalidateQueries({ queryKey: ['rooms'] });
        void queryClient.invalidateQueries({ queryKey: ['homes'] });
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Not on blur: Safari's "invalid address" alert blurs the page, and that is the case the hint is for.
    window.addEventListener('pagehide', cancel);
    return () => {
      cancel();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', cancel);
    };
  }, [queryClient]);
  // The QR is scanned on another device, so a return to this tab may follow a handoff at any time.
  useEffect(() => {
    if (view === 'qr') handedOff.current = true;
  }, [view]);

  function handOff() {
    handedOff.current = true;
    setTapped(true);
    setNotOpened(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      if (document.visibilityState === 'visible') setNotOpened(true);
    }, NOT_OPENED_MS);
  }

  if (view === 'none') {
    return (
      <p className="mt-4 rounded-lg bg-copper-100 px-4 py-2.5 text-sm text-copper-600">{t('rooms.captureSoon')}</p>
    );
  }

  const listLink = (
    <Link to="/rooms" data-testid="rooms-new-scan-list" className="text-sm font-semibold text-emerald-600 underline">
      {t('rooms.scan.list')}
    </Link>
  );

  if (view === 'qr') {
    const link = scanLink(qrMode, placeId);
    return (
      <div className="mt-4 flex flex-col items-start gap-3 rounded-xl border border-ink-200 bg-ink-50 p-4 sm:flex-row sm:items-center">
        <QrCode value={link} label={t('rooms.scan.qrLabel', { name: t(`rooms.scan.${qrMode}`) })} />
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-ink-700">{t('rooms.scan.qrNote')}</p>
          <button
            type="button"
            data-testid="rooms-new-scan-qr-home"
            aria-pressed={qrMode === 'home'}
            onClick={() => setQrMode((mode) => (mode === 'home' ? 'room' : 'home'))}
            className="rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-sm font-semibold aria-pressed:border-emerald-500 aria-pressed:bg-emerald-100"
          >
            {t('rooms.scan.home')}
          </button>
          {listLink}
        </div>
      </div>
    );
  }

  return (
    <div className="mt-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <ScanCard
          href={scanLink('room', placeId)}
          testId="rooms-new-scan-room"
          icon={<ScanLine className="size-5" aria-hidden />}
          title={t('rooms.scan.room')}
          body={t('rooms.scan.roomBody')}
          onClick={handOff}
        />
        <ScanCard
          href={scanLink('home', placeId)}
          testId="rooms-new-scan-home"
          icon={<House className="size-5" aria-hidden />}
          title={t('rooms.scan.home')}
          body={t('rooms.scan.homeBody')}
          onClick={handOff}
        />
      </div>
      <p className="mt-3 text-sm text-ink-500">{t('rooms.scan.note')}</p>
      {/* Always mounted, so screen readers announce the hint when it fills. */}
      <p role="status" className="mt-2 text-sm text-copper-600 empty:hidden">
        {notOpened && <span data-testid="rooms-new-scan-not-opened">{t('rooms.scan.notOpened')}</span>}
      </p>
      {tapped && <div className="mt-2">{listLink}</div>}
    </div>
  );
}

function ScanCard({
  href,
  testId,
  icon,
  title,
  body,
  onClick,
}: {
  href: string;
  testId: string;
  icon: React.ReactNode;
  title: string;
  body: string;
  onClick: () => void;
}) {
  return (
    <a
      href={href}
      data-testid={testId}
      onClick={onClick}
      className="block rounded-xl border border-ink-200 bg-ink-50 p-3 transition-colors hover:border-emerald-500 hover:bg-white"
    >
      <span className="flex size-10 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
        {icon}
      </span>
      <span className="mt-3 block text-[15px] font-semibold">{title}</span>
      <span className="mt-0.5 block text-sm text-ink-500">{body}</span>
    </a>
  );
}

/** Inline SVG QR code (qrcode-generator, MIT); one path, no innerHTML. */
function QrCode({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(value);
    code.make();
    const count = code.getModuleCount();
    const margin = 4;
    let d = '';
    for (let row = 0; row < count; row++)
      for (let col = 0; col < count; col++) if (code.isDark(row, col)) d += `M${col + margin} ${row + margin}h1v1h-1z`;
    return { size: count + margin * 2, path: d };
  }, [value]);
  return (
    <svg
      role="img"
      aria-label={label}
      data-testid="rooms-new-scan-qr"
      data-link={value}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="size-40 shrink-0 rounded-lg bg-white"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
