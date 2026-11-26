import { useEffect, useId, useRef, useState } from 'react';
import { Mic, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { useDictation } from './useDictation';

export function DictationControl({ controller, language, onLanguage, disabled, onStart }: {
  controller: ReturnType<typeof useDictation>;
  language: string;
  onLanguage: (language: string) => void;
  disabled: boolean;
  onStart: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !box.current?.contains(event.target)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const running = controller.state !== 'idle';
  const label = t(running ? 'assistant.dictation.stop' : 'assistant.dictation.open');
  return <div ref={box} className="relative ml-auto shrink-0">
    <button ref={trigger} type="button" aria-label={label} title={label} aria-pressed={running}
      aria-expanded={open && !disabled} aria-controls={`${id}-options`}
      disabled={disabled || controller.state === 'stopping'}
      className={`inline-flex size-11 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:opacity-50 ${running ? 'bg-danger-600/10 text-danger-600' : 'text-ink-700 hover:bg-ink-100'}`}
      onClick={() => { if (running) controller.stop(); else setOpen((value) => !value); }}>
      {running ? <Square aria-hidden className="size-4 fill-current" /> : <Mic aria-hidden className="size-5" />}
    </button>
    {open && !disabled && !running && <div id={`${id}-options`} role="group" aria-label={t('assistant.dictation.open')}
      className="absolute bottom-full right-0 z-30 mb-2 w-60 max-w-[calc(100vw-4rem)] rounded-xl border border-ink-200 bg-white p-3 text-sm text-ink-950 shadow-lg"
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <div className="flex items-start gap-2"><p id={`${id}-privacy`} className="flex-1 text-xs leading-relaxed text-ink-700">{t('assistant.dictation.privacy')}</p>
        <button type="button" aria-label={t('assistant.dictation.close')} className="-mr-2 -mt-2 flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500" onClick={close}><X aria-hidden className="size-4" /></button></div>
      {controller.supported ? <>
        <label htmlFor={`${id}-language`} className="mt-3 block text-xs font-medium">{t('assistant.dictation.language')}</label>
        <select id={`${id}-language`} value={language} onChange={(event) => onLanguage(event.target.value)} className="mt-1 h-10 w-full rounded-lg border border-ink-300 bg-white px-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500">
          <option value="tr-TR">Türkçe</option><option value="en-US">English</option>
        </select>
        <button type="button" aria-describedby={`${id}-privacy`} className="mt-3 min-h-11 w-full rounded-lg bg-emerald-600 px-3 font-medium text-white hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500" onClick={() => { setOpen(false); onStart(); controller.start(); }}>{t('assistant.dictation.start')}</button>
      </> : <p role="status" className="mt-3 text-xs leading-relaxed">{t('assistant.dictation.errors.unsupported')}</p>}
    </div>}
  </div>;
}
