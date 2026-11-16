import { useEffect, useMemo } from 'react';
import { useAreaEdit } from '../areaEdit.store';
import { ActiveHandles, type HandleView } from '../areaEdit/AreaEditHandles3D';
import { isEdit3dMode } from '../areaEdit/areaEdit3d';
import { useEditorStore } from '../editor.store';
import { useDesignZoneEdit } from './designZones.store';
import { zonePlaneY, zoneSource } from './zoneHandleSource';

const previewY = (): number | null => {
  const id = useDesignZoneEdit.getState().selectedId;
  return id ? zonePlaneY(id) : null;
};

/** What the 3D layer re-computes the handles on: the real room (wall names) and a token of the layer and the selection. */
function useZoneView(): HandleView {
  const room = useEditorStore((s) => s.room);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const id = useDesignZoneEdit((s) => s.selectedId);
  const token = useMemo(() => ({ layer, id }), [layer, id]);
  return { room, selected: token };
}

/**
 * LV-8e-3: the 3D handles of the selected zone, through the 8b `AreaEditHandles3D` machinery with the zone adapter (`zoneSource`). Mounted by the
 * viewport only when `VITE_DESIGN_ZONES_EDIT` and the 8b 3D flag are on; active only while the zone panel has a selected zone, no creation tool is
 * running, the camera is a 3D mode that offers handles, and the design is editable. Same camera rule as 8b (not editable below 75 deg: "Yukarıdan bak").
 */
export function ZoneHandles3D() {
  const mode = useEditorStore((s) => s.cameraMode);
  const readOnly = useEditorStore((s) => s.readOnly);
  const enabled = useEditorStore((s) => s.designZonesEnabled);
  const surface = useDesignZoneEdit((s) => s.surface);
  const selectedId = useDesignZoneEdit((s) => s.selectedId);
  const tool = useDesignZoneEdit((s) => s.tool);
  // Exclusive with the 8b 3D handles: while "Düzenle" of the area lists is on, the zone handles are off.
  const edit3dOn = useAreaEdit((s) => s.edit3d);
  const active = enabled && !edit3dOn && !readOnly && surface !== null && selectedId !== null && tool === 'select' && isEdit3dMode(mode);
  // Leaving the state that offers the handles drops a zone gesture that is still in the shared transient fields (never an 8b gesture).
  useEffect(() => {
    if (active) return;
    if (useAreaEdit.getState().gesture?.owner === 'zones') useAreaEdit.getState().cancelGesture();
  }, [active]);
  if (!active) return null;
  return <ActiveHandles source={zoneSource} useView={useZoneView} previewY={previewY} />;
}
