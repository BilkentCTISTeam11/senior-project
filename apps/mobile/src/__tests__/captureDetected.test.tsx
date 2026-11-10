import { useRef, useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import type * as ReactNative from 'react-native';
import { AccessibilityInfo, type Text } from 'react-native';
import { effectiveAnchor } from '@keyif/scene-schema';
import { DETECTOR_CLASSES, DETECTOR_DEFAULT_THRESHOLD, DETECTOR_THRESHOLDS, detectorClassesJSON, detectorThreshold } from '../capture/detectorClasses';
import { markSize } from '../capture/markDefaults';
import { normalizeCapture } from '../capture/normalizeCapture';
import { ObjectCorrections, SuggestedObjects } from '../capture/ObjectCorrections';
import { ObjectTypePicker } from '../capture/ObjectTypePicker';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import {
  acceptSuggestions, applyObjectCorrection, discardCapture, removeObject, reviewCapture, setObjectVisible,
  suggestedObjectIndices, useCaptureStore,
} from '../capture/store';
import { deriveLevelCandidate } from '../capture/levels';
import { deriveRoomStructure, isStructureTrusted } from '../capture/structures';
import type { CaptureMark, CaptureResultV2 } from '../capture/types';
import i18n from '../i18n';

const detected = (key: string, anchor: CaptureMark['anchor'], position: CaptureMark['position'], size: [number, number], score = 0.9): CaptureMark => ({
  key, anchor, surface: anchor.toLowerCase() as CaptureMark['surface'], position, method: 'detector', reseated: true,
  origin: 'detected', size, score, n: 5,
});
const manual = (key: string, anchor: CaptureMark['anchor'], position: CaptureMark['position']): CaptureMark => ({
  key, anchor, surface: anchor.toLowerCase() as CaptureMark['surface'], position, method: 'capturedRoom', reseated: true,
});
/** sampleScanV2 is a 5 × 4 m room with a 2.7 m ceiling and two RoomPlan objects (sofa, table). */
function scan(marks: CaptureMark[]): CaptureResultV2 {
  const raw = sampleScanV2();
  raw.marks = marks;
  return raw;
}

describe('normalizer: detected marks', () => {
  it('become DETECTOR objects after the RoomPlan objects, with no id, no rawCategory and suggested memory-only meta', () => {
    const { input, meta, warnings } = normalizeCapture(scan([
      detected('climate.radiator', 'WALL', [2, 0.5, 0], [1.2, 0.5]),
      manual('lighting.chandelier', 'CEILING', [2, 2.7, 2]),
    ]));
    expect(input.capturedObjects.map((object) => object.source)).toEqual(['MANUAL', 'ROOMPLAN', 'ROOMPLAN', 'DETECTOR']);
    const radiator = input.capturedObjects[3]!;
    expect(radiator).toMatchObject({ category: 'climate.radiator', source: 'DETECTOR', anchor: 'WALL', width: 1.2, height: 0.5,
      depth: markSize('climate.radiator', 'WALL', 2.7).depth, visible: true, userCorrected: false });
    expect(radiator).not.toHaveProperty('id');
    expect(radiator).not.toHaveProperty('rawCategory');
    // The classifier skips records without rawCategory, so the key is kept.
    expect(meta.objects[3]).toMatchObject({ detected: true, suggested: true, method: 'detector', reseated: true, classification: { key: 'climate.radiator' } });
    expect(meta.objects[0]).toMatchObject({ manual: true });
    expect(meta.objects[0]).not.toHaveProperty('suggested');
    expect(warnings.map((warning) => warning.code)).not.toContain('MARKS_DROPPED');
    expect(warnings.map((warning) => warning.code)).not.toContain('DETECTED_DROPPED');
  });

  it('maps upright sizes to width × height and flat sizes to width × depth, with defaults for the third side', () => {
    const { input } = normalizeCapture(scan([
      detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]),
      detected('textiles.rug', 'FLOOR', [2.5, 0, 2], [1.8, 1.0]),
      detected('lighting.ceiling', 'CEILING', [2.5, 2.7, 2], [0.5, 0.3]),
    ]));
    const [plant, rug, light] = input.capturedObjects.filter((object) => object.source === 'DETECTOR');
    // decor.plant has its own detected depth (A5), not the generic floor default.
    expect(plant).toMatchObject({ width: 0.5, height: 0.8, depth: 0.5 });
    expect(rug).toMatchObject({ width: 1.8, depth: 1.0, height: markSize('textiles.rug', 'FLOOR', 2.7).height, position: { y: 0 } });
    const lightDefault = markSize('lighting.ceiling', 'CEILING', 2.7);
    expect(light).toMatchObject({ width: 0.5, depth: 0.3, height: lightDefault.height });
    expect(light!.position.y).toBeCloseTo(2.7 - lightDefault.height);
  });

  it('clamps each measured side to its per-key range (half and twice the default for unlisted keys), at least 5 cm and never above the ceiling', () => {
    const { input } = normalizeCapture(scan([
      detected('climate.radiator', 'WALL', [2, 0.5, 0], [0.01, 9]),
      detected('lighting.spotlight', 'CEILING', [2.5, 2.7, 2], [0.001, 5]),
      detected('textiles.curtain', 'WALL', [5, 1.2, 2], [9, 9]),
    ]));
    const [radiator, spot, curtain] = input.capturedObjects.filter((object) => object.source === 'DETECTOR');
    // Radiator range: width 0.3-2.5, height 0.2-1.
    expect(radiator).toMatchObject({ width: 0.3, height: 1 });
    // Spotlight default 0.1 × 0.1: half is 0.05, twice 0.2.
    expect(spot).toMatchObject({ width: 0.05, depth: 0.2 });
    expect(curtain).toMatchObject({ width: 4, height: 2.7 });
  });

  it('takes the manual wall rule for wall items, a near wall’s yaw for floor items, and 0 elsewhere', () => {
    const { input } = normalizeCapture(scan([
      detected('textiles.curtain', 'WALL', [5, 1.2, 2], [2, 2.4]),
      detected('textiles.rug', 'FLOOR', [4.8, 0, 2], [1.5, 1]),
      detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]),
      detected('decor.plant', 'FLOOR', [4.2, 0, 2], [0.5, 0.8]),
    ]));
    const [curtain, rug, middle, beyond] = input.capturedObjects.filter((object) => object.source === 'DETECTOR');
    expect(curtain!.rotationY).toBeCloseTo(-Math.PI / 2);
    expect(curtain!.position.x).toBeCloseTo(5 - markSize('textiles.curtain', 'WALL', 2.7).depth / 2);
    // A flat rug is fused at its centre: it takes the near wall's yaw and keeps its point.
    expect(rug!.rotationY).toBeCloseTo(-Math.PI / 2);
    expect(rug!.position.x).toBeCloseTo(4.8);
    expect(middle!.rotationY).toBe(0);
    expect(middle!.position).toMatchObject({ x: 2.5, z: 2 });
    expect(beyond!.rotationY).toBe(0);
    expect(beyond!.position.x).toBeCloseTo(4.2);
  });

  it('moves an upright floor item from its front-bottom edge to its centre: against a near wall, else along the view', () => {
    const depth = 0.5; // the detected plant depth (A5)
    const { input } = normalizeCapture(scan([
      // 0.45 m from the x = 5 wall: within 0.3 m + depth/2 of it.
      { ...detected('decor.plant', 'FLOOR', [4.55, 0, 2], [0.5, 0.8]), view: [1, 0] },
      { ...detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]), view: [2, 0] },
      { ...detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]), view: [0, -1] },
      { ...detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]), view: [Number.NaN, 1] as [number, number] },
      { ...detected('decor.plant', 'FLOOR', [5 - 0.3 - depth / 2 - 0.05, 0, 2], [0.5, 0.8]) },
    ]));
    const [wall, along, back, badView, outside] = input.capturedObjects.filter((object) => object.source === 'DETECTOR');
    expect(wall!.rotationY).toBeCloseTo(-Math.PI / 2);
    expect(wall!.position.x).toBeCloseTo(5 - depth / 2);
    expect(wall!.position.z).toBeCloseTo(2);
    expect(along!.position.x).toBeCloseTo(2.5 + depth / 2);
    expect(along!.rotationY).toBe(0);
    expect(back!.position.z).toBeCloseTo(2 - depth / 2);
    expect(badView!.position).toMatchObject({ x: 2.5, z: 2 });
    expect(outside!.rotationY).toBe(0);
    expect(outside!.position.x).toBeCloseTo(5 - 0.3 - depth / 2 - 0.05);
  });

  it('keeps a detected mark’s sampled colour, like a manual one', () => {
    const { input } = normalizeCapture(scan([{ ...detected('climate.radiator', 'WALL', [2, 0.5, 0], [1, 0.5]), colorHex: '#AABBCC' }]));
    expect(input.capturedObjects.find((object) => object.source === 'DETECTOR')).toMatchObject({ colorHex: '#aabbcc' });
  });

  it('counts dropped detected marks in DETECTED_DROPPED, never in MARKS_DROPPED', () => {
    const noSize = { ...detected('textiles.rug', 'FLOOR', [2, 0, 2], [1, 1]), size: undefined };
    const { input, warnings } = normalizeCapture(scan([
      detected('textiles.rug', 'WALL', [2, 1, 0], [1, 1]),
      detected('climate.radiator', 'WALL', [2.5, 1, 2], [1, 0.5]),
      detected('openings.glass_door', 'WALL', [1, 1, 0], [1, 2]),
      noSize,
      detected('climate.radiator', 'WALL', [2, 0.5, 0], [1, 0.5]),
    ]));
    expect(warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 4 } });
    expect(warnings.some((warning) => warning.code === 'MARKS_DROPPED')).toBe(false);
    expect(input.capturedObjects.filter((object) => object.source === 'DETECTOR')).toHaveLength(1);
    // A glass-door detection never becomes an opening.
    expect(input.openings.filter((opening) => opening.type === 'DOOR')).toHaveLength(normalizeCapture(scan([])).input.openings.filter((opening) => opening.type === 'DOOR').length);
    const both = normalizeCapture(scan([manual('textiles.rug', 'WALL', [2, 1, 0]), detected('textiles.rug', 'WALL', [2, 1, 0], [1, 1])]));
    expect(both.warnings).toContainEqual({ code: 'MARKS_DROPPED', params: { count: 1 } });
    expect(both.warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 1 } });
  });

  it('drops a detected floor or ceiling box more than 0.5 m outside the room, but clamps a nearer one and a manual mark (fixes C4)', () => {
    const inside = normalizeCapture(scan([])).input.capturedObjects.length;
    const { input, warnings } = normalizeCapture(scan([
      detected('lighting.chandelier', 'CEILING', [2.5, 2.7, 4.6], [0.5, 0.5]),
      detected('lighting.chandelier', 'CEILING', [2.5, 2.7, 4.4], [0.5, 0.5]),
      detected('decor.plant', 'FLOOR', [5.8, 0, 2], [0.4, 1]),
      manual('lighting.chandelier', 'CEILING', [2.5, 2.7, 6]),
    ]));
    expect(warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 2 } });
    expect(input.capturedObjects.filter((object) => object.source === 'DETECTOR')).toHaveLength(1);
    expect(input.capturedObjects).toHaveLength(inside + 2);
  });

  it('keeps payloads without origin (and origin manual) as MANUAL', () => {
    const { input, meta } = normalizeCapture(scan([
      manual('climate.radiator', 'WALL', [2, 0.5, 0]),
      { ...manual('climate.radiator', 'WALL', [3, 0.5, 0]), origin: 'manual', size: [3, 3] },
    ]));
    expect(input.capturedObjects.slice(0, 2).map((object) => object.source)).toEqual(['MANUAL', 'MANUAL']);
    expect(input.capturedObjects[1]).toMatchObject(markSize('climate.radiator', 'WALL', 2.7));
    expect(meta.objects.slice(0, 2).every((entry) => entry.manual && !entry.detected && !entry.suggested)).toBe(true);
  });

  it('drops suggestions first under the 150 cap and counts them apart from RoomPlan objects', () => {
    const raw = scan([detected('climate.radiator', 'WALL', [2, 0.5, 0], [1, 0.5]), manual('climate.radiator', 'WALL', [3, 0.5, 0])]);
    raw.objects = Array.from({ length: 149 }, (_, i) => ({ ...raw.objects[0]!, identifier: `roomplan-${i}` }));
    const { input, meta, warnings } = normalizeCapture(raw);
    expect(input.capturedObjects).toHaveLength(150);
    expect(meta.objects).toHaveLength(150);
    expect(input.capturedObjects.some((object) => object.source === 'DETECTOR')).toBe(false);
    expect(warnings).toContainEqual({ code: 'DETECTED_DROPPED', params: { count: 1 } });
    expect(warnings.some((warning) => warning.code === 'OBJECTS_DROPPED' || warning.code === 'MARKS_DROPPED')).toBe(false);
  });
});

describe('normalizer: RoomPlan overlap tier (M9-1d A1c)', () => {
  it('marks a detector floor item inside a RoomPlan footprint as low tier but keeps it', () => {
    const { input, meta } = normalizeCapture(scan([
      detected('decor.plant', 'FLOOR', [2.5, 0, 3], [0.5, 0.8]), // the RoomPlan sofa (2 x 0.8 m) stands at x 2.5, z 3
      detected('decor.plant', 'FLOOR', [0.8, 0, 1], [0.5, 0.8]),
    ]));
    const plants = input.capturedObjects.map((object, index) => ({ object, entry: meta.objects[index]! })).filter(({ object }) => object.source === 'DETECTOR');
    expect(plants).toHaveLength(2);
    expect(plants[0]!.entry).toMatchObject({ detected: true, suggested: true, tier: 'low', overlap: 'roomPlan' });
    expect(plants[1]!.entry).not.toHaveProperty('tier');
  });

  it('tests the footprint in the RoomPlan box\'s own frame (rotation sign): a point along its long axis is inside, its mirror image is not', () => {
    const raw = scan([
      detected('decor.plant', 'FLOOR', [3.19, 0, 2.6], [0.5, 0.8]), // 0.8 m along the box's long axis (cos 30 deg, -sin 30 deg)
      detected('decor.plant', 'FLOOR', [3.19, 0, 3.4], [0.5, 0.8]), // the mirror image across the x axis: outside the 0.4 m deep box
    ]);
    raw.objects[0] = { ...raw.objects[0]!, transform: captureTransform(2.5, 0.45, 3, Math.PI / 6), dimensions: { x: 2, y: 0.9, z: 0.4 } };
    const { input, meta } = normalizeCapture(raw);
    expect(input.capturedObjects[0]!.rotationY).toBeCloseTo(Math.PI / 6, 5);
    const plants = input.capturedObjects.map((object, index) => ({ object, entry: meta.objects[index]! })).filter(({ object }) => object.source === 'DETECTOR');
    expect(plants[0]!.entry).toMatchObject({ tier: 'low', overlap: 'roomPlan' });
    expect(plants[1]!.entry).not.toHaveProperty('tier');
  });

  it('exempts flat keys (rug) and carries the native low tier through', () => {
    const { input, meta } = normalizeCapture(scan([
      detected('textiles.rug', 'FLOOR', [2.5, 0, 3], [1.8, 1.0]),
      { ...detected('decor.plant', 'FLOOR', [0.8, 0, 1], [0.5, 0.8]), tier: 'low', overlap: 'roomPlanEdge' },
      { ...detected('decor.plant', 'FLOOR', [1.2, 0, 1], [0.5, 0.8]), tier: 'high' as unknown as 'low' },
    ]));
    const entries = input.capturedObjects.map((object, index) => ({ object, entry: meta.objects[index]! })).filter(({ object }) => object.source === 'DETECTOR');
    expect(entries[0]!.entry).not.toHaveProperty('tier');
    expect(entries[1]!.entry).toMatchObject({ tier: 'low', overlap: 'roomPlanEdge' });
    expect(entries[2]!.entry).not.toHaveProperty('tier');
  });
});

describe('per-class thresholds', () => {
  it.each(['tr', 'en'] as const)('are passed for every class in the %s JSON, raised only for classes that can qualify', (locale) => {
    const rows: { cls: string; key: string | null; roomPlanDuplicate: boolean; threshold: number }[] = JSON.parse(detectorClassesJSON(locale));
    expect(rows).toHaveLength(Object.keys(DETECTOR_CLASSES).length);
    for (const row of rows) expect(row.threshold).toBe(detectorThreshold(row.cls));
    for (const row of rows) expect(row.threshold).toBeGreaterThanOrEqual(0.5);
    expect(DETECTOR_DEFAULT_THRESHOLD).toBe(0.7);
    expect(Object.keys(DETECTOR_THRESHOLDS).sort()).toEqual(['ceiling_fan', 'freezer', 'microwave', 'mirror', 'painting_frame']);
    for (const cls of Object.keys(DETECTOR_THRESHOLDS)) {
      const row = rows.find((candidate) => candidate.cls === cls)!;
      expect(row.key).not.toBeNull();
      expect(row.roomPlanDuplicate).toBe(false);
      expect(row.threshold).toBe(0.85);
    }
  });
  it('clamps every class threshold to [0.5, 1]; nonfinite values use the default', () => {
    const table = DETECTOR_THRESHOLDS as Record<string, number>;
    const saved = { ...table };
    try {
      Object.assign(table, { chandelier: 0.2, curtain: 1.4, rug: Number.NaN, radiator: 0.6 });
      expect(['chandelier', 'curtain', 'rug', 'radiator', 'mirror', 'sofa'].map(detectorThreshold)).toEqual([0.5, 1, 0.7, 0.6, 0.85, 0.7]);
    } finally {
      for (const key of Object.keys(table)) delete table[key];
      Object.assign(table, saved);
    }
  });
});

describe('review store and flow', () => {
  const twoSuggestions = () => scan([
    manual('lighting.chandelier', 'CEILING', [2, 2.7, 2]),
    detected('climate.radiator', 'WALL', [2, 0.5, 0], [1, 0.5]),
    detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]),
  ]);
  afterEach(discardCapture);

  it('adds one, removes one and adds all, keeping every per-object array aligned', () => {
    reviewCapture(twoSuggestions(), true, 'Detected');
    const state = () => useCaptureStore.getState();
    expect(suggestedObjectIndices(state().meta, state().input!.capturedObjects.length)).toEqual([3, 4]);
    expect(acceptSuggestions([0, 1])).toBe(false);
    expect(acceptSuggestions([3])).toBe(true);
    expect(state().meta!.objects[3]).toMatchObject({ detected: true });
    expect(state().meta!.objects[3]).not.toHaveProperty('suggested');
    expect(acceptSuggestions([3])).toBe(false);
    expect(removeObject(4)).toBe(true);
    expect(state().input!.capturedObjects).toHaveLength(4);
    expect(state().meta!.objects).toHaveLength(4);
    expect([state().objectEdited, state().typeConfirmed, state().structureOptOut].map((list) => list.length)).toEqual([4, 4, 4]);
    reviewCapture(twoSuggestions(), true, 'Detected');
    expect(acceptSuggestions(suggestedObjectIndices(state().meta, 5))).toBe(true);
    expect(suggestedObjectIndices(state().meta, 5)).toEqual([]);
    useCaptureStore.setState({ roomId: 'room' });
    expect(removeObject(3)).toBe(false);
  });

  it('edits DETECTOR like MANUAL; legacy objects without source and ROOMPLAN objects stay scan-only', () => {
    reviewCapture(twoSuggestions(), true, 'Detected');
    acceptSuggestions([3, 4]);
    expect(applyObjectCorrection(3, { category: 'climate.radiator', visible: true, width: 0.8, depth: 0.12, height: 0.6 })).toBe('changed');
    expect(useCaptureStore.getState().input!.capturedObjects[3]).toMatchObject({ source: 'DETECTOR', width: 0.8, depth: 0.12, height: 0.6, userCorrected: true });
    // An incompatible retype of a placed object is refused, like MANUAL.
    expect(applyObjectCorrection(3, { category: 'textiles.rug', visible: true })).toBe(false);
    const legacy = { ...useCaptureStore.getState().input!.capturedObjects[1]! };
    delete legacy.source;
    useCaptureStore.setState({ input: { ...useCaptureStore.getState().input!, capturedObjects: useCaptureStore.getState().input!.capturedObjects.map((object, index) => index === 1 ? legacy : object) } });
    const before = useCaptureStore.getState().input!.capturedObjects[1]!;
    expect(applyObjectCorrection(1, { category: before.category, visible: true, width: 3 })).toBe('unchanged');
    expect(removeObject(1)).toBe(false);
    expect(removeObject(2)).toBe(false);
    expect(removeObject(4)).toBe(true);
  });

  it('keeps suggestions out of the level, structure and trust rules; added DETECTOR boxes are never structure-trusted', () => {
    reviewCapture(twoSuggestions(), true, 'Detected');
    const { input, meta } = useCaptureStore.getState();
    const asKey = (key: string, height = 0.2) => ({ ...input!, capturedObjects: input!.capturedObjects.map((object, index) => index === 4 ? { ...object, category: key, height, position: { ...object.position, y: 0 } } : object) });
    expect(deriveLevelCandidate(asKey('structure.step'), meta)).toBeNull();
    expect(deriveLevelCandidate(asKey('structure.step'), { ...meta!, objects: meta!.objects.map((entry, index) => index === 4 ? { detected: true } : entry) })).not.toBeNull();
    const column = asKey('structure.column', 2.7);
    expect(deriveRoomStructure(column, meta).candidates).toEqual([]);
    const added = { ...meta!, objects: meta!.objects.map((entry, index) => index === 4 ? { detected: true as const } : entry) };
    const candidates = deriveRoomStructure(column, added).candidates;
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ index: 4, enabled: false, converted: false });
    expect(isStructureTrusted(column.capturedObjects[4]!, added.objects[4])).toBe(false);
    expect(isStructureTrusted({ ...column.capturedObjects[4]!, source: 'MANUAL' })).toBe(true);
  });

  it('hides a suggestion without accepting it', () => {
    reviewCapture(twoSuggestions(), true, 'Detected');
    setObjectVisible(3, false);
    expect(useCaptureStore.getState().meta!.objects[3]).toMatchObject({ suggested: true });
  });
});

describe('review UI', () => {
  function Review() {
    const { input, meta, objectEdited, typeConfirmed } = useCaptureStore();
    const [selected, onSelect] = useState<number | null>(null);
    const header = useRef<Text>(null);
    if (!input) return null;
    return <>
      <SuggestedObjects input={input} meta={meta} disabled={false} objectsHeaderRef={header} />
      <ObjectCorrections headerRef={header} input={input} meta={meta} edited={objectEdited} typeConfirmed={typeConfirmed} disabled={false} selected={selected} onSelect={onSelect} />
    </>;
  }
  let focus: jest.SpyInstance;
  let handles: jest.SpyInstance;
  let queued: jest.SpyInstance;
  beforeEach(() => {
    reviewCapture(scan([
      detected('climate.radiator', 'WALL', [2, 0.5, 0], [1, 0.5]),
      detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]),
    ]), true, 'Detected');
    focus = jest.spyOn(AccessibilityInfo, 'setAccessibilityFocus').mockImplementation(() => {});
    // Each mounted Text resolves to a handle naming its testID, so the focus target is visible to the test.
    handles = jest.spyOn(jest.requireActual<typeof ReactNative>('react-native'), 'findNodeHandle')
      .mockImplementation((node) => (node as { props?: { testID?: string } } | null)?.props?.testID as unknown as number);
    queued = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions').mockImplementation(() => {});
  });
  afterEach(async () => {
    focus.mockRestore(); handles.mockRestore(); queued.mockRestore();
    await act(async () => { discardCapture(); await i18n.changeLanguage('en'); });
  });

  it.each([
    ['tr', 'Önerilen eşyalar (2)', 'öneri, henüz eklenmedi', 'Ekle', 'Kaldır', 'Tümünü ekle', 'Algılandı'],
    ['en', 'Suggested items (2)', 'suggestion, not added yet', 'Add', 'Remove', 'Add all', 'Detected'],
  ] as const)('lists suggestions apart with labelled Add / Remove / Add all in %s', async (locale, title, state, add, remove, addAll, badge) => {
    await i18n.changeLanguage(locale);
    {
      const screen = await render(<Review />);
      expect(screen.getByRole('header', { name: title })).toBeTruthy();
      expect(screen.getByTestId('capture-suggestion-2')).toHaveTextContent(new RegExp(state));
      // Suggestions never appear in the main object list.
      expect(screen.queryByTestId('capture-object-2')).toBeNull();
      expect(screen.queryByTestId('capture-object-3')).toBeNull();
      const addButton = screen.getByTestId('capture-suggestion-add-2');
      expect(addButton).toHaveTextContent(add);
      // Labels start with the visible text and name the item by size and position.
      expect(addButton.props.accessibilityLabel).toMatch(new RegExp(`^${add}: .+, .+ m \\(1/2\\)$`));
      expect(screen.getByTestId('capture-suggestion-remove-3').props.accessibilityLabel).toMatch(new RegExp(`^${remove}: .+ \\(2/2\\)$`));
      expect(screen.getByTestId('capture-suggestions-add-all')).toHaveTextContent(addAll);
      const item = addButton.props.accessibilityLabel.slice(add.length + 2);
      await fireEvent.press(addButton);
      expect(queued).toHaveBeenCalledWith(i18n.t('capture.suggestions.added', { item }), { queue: true });
      expect(screen.getByTestId('capture-object-2').props.accessibilityLabel).toMatch(new RegExp(`· ${badge}`));
      expect(screen.getByRole('header', { name: title.replace('2', '1') })).toBeTruthy();
      await fireEvent.press(screen.getByTestId('capture-suggestion-remove-3'));
      expect(screen.queryByTestId('capture-suggestions')).toBeNull();
      expect(useCaptureStore.getState().input!.capturedObjects).toHaveLength(3);
    }
  });

  it('moves focus after Ekle / Kaldır: the next suggestion, else the card header, else the Eşyalar header; then announces', async () => {
    reviewCapture(scan([
      detected('decor.plant', 'FLOOR', [1, 0, 1], [0.5, 0.8]),
      detected('decor.plant', 'FLOOR', [2.5, 0, 2], [0.5, 0.8]),
      detected('decor.plant', 'FLOOR', [3.5, 0, 3], [0.5, 0.8]),
    ]), true, 'Detected');
    const screen = await render(<Review />);
    const order: string[] = [];
    focus.mockImplementation((target) => { order.push(`focus:${String(target)}`); });
    queued.mockImplementation(() => { order.push('announce'); });
    // Same names: the labels differ by position.
    expect(screen.getByTestId('capture-suggestion-add-2').props.accessibilityLabel).not.toBe(screen.getByTestId('capture-suggestion-add-3').props.accessibilityLabel);
    // Kaldır on the first: focus goes to the next one (now at index 2), never to a reused button of another item.
    await fireEvent.press(screen.getByTestId('capture-suggestion-remove-2'));
    expect(order).toEqual(['focus:capture-suggestion-text-2', 'announce']);
    expect(screen.getByTestId('capture-suggestion-text-2')).toHaveTextContent(/.+/);
    // Ekle on the last of two: no next row, so the card header.
    order.length = 0;
    await fireEvent.press(screen.getByTestId('capture-suggestion-add-3'));
    expect(order).toEqual(['focus:capture-suggestions-header', 'announce']);
    // The last one: the card is gone, so the Eşyalar header.
    order.length = 0;
    await fireEvent.press(screen.getByTestId('capture-suggestion-add-2'));
    expect(screen.queryByTestId('capture-suggestions')).toBeNull();
    expect(order).toEqual(['focus:capture-objects-header', 'announce']);
  });

  it('Tümünü ekle moves focus to the Eşyalar header and announces the count', async () => {
    const screen = await render(<Review />);
    await fireEvent.press(screen.getByTestId('capture-suggestions-add-all'));
    expect(focus).toHaveBeenLastCalledWith('capture-objects-header');
    expect(queued).toHaveBeenLastCalledWith(i18n.t('capture.suggestions.addedAll', { count: 2 }), { queue: true });
  });

  it('Add all accepts every suggestion; an added DETECTOR box gets size fields and Remove in its editor', async () => {
    const screen = await render(<Review />);
    await fireEvent.press(screen.getByTestId('capture-suggestions-add-all'));
    expect(screen.queryByTestId('capture-suggestions')).toBeNull();
    await fireEvent.press(screen.getByTestId('capture-object-2'));
    expect(screen.getByText('Detected')).toBeTruthy();
    expect(screen.getByTestId('capture-object-width')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('capture-object-remove'));
    expect(useCaptureStore.getState().input!.capturedObjects).toHaveLength(3);
  });

  it('filters DETECTOR retype candidates by the placed anchor', async () => {
    const object = useCaptureStore.getState().input!.capturedObjects[2]!;
    expect(effectiveAnchor(object)).toBe('WALL');
    const screen = await render(<ObjectTypePicker original={object} category={object.category} disabled={false} onChange={() => {}} />);
    await fireEvent.changeText(screen.getByTestId('capture-object-search'), 'rug');
    expect(screen.queryByTestId('capture-object-option-search-textiles.rug')).toBeNull();
    const legacy = { ...object, source: undefined, anchor: undefined };
    const unrestricted = await render(<ObjectTypePicker original={legacy} category={legacy.category} disabled={false} onChange={() => {}} />);
    await fireEvent.changeText(unrestricted.getByTestId('capture-object-search'), 'rug');
    expect(unrestricted.getByTestId('capture-object-option-search-textiles.rug')).toBeTruthy();
  });
});
