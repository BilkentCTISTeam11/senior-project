// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { unfoldingBlockReason } from '../unfoldingGate';
import { subscribeOpenWork } from './openWork';

/**
 * PRO-V2-13: what is begun and not finished is on the screen but not in the design, or in the room but not decided. The export of a wall reads
 * `unfinishedWork` and `gestureRuns` for it. Every state of an editor store that sounds like such work stands in one of the two lists below:
 * it blocks, or it says why it need not. A new kind of draft is in neither and fails here.
 */
const SOUNDS_OPEN = /draft|move|drag|gesture|point|line|start|live|preview|pending|request|pick|sheet|insert|step|choice|saving|tool|placing/i;
/** What was saved, and what the server allows. */
const SOUNDS_SETTLED = /baseline|enabled$/i;
type Store = { getState: () => Record<string, unknown>; setState: (patch: Record<string, unknown>) => void };
const something = { id: 'x' };
/** A value that stands for work in progress. */
const BLOCKS: Record<string, unknown> = {
  'useEditorStore.draftOpeningId': 'door', 'useEditorStore.structureDrafts': [], 'useEditorStore.kitchenDraft': something, 'useEditorStore.storageDraft': something,
  'useEditorStore.modularSheet': something, 'useEditorStore.sheet': 'room', 'useEditorStore.aiPreview': something, 'useEditorStore.dragging': true, 'useEditorStore.runDrag': something,
  'useDesignZoneEdit.points': [[0, 0]], 'useDesignZoneEdit.line': something, 'useDesignZoneEdit.gesture': something, 'useDesignWallEdit.start': [0, 0], 'useDesignWallEdit.gesture': something,
  'useDesignOpeningEdit.gesture': something, 'useAreaEdit.gesture': something, 'useOpeningMove.live': something,
  'useElectricalEdit.placing': 'SOCKET', 'useElectricalEdit.gesture': something,
};
const NOT_DRAWN = 'a choice of the tool or a mark on the screen, not of the design', WITH = (what: string) => `set and cleared together with ${what}, which blocks`;
const SERVER = 'the room on the screen is the saved one until the server has answered';
const NEED_NOT: Record<string, string> = {
  'useEditorStore.runSteps': 'steps with the arrow keys are in the scene at once', 'useEditorStore.structureMove': WITH('structureDrafts'), 'useEditorStore.structureMoveError': NOT_DRAWN,
  'useEditorStore.kitchenPicker': NOT_DRAWN, 'useEditorStore.kitchenModulePicker': NOT_DRAWN, 'useEditorStore.kitchenInsert': NOT_DRAWN, 'useEditorStore.kitchenSheetHeight': NOT_DRAWN,
  'useEditorStore.storageTool': NOT_DRAWN, 'useEditorStore.surfacePick': NOT_DRAWN, 'useEditorStore.surfaceDragSpots': NOT_DRAWN, 'useEditorStore.pendingPick': NOT_DRAWN,
  'useEditorStore.placementChoice': 'the product is placed after the choice', 'useEditorStore.placementPick': 'the product is placed after the choice', 'useEditorStore.pendingPlacements': 'products that come with the page and are not placed yet',
  'useEditorStore.pendingSkipped': NOT_DRAWN, 'useEditorStore.pendingCameraPose': NOT_DRAWN, 'useEditorStore.cameraRequest': NOT_DRAWN, 'useEditorStore.roomSavePending': SERVER, 'useEditorStore.openingRemoveRequest': SERVER,
  'useEditorStore.openingPickerFor': NOT_DRAWN, 'useEditorStore.sheetSnap': NOT_DRAWN, 'useEditorStore.wallPick': NOT_DRAWN, 'useEditorStore.wallPickPurpose': NOT_DRAWN, 'useEditorStore.openingPickFailed': NOT_DRAWN,
  'useEditorStore.toolbarPosition': NOT_DRAWN, 'useEditorStore.ceilingDragProbe': WITH('dragging'), 'useEditorStore.dragPointerId': WITH('dragging'), 'useEditorStore.dragStartScene': WITH('dragging'),
  'useEditorStore.aiPreviewValidation': WITH('aiPreview'),
  'useDesignZoneEdit.tool': NOT_DRAWN, 'useDesignZoneEdit.drag': WITH('gesture'), 'useDesignZoneEdit.gestureCounter': NOT_DRAWN, 'useDesignWallEdit.tool': NOT_DRAWN, 'useDesignWallEdit.drag': WITH('gesture'), 'useDesignWallEdit.gestureCounter': NOT_DRAWN,
  'useDesignOpeningEdit.tool': NOT_DRAWN, 'useDesignOpeningEdit.drag': WITH('gesture'), 'useDesignOpeningEdit.gestureCounter': NOT_DRAWN,
  'useAreaEdit.draftRoom': 'only while the room sheet is open, which blocks', 'useAreaEdit.drag': WITH('gesture'), 'useAreaEdit.gestureCounter': NOT_DRAWN, 'useAreaEdit.addStep': 'only while the room sheet is open, which blocks',
  'useAreaEdit.pendingAnnounce': NOT_DRAWN, 'useAreaEdit.pendingConvert': 'only while the room sheet is open, which blocks',
  'useAiStore.request': 'what is asked for; the answer is a proposal', 'useAiStore.pendingNote': NOT_DRAWN, 'useAiStore.pendingSince': NOT_DRAWN, 'useAiStore.previewScene': WITH('aiPhase'), 'useAiStore.previewValidation': WITH('aiPhase'),
  'useAiStore.previewError': NOT_DRAWN, 'useAiStore.previewErrorSuggestion': NOT_DRAWN, 'useAiPanelStore.inlinePlacement': NOT_DRAWN, 'useAlternativesStore.requestId': NOT_DRAWN,
  'useBakeStore.startedAt': NOT_DRAWN, 'useBakeStore.signaturePending': NOT_DRAWN, 'useMatchStore.pickBusy': SERVER, 'useRenderUi.liveLoopPaused': NOT_DRAWN, 'useRenderUi.batchPending': 'rendered pictures that are not saved yet, not the design', 'useWallTool.picking': NOT_DRAWN,
  'useElectricalEdit.choices': NOT_DRAWN,
  'useOpeningMove.request': WITH('live'), 'useOpeningMove.saving': SERVER,
};
// Every file that makes a store, found by its text, so that a new one is here too.
const texts = import.meta.glob(['../**/*.ts', '!../**/*.test.ts', '!../**/*estKit*'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const load = import.meta.glob(['../**/*.ts', '!../**/*.test.ts', '!../**/*estKit*']);

const undo: (() => void)[] = [];
afterEach(() => { while (undo.length > 0) undo.pop()!(); });

async function stores(): Promise<[string, Store][]> {
  const files = Object.keys(texts).filter((f) => /from 'zustand'/.test(texts[f]!) && /\bcreate[<(]/.test(texts[f]!));
  const all = await Promise.all(files.map(async (f) => Object.entries((await load[f]!()) as Record<string, unknown>)));
  return all.flat().filter((e): e is [string, Store] => typeof e[1] === 'function' && typeof (e[1] as unknown as Partial<Store>).getState === 'function');
}

describe('work that is begun and not finished', () => {
  it('every state that sounds like it is in one of the lists', async () => {
    const names = (await stores()).flatMap(([name, store]) => Object.entries(store.getState()).flatMap(([key, value]) => (typeof value !== 'function' && SOUNDS_OPEN.test(key) && !SOUNDS_SETTLED.test(key) ? [`${name}.${key}`] : [])));
    expect(names.length).toBeGreaterThan(30);
    expect(names.filter((n) => !(n in BLOCKS) && !(n in NEED_NOT))).toEqual([]);
    expect([...Object.keys(BLOCKS), ...Object.keys(NEED_NOT)].filter((n) => !names.includes(n))).toEqual([]);
    expect(Object.keys(BLOCKS).filter((n) => n in NEED_NOT)).toEqual([]);
  });
  it('what blocks does so at once, and no longer when it is over', async () => {
    const all = new Map(await stores());
    expect(unfoldingBlockReason()).toBeNull();
    for (const [name, value] of Object.entries(BLOCKS)) {
      const [store, key] = name.split('.') as [string, string], before = all.get(store)!.getState()[key], seen: (string | null)[] = [];
      const end = subscribeOpenWork(() => seen.push(unfoldingBlockReason()));
      undo.push(() => all.get(store)!.setState({ [key]: before }));
      all.get(store)!.setState({ [key]: value });
      all.get(store)!.setState({ [key]: before });
      end();
      expect(seen[0], name).toMatch(/^editor\.unfolding\./);
      expect(seen.at(-1), name).toBeNull();
    }
  });
});
