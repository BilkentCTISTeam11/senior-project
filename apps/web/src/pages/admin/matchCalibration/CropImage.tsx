import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CalibrationTask, type CropUrl, fetchCropUrl } from '../../../admin/matchCalibration.api';
import { Button } from '../../../components/ui/Button';
import { adminButton } from '../../../admin/styles';

/**
 * The scanned object's crop (M9-4 P1d spec 2): a 60 s presigned URL fetched when the task is shown, held in component state only (never in the query cache,
 * the DOM text or a route), refetched once if the browser fails to load it (it expired), `no-referrer`. "No photo" when the object has no MATCH crop.
 * Mounted with `key={task.key}`, so every task starts from index 0 and an empty state.
 */
export function CropImage({ task }: { task: CalibrationTask }) {
  const { t } = useTranslation();
  const [index, setIndex] = useState(0);
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<{ req: string; info: CropUrl | null } | null>(null);
  const req = `${task.runId}:${task.capturedId}:${index}:${retry}`;

  useEffect(() => {
    if (!task.cropCount) return undefined;
    let cancelled = false;
    fetchCropUrl(task.runId, task.capturedId, index).then(
      (info) => !cancelled && setResult({ req, info }),
      () => !cancelled && setResult({ req, info: null }),
    );
    return () => {
      cancelled = true;
    };
  }, [task.runId, task.capturedId, task.cropCount, index, req]);
  // the URL lives 60 s: after 55 s it is dropped and fetched again (the picture on screen stays until the new link arrives)
  useEffect(() => {
    if (!result?.info) return undefined;
    const timer = setTimeout(() => setRetry((n) => n + 1), 55_000);
    return () => clearTimeout(timer);
  }, [result]);
  const shown = result?.info ?? null;
  const answered = result?.req === req;
  const info = shown;
  const failed = answered && result.info === null;

  if (!task.cropCount) return <div className="flex aspect-square items-center justify-center rounded-xl bg-ink-100 text-sm text-ink-500">{t('admin.matchCal.task.noCrop')}</div>;
  return (
    <div className="space-y-2">
      <div className="mx-auto flex aspect-square max-h-72 items-center justify-center overflow-hidden rounded-xl bg-ink-100">
        {info ? (
          <img
            src={info.url}
            alt={t('admin.matchCal.task.cropAlt')}
            referrerPolicy="no-referrer"
            decoding="async"
            className="size-full object-contain"
            onError={() => (retry < 1 ? setRetry(retry + 1) : setResult({ req, info: null }))}
          />
        ) : (
          <p role="status" className="px-3 text-center text-sm text-ink-500">{failed ? t('admin.matchCal.task.cropFailed') : t('admin.matchCal.task.cropLoading')}</p>
        )}
      </div>
      {task.cropCount > 1 && (
        <div className="flex items-center justify-between gap-2 text-[13px] text-ink-500">
          <span>{t('admin.matchCal.task.cropIndex', { n: index + 1, count: task.cropCount })}</span>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => setIndex((index + 1) % task.cropCount)}>
            {t('admin.matchCal.task.cropNext')}
          </Button>
        </div>
      )}
    </div>
  );
}
