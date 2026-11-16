import { PanelTop } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DESIGN_ID_PREFIX, isDesignZoneOfKind } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { ToolbarButton } from '../three/PlacedItemMesh';
import { wallIdOf } from './designWallActions';
import { useDesignWallEdit } from './designWalls.store';

/**
 * LV-8f-2: "Duvarı bölgele" on the selected wall (3D or plan selection) or on a structure the design made (a full-height lining, a new wall): opens the
 * wall panel on that wall (and selects the zone behind the structure). Only for a design whose API allows wall design (`features.designWalls`).
 */
export function WallZonesToolbarButton({ wallIndex, structureId }: { wallIndex?: number; structureId?: string }) {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designWallsEnabled);
  if (!enabled) return null;
  return (
    <ToolbarButton
      label={t('editor.design.wall.enter')}
      onClick={() => {
        const { room, scene } = useEditorStore.getState();
        // The zone panel and the room sheets share the one panel slot.
        useEditorStore.getState().openSheet(null);
        if (structureId) {
          const zoneId = structureId.slice(DESIGN_ID_PREFIX.length);
          const zone = scene?.designZones?.find((z) => z.id === zoneId);
          useDesignWallEdit.getState().openPanel(zone && isDesignZoneOfKind(zone, 'WALL_ZONE') ? zone.wallId : null);
          if (zone) useDesignWallEdit.getState().select(zone.id);
          return;
        }
        useDesignWallEdit.getState().openPanel(room && wallIndex !== undefined ? (wallIdOf(room, wallIndex) ?? null) : null);
      }}
    >
      <PanelTop className="size-4" aria-hidden />
    </ToolbarButton>
  );
}
