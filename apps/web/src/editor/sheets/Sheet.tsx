import { X } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional strip rendered under the title (e.g. the room panel's tabs). */
  tabs?: ReactNode;
  /** No dim layer on phones: the viewport stays interactive (orbit, pinch) above the sheet. */
  modeless?: boolean;
  /** Phones: a shorter sheet (46 %); tapping the header toggles 46 % / 78 %. No drag handle. */
  compact?: boolean;
  /** 44 px close button (the shared one is 36 px). */
  largeClose?: boolean;
  /** Reads `visualViewport` and pads the sheet by the on-screen keyboard (iOS WKWebView overlays it). */
  keyboardInset?: boolean;
  testId?: string;
}

/** A phone held sideways: the usual panels would leave 160 to 190 px of height. */
const SHORT_VIEWPORT = '(max-height: 480px)';

function useShortViewport(): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(SHORT_VIEWPORT).matches;
  const [short, setShort] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(SHORT_VIEWPORT);
    const update = () => setShort(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  return short;
}

/**
 * Editor panel. From md up it floats to the left of the tool rail (Figma "CatalogPanel" /
 * "CostSummaryPanel": 420 px, 20 px radius) and does not block the viewport; on phones it is a
 * bottom sheet over a dimmed viewport (FR-MOB-06). On a short (landscape phone) viewport it is a full-height side panel
 * on the right instead, so the content keeps a usable height and the viewport stays visible on the left.
 */
export function Sheet({ title, onClose, children, tabs, modeless, compact, largeClose, keyboardInset, testId }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
  const [tall, setTall] = useState(false);
  const short = useShortViewport();
  useEffect(() => {
    const viewport = keyboardInset && typeof window !== 'undefined' ? window.visualViewport : null;
    if (!viewport) return;
    const update = () => {
      const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
      dialog.current?.style.setProperty('--kb-inset', `${Math.round(inset)}px`);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, [keyboardInset]);
  // Focus moves into the panel when it opens and back to whatever opened it when it closes.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <div
      ref={dialog}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      data-testid={testId}
      data-layout={short ? 'side' : undefined}
      className={cn(
        short
          ? 'absolute bottom-2 right-2 top-2 z-20 flex w-[min(420px,55%)] items-start outline-none md:right-[108px]'
          : 'absolute inset-0 z-20 flex items-end outline-none md:inset-auto md:right-[108px] md:top-[104px] md:block md:w-[420px] md:max-w-[calc(100%-140px)]',
        !short && modeless && 'pointer-events-none md:pointer-events-auto',
      )}
    >
      {!modeless && !short && (
        <button
          type="button"
          aria-label={t('common.cancel')}
          onClick={onClose}
          className="absolute inset-0 bg-ink-950/30 md:hidden"
        />
      )}
      <div
        style={keyboardInset ? { paddingBottom: 'var(--kb-inset, 0px)' } : undefined}
        className={cn(
          'pointer-events-auto relative flex w-full flex-col bg-ink-50 shadow-xl',
          short
            ? 'max-h-full rounded-[20px]'
            : cn('rounded-t-[20px] md:max-h-[calc(100vh-200px)] md:rounded-[20px]', compact && !tall ? 'max-h-[46%]' : 'max-h-[78%]'),
          FLOAT_SHADOW,
        )}
      >
        {!compact && <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-ink-300 md:hidden" aria-hidden />}
        <div className="flex items-center gap-2 px-5 pb-2 pt-3 md:pt-5">
          {compact ? (
            <button
              type="button"
              aria-expanded={tall}
              onClick={() => setTall((v) => !v)}
              className="min-h-11 flex-1 text-left md:pointer-events-none"
            >
              <h2 className="text-[17px] font-semibold">{title}</h2>
            </button>
          ) : (
            <h2 className="flex-1 text-[17px] font-semibold">{title}</h2>
          )}
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.cancel')}
            className={cn(
              '-mr-2 flex items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950',
              largeClose ? 'size-11' : 'size-9',
            )}
          >
            <X className="size-[18px]" aria-hidden />
          </button>
        </div>
        {tabs && <div className="px-5 pb-3">{tabs}</div>}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1">{children}</div>
      </div>
    </div>
  );
}
