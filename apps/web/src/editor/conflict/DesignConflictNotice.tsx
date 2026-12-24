import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { FLOAT_SHADOW } from '../chrome/Fab';
import type { DesignConflict } from './useDesignSync';

interface Props {
  conflict: DesignConflict;
  actions: { keepAsCopy: () => void; openOther: () => void; askReplace: () => void; replaceOther: () => void; cancelReplace: () => void };
}

/**
 * GENEL-15: the design was saved on another device while there is unsaved work here. It stays until the person chooses; whatever throws
 * work away is asked once more, with what is lost. Editing goes on behind it. On a phone it ends before the
 * tool rail, whose buttons lie above it.
 */
export function DesignConflictNotice({ conflict, actions }: Props) {
  const { t, i18n } = useTranslation();
  const [leaving, setLeaving] = useState(false);
  const { busy, replacing } = conflict;
  const step = replacing ? 'replace' : leaving ? 'open' : 'choose';
  const text =
    step === 'replace'
      ? t('editor.conflictNotice.replaceAsk', {
          time: new Date(replacing!.updatedAt).toLocaleString(i18n.language, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }),
          n: replacing!.itemCount,
        })
      : t(step === 'open' ? 'editor.conflictNotice.openAsk' : 'editor.conflictNotice.body');
  return (
    <section
      aria-label={t('editor.conflictNotice.title')}
      data-testid="design-conflict"
      className={cn('pointer-events-auto w-[calc(96vw-var(--tool-rail-clearance))] max-w-lg self-start rounded-2xl bg-ink-50 p-4 text-sm text-ink-950 md:w-full md:self-center', FLOAT_SHADOW)}
    >
      <div role="alert">
        <p className="font-semibold">{t('editor.conflictNotice.title')}</p>
        <p className="mt-1 text-ink-700">{text}</p>
      </div>
      {conflict.error && <Alert tone="danger" className="mt-3 px-3 py-2">{conflict.error}</Alert>}
      <div className="mt-3 flex flex-col gap-2 md:flex-row md:flex-wrap">
        {step === 'choose' && (
          <>
            <Button size="sm" className="min-h-11" loading={busy === 'copy'} disabled={busy !== null} onClick={actions.keepAsCopy} data-testid="conflict-copy">
              {t('editor.conflictNotice.copy')}
            </Button>
            {conflict.copyRefused && (
              <Button size="sm" variant="secondary" className="min-h-11" loading={busy === 'replace'} disabled={busy !== null} onClick={actions.askReplace} data-testid="conflict-replace">
                {t('editor.conflictNotice.replace')}
              </Button>
            )}
            <Button size="sm" variant="secondary" className="min-h-11" disabled={busy !== null} onClick={() => setLeaving(true)} data-testid="conflict-open">
              {t('editor.conflictNotice.open')}
            </Button>
          </>
        )}
        {step === 'open' && (
          <>
            <Button size="sm" variant="danger" className="min-h-11" loading={busy === 'open'} disabled={busy !== null} onClick={actions.openOther} data-testid="conflict-open-yes">
              {t('editor.conflictNotice.openYes')}
            </Button>
            <Button size="sm" variant="secondary" className="min-h-11" disabled={busy !== null} onClick={() => setLeaving(false)}>
              {t('common.cancel')}
            </Button>
          </>
        )}
        {step === 'replace' && (
          <>
            <Button size="sm" variant="danger" className="min-h-11" loading={busy === 'replace'} disabled={busy !== null} onClick={actions.replaceOther} data-testid="conflict-replace-yes">
              {t('editor.conflictNotice.replaceYes')}
            </Button>
            <Button size="sm" variant="secondary" className="min-h-11" disabled={busy !== null} onClick={actions.cancelReplace}>
              {t('common.cancel')}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
