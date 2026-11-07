import { X } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';

interface Props {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Optional strip rendered under the title (e.g. the room panel's tabs). */
  tabs?: ReactNode;
  /**
   * CV3-05a §6.1 (M9): `false` keeps the 3D view usable: no backdrop, the wrapper lets pointers through and only the
   * panel takes them; on phones the panel is at most 45 % of the height. The panel also locks page zoom gestures, text
   * selection and the iOS callout (CV2-13 A2/A3), so a drag on it never zooms or selects.
   */
  modal?: boolean;
  /** Extra test id on the panel. */
  testId?: string;
  /** CV3-05a §6.1: a modal sheet stacked over the non-modal kitchen sheet (above it; `aria-modal`). */
  stacked?: boolean;
}

/**
 * Editor panel. From md up it floats to the left of the tool rail (Figma "CatalogPanel" /
 * "CostSummaryPanel": 420 px, 20 px radius) and does not block the viewport; on phones it is a
 * bottom sheet over a dimmed viewport (FR-MOB-06).
 */
export function Sheet({ title, onClose, children, tabs, modal = true, testId, stacked = false }: Props) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDivElement>(null);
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
      aria-modal={stacked ? true : modal ? undefined : false}
      className={cn(
        'absolute inset-0 flex',
        stacked ? 'z-30' : 'z-20',
        ' items-end outline-none md:inset-auto md:right-[108px] md:top-[104px] md:block md:w-[420px] md:max-w-[calc(100%-140px)]',
        !modal && 'pointer-events-none md:pointer-events-auto',
      )}
    >
      {modal && (
        <button
          type="button"
          aria-label={t('common.cancel')}
          onClick={onClose}
          className="absolute inset-0 bg-ink-950/30 md:hidden"
        />
      )}
      <div
        data-testid={testId}
        className={cn(
          'relative flex w-full flex-col rounded-t-[20px] bg-ink-50 shadow-xl md:max-h-[calc(100vh-200px)] md:rounded-[20px]',
          modal ? 'max-h-[78%]' : 'pointer-events-auto max-h-[45%] touch-pan-y select-none',
          FLOAT_SHADOW,
        )}
        style={modal ? undefined : { WebkitTouchCallout: 'none' }}
      >
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-ink-300 md:hidden" aria-hidden />
        <div className="flex items-center gap-2 px-5 pb-2 pt-3 md:pt-5">
          <h2 className="flex-1 text-[17px] font-semibold">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.cancel')}
            className="-mr-2 flex size-9 items-center justify-center rounded-full text-ink-500 hover:bg-ink-100 hover:text-ink-950"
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
