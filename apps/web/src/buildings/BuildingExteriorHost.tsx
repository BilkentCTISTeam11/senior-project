import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BuildingExteriorSchema, type BuildingExterior } from '@keyif/scene-schema';
import { isApiError } from '../api/client';
import { useServerCapability } from '../api/capabilities';
import { toErrorText } from '../lib/errorText';
import { BuildingExteriorCard } from './BuildingExteriorCard';
import { pruneDoors, sameExterior, setEntrance } from './buildingExteriorDraft';
import { useBuildingExteriorModel, type BuildingExteriorScene } from './buildingExteriorModel';
import { buildingKey, useBuildingFacade, usePatchBuilding, type BuildingDetail } from './buildings.api';

/**
 * P3-8e S5: the host of the building's exterior. It owns what the card and the 3D view share: the DRAFT of the settings (kept across the tabs of the page
 * because the host sits above them), the model built from it (the facade body from the API plus the draft, memoised once), the entrance-marking mode and the
 * save. It renders the 3D view through `children(scene)` (so the lazy three.js chunk stays the page's) and the card below it.
 *
 * It is mounted only behind `?exterior=1` (`exteriorSkinWanted`), so with the flag off nothing here runs: no `/health` read, no facade request. Inside it
 * the capability `building-exterior@1` and the detail's `exterior` key (an old API leaves it out) gate the skin and the card the same way.
 */

export const BUILDING_EXTERIOR_CAPABILITY = 'building-exterior@1';
/** The schema paths the API names in `details.path`, as the card's own words. */
const PATH_LABEL: Record<string, string> = {
  'roof.type': 'pathRoofType', 'roof.pitchDeg': 'pathPitch', wallThickness: 'pathWall', 'ground.floorAboveGround': 'pathFloor', doors: 'pathDoors', entrance: 'pathEntrance',
};

type Message = { tone: 'danger' | 'success'; text: string; testid?: string };

export function BuildingExteriorHost({ id, detail, visible, card = true, children }: { id: string; detail: BuildingDetail; /** The 3D tab is open: the facade is read and the card shown only then (the draft lives on across the tabs). */ visible: boolean; /** P3-8e S6: false = read-only (the phone embed): the skin and surroundings only, no "Dış görünüm" card. */ card?: boolean; children: (scene: BuildingExteriorScene | undefined) => ReactNode }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const capability = useServerCapability(BUILDING_EXTERIOR_CAPABILITY);
  const { building } = detail;
  const active = capability.supported && building.exterior !== undefined;

  const saved = building.exterior ?? null;
  // The draft and the version it was started on (`updatedAt`): a Save sends THAT version, so a change made elsewhere meanwhile answers 409, never an overwrite.
  const [started, setStarted] = useState<{ draft: BuildingExterior | null; updatedAt: string } | undefined>(undefined);
  const [marking, setMarking] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);
  const patch = usePatchBuilding(id);

  const value = started ? started.draft : saved;
  const dirty = started !== undefined && !sameExterior(started.draft, saved);
  const facade = useBuildingFacade(id, active && visible);
  const model = useBuildingExteriorModel(facade.data, value, active);

  const edit = (next: BuildingExterior) => {
    setMessage(null);
    setStarted((cur) => ({ draft: next, updatedAt: cur?.updatedAt ?? building.updatedAt }));
  };
  const invalidText = (path: string, reason: string) => {
    if (reason === 'EXTERIOR_TOO_LARGE') return t('buildings.exterior.tooLarge');
    if (reason === 'EXTERIOR_DOORS_TOO_MANY') return t('buildings.exterior.tooManyDoors');
    if (path === '') return t('buildings.exterior.invalidWhole');
    const key = PATH_LABEL[path] ?? (path.startsWith('doors.') ? PATH_LABEL.doors : undefined);
    return t('buildings.exterior.invalidAt', { field: key ? t(`buildings.exterior.${key}`) : path });
  };

  /** One PATCH; a success forgets the draft (the refetch brings the saved object) and says so; a failure keeps the draft. */
  const send = async (body: BuildingExterior | null, done: string, baseUpdatedAt: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await patch.mutateAsync({ baseUpdatedAt, exterior: body });
      setStarted(undefined);
      setMarking(false);
      setMessage({ tone: 'success', text: t(done), testid: 'building-exterior-saved' });
    } catch (error) {
      if (isApiError(error) && (error.code === 'BUILDING_CHANGED' || error.code === 'UNIT_CHANGED')) {
        // The mutation has refetched: the draft now stands on what the server holds, and the user was told, so the next Save goes through.
        const fresh = queryClient.getQueryData<BuildingDetail>(buildingKey(id));
        if (fresh) setStarted((cur) => (cur ? { ...cur, updatedAt: fresh.building.updatedAt } : cur));
        setMessage({ tone: 'danger', text: t('buildings.exterior.changed') });
      } else if (isApiError(error) && error.code === 'EXTERIOR_INVALID') {
        const d = (error.details ?? {}) as { path?: unknown; reason?: unknown };
        setMessage({ tone: 'danger', text: invalidText(typeof d.path === 'string' ? d.path : '', typeof d.reason === 'string' ? d.reason : '') });
      } else setMessage({ tone: 'danger', text: toErrorText(t, error, 'buildings') });
    } finally {
      setBusy(false);
    }
  };
  const onSave = () => {
    if (!started) return;
    // Answers that no longer apply are dropped, and the object is checked against the schema before it leaves the page.
    const body = started.draft === null ? null : pruneDoors(started.draft, model?.result.staleDoorAnswers ?? []);
    const parsed = body === null ? null : BuildingExteriorSchema.safeParse(body);
    if (parsed && !parsed.success) {
      const issue = parsed.error.issues[0]!;
      setMessage({ tone: 'danger', text: invalidText(issue.path.map(String).join('.'), issue.message) });
      return;
    }
    void send(parsed ? parsed.data : null, 'buildings.exterior.saved', started.updatedAt);
  };

  const scene: BuildingExteriorScene | undefined = active
    ? { buildingId: id, model, loading: facade.isPending, plot: value?.plot ?? null, marking, onMark: (point) => { setMarking(false); edit(setEntrance(value, point)); } }
    : undefined;

  return (
    <>
      {children(scene)}
      {active && visible && card && (
        <BuildingExteriorCard
          levels={detail.levels}
          facade={facade.data}
          facadeState={facade.isPending ? 'loading' : facade.data ? 'ready' : 'error'}
          onRetry={() => void facade.refetch()}
          model={model}
          value={value}
          dirty={dirty}
          hasSaved={saved !== null}
          busy={busy}
          message={message}
          marking={marking}
          onMarking={setMarking}
          onEdit={edit}
          onSave={onSave}
          onDiscard={() => { setStarted(undefined); setMarking(false); setMessage(null); }}
          onReset={() => void send(null, 'buildings.exterior.resetDone', building.updatedAt)}
        />
      )}
    </>
  );
}
