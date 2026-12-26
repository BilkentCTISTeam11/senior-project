import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { axisPoint, footprintCorners, interiorWallAxis, validateStructureOpenings, wallsOf } from '@keyif/scene-engine';
import { ROOM_CEILING_MIN, ROOM_CEILING_MAX, type RoomDocument, type RoomStructure } from '@keyif/scene-schema';
import { ApiError } from '@keyif/api-client';
import { AccessibilityInfo, ScrollView, Share, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Eye } from 'lucide-react-native';
import { queryClient } from '../../api/queryClient';
import { useMe } from '../../api/client';
import { CAPTURE_CONSENT_TEXT_VERSION } from '../../i18n';
import { useSession } from '../../auth/session';
import { RoomColorsCard } from '../../capture/RoomColorsCard';
import { roomScanFileURL } from '../../capture/rawScans';
import { captureCarriers, captureConsentRequiredVersion, captureErrorRoute, saveCapture } from '../../capture/flow';
import { discardCapture, suggestedObjectIndices, useCaptureStore } from '../../capture/store';
import { detectionSummaryAllowed, objectPhotosGranted, surfaceHandoffItems, surfaceMarkers } from '../../capture/surfaceLane';
import { pendingHandoff, setPendingPlacements } from '../../editor/pendingPlacements';
import { OpeningCorrections } from '../../capture/OpeningCorrections';
import { addStateOnWall, OpeningWallPicker, type AddState } from '../../capture/OpeningList';
import { reviewSelectedWall } from '../../capture/openingReview';
import { LevelChangeCard } from '../../capture/LevelChangeCard';
import { deriveLevel } from '../../capture/levels';
import { BuildingPartsCard } from '../../capture/BuildingPartsCard';
import { deriveRoomStructure } from '../../capture/structures';
import { ObjectCorrections, objectKey, SuggestedObjects } from '../../capture/ObjectCorrections';
import { SurfaceSuggestions } from '../../capture/SurfaceSuggestions';
import { hintThresholds } from '../../capture/hintThresholds';
import { validateCapturedOpenings, validateOpeningsAgainstStructures } from '../../rooms/configurator';
import { InteriorOpeningList, type InteriorSelection } from '../../capture/InteriorOpeningList';
import { recheckInteriorWalls } from '../../capture/interiorWalls';
import { FloorPlanCanvas, type PlanMark } from '../../rooms/FloorPlanCanvas';
import { usePinnedPlan } from '../../rooms/pinnedPlan';
import { usePlanScrollLock } from '../../rooms/planScrollLock';
import { withoutNumber } from '../../capture/planNumbers';
import type { PlanRows } from '../../capture/PlanRow';
import { placementSearch } from '../../rooms/placement';
import { newRoomEditorSearch } from '../../editor/bridge';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { useAnnouncement } from '../../ui/announce';
import { announceError } from '../../ui/announceError';
import { colors, spacing } from '../../theme';
import { AppBar, Button, Card, Field, toast } from '../../ui';

export default function CaptureReview() {
  const { place, compose } = useLocalSearchParams<{ place?: string; compose?: string }>();
  const { t } = useTranslation();
  const { input, meta, level: levelState, openingEdited, objectEdited, typeConfirmed, structureOptOut, warnings, hints, name, saving, roomId, rawScanId, colorStripPending } = useCaptureStore();
  const [selectedOpening, setSelectedOpening] = useState<number | null>(null);
  const [selectedObject, setSelectedObject] = useState<number | null>(null);
  const [addingOpening, setAddingOpening] = useState<AddState | null>(null);
  // P3-2g-g C4: the interior wall or interior-wall opening row tapped in `InteriorOpeningList`, highlighted on the plan.
  const [selectedInterior, setSelectedInterior] = useState<InteriorSelection | null>(null);
  // The number highlighted on the plan and on its row (`planNumbers.ts`).
  const [marked, setMarked] = useState<number | null>(null);
  const planNumbers = useCaptureStore((state) => state.planNumbers);
  const rowNodes = useRef(new Map<number, View>());
  const surfaceNodes = useRef(new Map<string, View>());
  const bodyRef = useRef<View>(null);
  const { pinned, showPanel, maxWidth: planMaxWidth } = usePinnedPlan();
  const planScroll = usePlanScrollLock();
  const objectsHeader = useRef<Text>(null);
  const scrollRef = useRef<ScrollView>(null);
  // The suggestion whose box the plan shows (an objectKey). It is not a selection: it never opens the editor or blocks Save.
  const [focusedSuggestion, setFocusedSuggestion] = useState<string | null>(null);
  // Plan visibility, from the scroll offset and layouts (content coordinates). Never auto-scrolls: the owner reviews
  // many suggestions in a row; a button offers the jump only while the plan is out of view.
  const metrics = useRef({ offset: 0, viewport: 0, parentY: 0, planY: 0, planHeight: 0 });
  const [planOffscreen, setPlanOffscreen] = useState(false);
  const measurePlan = () => {
    const m = metrics.current;
    if (!m.viewport || !m.planHeight) return;
    const top = m.parentY + m.planY;
    // Off-screen means less than half of the plan is in the viewport.
    const visible = Math.min(top + m.planHeight, m.offset + m.viewport) - Math.max(top, m.offset);
    const off = visible < m.planHeight / 2;
    setPlanOffscreen((current) => current === off ? current : off);
  };
  const scrollToContent = (top: number) => {
    const y = Math.max(0, top - spacing[2]);
    // Reduce Motion: jump without the animation.
    void Promise.resolve(AccessibilityInfo.isReduceMotionEnabled?.()).catch(() => false)
      .then((reduce) => scrollRef.current?.scrollTo({ y, animated: !reduce }));
  };
  const showPlan = () => scrollToContent(metrics.current.parentY + metrics.current.planY);
  // Measured a frame later: the highlight can change the height of the rows above.
  const scrollToRow = (node: () => View | undefined) => requestAnimationFrame(() => {
    if (bodyRef.current) node()?.measureLayout(bodyRef.current, (_x, y) => scrollToContent(metrics.current.parentY + y), () => {});
  });
  // Only one highlight on the plan: focusing a suggestion drops any selected opening or object.
  const focusSuggestion = (key: string | null) => {
    if (key) { setSelectedOpening(null); setSelectedObject(null); setSelectedInterior(null); }
    const index = key ? input?.capturedObjects.findIndex((object) => objectKey(object) === key) ?? -1 : -1;
    setMarked(planNumbers.objects[index] ?? null);
    setFocusedSuggestion(key);
  };
  const selectOpening = (index: number | null) => { setSelectedObject(null); setAddingOpening(null); setSelectedInterior(null); setFocusedSuggestion(null); setSelectedOpening(index); setMarked(index === null ? null : planNumbers.openings[index] ?? null); };
  const selectObject = (index: number | null) => { setSelectedOpening(null); setAddingOpening(null); setSelectedInterior(null); setFocusedSuggestion(null); setSelectedObject(index); setMarked(index === null ? null : planNumbers.objects[index] ?? null); };
  const interiorIds = (input?.structureOpenings ?? []).map((opening, i) => opening.id ?? `so-${i}`);
  const selectInterior = (selection: InteriorSelection | null) => {
    setSelectedOpening(null); setSelectedObject(null); setAddingOpening(null); setFocusedSuggestion(null); setSelectedInterior(selection);
    setMarked(selection?.kind === 'opening' ? planNumbers.interior[interiorIds.indexOf(selection.id)] ?? null : null);
  };
  // M9-1f rev 3: the focused "Masa/raf üstü" row's items as numbered dots (room-local metres, the plan's own frame).
  const surfaceFocus = useCaptureStore((state) => state.surfaceFocus);
  const surfaceDots = useMemo(() => surfaceMarkers(meta?.surfaceSuggestions?.find((row) => row.cls === surfaceFocus)), [meta, surfaceFocus]);
  const me = useMe();
  const [serverNeedsUpdate, setServerNeedsUpdate] = useState(false);
  const updateRequired = serverNeedsUpdate || captureConsentRequiredVersion(me.data) > CAPTURE_CONSENT_TEXT_VERSION;
  const ownerKey = useSession((state) => state.principal?.id);
  // P3-2g §6.2: an outer opening moved into a scanned interior wall (a host) blocks Save, as the API would refuse it.
  // P3-2g-g R7: a plain interior wall (no openings) in its way does not block; the save leaves that wall out.
  const hosts: RoomStructure[] = input?.structures ?? [];
  const openingHosts = hosts.filter((structure) => input?.structureOpenings?.some((opening) => opening.structureId === structure.id));
  const openingIssues = input ? [...validateCapturedOpenings(input.floorPolygon, input.openings, input.ceilingHeight),
    ...validateOpeningsAgainstStructures(input.floorPolygon, input.openings, openingHosts, input.ceilingHeight)] : [];
  // The plain walls the save will leave out (`recheckInteriorWalls` counts them in `wallsRemoved`): marked in the list,
  // numbered after the saved ones, and the notice is spoken once.
  const removedWallIds = useMemo(() => {
    if (!input) return new Set<string>();
    const kept = recheckInteriorWalls({
      floorPolygon: input.floorPolygon, ceilingHeight: input.ceilingHeight, openings: input.openings,
      structures: input.structures ?? [], structureOpenings: input.structureOpenings ?? [],
    }).structures;
    return new Set((input.structures ?? []).filter((structure) => !kept.some((candidate) => candidate.id === structure.id)
      && !input.structureOpenings?.some((opening) => opening.structureId === structure.id)).map((structure) => structure.id));
  }, [input]);
  const wallsRemoved = removedWallIds.size;
  const wallsRemovedNotice = wallsRemoved > 0 ? t('capture.warnings.INTERIOR_WALLS_REMOVED', { count: wallsRemoved }) : null;
  useAnnouncement(wallsRemovedNotice);
  const interiorConflicts = input ? validateStructureOpenings({
    ceilingHeight: input.ceilingHeight, structures: hosts,
    structureOpenings: (input.structureOpenings ?? []).map((opening, i) => ({ ...opening, id: opening.id ?? `so-${i}`, sillHeight: opening.sillHeight ?? 0, swing: opening.swing ?? 'NONE' })),
  }).filter((issue) => issue.code === 'STRUCTURE_OPENING_OVERLAP') : [];
  const blockingOpenings = openingIssues.filter((issue) => issue.blocking);
  const blockingReasons = [...new Set(blockingOpenings.map((issue) => t(`capture.openings.reasons.${issue.reason}`)))].join(' ');
  const openingSummary = blockingReasons ? t('capture.openings.invalidSummary', { reasons: blockingReasons }) : '';
  useEffect(() => { if (openingSummary) announceError(openingSummary); }, [openingSummary]);
  const level = useMemo(() => input ? deriveLevel(input, meta, levelState) : null, [input, meta, levelState]);
  const derived = useMemo(() => input ? deriveRoomStructure(input, meta, typeConfirmed, structureOptOut, level?.savedArea) : null, [input, meta, typeConfirmed, structureOptOut, level?.savedArea]);
  if (!input || !derived || !level) return <Redirect href={`/rooms/capture${placementSearch(place, compose)}`} />;
  const markedOpening = marked === null ? -1 : planNumbers.openings.indexOf(marked);
  const markedObject = marked === null ? -1 : planNumbers.objects.indexOf(marked);
  const convertedIds = [...derived.convertedIds, ...level.convertedIds];
  const suggestedIds = suggestedObjectIndices(meta, input.capturedObjects.length);
  // Null once the focused row was added or removed: the key then matches no suggestion.
  const focusedIndex = focusedSuggestion === null ? undefined
    : suggestedIds.find((index) => objectKey(input.capturedObjects[index]!) === focusedSuggestion);
  const widestWindow = input.openings.reduce((best, opening, index) => opening.type === 'WINDOW'
    && opening.width > hintThresholds.wideWindowMinWidth && (best === null || opening.width > input.openings[best]!.width)
    ? index : best, null as number | null);
  const document: RoomDocument = {
    schemaVersion: 1,
    source: 'CAPTURE',
    originClass: 'A',
    ...input,
    // P3-2g §6.3: the scanned interior walls first, then the object-derived structures (as `buildCapturePayload`).
    structures: [...hosts, ...derived.structures],
    ceilingAreas: derived.ceilingAreas,
    openings: input.openings.map((o, i) => ({
      ...o,
      id: `opening-${i}`,
      sillHeight: o.sillHeight ?? 0,
      swing: o.swing ?? 'NONE',
    })),
    capturedObjects: input.capturedObjects.map((o, i) => ({
      ...o,
      id: `object-${i}`,
      userCorrected: o.userCorrected ?? false,
    })),
    raisedAreas: level.savedArea ? [level.savedArea] : [],
    // P3-2g: interior-wall openings on the hosts above (read-only in this review).
    structureOpenings: input.structureOpenings?.map((o, i) => ({
      ...o,
      id: o.id ?? `so-${i}`,
      sillHeight: o.sillHeight ?? 0,
      swing: o.swing ?? 'NONE',
    })),
  };
  const planObjects = document.capturedObjects.filter((_, index) => !convertedIds.includes(index));
  const openingWall = reviewSelectedWall({ selectedOpening: selectedOpening !== null ? input.openings[selectedOpening] : null, adding: addingOpening });
  const planWall = openingWall ?? reviewSelectedWall({ levelWall: level.level?.wallIndex });
  const planRows: PlanRows = {
    openings: planNumbers.openings,
    objects: planNumbers.objects,
    interior: Object.fromEntries(interiorIds.map((id, i) => [id, planNumbers.interior[i]!])),
    marked,
    register: (n, node) => { if (node) rowNodes.current.set(n, node); else rowNodes.current.delete(n); },
  };
  const activeObject = focusedIndex ?? (selectedObject !== null && input.capturedObjects[selectedObject] ? selectedObject
    : markedObject >= 0 ? markedObject : undefined);
  const activeOpening = selectedOpening !== null && input.openings[selectedOpening] ? selectedOpening
    : markedOpening >= 0 ? markedOpening : undefined;
  // Item marks: none while a surface row shows its own dots, or while a tap on the plan picks a wall (`planNumbers.ts`).
  const pickingWall = !!addingOpening && !addingOpening.opening;
  const planMarks: PlanMark[] = surfaceDots.length || pickingWall ? [] : [
    ...input.openings.flatMap((opening, i) => {
      const wall = wallsOf(input.floorPolygon)[opening.wallIndex];
      const n = planNumbers.openings[i];
      if (!wall || n === undefined) return [];
      // 25 cm into the room, so the mark does not cover its own opening.
      const along = opening.offset + opening.width / 2;
      return [{ n, x: wall.start[0] + wall.dir[0] * along + wall.inwardNormal[0] * 0.25, z: wall.start[1] + wall.dir[1] * along + wall.inwardNormal[1] * 0.25, selected: n === marked }];
    }),
    ...(input.structureOpenings ?? []).flatMap((opening, i) => {
      const host = hosts.find((structure) => structure.id === opening.structureId);
      const n = planNumbers.interior[i];
      if (!host || host.kind !== 'WALL' || n === undefined) return [];
      const axis = interiorWallAxis(host);
      const [x, z] = axisPoint(axis, opening.offset + opening.width / 2, axis.thickness / 2 + 0.2);
      return [{ n, x, z, selected: n === marked }];
    }),
    ...input.capturedObjects.flatMap((object, i) => {
      const n = planNumbers.objects[i];
      if (n === undefined || (!object.visible && n !== marked)) return [];
      return [{ n, x: object.position.x, z: object.position.z, selected: n === marked,
        area: footprintCorners({ cx: object.position.x, cz: object.position.z, width: object.width, depth: object.depth, rotationY: object.rotationY }) }];
    }),
  ];
  /** A tap on the plan: highlight the item and bring its row into view. */
  function pressMark(n: number) {
    if (surfaceDots.length) { scrollToRow(() => surfaceNodes.current.get(surfaceFocus!)); return; }
    const object = planNumbers.objects.indexOf(n);
    const interior = planNumbers.interior.indexOf(n);
    setSelectedInterior(interior >= 0 ? { kind: 'opening', id: interiorIds[interior]! } : null);
    setFocusedSuggestion(object >= 0 && suggestedIds.includes(object) ? objectKey(input!.capturedObjects[object]!) : null);
    setMarked(n);
    scrollToRow(() => rowNodes.current.get(n));
  }
  async function save() {
    if (updateRequired) return;
    try {
      const designId = await saveCapture({ detection: detectionSummaryAllowed(me.data) });
      if (designId) {
        // M9-1f part 2: with class picks, the incoming `place` product joins them in a one-shot hand-off (memory, not the URL: a WebView
        // remount replays a URL); without picks the existing `?place=` path stays as it was.
        // Merge with main (MOD-4/CV2-16c2): a configured `compose` draft only travels with `place` in the URL, so that product stays out
        // of the hand-off and keeps its URL path; the class picks still go through the hand-off. A captured room is a new room (`newRoom=1`).
        // M9-1f B1: a class pick becomes one keyed chip per item that rests on a carrier (up to 3), else one unkeyed chip; keys only when the
        // room was saved with the detection summary (an older API refuses it), so no chip names an item the server never heard of.
        const after = useCaptureStore.getState();
        const surfaceItems = surfaceHandoffItems(after, after.input?.capturedObjects ?? [], after.input ? captureCarriers({ ...after, input: after.input }) : new Map(), after.detectionSent);
        const handoff = pendingHandoff(compose ? undefined : place, surfaceItems);
        const picked = surfaceItems.length > 0 && setPendingPlacements(designId, handoff.productIds, 'capture', handoff.items) !== null;
        discardCapture();
        router.replace(`/editor/${designId}${newRoomEditorSearch(picked && !compose ? undefined : place, compose)}`);
      }
    } catch (error) {
      const reason = captureErrorRoute(error);
      if (reason === 'consent' || (reason === 'outdated' && error instanceof ApiError
        && typeof error.details === 'object' && error.details !== null && 'requiredVersion' in error.details
        && typeof error.details.requiredVersion === 'number' && error.details.requiredVersion <= CAPTURE_CONSENT_TEXT_VERSION)) {
        useCaptureStore.setState({ consent: false });
        await queryClient.invalidateQueries({ queryKey: ['me'], refetchType: 'all' });
        router.replace(`/rooms/capture${placementSearch(place, compose)}`);
      } else if (reason === 'outdated') {
        if (error instanceof ApiError && error.details && typeof error.details === 'object'
          && 'requiredVersion' in error.details && typeof error.details.requiredVersion === 'number'
          && error.details.requiredVersion > CAPTURE_CONSENT_TEXT_VERSION) {
          setServerNeedsUpdate(true);
          announceError(t('capture.updateRequired'));
        }
        await queryClient.invalidateQueries({ queryKey: ['me'], refetchType: 'all' });
      } else if (reason === 'geometry') {
        toast.show(t('capture.level.serverInvalid'));
      } else if (reason) router.push(`/plans?reason=${reason}`);
      else if (error instanceof ApiError && error.code === 'NETWORK_ERROR') {
        // No response at all (unwrap turns a thrown fetch into this code; every save call goes through it): the review state and the raw scan stay on the phone, so saving again is safe.
        toast.show(t('capture.saveOffline'));
      } else toast.show(t('common.error'));
    }
  }
  function ceiling(delta: number) {
    if (!input || roomId || saving) return;
    const ceilingHeight =
      Math.round(
        Math.max(ROOM_CEILING_MIN, Math.min(ROOM_CEILING_MAX, input.ceilingHeight + delta)) * 10,
      ) / 10;
    useCaptureStore.setState({ input: { ...input, ceilingHeight } });
  }
  // Hidden from screen readers, which use the numbered lists.
  const planView = <View onLayout={pinned ? undefined : (event) => { metrics.current.planY = event.nativeEvent.layout.y; metrics.current.planHeight = event.nativeEvent.layout.height; measurePlan(); }}
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
    <FloorPlanCanvas document={document} objects={planObjects}
          suggestedObjectIds={suggestedIds.map((index) => `object-${index}`)}
          structures={document.structures} structureOpenings={document.structureOpenings} ceilingAreas={derived.ceilingAreas}
          raisedAreas={level.level?.enabled && level.area ? [level.area] : []} selectedWall={planWall} wallNumbers wallStart={openingWall}
          highlightStructureId={activeObject !== undefined && derived.convertedIds.includes(activeObject) ? `s-${activeObject}`
            : selectedInterior?.kind === 'wall' ? selectedInterior.id : undefined}
          highlightStructureOpeningId={selectedInterior?.kind === 'opening' ? selectedInterior.id : undefined}
          highlightCeilingAreaId={activeObject !== undefined && derived.convertedIds.includes(activeObject) && !derived.structures.some((structure) => structure.id === `s-${activeObject}`) ? 'c-0' : undefined}
          highlightObjectId={activeObject !== undefined ? `object-${activeObject}` : undefined}
          highlightOpeningId={activeOpening !== undefined ? `opening-${activeOpening}` : undefined}
          // P3-2f §5.3: while the add flow asks for a wall, a tap on a wall picks it, centred on the tap.
          onWall={addingOpening && !addingOpening.opening && !roomId && !saving
            ? (wallIndex, along) => setAddingOpening(addStateOnWall(input, input.openings, addingOpening.mode, wallIndex, along, undefined, 'plan')) : undefined}
          surfaceMarkers={surfaceDots}
          marks={planMarks} onMarkPress={pickingWall ? undefined : pressMark} wallLabelPrefix={t('capture.openings.wallPrefix')}
          zoomable onMultiTouch={pinned ? undefined : planScroll.onMultiTouch} />
  </View>;
  // In portrait the plan is pinned above the scroll view, so it is never out of view.
  const onShowPlan = !pinned && planOffscreen ? showPlan : undefined;
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={{ flex: 1, backgroundColor: colors.ink[50] }}>
      <View style={{ paddingHorizontal: spacing.gutter, paddingTop: spacing[2] }}>
        <AppBar title={t('capture.review')} back safeArea={false} />
      </View>
      {showPanel && <View testID="capture-review-plan-panel" style={{ alignItems: 'center', paddingHorizontal: spacing.gutter }}>
        <View style={{ width: '100%', maxWidth: planMaxWidth }}>{planView}</View>
      </View>}
      <ScrollView testID="capture-review-scroll" ref={scrollRef} scrollEnabled={pinned ? undefined : planScroll.scrollEnabled}
        scrollEventThrottle={100} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive"
        contentContainerStyle={{ flexGrow: 1, paddingHorizontal: spacing.gutter, paddingVertical: spacing[4] }}
        onScroll={(event) => { metrics.current.offset = event.nativeEvent.contentOffset.y; measurePlan(); }}
        onLayout={(event) => { metrics.current.viewport = event.nativeEvent.layout.height; measurePlan(); }}>
      <View ref={bodyRef} collapsable={false} style={{ gap: spacing[4] }} onLayout={(event) => { metrics.current.parentY = event.nativeEvent.layout.y; measurePlan(); }}>
        {updateRequired && <Card><Text testID="capture-update-required" accessibilityRole="alert" accessibilityLiveRegion="assertive" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.updateRequired')}</Text></Card>}
        {!pinned && planView}
        <Text testID="capture-openings-plan-help" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.openings.reviewPlanHelp')}</Text>
        {/* P3-2f6a: the wall picker sits right under the plan (the openings card passes 'none'). */}
        {addingOpening && !addingOpening.opening && <OpeningWallPicker polygon={input.floorPolygon} mode={addingOpening.mode} noRoomWall={addingOpening.noRoomWall}
          disabled={!!roomId || saving} onPick={(wallIndex) => setAddingOpening(addStateOnWall(input, input.openings, addingOpening.mode, wallIndex, undefined, undefined, 'list'))}
          onCancel={() => setAddingOpening(null)} />}
        {/* A key for the plan's outlines; the plan itself is hidden from screen readers, which use the lists. */}
        {suggestedIds.length > 0 && <Text testID="capture-plan-legend" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
          maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.suggestions.legend')}</Text>}
        <RoomColorsCard />
        <OpeningCorrections input={input} meta={meta} edited={openingEdited} disabled={!!roomId || saving}
          planRows={planRows} selected={selectedOpening} onSelect={selectOpening} issues={openingIssues} adding={addingOpening} onAdding={setAddingOpening} renderPicker="none" objects={planObjects} />
        <InteriorOpeningList planRows={planRows} structures={hosts} structureOpenings={document.structureOpenings} removedIds={removedWallIds}
          selected={selectedInterior} onSelect={selectInterior} />
        {interiorConflicts.length > 0 && <Text accessibilityRole="alert" testID="capture-interior-overlap">{t('capture.openings.reasons.OVERLAP')}</Text>}
        {selectedInterior?.kind === 'opening' && interiorConflicts.length > 0 && <Button testID="capture-interior-conflict-remove" variant="dangerOutline" onPress={() => {
          useCaptureStore.setState({ input: { ...input, structureOpenings: (input.structureOpenings ?? []).filter((opening, i) => (opening.id ?? `so-${i}`) !== selectedInterior.id) },
            planNumbers: withoutNumber(planNumbers, 'interior', interiorIds.indexOf(selectedInterior.id)) });
          setSelectedInterior(null);
        }}>{t('capture.objects.remove')}</Button>}
        <Text testID="capture-counts">
          {t('capture.counts', {
            walls: input.floorPolygon.length,
            openings: input.openings.length + (input.structureOpenings?.length ?? 0),
            // Suggestions are never structure or level, so the two lists never overlap.
            objects: input.capturedObjects.length - convertedIds.length - suggestedIds.length,
          })}
        </Text>
        {derived.convertedIds.length > 0 && <Text testID="capture-building-parts-count">{t('capture.structure.count', { count: derived.convertedIds.length })}</Text>}
        <LevelChangeCard input={input} derived={level} disabled={!!roomId || saving} hasHint={hints.some((hint) => hint.code === 'LEVEL_CHANGE')} />
        <BuildingPartsCard input={input} derived={derived} disabled={!!roomId || saving} />
        {hints.length > 0 && (
          <Card testID="capture-hints" style={{ gap: spacing[3] }}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: '600' }}>
              {t('capture.hints.title')}
            </Text>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.hints.original')}</Text>
            {hints.map((hint) => {
              const text = hint.code === 'OPEN_PLAN'
                ? hint.params.labels.length
                  ? t('capture.hints.OPEN_PLAN', { labels: hint.params.labels.map((label) => t(`capture.sections.${label}`)).join(', ') })
                  : t('capture.hints.OPEN_PLAN_AREA')
                : t(`capture.hints.${hint.code}`, hint.params);
              return (
                <View key={hint.code} style={{ gap: spacing[2] }}>
                <View accessible accessibilityLabel={text} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing[3] }}>
                  <View testID={`capture-hint-icon-${hint.code}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
                    <Eye size={20} color={colors.ink[700]} />
                  </View>
                  <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flexShrink: 1, color: colors.ink[700] }}>{text}</Text>
                </View>
                {hint.code === 'WIDE_WINDOW' && widestWindow !== null && <Button testID="capture-opening-split-hint"
                  variant="secondary" disabled={!!roomId || saving} onPress={() => selectOpening(widestWindow)}>
                  {t('capture.openings.splitHint')}
                </Button>}
                </View>
              );
            })}
          </Card>
        )}
        {/* Dropped detector boxes are never shown: the user did not ask for them (kept in the summary and raw scan). */}
        {warnings.filter((warning) => warning.code !== 'DETECTED_DROPPED').map((warning) => (
          <Text key={warning.code}>{t(`capture.warnings.${warning.code}`, warning.params)}</Text>
        ))}
        {!!wallsRemovedNotice && <Text testID="capture-interior-walls-removed" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: colors.ink[700] }}>{wallsRemovedNotice}</Text>}
        <Field
          maxFontSizeMultiplier={MAX_FONT_SCALE}
          testID="capture-name"
          label={t('rooms.name')}
          value={name}
          maxLength={80}
          editable={!roomId && !saving}
          onChangeText={(value) => useCaptureStore.setState({ name: value })}
        />
        <Text testID="capture-ceiling" accessible accessibilityRole="adjustable" maxFontSizeMultiplier={MAX_FONT_SCALE}
          accessibilityLabel={t('capture.ceilingLabel')}
          accessibilityState={{ disabled: !!roomId || saving }}
          accessibilityValue={{ min: ROOM_CEILING_MIN, max: ROOM_CEILING_MAX, now: input.ceilingHeight, text: t('capture.ceilingValue', { height: input.ceilingHeight.toFixed(1) }) }}
          accessibilityActions={[{ name: 'increment', label: t('capture.raiseCeiling') }, { name: 'decrement', label: t('capture.lowerCeiling') }]}
          onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'increment') ceiling(0.1); else if (nativeEvent.actionName === 'decrement') ceiling(-0.1); }}
        >{t('capture.ceiling', { height: input.ceilingHeight.toFixed(1) })}</Text>
        <View style={{ flexDirection: 'row', gap: spacing[3] }}>
          <Button
            style={{ flex: 1 }}
            accessibilityLabel={t('capture.lowerCeiling')}
            disabled={!!roomId || saving || input.ceilingHeight <= ROOM_CEILING_MIN}
            onPress={() => ceiling(-0.1)}
          >
            {t('capture.lowerCeiling')}
          </Button>
          <Button
            style={{ flex: 1 }}
            accessibilityLabel={t('capture.raiseCeiling')}
            disabled={!!roomId || saving || input.ceilingHeight >= ROOM_CEILING_MAX}
            onPress={() => ceiling(0.1)}
          >
            {t('capture.raiseCeiling')}
          </Button>
        </View>
        <SuggestedObjects input={input} meta={meta} disabled={!!roomId || saving} objectsHeaderRef={objectsHeader}
          focusedKey={focusedSuggestion} onFocusKey={focusSuggestion} onShowPlan={onShowPlan} planRows={planRows} />
        <SurfaceSuggestions ownerKey={ownerKey} rawScanId={rawScanId} disabled={!!roomId || saving} photos={objectPhotosGranted(me.data)} onShowPlan={onShowPlan}
          onRowNode={(cls, node) => { if (node) surfaceNodes.current.set(cls, node); else surfaceNodes.current.delete(cls); }} />
        <ObjectCorrections headerRef={objectsHeader} input={input} meta={meta} edited={objectEdited} typeConfirmed={typeConfirmed} disabled={!!roomId || saving}
          selected={selectedObject} onSelect={selectObject} planRows={planRows} />
        {!!roomId && <Text>{t('capture.roomSaved')}</Text>}
        {/* Sharing a raw scan hands out room geometry: test builds only (owner decision 2026-11-10). */}
        {__DEV__ && rawScanId && ownerKey && (
          <Button
            testID="capture-share-raw"
            variant="secondary"
            disabled={saving || colorStripPending}
            onPress={() => {
              void roomScanFileURL(ownerKey, rawScanId)
                .then((url) => {
                  if (useSession.getState().principal?.id === ownerKey) return Share.share({ url });
                })
                .catch(() => toast.show(t('common.error')));
            }}
          >
            {t('capture.shareRaw')}
          </Button>
        )}
        {!!blockingOpenings.length && <Text testID="capture-openings-summary" accessibilityRole="alert" accessibilityLiveRegion="polite"
          maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{openingSummary}</Text>}
        <Button
          testID="capture-save"
          block
          loading={saving}
          disabled={colorStripPending || updateRequired || !name.trim() || !!blockingOpenings.length || interiorConflicts.length > 0 || !!(level.level?.enabled && level.reason) || selectedOpening !== null || selectedObject !== null || addingOpening !== null}
          onPress={() => {
            void save();
          }}
        >
          {t('capture.save')}
        </Button>
        <Button
          variant="secondary"
          disabled={saving || colorStripPending}
          onPress={() => {
            discardCapture();
            router.replace(`/rooms/capture${placementSearch(place, compose)}`);
          }}
        >
          {t('capture.again')}
        </Button>
      </View>
      </ScrollView>
    </SafeAreaView>
  );
}
