import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useRoom } from '../../rooms/rooms.api';
import { type AiOpeningResize, type AiOpeningSpan } from '../ai/ai.types';
import { openingResizeState, type OpeningResizeResult, useOpeningResize } from '../ai/useOpeningResize';
import { useEditorStore } from '../editor.store';

type T = (key: string, options?: Record<string, unknown>) => string;

/** "1,20 × 1,20 m" in the interface language. */
function sizeText(span: AiOpeningSpan, language: string | undefined): string {
  const metres = new Intl.NumberFormat(language ?? 'tr', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${metres.format(span.width)} × ${metres.format(span.height)} m`;
}

/** "Pencere 1,20 × 1,20 m → 1,40 × 1,25 m olacak". */
function changeText(t: T, resize: AiOpeningResize, language: string | undefined): string {
  return t('editor.ai.resize.change', {
    kind: t(`editor.ai.resize.kind.${resize.openingKind}`),
    from: sizeText(resize.from, language),
    to: sizeText(resize.to, language),
  });
}

/**
 * AI-07 E6f, in the review: the `NO_FIT` row of an opening slot that has a nearest-size suggestion. Information only: it is not
 * selectable and not in the totals; the change can be approved after "Uygula".
 */
export function OpeningResizeRow({ resize }: { resize: AiOpeningResize }) {
  const { t, i18n } = useTranslation();
  const product = useEditorStore((s) => s.products[resize.productId]);
  return (
    <li data-testid={`ai-resize-row-${resize.slotId}`} className="space-y-0.5 rounded-xl bg-white p-2.5 ring-1 ring-ink-200">
      <p className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 break-words font-medium text-ink-950">{product?.name ?? t('editor.ai.resize.product')}</span>
        <span className="shrink-0 text-xs text-ink-700">{formatPrice(product?.price ?? resize.unitPrice)}</span>
      </p>
      <p className="text-xs text-ink-700">{changeText(t, resize, i18n.resolvedLanguage)}</p>
      <p className="text-xs text-ink-500">{t('editor.ai.resize.afterApply')}</p>
    </li>
  );
}

type CardStatus = { kind: 'idle' } | { kind: 'confirm' } | { kind: 'dismissed' } | { kind: 'error'; message: string };

function OpeningResizeCard({
  resize,
  designCount,
  scanned,
  approve,
  busy,
}: {
  resize: AiOpeningResize;
  designCount: number;
  scanned: boolean;
  approve: (resize: AiOpeningResize) => Promise<OpeningResizeResult>;
  busy: boolean;
}) {
  const { t, i18n } = useTranslation();
  const product = useEditorStore((s) => s.products[resize.productId]);
  const room = useEditorStore((s) => s.room);
  const fitted = useEditorStore((s) => s.scene?.openings.some((o) => o.openingId === resize.openingId && o.productId === resize.productId) ?? false);
  const [status, setStatus] = useState<CardStatus>({ kind: 'idle' });
  if (status.kind === 'dismissed') return null;
  const state = room ? openingResizeState(room, resize) : 'STALE';
  // Derived from the editor only (review F2 / item 10): after an editor undo of the product the card offers "tak" again.
  const done = state === 'TO' && fitted;
  const others = designCount > 1;

  const run = async () => {
    const result = await approve(resize);
    setStatus(result.ok ? { kind: 'idle' } : { kind: 'error', message: result.message });
  };
  // Orchestrator default (open question 3): allowed when the room has other designs, after an explicit second confirmation.
  const onApprove = () => (others && status.kind !== 'confirm' ? setStatus({ kind: 'confirm' }) : void run());

  return (
    <li data-testid={`ai-resize-card-${resize.slotId}`} className="space-y-2 rounded-xl bg-white p-3 text-sm ring-1 ring-ink-200">
      <p className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 break-words font-medium text-ink-950">{product?.name ?? t('editor.ai.resize.product')}</span>
        {/* Security L2: the current price, not the receipt's, before the irreversible room change. */}
        <span className="shrink-0 text-xs text-ink-700">{formatPrice(product?.price ?? resize.unitPrice)}</span>
      </p>
      <p className="text-ink-700">{changeText(t, resize, i18n.resolvedLanguage)}</p>
      {done ? (
        <Alert tone="success">{t(`editor.ai.resize.done.${resize.openingKind}`)}</Alert>
      ) : state === 'STALE' ? (
        <Alert tone="warning">{t('editor.ai.resize.stale')}</Alert>
      ) : (
        <>
          <ul className="list-disc space-y-1 pl-4 text-xs text-ink-500">
            <li>{t('editor.ai.resize.roomPlan')}</li>
            <li>{t('editor.ai.resize.currentOnly')}</li>
            {others && (
              <li data-testid={`ai-resize-others-${resize.slotId}`} className="text-warning-600">
                {t(`editor.ai.resize.otherDesigns.${resize.openingKind}`, { count: designCount })}
              </li>
            )}
            {scanned && <li data-testid={`ai-resize-scanned-${resize.slotId}`}>{t('editor.ai.resize.scanned')}</li>}
          </ul>
          {status.kind === 'error' && <Alert tone="danger">{status.message}</Alert>}
          {status.kind === 'confirm' && <Alert tone="warning">{t('editor.ai.resize.confirmOthers', { count: designCount })}</Alert>}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-11"
              disabled={busy}
              onClick={onApprove}
              data-testid={`ai-resize-approve-${resize.slotId}`}
            >
              {status.kind === 'confirm' ? t('editor.ai.resize.confirm') : t(`editor.ai.resize.approve.${resize.openingKind}`)}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="min-h-11"
              disabled={busy}
              onClick={() => setStatus({ kind: 'dismissed' })}
              data-testid={`ai-resize-dismiss-${resize.slotId}`}
            >
              {t('editor.ai.resize.notNow')}
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

/**
 * AI-07 E6f, after "Uygula": one card per suggestion. Shown only once this user's `['room', roomId]` query has resolved (the room
 * PATCH is owner-scoped; anyone else gets 404 and sees no card). The approval is the user's, never the AI's.
 */
export function OpeningResizeCards({ resizes }: { resizes: readonly AiOpeningResize[] }) {
  const { t } = useTranslation();
  const roomId = useEditorStore((s) => s.roomId);
  const roomQuery = useRoom(roomId ?? undefined);
  // One approval at a time across all cards (review item 6): a second PATCH with the same base would only get a 409.
  const { approve, busy } = useOpeningResize();
  if (resizes.length === 0 || !roomQuery.data) return null;
  const view = roomQuery.data;
  return (
    <section className="space-y-2" data-testid="ai-resize-cards">
      <h3 className="text-sm font-semibold text-ink-950">{t('editor.ai.resize.title')}</h3>
      <ul className="space-y-2">
        {resizes.map((resize) => (
          <OpeningResizeCard
            key={resize.slotId}
            resize={resize}
            designCount={view.designCount}
            scanned={view.source === 'CAPTURE'}
            approve={approve}
            busy={busy}
          />
        ))}
      </ul>
    </section>
  );
}
