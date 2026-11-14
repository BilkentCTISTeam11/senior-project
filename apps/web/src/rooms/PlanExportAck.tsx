import { useTranslation } from 'react-i18next';
import { Checkbox } from '../components/ui/Checkbox';
import { PLAN_EXPORT_NOTICE } from '@keyif/scene-engine';
import { acknowledgePlanExport, usePlanExportAck } from './planExport';

/** The §8 wording plus, until it was given once, the acknowledgement checkbox. Returns the state through `usePlanExportAck`. */
export function PlanExportAck() {
  const { t } = useTranslation();
  const acknowledged = usePlanExportAck();
  return (
    <div className="space-y-2" data-testid="plan-export-notice">
      <p className="text-xs text-ink-700">{PLAN_EXPORT_NOTICE}</p>
      {!acknowledged && (
        <Checkbox checked={false} onChange={(event) => { if (event.target.checked) acknowledgePlanExport(); }}>
          {t('homes.export.ack')}
        </Checkbox>
      )}
    </div>
  );
}
