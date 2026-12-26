import { refreshRoom, takeRoom } from '../refreshRoom';
import type { RoomView } from '../../rooms/rooms.api';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  MAX_STRUCTURES,
  STRUCTURE_LIMITS,
  type StructureIssue,
  structureWarnings,
  validateStructures,
  wallsOf,
} from '@keyif/scene-engine';
import { type MaterialRef, type RoomStructure } from '@keyif/scene-schema';
import { toErrorText } from '../../lib/errorText';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { Field } from '../../components/ui/Field';
import { LengthField } from '../../components/ui/LengthField';
import { cn } from '../../lib/cn';
import { mmInputEnabled } from '../../lib/lengthUnit';
import { useSay } from '../../rooms/draw/useSay';
import { useUpdateRoom } from '../../rooms/rooms.api';
import { useEditorStore } from '../editor.store';
import { useRoomLength } from '../roomLength';
import { structureSurfaceRef } from '../surfaceProducts';
import {
  draftChanged,
  draftOf,
  lastGood,
  newColumnDraft,
  newInteriorWallDraft,
  type StructureDraft,
  structureOf,
  valueOf,
  withLength,
  withPlacement,
} from '../structures';

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** The localised text of one engine issue (a size range differs between columns and walls). */
function issueKey(issue: StructureIssue, kind: RoomStructure['kind']): string {
  return issue.code === 'STRUCTURE_SIZE_RANGE'
    ? `editor.structures.errors.STRUCTURE_SIZE_RANGE_${kind}`
    : `editor.structures.errors.${issue.code}`;
}

/**
 * Task 40 — "Kolon & duvar": add, edit and remove the room's columns and interior walls. Every
 * card edits a local draft that is drawn live in 3D and on the plan (`structureDrafts`); its own
 * save button PATCHes the room with just that card's change, like the door/window cards.
 */
/**
 * 51-B: the same library + catalog picker the wall panel uses, handed in by the panel host
 * (StyleSheets), so the two stay one component without importing each other.
 */
export type StructureMaterialPicker = (
  current: MaterialRef,
  onPick: (material: string | MaterialRef) => void,
) => React.ReactNode;

export function StructuresTab({ materialPicker }: { materialPicker?: StructureMaterialPicker }) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const setStructureMaterial = useEditorStore((s) => s.setStructureMaterial);
  const [paintingId, setPaintingId] = useState<string | null>(null);
  const qc = useQueryClient();
  const room = useEditorStore((s) => s.room);
  const roomId = useEditorStore((s) => s.roomId);
  const setStructureDrafts = useEditorStore((s) => s.setStructureDrafts);
  const activeId = useEditorStore((s) => s.activeStructureId);
  const setActive = useEditorStore((s) => s.setActiveStructure);
  const update = useUpdateRoom();
  /** Edited (or not yet saved) structures, by id. A saved one without an entry shows as saved. */
  const [drafts, setDrafts] = useState<Record<string, StructureDraft>>({});
  /** Ids of cards added in this panel and not saved yet, in the order they were added. */
  const [added, setAdded] = useState<string[]>([]);
  const [status, setStatus] = useState<{
    id: string;
    tone: 'success' | 'danger';
    message: string;
  } | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const cards = useRef<Record<string, HTMLElement | null>>({});
  // PRO-V2-14: typed lengths in mm or cm.
  const lengths = mmInputEnabled();
  const { unit, text: lengthText } = useRoomLength();
  const { say, region } = useSay();
  /** How often a card, or one of its length fields, was filled by something else than typing: it starts over then, also after a refused text. */
  const [filled, setFilled] = useState<Record<string, number>>({});
  const refill = (what: string) => setFilled((prev) => ({ ...prev, [what]: (prev[what] ?? 0) + 1 }));

  const polygon = room?.floorPolygon;
  const saved = useMemo(() => room?.structures ?? [], [room]);

  // What the room would look like with every card as currently typed (an unparsable card keeps
  // its saved shape, a new one is left out until it parses).
  const preview = useMemo(() => {
    if (!polygon) return [];
    const edited = saved.map((s) => {
      const d = drafts[s.id];
      return (d && structureOf(d, polygon, s)) || s;
    });
    const fresh = added
      // In the new fields one that is being typed keeps its last good size: "4" and "45" on the way to 450 would take it out of the room.
      .map((id) => drafts[id] && (structureOf(drafts[id], polygon) ?? (lengths ? structureOf(lastGood(drafts[id]), polygon) : null)))
      .filter((s): s is RoomStructure => Boolean(s));
    return [...edited, ...fresh];
  }, [saved, drafts, added, polygon, lengths]);
  const hasEdits = added.length > 0 || Object.keys(drafts).length > 0;

  useEffect(() => {
    setStructureDrafts(hasEdits ? preview : null);
  }, [hasEdits, preview, setStructureDrafts]);
  // Leaving the panel drops unsaved edits from the 3D view (and the highlight with them).
  useEffect(
    () => () => {
      setStructureDrafts(null);
      setActive(null);
    },
    [setStructureDrafts, setActive],
  );
  // A click on a column / wall in 3D picks its card.
  useEffect(() => {
    if (activeId) cards.current[activeId]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activeId]);

  if (!room || !roomId || !polygon) return null;
  const walls = wallsOf(polygon);
  const issues = validateStructures({ ...room, structures: preview });
  // P3-2g-i R2: non-blocking notes (a beam hidden inside a dropped ceiling).
  const warnings = structureWarnings({ ...room, structures: preview });

  const draftFor = (s: RoomStructure): StructureDraft => drafts[s.id] ?? draftOf(s, polygon);
  const edit = (id: string, base: StructureDraft, patch: Partial<StructureDraft>) => {
    setStatus((current) => (current?.id === id ? null : current));
    setActive(id);
    setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] ?? base), ...patch } }));
  };
  const forget = (id: string) => {
    setDrafts((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setAdded((prev) => prev.filter((x) => x !== id));
  };

  const persist = async (id: string, structures: RoomStructure[], successKey: string) => {
    setPending(id);
    setStatus(null);
    try {
      const result = await update.mutateAsync({ id: roomId, input: { structures, baseUpdatedAt: qc.getQueryData<RoomView>(['room', roomId])?.updatedAt } });
      // Read before the new room comes in, which drops an active id the new room no longer has.
      const wasActive = useEditorStore.getState().activeStructureId === id;
      if (takeRoom(qc, roomId, result) === 'elsewhere') return true;
      forget(id);
      // A new card gets its id from the server (CV3-01a): its status and highlight follow that id. Each
      // save sends at most one new card, so the one id the room did not have before is that card's.
      const before = new Set(saved.map((s) => s.id));
      const savedId = result.document.structures?.some((s) => s.id === id)
        ? id
        : (result.document.structures?.find((s) => !before.has(s.id))?.id ?? id);
      if (wasActive) setActive(savedId);
      setStatus({ id: savedId, tone: 'success', message: t(successKey) });
      return true;
    } catch (e) {
      if (isApiError(e) && e.statusCode === 409) {
        try { await refreshRoom(qc, roomId); } catch {
          setStatus({ id, tone: 'danger', message: `${t('apiErrors.CONFLICT')} ${t('editor.conflictReloadHint')}` });
          return false;
        }
      }
      const issue = isApiError(e) && Array.isArray(e.details) ? e.details[0] as StructureIssue | undefined : undefined;
      const kind = structures.find((structure) => structure.id === id)?.kind ?? room.structures?.find((structure) => structure.id === id)?.kind ?? 'COLUMN';
      const specific = issue?.code ? t(issueKey(issue, kind), { defaultValue: '' }) : '';
      setStatus({ id, tone: 'danger', message: specific || toErrorText(t, e) });
      return false;
    } finally {
      setPending(null);
    }
  };

  const add = (kind: RoomStructure['kind']) => {
    const id = newId();
    const draft =
      kind === 'COLUMN' ? newColumnDraft(id, polygon) : newInteriorWallDraft(id, polygon);
    setDrafts((prev) => ({ ...prev, [id]: draft }));
    setAdded((prev) => [...prev, id]);
    setActive(id);
    setStatus(null);
  };

  const list: { draft: StructureDraft; saved: RoomStructure | null }[] = [
    ...saved.map((s) => ({ draft: draftFor(s), saved: s })),
    ...added.flatMap((id) => (drafts[id] ? [{ draft: drafts[id], saved: null }] : [])),
  ];
  const full = saved.length + added.length >= MAX_STRUCTURES;
  const counters: Record<string, number> = {};

  return (
    <div className="space-y-4">
      <p className="text-xs text-ink-500">{t('editor.structures.hint')}</p>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" disabled={full} onClick={() => add('COLUMN')}>
          {t('editor.structures.addColumn')}
        </Button>
        <Button size="sm" variant="secondary" disabled={full} onClick={() => add('WALL')}>
          {t('editor.structures.addWall')}
        </Button>
      </div>
      {/* A removed structure's card is gone, so its result shows here instead. */}
      {status && !list.some(({ draft }) => draft.id === status.id) && (
        <Alert tone={status.tone}>{status.message}</Alert>
      )}
      {lengths && region}
      {list.length === 0 && <p className="text-sm text-ink-500">{t('editor.structures.empty')}</p>}
      {list.map(({ draft, saved: savedStructure }) => {
        counters[draft.kind] = (counters[draft.kind] ?? 0) + 1;
        const { id, kind } = draft;
        const isNew = savedStructure === null;
        const parsed = structureOf(draft, polygon, savedStructure ?? undefined);
        const changed =
          isNew || (savedStructure !== null && draftChanged(draft, savedStructure, polygon));
        const cardIssues = issues.filter((i) => i.structureId === id || (!i.structureId && isNew));
        const set = (patch: Partial<StructureDraft>) => edit(id, draft, patch);
        const field = (
          key: 'width' | 'depth' | 'x' | 'z' | 'angle' | 'offset',
          label: string,
          min?: string,
        ) => (
          <Field
            className="min-w-0"
            label={label}
            type="number"
            inputMode="decimal"
            step="1"
            min={min}
            value={draft[key]}
            onFocus={() => setActive(id)}
            onChange={(e) => set({ [key]: e.target.value })}
          />
        );
        const limits = STRUCTURE_LIMITS[kind];
        const reach = (axis: 0 | 1) => Math.max(...polygon.map((p) => p[axis]));
        /** The same field in the chosen unit, live in the room like the other. */
        const length = (key: 'width' | 'depth' | 'x' | 'z' | 'offset', label: string, before: string | undefined, min: number, max: number) =>
          lengths ? (
            <LengthField
              key={`${key}-${filled[id] ?? 0}-${filled[`${id}-${key}`] ?? 0}`}
              className="min-w-0"
              name={`${id}-${key}`}
              label={(shown) => t(`editor.lengths.${label}`, { unit: shown })}
              value={valueOf(draft, key)}
              unit={unit}
              min={min}
              max={max}
              onFocus={() => setActive(id)}
              onDraft={(metres) => set(withLength(draft, key, metres))}
              onCommit={() => undefined}
              onSay={say}
            />
          ) : (
            field(key, t(`editor.structures.${label}`), before)
          );
        const wall = walls[draft.wallIndex];
        const offsetCm = Number(draft.offset);
        return (
          <section
            key={id}
            ref={(el) => {
              cards.current[id] = el;
            }}
            data-testid="structure-card"
            className={cn(
              'rounded-xl border p-3',
              isNew ? 'border-emerald-400 bg-emerald-50' : 'border-ink-200 bg-ink-50',
              activeId === id && 'ring-2 ring-emerald-500',
            )}
            onPointerDown={() => setActive(id)}
          >
            <div className="flex items-start justify-between gap-2">
              <p className="text-[13px] font-semibold">
                {t(kind === 'COLUMN' ? 'editor.structures.columnN' : 'editor.structures.wallN', {
                  n: counters[kind],
                })}
                {isNew && (
                  <span className="font-normal text-emerald-700">
                    {' '}
                    · {t('editor.structures.unsaved')}
                  </span>
                )}
              </p>
              <button
                type="button"
                aria-label={t('editor.structures.remove')}
                title={t('editor.structures.remove')}
                disabled={pending !== null}
                onClick={() => {
                  if (isNew) {
                    forget(id);
                    return;
                  }
                  void persist(
                    id,
                    saved.filter((s) => s.id !== id),
                    'editor.structures.removed',
                  );
                }}
                className="shrink-0 rounded-full p-1.5 text-ink-500 hover:bg-danger-600/10 hover:text-danger-600 disabled:opacity-50"
              >
                <Trash2 className="size-4" />
              </button>
            </div>
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                if (!parsed || cardIssues.length > 0 || !changed) return;
                const next = isNew
                  ? [...saved, parsed]
                  : saved.map((s) => (s.id === id ? parsed : s));
                void persist(id, next, 'editor.structures.saved');
              }}
            >
              {kind === 'COLUMN' && (
                <>
                  <p className="mt-2 text-xs text-ink-500">{t('editor.structures.shape')}</p>
                  <ChipRow className="mt-1">
                    {(['RECT', 'ROUND'] as const).map((shape) => (
                      <Chip
                        key={shape}
                        type="button"
                        active={draft.shape === shape}
                        onClick={() =>
                          set({ shape, ...(shape !== 'ROUND' ? {} : lengths ? withLength(draft, 'depth', valueOf(draft, 'width')) : { depth: draft.width }) })
                        }
                      >
                        {t(`editor.structures.shapes.${shape}`)}
                      </Chip>
                    ))}
                  </ChipRow>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {draft.shape === 'ROUND' ? (
                      length('width', 'diameter', '10', limits.minWidth, limits.maxWidth)
                    ) : (
                      <>
                        {length('width', 'width', '10', limits.minWidth, limits.maxWidth)}
                        {length('depth', 'depth', '10', limits.minDepth, limits.maxDepth)}
                      </>
                    )}
                    {length('x', 'x', undefined, 0, reach(0))}
                    {length('z', 'z', undefined, 0, reach(1))}
                    {draft.shape === 'RECT' && field('angle', t('editor.structures.angle'))}
                  </div>
                </>
              )}
              {kind === 'WALL' && (
                <>
                  <p className="mt-2 text-xs text-ink-500">{t('editor.structures.placement')}</p>
                  <ChipRow className="mt-1">
                    {(['attached', 'free'] as const).map((placement) => (
                      <Chip
                        key={placement}
                        type="button"
                        active={draft.placement === placement}
                        onClick={() => {
                          setActive(id);
                          setDrafts((prev) => ({
                            ...prev,
                            [id]: withPlacement(prev[id] ?? draft, placement, polygon, saved.find((s) => s.id === id)),
                          }));
                        }}
                      >
                        {t(`editor.structures.placements.${placement}`)}
                      </Chip>
                    ))}
                  </ChipRow>
                  {draft.placement === 'attached' && (
                    <>
                      <p className="mt-2 text-xs text-ink-500">{t('editor.structures.fromWall')}</p>
                      <ChipRow className="mt-1">
                        {walls.map((w) => (
                          <Chip
                            key={w.index}
                            type="button"
                            active={draft.wallIndex === w.index}
                            title={unit === 'mm' ? lengthText(w.length) : `${w.length.toFixed(1)} m`}
                            onClick={() => {
                              refill(`${id}-offset`);
                              set({
                                wallIndex: w.index,
                                // Keep the position if it is on the new wall, else its middle.
                                offset:
                                  offsetCm > 0 && offsetCm < w.length * 100
                                    ? draft.offset
                                    : String(Math.round(w.length * 50)),
                              });
                            }}
                          >
                            {t('editor.wallN', { n: w.index + 1 })}
                          </Chip>
                        ))}
                      </ChipRow>
                      {wall && (
                        <label className="mt-2 block text-xs text-ink-500">
                          {t('editor.structures.offset')}
                          <input
                            type="range"
                            className="mt-1 block w-full accent-emerald-600"
                            min={0}
                            max={Math.round(wall.length * 100)}
                            step={1}
                            value={Number.isFinite(offsetCm) ? offsetCm : 0}
                            aria-label={t('editor.structures.offset')}
                            onFocus={() => setActive(id)}
                            onChange={(e) => {
                              refill(`${id}-offset`);
                              set({ offset: e.target.value });
                            }}
                          />
                        </label>
                      )}
                    </>
                  )}
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    {draft.placement === 'attached' &&
                      length('offset', 'offsetCm', '0', 0, wall?.length ?? 0)}
                    {length('width', 'length', '20', limits.minWidth, limits.maxWidth)}
                    {length('depth', 'thickness', '5', limits.minDepth, limits.maxDepth)}
                    {draft.placement === 'free' && (
                      <>
                        {length('x', 'x', undefined, 0, reach(0))}
                        {length('z', 'z', undefined, 0, reach(1))}
                        {field('angle', t('editor.structures.angle'))}
                      </>
                    )}
                  </div>
                </>
              )}
              {kind === 'WALL' && savedStructure?.drop !== undefined && (
                <p className="mt-2 text-xs text-ink-500" data-testid="structure-drop">
                  {t('editor.structures.hangsRow', { cm: Math.round(savedStructure.drop * 100) })}
                </p>
              )}
              {warnings
                .filter((w) => w.structureId === id)
                .map((w) => (
                  <Alert key={w.code} tone="warning" className="mt-2">
                    {t(`editor.structures.warnings.${w.code}`, { defaultValue: w.message })}
                  </Alert>
                ))}
              {/* A length field says itself what is wrong with its text. */}
              {!parsed && !(lengths && (['width', 'depth', 'x', 'z', 'offset'] as const).some((key) => draft[key] === '')) && (
                <Alert tone="danger" className="mt-2">
                  {t('editor.structures.invalidNumbers')}
                </Alert>
              )}
              {parsed &&
                cardIssues.map((issue, index) => (
                  <Alert key={`${issue.code}-${index}`} tone="danger" className="mt-2">
                    {t(issueKey(issue, kind), { defaultValue: issue.message, max: MAX_STRUCTURES })}
                  </Alert>
                ))}
              {status?.id === id && (
                <Alert tone={status.tone} className="mt-2">
                  {status.message}
                </Alert>
              )}
              <div className="mt-2 flex gap-2">
                <Button
                  type="submit"
                  block
                  size="sm"
                  variant={isNew ? 'primary' : 'secondary'}
                  className="h-10 rounded-lg"
                  loading={pending === id}
                  disabled={!parsed || cardIssues.length > 0 || !changed || pending !== null}
                >
                  {t(isNew ? 'editor.structures.addToRoom' : 'editor.structures.save')}
                </Button>
                {!isNew && changed && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-10 shrink-0 whitespace-nowrap rounded-lg"
                    disabled={pending !== null}
                    onClick={() => {
                      forget(id);
                      refill(id);
                    }}
                  >
                    {t('editor.structures.revert')}
                  </Button>
                )}
              </div>
            </form>
            {/* 51-B: colour/material, where the structure is made. Saved ones only, so the scene
                never references a structure the room does not have. */}
            {!isNew && scene && materialPicker && (
              <div className="mt-3 border-t border-ink-200 pt-3">
                <div className="flex items-center justify-between gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    aria-expanded={paintingId === id}
                    onClick={() => setPaintingId((current) => (current === id ? null : id))}
                  >
                    {t('editor.structures.material')}
                  </Button>
                  {scene.structureFinishes?.some((f) => f.structureId === id) && (
                    <Button size="sm" variant="ghost" onClick={() => setStructureMaterial(id, null)}>
                      {t('editor.structures.materialReset')}
                    </Button>
                  )}
                </div>
                {paintingId === id && (
                  <div className="mt-3">
                    {materialPicker(structureSurfaceRef(scene, id), (material) =>
                      setStructureMaterial(id, material),
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
