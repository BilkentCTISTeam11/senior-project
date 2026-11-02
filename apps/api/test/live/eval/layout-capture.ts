import { hasImportance, type FixtureDims, type LayoutInput, type LayoutRequest, type LayoutResult, type ProductDims } from '@keyif/scene-engine';
import { SceneDocumentSchema } from '@keyif/scene-schema';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProposalCore } from '../../../src/ai/propose/propose.types';
import type { CellResult } from './cell-types';
import type { RenderNames, RenderProduct } from './render-proposal';
import { readCells } from './spend';

/**
 * AI-07 E9a: the layout capture of an eval cell, so a solver change can be measured offline at $0 (spec section 5 E9a, review
 * R12). The pipeline only hands the chosen solve to its optional `observe.layout` port; this module (eval only, never imported by
 * `src/`) serialises it, writes it under `out/<runId>/layout-inputs/` and loads it back for `layout-replay.ts`. The briefs are the
 * synthetic eval briefs, the products the committed fixture catalogue: no user data.
 */
export const LAYOUT_CAPTURE_VERSION = 2;
/**
 * The capture versions `loadCorpus` reads. AI-07 E10a1: version 2 captures carry the requests' optional `priority` / `essential`
 * (the capture serialises `requests` as they are); version 1 captures predate them. One corpus never mixes versions.
 */
export const LAYOUT_CAPTURE_VERSIONS: readonly number[] = [1, 2];
export type LayoutCaptureVersion = 1 | 2;
export const LAYOUT_INPUTS_DIR = 'layout-inputs';
export const MANIFEST_FILE = 'manifest.json';

/** `LayoutInput` with its two `Map`s as id-sorted entry arrays; every `ProductDims`/`FixtureDims` field is kept (heightMap, recess, support). */
export type SerialisedLayoutInput = Omit<LayoutInput, 'products' | 'fixtures'> & {
  products: [string, ProductDims][];
  fixtures: [string, FixtureDims][];
};

/** What `renderProposalText` needs besides the scene: the core without the solver's part of the scene, and the names. */
export interface CapturedProposal {
  /** The proposal core with `scene.items` emptied and `scene.curtainRails` removed: both come from the solve being rendered. */
  core: ProposalCore;
  /** Solver request id to its slot and category (from the core's slots and unplaced list). */
  requestSlots: Record<string, { slotId: string; category: string }>;
  names: { brief: string; roomName: string; products: [string, RenderProduct][] };
}

export interface LayoutCaptureFile {
  version: LayoutCaptureVersion;
  cellKey: string;
  configHash: string;
  briefId: string;
  templateKey: string;
  repeat: number;
  split: string;
  /** Wall time of the captured `layout.run` inside the pipeline (ms). */
  solveMs: number;
  input: SerialisedLayoutInput;
  result: LayoutResult;
  /** Null when the cell produced no proposal (a failure after the solve). */
  proposal: CapturedProposal | null;
}

export interface CorpusManifest {
  version: LayoutCaptureVersion;
  runId: string;
  configHash: string;
  headSha: string;
  diffHash: string;
  renderVersion: string;
  catalogueHash: string;
  /** Captures of cells in `cells.jsonl` (the corpus) and their bytes; files of cells not in it are orphans and never loaded. */
  count: number;
  bytes: number;
  orphans: number;
  /**
   * AI-07 E10a1: whether the corpus inputs carry importance (`captured`: some capture has a request with `priority` or
   * `essential`) or not (`none`). A version 1 manifest has no such field and is read as `none` by `loadCorpus`.
   */
  importance: 'captured' | 'none';
}

const byKey = <T>(entries: Iterable<[string, T]>): [string, T][] => [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** A detached JSON copy (no shared references with the live pipeline objects). */
export function serialiseLayoutInput(input: LayoutInput): SerialisedLayoutInput {
  const { products, fixtures, ...rest } = input;
  return JSON.parse(JSON.stringify({ ...rest, products: byKey(products), fixtures: byKey(fixtures) })) as SerialisedLayoutInput;
}

export function deserialiseLayoutInput(input: SerialisedLayoutInput): LayoutInput {
  return { ...input, products: new Map(input.products), fixtures: new Map(input.fixtures) };
}

/** Request id to slot and category: placed ids from the slots, the rest from the unplaced list. */
export function requestSlotsOf(core: ProposalCore): CapturedProposal['requestSlots'] {
  const out: CapturedProposal['requestSlots'] = {};
  for (const s of core.slots) for (const id of s.itemIds) out[id] = { slotId: s.slotId, category: s.category };
  for (const u of core.unplaced) if (u.itemId && !out[u.itemId]) out[u.itemId] = { slotId: u.slotId, category: u.category };
  return out;
}

export function proposalShell(core: ProposalCore): ProposalCore {
  const { curtainRails: _rails, ...scene } = core.scene;
  return JSON.parse(JSON.stringify({ ...core, scene: { ...scene, items: [] } })) as ProposalCore;
}

export function capturedProposal(core: ProposalCore, names: RenderNames): CapturedProposal {
  return {
    core: proposalShell(core), requestSlots: requestSlotsOf(core),
    names: { brief: names.brief, roomName: names.roomName, products: byKey(names.products) },
  };
}

export const renderNamesOf = (p: CapturedProposal): RenderNames => ({ brief: p.names.brief, roomName: p.names.roomName, products: new Map(p.names.products) });

/**
 * The proposal core as the pipeline would have built it around `arm` instead of the captured solve (for the judge renders of
 * both replay arms, R13): the arm's items and rails in the captured finishes, slot item ids and statuses, the solver's unplaced
 * entries swapped, the object total moved by the placed-count change times the unit price, unlit fixtures. Warnings and the cost
 * summary stay the captured ones (the render shows neither). With `arm` = the captured result this reproduces the core exactly.
 */
export function rebuildCore(
  p: CapturedProposal, input: Pick<LayoutInput, 'fixtures'> & { requests: readonly LayoutRequest[] }, captured: LayoutResult, arm: LayoutResult,
): ProposalCore {
  const shell = p.core;
  const placed = new Set(arm.placed.map((i) => i.id));
  const fixtureItems = arm.scene.items.filter((i) => (input.fixtures.get(i.productId)?.fixtureType ?? 'NONE') !== 'NONE');
  const first = fixtureItems.find((i) => i.anchor === 'CEILING') ?? fixtureItems[0];
  // As `composeFinishes`: the first placed fixture, else the solved scene's own (pre-compose) fixture id while that item is present.
  const before = arm.scene.lighting.fixtureItemId;
  const keep = before && arm.scene.items.some((i) => i.id === before) ? before : null;
  const scene = SceneDocumentSchema.parse({
    ...shell.scene, items: arm.scene.items, ...(arm.scene.curtainRails ? { curtainRails: arm.scene.curtainRails } : {}),
    lighting: { ...shell.scene.lighting, fixtureItemId: first?.id ?? keep },
  });
  let totalDelta = 0;
  const slots = shell.slots.map((s) => {
    if (s.productId === null || (s.status !== 'PLACED' && s.status !== 'UNPLACED')) return s;
    // Request order is the pipeline's instance order (`translate` iterates the instances). A moved item (PLACE_ONLY) carries slot
    // id `moved`, which no slot has, so it never joins a slot here either; the eval runs FULL_ROOM only.
    const itemIds = input.requests.map((r) => r.itemId).filter((id) => p.requestSlots[id]?.slotId === s.slotId && placed.has(id));
    const before = input.requests.filter((r) => p.requestSlots[r.itemId]?.slotId === s.slotId && captured.placed.some((i) => i.id === r.itemId)).length;
    totalDelta += (itemIds.length - before) * (s.unitPrice ?? 0);
    return { ...s, status: itemIds.length > 0 ? ('PLACED' as const) : ('UNPLACED' as const), itemIds };
  });
  const solverUnplaced = new Set(captured.unplaced.map((u) => u.itemId));
  const unplaced: ProposalCore['unplaced'] = [
    ...shell.unplaced.filter((u) => !(u.itemId && solverUnplaced.has(u.itemId))),
    ...arm.unplaced.flatMap((u) => {
      const slot = p.requestSlots[u.itemId];
      return slot ? [{ slotId: slot.slotId, itemId: u.itemId, category: slot.category, reason: u.reason, issueCodes: u.issueCodes }] : [];
    }),
  ];
  const proposalTotal = shell.band!.proposalTotal + totalDelta;
  return {
    ...shell, scene, aiItemIds: scene.items.filter((i) => placed.has(i.id)).map((i) => i.id), slots, unplaced,
    band: { ...shell.band!, proposalTotal, belowMin: proposalTotal < shell.band!.min }, unlitFixtureItemIds: [...arm.unlitFixtureItemIds],
  };
}

/** Temp file plus rename in the same directory: a reader never sees a half-written capture, a crash leaves only a `.tmp-` file. */
export function writeJsonAtomic(file: string, value: unknown): number {
  const text = JSON.stringify(value);
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
  return Buffer.byteLength(text);
}

export function writeCapture(runDirectory: string, capture: LayoutCaptureFile): void {
  const dir = join(runDirectory, LAYOUT_INPUTS_DIR);
  mkdirSync(dir, { recursive: true });
  writeJsonAtomic(join(dir, `${capture.cellKey}.json`), capture);
}

/** M2 (review): a re-run cell must never inherit an earlier capture, so the harness removes it before running the cell. */
export function removeCapture(runDirectory: string, cellKey: string): void {
  rmSync(join(runDirectory, LAYOUT_INPUTS_DIR, `${cellKey}.json`), { force: true });
}

/** A capture belongs to a cell only when the cell reports a layout and both describe the same solve. */
export function captureMatchesCell(capture: Pick<LayoutCaptureFile, 'cellKey' | 'solveMs' | 'input' | 'result'>, cell: CellResult): boolean {
  return !!cell.layout && capture.cellKey === cell.cellKey && cell.layout.solveMs === capture.solveMs
    && cell.layout.requests === capture.input.requests.length && cell.layout.placed === capture.result.placed.length;
}

const captureFiles = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json') && f !== MANIFEST_FILE).sort() : [];

/** Written once at the end of a capture run: counts only the captures of cells in `cells.jsonl`. */
export function writeManifest(
  runDirectory: string, meta: Omit<CorpusManifest, 'version' | 'count' | 'bytes' | 'orphans' | 'importance'>,
): CorpusManifest {
  const dir = join(runDirectory, LAYOUT_INPUTS_DIR);
  mkdirSync(dir, { recursive: true });
  const cells = new Map(readCells(join(runDirectory, 'cells.jsonl')).map((c) => [c.cellKey, c]));
  let count = 0, bytes = 0, orphans = 0, important = false;
  for (const file of captureFiles(dir)) {
    const cell = cells.get(file.replace(/\.json$/, ''));
    if (!cell) { orphans++; continue; }
    const capture = JSON.parse(readFileSync(join(dir, file), 'utf8')) as LayoutCaptureFile;
    if (!captureMatchesCell(capture, cell)) { orphans++; continue; }
    count++;
    bytes += statSync(join(dir, file)).size;
    important ||= hasImportance(capture.input);
  }
  const manifest: CorpusManifest = {
    version: LAYOUT_CAPTURE_VERSION, ...meta, count, bytes, orphans, importance: important ? 'captured' : 'none',
  };
  writeJsonAtomic(join(dir, MANIFEST_FILE), manifest);
  return manifest;
}

export interface CorpusEntry { runId: string; cell: CellResult; capture: LayoutCaptureFile }
export interface Corpus { manifests: CorpusManifest[]; entries: CorpusEntry[]; orphans: number; missing: string[] }

/**
 * The fields every manifest of one corpus must share: the capture version (AI-07 E10a1: v1 and v2 never mix), the code state, the
 * renderer and the catalogue.
 */
const SAME = ['version', 'headSha', 'diffHash', 'renderVersion', 'catalogueHash'] as const;

/**
 * Loads the corpus of one or more capture runs (for example the core matrix and the hard probes). Only captures of cells in that
 * run's `cells.jsonl` that agree with the cell's own `layout` are used (a resumed run can leave orphans or stale files); a cell
 * that reports a layout but has no matching capture is listed as missing. Throws on a missing manifest, a repeated run id, a
 * manifest of another run, an unknown version, a capture of another version or config than its manifest, loaded captures that
 * differ from the manifest's count or bytes, or runs of different capture versions or code states. Mixing needs one HEAD: run the core and the hard capture runs on the same commit (L7).
 */
export function loadCorpus(runs: readonly { runId: string; dir: string }[]): Corpus {
  const manifests: CorpusManifest[] = [];
  const entries: CorpusEntry[] = [];
  let orphans = 0;
  const missing: string[] = [];
  const seenRuns = new Set<string>();
  for (const { runId, dir } of runs) {
    if (seenRuns.has(runId)) throw new Error(`layout replay: run ${runId} given twice`);
    seenRuns.add(runId);
    const inputs = join(dir, LAYOUT_INPUTS_DIR);
    const file = join(inputs, MANIFEST_FILE);
    if (!existsSync(file)) throw new Error(`layout replay: run ${runId} has no ${LAYOUT_INPUTS_DIR}/${MANIFEST_FILE}`);
    const read = JSON.parse(readFileSync(file, 'utf8')) as Omit<CorpusManifest, 'importance'> & { importance?: CorpusManifest['importance'] };
    if (!LAYOUT_CAPTURE_VERSIONS.includes(read.version)) throw new Error(`layout replay: run ${runId} manifest version ${read.version}`);
    // A version 1 manifest predates the importance fields.
    const manifest: CorpusManifest = { ...read, importance: read.version === 1 ? 'none' : read.importance ?? 'none' };
    if (manifest.runId !== runId) throw new Error(`layout replay: the manifest in ${runId} belongs to run ${manifest.runId}`);
    const first = manifests[0];
    for (const key of SAME) {
      if (first && first[key] !== manifest[key]) throw new Error(`layout replay: refusing to mix manifests (${key} of ${runId} differs from ${first.runId})`);
    }
    manifests.push(manifest);
    const cells = readCells(join(dir, 'cells.jsonl'));
    const byCell = new Map(cells.map((c) => [c.cellKey, c]));
    const present = new Set<string>();
    let bytes = 0, important = false;
    for (const name of captureFiles(inputs)) {
      const key = name.replace(/\.json$/, '');
      const cell = byCell.get(key);
      if (!cell) { orphans++; continue; }
      const text = readFileSync(join(inputs, name), 'utf8');
      const capture = JSON.parse(text) as LayoutCaptureFile;
      if (capture.version !== manifest.version) {
        throw new Error(`layout replay: capture ${key.slice(0, 12)} of ${runId} is version ${capture.version}, its manifest version ${manifest.version}`);
      }
      if (capture.cellKey !== key || capture.configHash !== manifest.configHash) {
        throw new Error(`layout replay: capture ${key.slice(0, 12)} of ${runId} does not belong to its manifest`);
      }
      if (!captureMatchesCell(capture, cell)) { orphans++; continue; }
      present.add(key);
      bytes += Buffer.byteLength(text);
      important ||= hasImportance(capture.input);
      entries.push({ runId, cell, capture });
    }
    if (present.size !== manifest.count || bytes !== manifest.bytes) {
      throw new Error(`layout replay: run ${runId} has ${present.size} captures (${bytes} bytes), its manifest ${manifest.count} (${manifest.bytes} bytes)`);
    }
    // E10a1 review finding 4: the importance label must describe the loaded captures (a hand-edited or stale manifest is refused).
    const derived = important ? 'captured' : 'none';
    if (manifest.importance !== derived) throw new Error(`layout replay: run ${runId} manifest importance ${manifest.importance}, its captures ${derived}`);
    for (const c of cells) if (c.layout && !present.has(c.cellKey)) missing.push(c.cellKey);
  }
  return { manifests, entries, orphans, missing };
}
