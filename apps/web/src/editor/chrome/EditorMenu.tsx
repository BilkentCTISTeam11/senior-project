import { ChevronLeft, Menu, Share2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { Fab, FLOAT_SHADOW } from './Fab';

const itemClass =
  'flex h-11 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-ink-950 hover:bg-ink-100 md:h-10';

/**
 * Figma editor "TopLeft / IconButton": hamburger with the design name and the way back to My Rooms.
 * The camera actions (reset view, dollhouse, elevation) moved to the bottom-left Kamera menu.
 *
 * It holds a text field, so it is a disclosure (button + `aria-expanded` + a plain group), not an
 * ARIA menu: everything in it stays in the Tab order and Escape returns focus to the button.
 */
export function EditorMenu({ onShare }: { onShare?: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const name = useEditorStore((s) => s.name);
  const setName = useEditorStore((s) => s.setName);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div className="relative">
      <Fab
        ref={trigger}
        size="sm"
        label={t('editor.menu')}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Menu className="size-5" aria-hidden />
      </Fab>
      {open && (
        <>
          <div className="fixed inset-0 z-10" aria-hidden onClick={() => setOpen(false)} />
          <div
            role="group"
            aria-label={t('editor.menu')}
            className={cn(
              'absolute left-0 top-[52px] z-20 w-72 rounded-2xl bg-ink-50 p-2 md:top-14',
              FLOAT_SHADOW,
            )}
          >
            <label className="block px-3 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-700">
              {t('editor.designName')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mb-2 mt-1.5 h-10 w-full rounded-lg border border-ink-500 bg-white px-3 text-sm font-medium normal-case tracking-normal text-ink-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600"
              />
            </label>
            {onShare && <button type="button" className={itemClass} onClick={() => { setOpen(false); trigger.current?.focus(); onShare(); }}><Share2 className="size-4 text-ink-500" aria-hidden />{t('editor.share')}</button>}
            <Link to="/rooms" className={itemClass}>
              <ChevronLeft className="size-4 text-ink-500" aria-hidden />
              {t('editor.backToRooms')}
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
