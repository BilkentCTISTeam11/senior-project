/**
 * CV3-09m (09m2) — the bölüm strip at the top of the wardrobe editor: "Tümü" and one mini front per bölüm of the run, in run order.
 * It is a radio group over the scene's selection: a bölüm chip selects it (the editor below is scoped to it, the 3D view shows it
 * selected), "Tümü" selects nothing (every edit goes to all bölüm). One Tab stop, arrow keys move and choose, every chip is 44 px tall.
 */
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import { PRESS_ON, PRESS } from './KitchenControls';
import { StorageElevationThumb } from './StorageElevationThumb';
import type { InteriorView } from './storageInterior';

export interface StripMember {
  id: string;
  /** Width and height in metres (the mini front's proportions). */
  width: number;
  height: number;
  /** The bölüm's interior (null: a filler or an end panel, drawn as a plain front). */
  view: InteriorView | null;
}

const ARROWS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

function MiniFront({ m }: { m: StripMember }) {
  const maxW = 30;
  const maxH = 24;
  if (m.view?.resolved) return <StorageElevationThumb view={m.view} width={m.width} height={m.height} maxW={maxW} maxH={maxH} />;
  const s = Math.min(maxW / m.width, maxH / m.height);
  return <svg width={Math.ceil(m.width * s)} height={Math.ceil(m.height * s)} aria-hidden="true" focusable="false" className="text-ink-950"><rect x={0.75} y={0.75} width={Math.max(1, Math.ceil(m.width * s) - 1.5)} height={Math.max(1, Math.ceil(m.height * s) - 1.5)} className="fill-ink-100" stroke="currentColor" strokeWidth={1.5} /></svg>;
}

export function StorageModuleStrip({ members, value, onChange }: { members: readonly StripMember[]; value: string | null; onChange: (id: string | null) => void }) {
  const { t } = useTranslation();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const ids: (string | null)[] = [null, ...members.map((m) => m.id)];
  const current = ids.includes(value) ? value : null;
  const onKey = (event: React.KeyboardEvent, index: number) => {
    if (!ARROWS.has(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = (index + step + ids.length) % ids.length;
    buttons.current[next]?.focus();
    onChange(ids[next]!);
  };
  const chip = (index: number, id: string | null, label: string, name: string, picture: React.ReactNode) => {
    const on = current === id;
    return (
      <button
        key={id ?? 'all'}
        ref={(el) => {
          buttons.current[index] = el;
        }}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={name}
        tabIndex={on ? 0 : -1}
        data-testid={id === null ? 'storage-strip-all' : `storage-strip-${id}`}
        onClick={() => onChange(id)}
        onKeyDown={(e) => onKey(e, index)}
        className={cn(
          'flex h-11 min-w-11 shrink-0 items-center gap-1.5 rounded-xl border-2 px-2 text-[13px] font-semibold',
          on ? cn('border-emerald-500 bg-emerald-50 text-ink-950', PRESS_ON) : cn('border-ink-200 bg-white text-ink-700', PRESS),
        )}
      >
        {picture}
        <span aria-hidden>{label}</span>
      </button>
    );
  };
  return (
    <div role="radiogroup" aria-label={t('editor.storage.editor.stripLabel')} data-testid="storage-module-strip" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 py-0.5">
      {chip(0, null, t('editor.storage.editor.all'), t('editor.storage.editor.stripAll'), null)}
      {members.map((m, k) =>
        chip(k + 1, m.id, String(k + 1), t('editor.storage.editor.stripOne', { n: k + 1, cm: Math.round(m.width * 100) }), <MiniFront m={m} />),
      )}
    </div>
  );
}
