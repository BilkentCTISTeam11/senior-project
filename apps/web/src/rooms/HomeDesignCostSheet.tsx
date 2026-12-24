import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatPrice } from '../catalog/catalog.api';
import { Button } from '../components/ui/Button';
import { roomWithExternal, withExternal } from '../editor/external/externalCost';
import { ExternalCostGroup } from '../editor/sheets/ExternalCostGroup';
import { formatSurfaceRate } from '../editor/sheets/SurfaceCostLines';
import { buildCostCsv } from './homeDesignCostCsv';
import { buildCostXlsx } from './homeDesignCostXlsx';
import { XLSX_MIME } from '../lib/xlsx';
import type { HomeDesignCost } from './homeDesigns.api';
import { downloadBytesFile, downloadTextFile } from './planExport';

/**
 * P3-7 S4: the cost of the chosen scope of a home design set — per room, the home total, the merged product lines per vendor with the
 * rooms they sit in, the vendors' inquiry state, and what has no price. Money formats like the editor's cost sheet (`formatPrice`).
 * The total is the API's (the sum of the rooms' totals). PRO-V1-8: off-platform products are added to it, and to each room that has some.
 */
export function HomeDesignCostSheet({ cost, roomName, csvName }: { cost: HomeDesignCost; roomName: (roomId: string) => string; csvName?: string }) {
  const { t } = useTranslation();
  const rooms = (ids: string[]) => ids.map(roomName).join(', ');
  const runLabel = (kind?: string) => (kind === 'BASE' || kind === 'WALL' ? t(`homeDesigns.cost.runKind.${kind}`) : t('homeDesigns.cost.runKind.OTHER'));
  const quoteOnly = [
    ...cost.configuredLines.map((l) => ({ ...l, group: 'configured' as const })),
    ...cost.runLines.map((l) => ({ ...l, group: 'runs' as const })),
  ];
  const external = cost.external;
  const empty = cost.vendors.length === 0 && quoteOnly.length === 0 && !external;

  return (
    <section data-testid="home-design-cost" aria-labelledby="home-design-cost-title" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-design-cost-title" className="text-base font-semibold">{t('homeDesigns.cost.title')}</h2>
        {cost.rooms.length > 0 && csvName && (
          <div className="flex gap-2">
          <Button size="sm" variant="secondary" data-testid="home-design-cost-csv" onClick={() => downloadTextFile(csvName, buildCostCsv(cost, roomName, t, runLabel), 'text/csv;charset=utf-8')}>
            {t('homeDesigns.cost.csv')}
          </Button>
          <Button size="sm" variant="secondary" data-testid="home-design-cost-excel" onClick={() => downloadBytesFile(csvName.replace(/\.csv$/, '.xlsx'), buildCostXlsx(cost, roomName, t, runLabel), XLSX_MIME)}>
            {t('homeDesigns.cost.excel')}
          </Button>
          </div>
        )}
      </div>

      {cost.rooms.length === 0 ? (
        <p data-testid="home-design-cost-nomembers" className="text-sm text-ink-500">{t('homeDesigns.cost.noMembers')}</p>
      ) : (
        <>
          <div>
            <h3 className="mb-1 text-sm font-semibold">{t('homeDesigns.cost.perRoom')}</h3>
            <ul className="space-y-1" data-testid="home-design-cost-rooms">
              {cost.rooms.map((r) => {
                const room = roomWithExternal(r);
                return (
                  <li key={r.roomId} data-testid="home-design-cost-room" className={`flex items-baseline gap-3 text-[13px]${room.unpriced ? ' flex-wrap gap-y-0' : ''}`}>
                    <span className="min-w-0 flex-1 truncate text-ink-700">{roomName(r.roomId)}</span>
                    <span className="shrink-0 text-xs text-ink-500">{t('homeDesigns.cost.roomItems', { count: room.itemCount })}</span>
                    <span data-testid="home-design-cost-room-total" className="shrink-0 font-medium">{formatPrice(room.total, cost.currency)}</span>
                    {room.unpriced > 0 && <span className="basis-full text-xs text-warning-600">{t('editor.external.unpriced', { count: room.unpriced })}</span>}
                  </li>
                );
              })}
            </ul>
          </div>

          {empty && <p className="text-sm text-ink-500">{t('homeDesigns.cost.empty')}</p>}

          {cost.vendors.length > 0 && <h3 className="text-sm font-semibold">{t('homeDesigns.cost.products')}</h3>}
          <div className="space-y-3">
            {cost.vendors.map((v) => {
              const lines = cost.lines.filter((l) => l.vendorId === v.vendorId);
              const surfaces = cost.surfaceLines.filter((l) => l.vendorId === v.vendorId);
              return (
                <section key={v.vendorId} data-testid="home-design-cost-vendor" className="rounded-xl bg-ink-50 p-3.5 ring-1 ring-ink-200">
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h4 className="text-sm font-semibold">
                      <Link to={`/v/${v.vendorSlug}`} className="hover:underline">{v.companyName}</Link>
                    </h4>
                    <span data-testid="home-design-cost-inquiry" data-accepts={String(v.acceptsInquiries !== false)} className={v.acceptsInquiries === false ? 'text-xs text-warning-600' : 'text-xs text-emerald-600'}>
                      {v.acceptsInquiries === false ? t('homeDesigns.cost.inquiryOff') : t('homeDesigns.cost.inquiryOn')}
                    </span>
                  </div>
                  <ul className="space-y-1.5">
                    {lines.map((l) => (
                      <li key={`${l.productId}:${l.variantName ?? ''}`} data-testid="home-design-cost-line" className="text-[13px]">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                          <span className="min-w-0 flex-1 basis-40 break-words text-ink-700">
                            {l.name}
                            {l.variantName && <span className="text-ink-500"> · {l.variantName}</span>}
                          </span>
                          <span className="shrink-0 text-xs text-ink-500">{t('homeDesigns.cost.quantity', { count: l.quantity })} × {formatPrice(l.unitPrice, cost.currency)}</span>
                          <span className="shrink-0 font-medium">{formatPrice(l.subtotal, cost.currency)}</span>
                        </div>
                        <p data-testid="home-design-cost-line-rooms" className="text-xs text-ink-500">{t('homeDesigns.cost.inRooms', { rooms: rooms(l.roomIds) })}</p>
                      </li>
                    ))}
                    {surfaces.map((l) => (
                      <li key={`${l.target}:${l.productId}:${l.variantName ?? ''}`} data-testid="home-design-cost-line" className="text-[13px]">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                          <span className="min-w-0 flex-1 basis-40 break-words text-ink-700">
                            {l.name}
                            {l.variantName && <span className="text-ink-500"> · {l.variantName}</span>}
                          </span>
                          <span className="shrink-0 text-xs text-ink-500">{formatSurfaceRate(l, cost.currency)}</span>
                          <span className="shrink-0 font-medium">{formatPrice(l.total, cost.currency)}</span>
                        </div>
                        <p data-testid="home-design-cost-line-rooms" className="text-xs text-ink-500">{t('homeDesigns.cost.inRooms', { rooms: rooms(l.roomIds) })}</p>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-right text-xs text-ink-500">
                    {t('editor.subtotal')} <strong className="text-ink-950">{formatPrice(v.subtotal, cost.currency)}</strong>
                  </p>
                </section>
              );
            })}
          </div>

          {quoteOnly.length > 0 && (
            <div data-testid="home-design-cost-quote" className="space-y-1 text-[13px]">
              {(['configured', 'runs'] as const).map((group) => {
                const items = quoteOnly.filter((l) => l.group === group);
                return items.length ? (
                  <div key={group}>
                    <h3 className="text-sm font-semibold">{t(`homeDesigns.cost.${group}`)}</h3>
                    <ul>
                      {items.map((l, i) => (
                        <li key={i} className="text-ink-700">{l.name ?? runLabel(l.kind)}{l.roomId ? <span className="text-ink-500"> · {roomName(l.roomId)}</span> : null}</li>
                      ))}
                    </ul>
                  </div>
                ) : null;
              })}
            </div>
          )}

          {external && <ExternalCostGroup external={external} currency={cost.currency} note={(line) => t('homeDesigns.cost.inRooms', { rooms: rooms(line.roomIds) })} />}

          {external && (
            <p className="flex items-baseline gap-2 border-t border-ink-200 pt-3 text-sm">
              <span className="flex-1">{t('editor.external.renodaTotal')}</span>
              <span data-testid="home-design-cost-renoda" className="font-medium">{formatPrice(cost.total, cost.currency)}</span>
            </p>
          )}
          <div className={external ? 'flex items-baseline gap-2' : 'flex items-baseline gap-2 border-t border-ink-200 pt-3'}>
            <p className="flex-1 text-[15px] font-semibold">{t(external ? 'editor.grandTotal' : 'homeDesigns.cost.total')}</p>
            <p data-testid="home-design-cost-total" className="text-base font-semibold text-emerald-600">{formatPrice(withExternal(cost.total, external), cost.currency)}</p>
          </div>
          {cost.unpriced.length > 0 && <p data-testid="home-design-cost-unpriced" className="text-xs text-warning-600">{t('homeDesigns.cost.unpriced', { count: cost.unpriced.length })}</p>}
          {cost.vendors.length > 0 && <p className="text-xs text-ink-500">{t('homeDesigns.cost.inquiryNote')}</p>}
          {cost.surfaceLines.length > 0 && <p className="text-xs text-ink-500">{t('homeDesigns.cost.packNote')}</p>}
        </>
      )}
    </section>
  );
}
