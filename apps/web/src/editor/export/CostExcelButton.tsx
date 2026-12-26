import { useTranslation } from 'react-i18next';
import type { ConfiguredCostLine, CostSummary, RunCostLine, WallTreatmentPrice } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { downloadBytesFile } from '../../lib/downloadFile';
import { exportFileName } from '../../lib/fileName';
import { XLSX_MIME } from '../../lib/xlsx';
import { useEditorStore } from '../editor.store';
import { TOTAL_STEP_TRY, displayTry, familyBand, type EstimateFamily } from '../kitchenPrice';
import { useEstimateText, useKitchenEstimateRows } from '../sheets/estimateRows';
import { runPartRows } from '../sheets/runPartRows';
import { useWallEstimateGroups } from '../wallTool/WallEstimate';
import { buildRoomCostXlsx, type EstimateGroup } from './costWorkbook';

/** Downloads the cost sheet as it is shown. The owner-editor only: the caller never mounts it on a shared or read-only view. */
export function CostExcelButton({ cost, configured, runLines, showKitchen, showStorage, walls }: {
  cost: CostSummary;
  configured: readonly ConfiguredCostLine[];
  runLines: readonly RunCostLine[];
  showKitchen: boolean;
  showStorage: boolean;
  walls: WallTreatmentPrice | null;
}) {
  const { t, i18n } = useTranslation();
  const name = useEditorStore((s) => s.name);
  const templates = useEditorStore((s) => s.templates);
  const kitchenRows = useKitchenEstimateRows(cost.estimate, runLines, 'kitchen');
  const storageRows = useKitchenEstimateRows(cost.estimate, runLines, 'storage');
  const kitchenText = useEstimateText('kitchen');
  const storageText = useEstimateText('storage');
  const wallGroups = useWallEstimateGroups(walls);
  const download = () => {
    const family = (key: EstimateFamily, title: string, rows: EstimateGroup['rows']): EstimateGroup => {
      const band = familyBand(cost.estimate!, key);
      return { title, rows, low: displayTry(band.low, TOTAL_STEP_TRY), high: displayTry(band.high, TOTAL_STEP_TRY) };
    };
    const estimates = [
      ...(showKitchen ? [family('kitchen', kitchenText('title'), kitchenRows)] : []),
      ...(showStorage ? [family('storage', storageText('title'), storageRows)] : []),
      ...wallGroups,
    ];
    const list = { cost, configured, runParts: runPartRows(runLines, templates, i18n.language, t), estimates };
    downloadBytesFile(exportFileName(name, 'maliyet', 'xlsx'), buildRoomCostXlsx(list, t), XLSX_MIME);
  };
  const empty = cost.vendors.length === 0 && configured.length === 0 && runLines.length === 0 && !walls && !cost.external;
  if (empty) return null;
  return (
    <Button block variant="secondary" className="mt-4" data-testid="cost-excel" onClick={download}>
      {t('editor.costExcel.download')}
    </Button>
  );
}
