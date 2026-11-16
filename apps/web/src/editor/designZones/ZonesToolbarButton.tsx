import { LayoutGrid } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { ToolbarButton } from '../three/PlacedItemMesh';
import { useDesignZoneEdit, type ZoneSurface } from './designZones.store';

/** Opens the zone panel for the selected floor / ceiling ("Bölgele"): only for a design whose API allows zones (`features.designZones`). */
export function ZonesToolbarButton({ surface }: { surface: ZoneSurface }) {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designZonesEnabled);
  if (!enabled) return null;
  return (
    <ToolbarButton
      label={t('editor.design.enter')}
      onClick={() => {
        // The zone panel and the room sheets share the one panel slot.
        useEditorStore.getState().openSheet(null);
        useDesignZoneEdit.getState().open(surface);
      }}
    >
      <LayoutGrid className="size-4" aria-hidden />
    </ToolbarButton>
  );
}
