import { ExternalLink, Info } from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatPrice } from '../../catalog/catalog.api';
import { toCm, webLink } from '../../projects/externalProductForm';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { Sheet } from '../sheets/Sheet';
import { ToolbarButton } from '../ToolbarButton';
import { ExternalLoadFailed } from './ExternalLoadFailed';

/** PRO-V1-8: the "Ürün bilgisi" button of the selection toolbar; nothing for a catalogue product. The toolbar exists only in the owner's editor. */
export function ExternalInfoButton({ product }: { product: EditorProduct }) {
  const { t } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  if (!product.external) return null;
  return (
    <ToolbarButton testId="external-info-button" label={t('editor.external.info')} onClick={() => openSheet('externalInfo')}>
      <Info className="size-4" aria-hidden />
    </ToolbarButton>
  );
}

/** PRO-V1-8 §9: what the designer typed about the selected off-platform product. Never mounted in a shared or read-only view. */
export function ExternalInfoSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const failed = useEditorStore((s) => s.externalFailed);
  const project = useEditorStore((s) => s.externalProject);
  const product = useEditorStore((s) => {
    const item = s.scene?.items.find((i) => i.id === s.selectedId);
    return item ? s.products[item.productId] : undefined;
  });
  const external = product?.external;
  // The item was deleted or another one was picked: the sheet is about nothing any more.
  useEffect(() => {
    if (!external) onClose();
  }, [external, onClose]);
  if (!product || !external) return null;
  const row = external.row;
  const link = webLink(row?.link ?? null);
  const cm = (v: number) => toCm(v).toLocaleString(i18n.language);
  const facts: [string, ReactNode][] = [
    [t('editor.external.sizeLabel'), t('projects.external.size', { width: cm(product.width), depth: cm(product.depth), height: cm(product.height) })],
    ...(row
      ? ([
          [t('editor.external.priceLabel'), row.price === null ? t('editor.external.noPrice') : formatPrice(row.price)],
          [t('editor.external.supplierLabel'), row.supplierName ?? '—'],
          [
            t('projects.external.fields.link'),
            link ? (
              <a href={link} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex max-w-full items-center gap-1 text-emerald-600 hover:underline">
                <span className="truncate">{row.linkHost ?? link}</span>
                <ExternalLink className="size-3.5 shrink-0" aria-hidden />
              </a>
            ) : (
              '—'
            ),
          ],
        ] as [string, ReactNode][])
      : []),
  ];
  return (
    <Sheet title={t('editor.external.info')} onClose={onClose} testId="external-info-sheet">
      {row?.photoUrl && <img src={row.photoUrl} alt="" className="mb-3 max-h-56 w-full rounded-xl border border-ink-200 object-contain" />}
      <h3 className="break-words text-base font-semibold">{product.name}</h3>
      {row && <p className="text-xs text-ink-500">{t('editor.external.nameless')}</p>}
      <dl className="mt-3 divide-y divide-ink-200 rounded-xl bg-white px-3.5 text-sm ring-1 ring-ink-200">
        {facts.map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-3 py-2.5">
            <dt className="shrink-0 text-ink-500">{label}</dt>
            <dd className="min-w-0 flex-1 break-words text-right">{value}</dd>
          </div>
        ))}
      </dl>
      {!row &&
        (failed ? (
          <ExternalLoadFailed />
        ) : (
          <p className="mt-3 text-sm text-ink-500">{t('editor.external.gone')}</p>
        ))}
      {row && <p className="mt-3 text-xs text-ink-500">{t('editor.external.ownerOnly')}</p>}
      {row && project && <Link to={`/projects/${project.id}`} className="mt-3 inline-block text-sm font-semibold text-emerald-600 hover:underline">{t('editor.external.toProject')}</Link>}
    </Sheet>
  );
}
