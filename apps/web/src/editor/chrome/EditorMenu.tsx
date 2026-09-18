import { Check, ChevronLeft, Menu, RotateCcw } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';
import { type CameraMode, useEditorStore } from '../editor.store';
import { Fab, FLOAT_SHADOW } from './Fab';

const itemClass =
  'flex h-10 w-full items-center gap-2.5 rounded-lg px-3 text-left text-sm text-ink-950 hover:bg-ink-100';

function Item({
  onClick,
  icon,
  checked,
  children,
}: {
  onClick: () => void;
  icon?: ReactNode;
  checked?: boolean;
  children: ReactNode;
}) {
  const radio = checked !== undefined;
  return (
    <button
      type="button"
      role={radio ? 'menuitemradio' : 'menuitem'}
      aria-checked={radio ? checked : undefined}
      onClick={onClick}
      className={itemClass}
    >
      {icon ?? (radio ? <span className="size-4" aria-hidden /> : null)}
      <span className="flex-1">{children}</span>
      {checked && <Check className="size-4 text-emerald-600" aria-hidden />}
    </button>
  );
}

/**
 * Figma editor "TopLeft / IconButton": hamburger with the design name, the way back to My Rooms and
 * the secondary camera views (dollhouse, elevation) that have no dedicated toggle on the bottom-left.
 */
export function EditorMenu() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const name = useEditorStore((s) => s.name);
  const setName = useEditorStore((s) => s.setName);
  const mode = useEditorStore((s) => s.cameraMode);
  const setCameraMode = useEditorStore((s) => s.setCameraMode);
  const requestCamera = useEditorStore((s) => s.requestCamera);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const pick = (m: CameraMode) => {
    setCameraMode(m);
    setOpen(false);
  };

  return (
    <div className="relative">
      <Fab
        size="sm"
        label={t('editor.menu')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <Menu className="size-5" aria-hidden />
      </Fab>
      {open && (
        <>
          <div className="fixed inset-0 z-10" aria-hidden onClick={() => setOpen(false)} />
          <div
            role="menu"
            aria-label={t('editor.menu')}
            className={cn(
              'absolute left-0 top-[52px] z-20 w-72 rounded-2xl bg-ink-50 p-2 md:top-14',
              FLOAT_SHADOW,
            )}
          >
            <label className="block px-3 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
              {t('editor.designName')}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mb-2 mt-1.5 h-10 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm font-medium normal-case tracking-normal text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
              />
            </label>
            <Link to="/rooms" role="menuitem" className={itemClass}>
              <ChevronLeft className="size-4 text-ink-500" aria-hidden />
              {t('editor.backToRooms')}
            </Link>
            <div className="my-1.5 border-t border-ink-200" role="separator" />
            <p className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-500">
              {t('editor.viewSection')}
            </p>
            <Item
              icon={<RotateCcw className="size-4 text-ink-500" aria-hidden />}
              onClick={() => {
                requestCamera('reset');
                setOpen(false);
              }}
            >
              {t('editor.resetView')}
            </Item>
            <Item checked={mode === 'DOLLHOUSE'} onClick={() => pick('DOLLHOUSE')}>
              {t('editor.modes.dollhouse')}
            </Item>
            <Item checked={mode === 'ELEVATION'} onClick={() => pick('ELEVATION')}>
              {t('editor.modes.elevation')}
            </Item>
          </div>
        </>
      )}
    </div>
  );
}
