import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { commaNumber, homeAreaTable, type SpaceVoid } from '@keyif/scene-engine';
import { Button } from '../components/ui/Button';
import type { HomeDetail } from './homes.api';
import { useHomeSpaceVoids } from './placementView';
import { PlanExportAck } from './PlanExportAck';
import { areaCsvFileName, buildAreaCsv, downloadTextFile, usePlanExportAck } from './planExport';

/**
 * P3-8c-1: the net area table of the whole home, grouped (indoor / open / circulation) with subtotals and the total, as the
 * engine's `homeAreaTable` builds it.
 */
export function AreaTableCard({ home, zeroLevelId, voids: givenVoids }: { home: HomeDetail; zeroLevelId: string | null; voids?: readonly SpaceVoid[] }) {
  const { t, i18n } = useTranslation();
  const english = i18n?.language?.startsWith('en') ?? false;
  const acknowledged = usePlanExportAck();
  // P3-6q: the gallery voids are derived once per saved version (here, or by the page that passes them), not on every table.
  const ownVoids = useHomeSpaceVoids(givenVoids ? null : home);
  const voids = givenVoids ?? ownVoids;
  const table = useMemo(() => homeAreaTable(home, { zeroLevelId, voids, translate: english ? (key, values) => t(key, values) : undefined }), [english, t, home, zeroLevelId, voids]);
  const num = (v: number | null) => (v === null ? '' : english ? v.toFixed(2) : commaNumber(v, 2));
  const groups = table.groups.filter((g) => g.rows.length > 0);
  return (
    <section className="space-y-3" data-testid="area-table" aria-labelledby="area-table-title">
      <div className="flex items-center justify-between gap-3">
        <h2 id="area-table-title" className="text-sm font-semibold">{t('homes.export.areaTable')}</h2>
        <Button size="sm" variant="secondary" disabled={!acknowledged} onClick={() => downloadTextFile(areaCsvFileName(home.name), buildAreaCsv(home, zeroLevelId), 'text/csv;charset=utf-8')}>
          {t('homes.export.csv')}
        </Button>
      </div>
      <p className="text-xs text-ink-500">{table.areaLabel}</p>
      <div className="overflow-x-auto rounded-xl border border-ink-200 bg-white">
        <table className="w-full min-w-[40rem] text-left text-xs">
          <thead>
            <tr className="border-b border-ink-200 text-ink-500">
              {table.columns.map((c) => <th key={c} scope="col" className="px-2 py-2 font-medium">{c}</th>)}
            </tr>
          </thead>
          {groups.map((g) => (
            <tbody key={g.key} data-group={g.key} className="border-b border-ink-200">
              <tr><th colSpan={table.columns.length} scope="colgroup" className="bg-ink-50 px-2 py-1 text-left font-semibold">{g.title}</th></tr>
              {g.rows.map((r) => [
                <tr key={r.spaceId} data-testid="area-row">
                  <td className="px-2 py-1">{r.number ?? ''}</td>
                  <td className="px-2 py-1">{r.name}</td>
                  <td className="px-2 py-1">{r.typeLabel}</td>
                  <td className="px-2 py-1">{r.levelName}</td>
                  <td className="px-2 py-1 tabular-nums">{num(r.netArea)}</td>
                  <td className="px-2 py-1 tabular-nums">{num(r.netHeight)}</td>
                  <td className="px-2 py-1 tabular-nums">{num(r.shortSide)}</td>
                  <td className="px-2 py-1 tabular-nums">{r.below180 === null ? t('area.unknown') : num(r.below180)}</td>
                  <td className="px-2 py-1">{r.notes.join('; ')}</td>
                </tr>,
                // P3-4: the zones of an open-plan room, informational: not counted, the room row above carries the area once.
                ...(r.zoneRows ?? []).map((z, i) => (
                  <tr key={`${r.spaceId}:${z.id}`} data-testid={`area-zone-${r.spaceId}-${i}`} className="text-ink-500">
                    <td className="px-2 py-0.5" />
                    <td className="py-0.5 pl-5 pr-2">{`– ${z.name}`}</td>
                    <td className="px-2 py-0.5">{z.typeLabel}</td>
                    <td className="px-2 py-0.5" />
                    <td className="px-2 py-0.5 tabular-nums">{num(z.area)}</td>
                    <td colSpan={table.columns.length - 5} />
                  </tr>
                )),
              ])}
              <tr data-testid="area-subtotal" className="font-medium">
                <td colSpan={4} className="px-2 py-1">{g.title} {t('homes.export.subtotal')}</td>
                <td className="px-2 py-1 tabular-nums">{num(g.subtotal)}</td>
                <td colSpan={table.columns.length - 5} />
              </tr>
            </tbody>
          ))}
          <tfoot>
            <tr data-testid="area-total" className="font-semibold">
              <td colSpan={4} className="px-2 py-2">{table.totalLabel}</td>
              <td className="px-2 py-2 tabular-nums">{num(table.total)}</td>
              <td colSpan={table.columns.length - 5} />
            </tr>
          </tfoot>
        </table>
      </div>
      {table.notes.map((n) => <p key={n} className="text-xs text-ink-700">{n}</p>)}
      <p className="text-xs text-ink-500">{table.toleranceNote}</p>
      <PlanExportAck />
    </section>
  );
}
