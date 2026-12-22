import AsyncStorage from '@react-native-async-storage/async-storage';
import { CAPTURE_PHOTO_SLOT_CHOICES, missingPhotoSlots } from '@keyif/scene-schema';
import { phoneFace, poseFromPosition, stillCounts, stillLabel } from '../objectCapture/coverage';
import { captureViewsKey, readCaptureAiCalls, readCaptureViews, removeCaptureViews, saveCaptureViews } from '../objectCapture/captureViews';
import { MIN_SHARPNESS } from '../objectCapture/guidance';
import { checklistViews, faceOfView, ROUND_VIEWS, suggestedView, targetOfView, viewOfFrame, viewOfPose, viewOfStill, type ViewSlot } from '../objectCapture/views';

/** OC-40 (docs/tasks/capture/OC-40-free-capture.md §3-4): which label a photo gets, and the checklist. */
const pose = (azimuth: number, elevation = 10) => ({ azimuth, elevation, distance: 1.4 });
const still = (azimuth: number | null, patch: Partial<Parameters<typeof viewOfStill>[0]> = {}) => ({ role: 'view' as const, pose: azimuth === null ? null : pose(azimuth), ...patch });

describe('the view of a pose', () => {
  it.each<[number, ViewSlot]>([[0, 'FRONT'], [22, 'FRONT'], [-22, 'FRONT'], [45, 'DIAGONAL_RIGHT'], [90, 'SIDE_RIGHT'], [135, 'BACK_DIAGONAL_RIGHT'], [180, 'BACK'],
    [-180, 'BACK'], [-135, 'BACK_DIAGONAL_LEFT'], [225, 'BACK_DIAGONAL_LEFT'], [-90, 'SIDE_LEFT'], [270, 'SIDE_LEFT'], [-45, 'DIAGONAL_LEFT']])('%d° is %s', (azimuth, view) => {
    expect(viewOfPose(pose(azimuth))).toBe(view);
  });
  it('the top needs no azimuth; any other view does; from low down it is still the front, never the bottom', () => {
    expect(viewOfPose(pose(0, 60), false)).toBe('TOP');
    expect(viewOfPose(pose(0, 55))).toBeNull();
    expect(viewOfPose(pose(0, -40))).toBe('FRONT');
    expect(viewOfPose(pose(0, -40), false)).toBeNull();
    expect(viewOfPose(pose(0, 10), false)).toBeNull();
    expect(viewOfPose(null)).toBeNull();
    const from = (camera: [number, number, number], size: { width: number; depth: number; height: number }) =>
      viewOfPose(poseFromPosition(camera, { centre: [0, size.height / 2, 0], yaw: 0, size }));
    // A phone at 1.5 m: a low armchair and a wardrobe from the front, a low table from right above it, a bar stool's side.
    expect(from([0, 1.5, 1.1], { width: 0.8, depth: 0.8, height: 0.7 })).toBe('FRONT');
    expect(from([0, 0.4, 1.2], { width: 1.2, depth: 0.6, height: 2.2 })).toBe('FRONT');
    expect(from([0, 1.6, 0.4], { width: 1, depth: 0.6, height: 0.4 })).toBe('TOP');
    expect(from([0, 1.9, 0.4], { width: 0.35, depth: 0.35, height: 1.1 })).toBeNull();
    expect(viewOfPose({ azimuth: Number.NaN, elevation: 10, distance: 1 })).toBeNull();
  });
});

describe('the view of a photo: evidence, never a guess', () => {
  const ai = (face: 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom' | 'unknown', confidence: number) => ({ aiFace: { face, confidence } });
  it('the phone alone; the vendor over everything; a close detail', () => {
    expect(viewOfStill(still(-45))).toBe('DIAGONAL_LEFT');
    expect(viewOfStill(still(-45, { vendorView: 'BACK', ...ai('front', 1) }))).toBe('BACK');
    expect(viewOfStill(still(0, { role: 'closeup' }))).toBe('CLOSEUP');
    expect(viewOfStill(still(0, { keptView: null }))).toBeNull();
    expect(viewOfStill(still(0, { role: 'closeup', keptView: 'TOP' }))).toBe('TOP');
    expect(viewOfStill(still(0, { framed: false }))).toBeNull();
    expect(viewOfStill({ ...still(0, ai('bottom', 0.9)), pose: pose(0, -20) })).toBe('BOTTOM');
    expect(viewOfStill(still(0, { keptView: 'TOP' }))).toBe('TOP');
  });
  it('phone and a sure AI in conflict: nobody is believed; an unsure AI changes nothing', () => {
    expect(viewOfStill(still(0, ai('back', 0.9)))).toBeNull();
    expect(viewOfStill(still(0, ai('back', 0.7)))).toBe('FRONT');
    expect(viewOfStill(still(-45, ai('front', 0.9)))).toBe('DIAGONAL_LEFT');
    expect(viewOfStill(still(90, ai('left', 0.95)))).toBe('SIDE_RIGHT'); // its left and right are chance level: only "a side"
  });
  it('with the turn unknown a sure AI names the front, the back, the top and the bottom, never a left or a right', () => {
    const lost = { azimuthKnown: false };
    expect(viewOfStill(still(0, { ...lost, ...ai('back', 0.85) }))).toBe('BACK');
    expect(viewOfStill(still(0, { ...lost, ...ai('back', 0.7) }))).toBeNull();
    expect(viewOfStill(still(0, { ...lost, ...ai('left', 0.99) }))).toBeNull();
    expect(viewOfStill(still(0, { ...lost, ...ai('unknown', 0.99) }))).toBeNull();
    expect(viewOfStill(still(0, lost))).toBeNull();
  });
  it('a frame of an older build: only what its label says for certain', () => {
    expect(viewOfFrame({ target: 'front', face: 'front' })).toBe('FRONT');
    expect(viewOfFrame({ target: 'side', face: 'left' })).toBeNull(); // it may be a back diagonal
    expect(viewOfFrame({ target: 'side', face: 'back' })).toBeNull();
    expect(viewOfFrame({ target: 'side', face: 'back', faceConfidence: 0.9 })).toBe('BACK');
    expect(viewOfFrame({ target: 'manual', face: 'front' })).toBeNull();
    expect(viewOfFrame({ target: 'side', face: 'left', faceConfidence: 0.9 })).toBeNull();
    expect(viewOfFrame({ target: 'top', face: 'top' })).toBe('TOP');
    expect(viewOfFrame({ target: 'closeup_detail' })).toBe('CLOSEUP');
    expect(viewOfFrame({ target: 'three_quarter', azimuth: 40 })).toBe('DIAGONAL_RIGHT');
    expect(viewOfFrame({ target: 'three_quarter', azimuth: 40, turned: true })).toBeNull();
    expect(viewOfFrame({ target: 'manual' })).toBeNull();
  });
  it('the manifest names of the views', () => {
    expect(ROUND_VIEWS.map(faceOfView)).toEqual(['front', 'back', null, null, 'left', 'right', null, null]);
    expect([null, 'FRONT', 'DIAGONAL_LEFT', 'BACK', 'TOP', 'CLOSEUP'].map((v) => targetOfView(v as ViewSlot | null))).toEqual(['manual', 'front', 'three_quarter', 'side', 'top', 'closeup_detail']);
  });
});

describe('the checklist', () => {
  it('every label once; a fixed product or one at a wall is never asked for its back', () => {
    expect([...checklistViews({ fixed: false, againstWall: false })].sort()).toEqual([...CAPTURE_PHOTO_SLOT_CHOICES].sort());
    for (const options of [{ fixed: true, againstWall: false }, { fixed: false, againstWall: true }]) {
      const list = checklistViews(options);
      expect(list.filter((view) => view.startsWith('BACK'))).toEqual([]);
      // What the server requires can still be ticked.
      expect(missingPhotoSlots(list)).toEqual([]);
    }
    expect(checklistViews({ fixed: true, againstWall: false })).not.toContain('BOTTOM');
  });
  it('one suggestion: the asked side, then what the server needs, then the most useful; none when all is there', () => {
    const list = checklistViews({ fixed: false, againstWall: false });
    expect(suggestedView(list, new Set())).toBe('FRONT');
    expect(suggestedView(list, new Set(['FRONT', 'TOP']), 'BACK')).toBe('BACK');
    // One diagonal and one side are enough for the server; either side does.
    expect(suggestedView(list, new Set<ViewSlot>(['FRONT', 'DIAGONAL_RIGHT']))).toBe('SIDE_LEFT');
    expect(suggestedView(list, new Set<ViewSlot>(['FRONT', 'DIAGONAL_RIGHT', 'SIDE_RIGHT']))).not.toBe('FRONT');
    expect(suggestedView(list, new Set(list))).toBeNull();
  });
});

describe('the photo as the manifest and the count see it', () => {
  it('counts when it is sharp enough for its own scene and the AI did not call it blurred', () => {
    expect(stillCounts({ sharpness: MIN_SHARPNESS })).toBe(true);
    expect(stillCounts({ sharpness: 60 })).toBe(false);
    expect(stillCounts({ sharpness: 60 }, 40)).toBe(true);
    expect(stillCounts({ sharpness: 300, ai: { blurred: true, partsSeen: [] } })).toBe(false);
  });
  it('the frame label: a sure AI, else the phone, else unknown', () => {
    expect(phoneFace({ pose: pose(90) })).toBe('right');
    expect(phoneFace({ pose: pose(90), azimuthKnown: false })).toBeNull();
    expect(stillLabel({ pose: pose(90), azimuthKnown: false })).toMatchObject({ face: 'unknown', source: 'unknown' });
    expect(stillLabel({ pose: pose(90), aiFace: { face: 'back', confidence: 0.9 } })).toMatchObject({ face: 'back', source: 'ai' });
  });
});

describe('the views kept on the phone', () => {
  it('per capture and account; a broken entry or an unknown label reads as nothing', async () => {
    await saveCaptureViews('u1', 'c1', new Map<number, ViewSlot | null>([[0, 'FRONT'], [1, null], [2, 'BACK_DIAGONAL_LEFT']]));
    expect([...(await readCaptureViews('u1', 'c1'))]).toEqual([[0, 'FRONT'], [1, null], [2, 'BACK_DIAGONAL_LEFT']]);
    expect((await readCaptureViews('u2', 'c1')).size).toBe(0);
    await saveCaptureViews('u1', 'c1', new Map<number, ViewSlot | null>([[0, 'FRONT']]), 4);
    expect([[...await readCaptureViews('u1', 'c1')], await readCaptureAiCalls('u1', 'c1'), await readCaptureAiCalls('u1', 'c2')]).toEqual([[[0, 'FRONT']], 4, 0]);
    await AsyncStorage.setItem(captureViewsKey('u1', 'c1'), '{"0":"NOPE","-1":"FRONT","x":"FRONT","3":"TOP"}');
    expect([...(await readCaptureViews('u1', 'c1'))]).toEqual([[3, 'TOP']]);
    await AsyncStorage.setItem(captureViewsKey('u1', 'c1'), 'broken');
    expect((await readCaptureViews('u1', 'c1')).size).toBe(0);
    await removeCaptureViews('u1', 'c1');
    expect(await AsyncStorage.getItem(captureViewsKey('u1', 'c1'))).toBeNull();
  });
});
