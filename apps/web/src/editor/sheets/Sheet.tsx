import { X } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';

/** Bottom sheet on phones, side panel from md up (FR-MOB-06 "presented as sheets"). Viewport stays dimmed behind it. */
export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="absolute inset-0 z-20 flex items-end md:items-stretch md:justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <button type="button" aria-label={t('common.cancel')} onClick={onClose} className="absolute inset-0 bg-ink-950/30" />
      <div className={cn('relative flex max-h-[80%] w-full flex-col rounded-t-2xl bg-ink-50 shadow-xl md:h-full md:max-h-none md:rounded-none md:border-l md:border-ink-200', wide ? 'md:w-[520px]' : 'md:w-[380px]')}>
        <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-ink-300 md:hidden" aria-hidden />
        <div className="flex h-12 items-center gap-2 px-4">
          <h2 className="flex-1 text-base font-semibold">{title}</h2>
          <button type="button" onClick={onClose} aria-label={t('common.cancel')} className="-mr-2 flex size-9 items-center justify-center rounded-full hover:bg-ink-100">
            <X className="size-5" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 pb-6">{children}</div>
      </div>
    </div>
  );
}
