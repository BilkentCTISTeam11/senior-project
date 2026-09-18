import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ensureCounterClockwise, polygonArea, wallsOf } from '@keyif/scene-engine';
import { type Vec2 } from '@keyif/scene-schema';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { useUpdateRoom } from '../../rooms/rooms.api';
import { useRoom } from '../editor.api';
import { useEditorStore } from '../editor.store';

const cm = (m: number) => String(Math.round(m * 100));

function isAxisAlignedRect(polygon: Vec2[]): boolean {
  if (polygon.length !== 4) return false;
  return wallsOf(polygon).every((w) => Math.abs(w.dir[0]) < 1e-6 || Math.abs(w.dir[1]) < 1e-6);
}

/** Moves the end point of wall `index` so the wall becomes `length` metres long (same rule as the configurator). */
function withWallLength(polygon: Vec2[], index: number, length: number): Vec2[] {
  const wall = wallsOf(polygon)[index];
  if (!wall) return polygon;
  const next = [...polygon] as Vec2[];
  next[(index + 1) % next.length] = [
    wall.start[0] + wall.dir[0] * length,
    wall.start[1] + wall.dir[1] * length,
  ];
  return next;
}

/**
 * "Ölçüler" tab of the room panel: rename the room, change width/depth (rectangles) or single wall
 * lengths (free-form), and the ceiling height. Saves through PATCH /rooms/:id and re-validates the scene.
 */
export function DimensionsTab() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const room = useEditorStore((s) => s.room);
  const roomId = useEditorStore((s) => s.roomId);
  const setRoom = useEditorStore((s) => s.setRoom);
  const roomQuery = useRoom(roomId ?? undefined);
  const update = useUpdateRoom();

  const initial = room?.floorPolygon ?? [];
  const rect = isAxisAlignedRect(initial);
  const xs = initial.map((p) => p[0]);
  const zs = initial.map((p) => p[1]);
  const [name, setName] = useState(roomQuery.data?.name ?? '');
  const [widthCm, setWidthCm] = useState(cm(Math.max(...xs) - Math.min(...xs)));
  const [depthCm, setDepthCm] = useState(cm(Math.max(...zs) - Math.min(...zs)));
  const [ceilingCm, setCeilingCm] = useState(cm(room?.ceilingHeight ?? 2.7));
  const [polygon, setPolygon] = useState<Vec2[]>(initial);
  const [wallCm, setWallCm] = useState<string[]>(() => wallsOf(initial).map((w) => cm(w.length)));
  const [fieldError, setFieldError] = useState('');
  const [saved, setSaved] = useState(false);

  if (!room || !roomId) return null;

  const nextPolygon = (): Vec2[] | null => {
    if (rect) {
      const w = Number(widthCm) / 100;
      const d = Number(depthCm) / 100;
      if (!Number.isFinite(w) || !Number.isFinite(d) || w < 1 || w > 30 || d < 1 || d > 30)
        return null;
      const x0 = Math.min(...xs);
      const z0 = Math.min(...zs);
      return ensureCounterClockwise([
        [x0, z0],
        [x0 + w, z0],
        [x0 + w, z0 + d],
        [x0, z0 + d],
      ]);
    }
    return polygon;
  };

  const applyWall = (index: number) => {
    const length = Number(wallCm[index]) / 100;
    if (!Number.isFinite(length) || length < 0.1 || length > 30) return;
    const next = withWallLength(polygon, index, length);
    setPolygon(next);
    setWallCm(wallsOf(next).map((w) => cm(w.length)));
  };

  const save = async () => {
    setSaved(false);
    setFieldError('');
    const ceiling = Number(ceilingCm) / 100;
    const floorPolygon = nextPolygon();
    if (!floorPolygon || !Number.isFinite(ceiling) || ceiling < 2 || ceiling > 6) {
      setFieldError(t('rooms.validation.dimensions'));
      return;
    }
    try {
      const result = await update.mutateAsync({
        id: roomId,
        input: {
          name: name.trim() && name.trim() !== roomQuery.data?.name ? name.trim() : undefined,
          ceilingHeight: ceiling,
          floorPolygon,
        },
      });
      qc.setQueryData(['room', roomId], result);
      setRoom(result.document);
      setPolygon(result.document.floorPolygon);
      setWallCm(wallsOf(result.document.floorPolygon).map((w) => cm(w.length)));
      setSaved(true);
    } catch (error) {
      setFieldError(isApiError(error) ? error.message : t('common.error'));
    }
  };

  const area = polygonArea(nextPolygon() ?? room.floorPolygon);

  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-500">{t('editor.dimensionsHint')}</p>
      <Field
        label={t('editor.roomNameLabel')}
        value={name}
        maxLength={80}
        placeholder={roomQuery.data?.name ?? ''}
        onChange={(e) => setName(e.target.value)}
      />
      {rect ? (
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={t('rooms.fields.width')}
            type="number"
            inputMode="decimal"
            min="100"
            max="3000"
            value={widthCm}
            onChange={(e) => setWidthCm(e.target.value)}
          />
          <Field
            label={t('rooms.fields.depth')}
            type="number"
            inputMode="decimal"
            min="100"
            max="3000"
            value={depthCm}
            onChange={(e) => setDepthCm(e.target.value)}
          />
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-ink-500">{t('editor.polygonNote')}</p>
          <div className="grid grid-cols-2 gap-3">
            {wallCm.map((value, i) => (
              <Field
                key={i}
                label={t('editor.wallLengthN', { n: i + 1 })}
                type="number"
                inputMode="decimal"
                min="10"
                max="3000"
                value={value}
                onChange={(e) =>
                  setWallCm((list) => list.map((v, k) => (k === i ? e.target.value : v)))
                }
                onBlur={() => applyWall(i)}
              />
            ))}
          </div>
        </div>
      )}
      <Field
        label={t('rooms.fields.ceiling')}
        type="number"
        inputMode="decimal"
        min="200"
        max="600"
        value={ceilingCm}
        onChange={(e) => setCeilingCm(e.target.value)}
      />
      <p className="text-sm text-ink-700">
        {t('editor.roomArea')} <strong>{area.toFixed(2)} m²</strong>
      </p>
      {fieldError && <Alert tone="danger">{fieldError}</Alert>}
      {saved && <Alert tone="success">{t('editor.dimensionsSaved')}</Alert>}
      <Button
        block
        size="sm"
        className="h-10 rounded-lg"
        loading={update.isPending}
        onClick={() => void save()}
      >
        {t('editor.applyDimensions')}
      </Button>
    </div>
  );
}
