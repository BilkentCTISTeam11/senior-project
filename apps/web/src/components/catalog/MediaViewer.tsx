import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';

interface Props {
  images: { id: string; url: string }[];
  index: number;
  alt: string;
  onIndex: (i: number) => void;
  onClose: () => void;
}

/** Screen 25 — full-screen product media viewer [FR-CAT-03 · FR-AST-05]: dark stage + thumbnail strip. */
export function MediaViewer({ images, index, alt, onIndex, onClose }: Props) {
  const { t } = useTranslation();
  const count = images.length;
  const prev = () => onIndex((index - 1 + count) % count);
  const next = () => onIndex((index + 1) % count);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') prev();
      else if (e.key === 'ArrowRight') next();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, count]);

  const image = images[index] ?? images[0];
  if (!image) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('catalog.mediaViewer')}
      className="fixed inset-0 z-50 flex flex-col bg-ink-950 text-ink-50"
    >
      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <img src={image.url} alt={alt} className="max-h-full max-w-full object-contain" />
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          className="absolute right-4 top-4 flex size-11 items-center justify-center rounded-full bg-ink-900/80 hover:bg-ink-700"
        >
          <X className="size-5" />
        </button>
        {count > 1 && (
          <>
            <button
              type="button"
              onClick={prev}
              aria-label={t('common.previous')}
              className="absolute left-4 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-ink-900/80 hover:bg-ink-700"
            >
              <ChevronLeft className="size-5" />
            </button>
            <button
              type="button"
              onClick={next}
              aria-label={t('common.nextItem')}
              className="absolute right-4 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-ink-900/80 hover:bg-ink-700"
            >
              <ChevronRight className="size-5" />
            </button>
          </>
        )}
      </div>
      <div className="flex h-20 shrink-0 items-center gap-2 overflow-x-auto bg-ink-900 px-4">
        {images.map((img, i) => (
          <button
            key={img.id}
            type="button"
            onClick={() => onIndex(i)}
            aria-label={`${i + 1} / ${count}`}
            aria-current={i === index}
            className={cn(
              'size-10 shrink-0 overflow-hidden rounded-lg ring-2 transition-opacity',
              i === index ? 'ring-ink-50' : 'opacity-60 ring-transparent hover:opacity-100',
            )}
          >
            <img src={img.url} alt="" className="size-full object-cover" />
          </button>
        ))}
      </div>
    </div>
  );
}
