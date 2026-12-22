/**
 * OC-12 P2.5 recording replay (docs/tasks/capture/OC-12-device-test-5-design.md §13 "Replay"): reads one recorder folder
 * (`ProductDepthRecordings/<ownerKey>/<captureId>/`, copied off the phone) and drives the phone's GuidedController with the
 * recorded signals AT THEIR RECORDED TIMES (not a still-level replay), the recorded AI answers keyed by still and the
 * recorded vendor actions (presses and choices).
 *
 * Inputs (read only):
 * - `frames/NNNNN.json`: `{ t, transform, intrinsics, depthSize, box?, turn?, signals? }`; a frame's `signals` is the host's
 *   signals body as sent to JS (2 Hz).
 * - `events.jsonl`: `{ t, source, event, ...fields }`. Native events named `signals` (the Vision-rate body in `signals` or
 *   the line itself) are signals too. JS events (recording.ts): `action` (the vendor's inputs), `still` (each stored
 *   still's result), `ai_answer` (`kind`, `stills`, `ok`, `answer` | `code`).
 *
 * Times: all `t` are put on one ms clock (a value below 1e11 is read as seconds). The controller's `now()` is the
 * recorded time of the input being replayed.
 *
 * The report (OC-40, free capture): the photos and how each was taken, the views they show, how many photos it took until
 * the server's required views were there, how often only an old view held the shutter, and every prompt shown. No network, no
 * paid call; writes nothing unless `--out` is given (then one `report.json` there).
 */
import type * as NodeFs from 'node:fs';
import type * as NodePath from 'node:path';
import { missingPhotoSlots } from '@keyif/scene-schema';
import { CaptureAiError, type GuideAnswer, type RecogniseAnswer } from '../src/objectCapture/captureAi';
import type { ProductCaptureTemplateId } from '../src/objectCapture/depthCapture';
import type { GuidedAction, GuidedActionDetail } from '../src/objectCapture/guidedCapture';
import { GuidedController, type GuidedControllerDeps, type GuidedStart } from '../src/objectCapture/guidedController';
import type { ViewSlot } from '../src/objectCapture/views';

// Node built-ins through `require` (the RN jest preset).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const fs = require('node:fs') as typeof NodeFs;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const path = require('node:path') as typeof NodePath;

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const ms = (t: unknown): number | null => (typeof t === 'number' && Number.isFinite(t) ? (t < 1e11 ? t * 1000 : t) : null);

export type Recording = { frames: Json[]; events: Json[] };

/** Reads a recorder folder; malformed lines and frames are skipped. */
export function readRecording(folder: string): Recording {
  const framesDir = path.join(folder, 'frames');
  const frames = fs.existsSync(framesDir) ? fs.readdirSync(framesDir).filter((name) => /^\d{5}\.json$/.test(name)).sort()
    .flatMap((name) => { try { const v = JSON.parse(fs.readFileSync(path.join(framesDir, name), 'utf8')) as unknown; return isRecord(v) ? [v] : []; } catch { return []; } }) : [];
  const eventsFile = path.join(folder, 'events.jsonl');
  const events = fs.existsSync(eventsFile) ? fs.readFileSync(eventsFile, 'utf8').split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try { const v = JSON.parse(line) as unknown; return isRecord(v) ? [v] : []; } catch { return []; }
  }) : [];
  return { frames, events };
}

type Input =
  | { t: number; kind: 'signals'; body: Json }
  | { t: number; kind: 'action'; action: GuidedAction; detail?: GuidedActionDetail };

const ACTIONS = new Set(['shutter', 'notShot', 'productPicked', 'choice', 'sizeConfirmed']);

/** The timeline: every recorded signals body and every recorded vendor action, in time order (a stable sort). */
export function timeline(rec: Recording): Input[] {
  const inputs: Input[] = [];
  for (const frame of rec.frames) {
    const t = ms(frame.t);
    if (t !== null && isRecord(frame.signals)) inputs.push({ t, kind: 'signals', body: frame.signals });
  }
  for (const e of rec.events) {
    const t = ms(e.t);
    if (t === null) continue;
    if (e.event === 'signals') inputs.push({ t, kind: 'signals', body: isRecord(e.signals) ? e.signals : e });
    else if (e.source === 'js' && e.event === 'action' && typeof e.action === 'string' && ACTIONS.has(e.action)) {
      const detail: GuidedActionDetail = {};
      if (typeof e.id === 'string') detail.id = e.id;
      if (isRecord(e.size)) detail.size = e.size as GuidedActionDetail['size'];
      inputs.push({ t, kind: 'action', action: e.action as GuidedAction, ...(detail.id || detail.size ? { detail } : {}) });
    }
  }
  return inputs.map((input, i) => ({ input, i })).sort((a, b) => a.input.t - b.input.t || a.i - b.i).map(({ input }) => input);
}

export type RecordingReport = {
  stills: number; fires: { auto: number; press: number }; failed: number; noveltyBlocks: number;
  /** Each photo's view, in order (null: nobody could tell). */
  views: (ViewSlot | null)[];
  /** The photos taken when the server's required views were first there; null when they never were. */
  stillsToRequired: number | null;
  /** The prompt keys shown, with how often. */
  prompts: Record<string, number>;
};

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); };

/** Replays a recording through the controller (start: the template and the form's answers, defaults a resumed-free run). */
export async function replayRecording(rec: Recording, start: Partial<GuidedStart> = {}): Promise<RecordingReport> {
  const stillEvents = rec.events.filter((e) => e.source === 'js' && e.event === 'still');
  const answers = new Map<string, Json>();
  for (const e of rec.events) {
    if (e.source === 'js' && e.event === 'ai_answer' && Array.isArray(e.stills) && typeof e.kind === 'string') answers.set(`${e.kind}:${(e.stills as number[]).join(',')}`, e);
  }
  const reply = <T>(kind: string, stills: number[]): Promise<{ answer: T; usd: number; ms: number }> => {
    const e = answers.get(`${kind}:${stills.join(',')}`);
    if (!e) return Promise.reject(new CaptureAiError('NOT_RECORDED', 0));
    if (e.ok !== true) return Promise.reject(new CaptureAiError(typeof e.code === 'string' ? e.code : 'UNKNOWN', 502));
    return Promise.resolve({ answer: e.answer as T, usd: typeof e.usd === 'number' ? e.usd : 0, ms: typeof e.ms === 'number' ? e.ms : 0 });
  };
  let now = 0;
  let stored = 0;
  const fires = { auto: 0, press: 0 };
  let failed = 0, noveltyBlocks = 0, stillsToRequired: number | null = null;
  const prompts: Record<string, number> = {};
  const record = (event: string, fields: Json) => {
    if (event === 'shutter') {
      if (fields.decision === 'auto' || fields.decision === 'press') fires[fields.decision] += 1;
      else if (fields.decision === 'novelty_block') noveltyBlocks += 1;
      else if (fields.decision === 'failed') failed += 1;
    } else if (event === 'prompt' && typeof fields.key === 'string') prompts[fields.key] = (prompts[fields.key] ?? 0) + 1;
  };
  const deps: GuidedControllerDeps = {
    // Keys as lines: the replay measures decisions, not words.
    t: (key) => key, hints: {}, now: () => now, setLine: () => undefined,
    capture: async () => {
      // The recorded still's result, in order (the host's own transform, turn, mask); a missing one is a stored still without them.
      const e = stillEvents[stored] ?? {};
      const index = typeof e.index === 'number' ? e.index : stored;
      stored += 1;
      const turn = isRecord(e.turn) ? e.turn : null;
      return { index, sharpness: typeof e.sharpness === 'number' ? e.sharpness : 300, mask: e.mask !== false,
        maskMargin: typeof e.maskMargin === 'number' ? e.maskMargin : 0.1, transform: Array.isArray(e.transform) ? e.transform : null,
        measuredSize: isRecord(e.measuredSize) ? e.measuredSize : null, turn } as never;
    },
    record,
    setTemplate: async () => true, setTurnMode: async () => true, setFrameLabel: async () => true,
    aiImage: async (index) => ({ uri: `still:${index}` }),
    recognise: (images) => reply<RecogniseAnswer>('recognise', images.map((i) => Number(i.uri.slice(6)))),
    guideAi: (image) => reply<GuideAnswer>('guide', [Number(image.uri.slice(6))]),
  };
  const controller = new GuidedController({ templateId: 'armchair' as ProductCaptureTemplateId, templateConfirmed: false, againstWall: false,
    bottomVisible: false, ...start }, deps);
  for (const input of timeline(rec)) {
    now = input.t;
    if (input.kind === 'signals') controller.onSignals(input.body);
    else controller.onAction(input.action, input.detail);
    await flush();
    if (stillsToRequired === null && missingPhotoSlots([...controller.taken]).length === 0) stillsToRequired = stored;
  }
  return { stills: stored, fires, failed, noveltyBlocks, views: [...controller.views.values()], stillsToRequired, prompts };
}

/** CLI through jest (`objectCaptureRecordingRun.test.ts`): `--recording <folder> [--template <id>] [--out <dir in the checkout>]`. */
export async function main(argv: string[]): Promise<RecordingReport> {
  const arg = (name: string) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const folder = arg('--recording');
  if (!folder) throw new Error('--recording <folder> is required');
  const template = arg('--template') as ProductCaptureTemplateId | undefined;
  const report = await replayRecording(readRecording(folder), template ? { templateId: template } : {});
  const out = arg('--out');
  if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`); }
  console.log(JSON.stringify(report, null, 2));
  return report;
}
