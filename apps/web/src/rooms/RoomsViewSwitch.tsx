import { LayoutGrid, List } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import type { RoomsView } from './roomsViewPref';

export function RoomsViewSwitch({ view, onChange }: { view: RoomsView; onChange: (view: RoomsView) => void }) {
  const { t } = useTranslation();
  return (
    <div role="group" aria-label={t('rooms.view.label')} className="flex rounded-lg border border-ink-200 bg-white p-0.5">
      {([['list', List], ['grid', LayoutGrid]] as const).map(([value, Icon]) => (
        <button
          key={value}
          type="button"
          aria-label={t(`rooms.view.${value}`)}
          title={t(`rooms.view.${value}`)}
          aria-pressed={view === value}
          onClick={() => onChange(value)}
          className={cn(
            'flex size-11 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-emerald-500 md:size-8',
            view === value ? 'bg-ink-950 text-white' : 'text-ink-700 hover:bg-ink-100',
          )}
        >
          <Icon className="size-4" aria-hidden />
        </button>
      ))}
    </div>
  );
}
