import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Checkbox } from '../components/ui/Checkbox';
import { PLAN_EXPORT_NOTICE } from '@keyif/scene-engine';
import { acknowledgePlanExport, usePlanExportAck } from './planExport';

/**
 * The §8 wording plus, when it was not given yet at mount, the acknowledgement checkbox. After the tick the checkbox stays
 * mounted (checked, labelled "onaylandı") so the keyboard focus on it is not lost. Returns the state through `usePlanExportAck`.
 */
export function PlanExportAck() {
  const { t } = useTranslation();
  const acknowledged = usePlanExportAck();
  const [asked] = useState(() => !acknowledged);
  return (
    <div className="space-y-2" data-testid="plan-export-notice">
      <p className="text-xs text-ink-700">{PLAN_EXPORT_NOTICE}</p>
      {asked && (
        <Checkbox checked={acknowledged} onChange={(event) => { if (event.target.checked) acknowledgePlanExport(); }}>
          {t('homes.export.ack')}{acknowledged ? ` (${t('homes.export.acked')})` : ''}
        </Checkbox>
      )}
    </div>
  );
}
