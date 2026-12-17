/**
 * OC-01c step A, spike only: the parts of the rescore mode that need no network and no key, so that they can be
 * tested in the ordinary unit run (`src/ai/capture-spike-rescore.spec.ts`). The rescore mode takes drafts that
 * earlier runs stored, builds them again with today's builder and has the referee score them with sub-scores.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REFEREE_V2_SCORES, type RefereeV2, type RefereeV2Score } from './spike-prompts';

/** How many referee calls one model gets: 1 to 5, 3 unless said otherwise. */
export function refereeCalls(raw: string | undefined): number {
  const value = Number(raw ?? '');
  return Number.isInteger(value) && value >= 1 && value <= 5 ? value : 3;
}

export interface Spread {
  /** One per call, in call order; null for a call that gave no usable answer. */
  values: (number | null)[];
  /** Over the usable answers; null when there is none. An even count takes the mean of the middle two. */
  median: number | null;
  min: number | null;
  max: number | null;
}

export function spread(values: readonly (number | null)[]): Spread {
  const usable = values.filter((value): value is number => value !== null).sort((a, b) => a - b);
  if (usable.length === 0) return { values: [...values], median: null, min: null, max: null };
  const middle = usable.length >> 1;
  const median = usable.length % 2 === 1 ? usable[middle]! : (usable[middle - 1]! + usable[middle]!) / 2;
  return { values: [...values], median, min: usable[0]!, max: usable[usable.length - 1]! };
}

/** The four scores of one model over its referee calls. */
export const scoreSpreads = (answers: readonly (RefereeV2 | null)[]): Record<RefereeV2Score, Spread> =>
  Object.fromEntries(REFEREE_V2_SCORES.map((name) => [name, spread(answers.map((answer) => answer?.[name] ?? null))])) as Record<RefereeV2Score, Spread>;

/** A spread as one table cell: `82 (78-85)`, or `82` when every call agreed. */
export const spreadCell = (s: Spread): string | null => (s.median === null ? null : s.min === s.max ? String(s.median) : `${s.median} (${s.min}-${s.max})`);

/** The sides a look's close-up can be of (the worker's `CLOSEUP_VIEWS`), and how many looks a product may have. */
export const LOOK_VIEWS = ['front', 'left', 'back'] as const;
export type LookView = (typeof LOOK_VIEWS)[number];
export const MAX_LOOKS = 8;

export interface LookRef {
  id: string;
  what: string;
  region: { view: LookView; x: { min: number; max: number }; y: { min: number; max: number } };
}

const isSpan = (value: unknown): value is { min: number; max: number } =>
  typeof value === 'object' && value !== null && Number.isFinite((value as { min?: unknown }).min) && Number.isFinite((value as { max?: unknown }).max);

/**
 * What the rescore needs of a product's `looks.json`: each look's id, its label and its region on the model. The
 * worker reads the same file strictly (`photo-model looks`, and `build --closeups` for the regions); this only refuses
 * what would make a wrong label or a wrong file name here.
 */
export function looksOf(json: unknown): LookRef[] {
  if (!Array.isArray(json) || json.length === 0 || json.length > MAX_LOOKS) throw new Error(`looks.json must be a list of 1 to ${MAX_LOOKS} looks`);
  const seen = new Set<string>();
  return json.map((item: unknown, index) => {
    const look = (typeof item === 'object' && item !== null ? item : {}) as { id?: unknown; what?: unknown; region?: { view?: unknown; x?: unknown; y?: unknown } };
    if (typeof look.id !== 'string' || !/^[a-z0-9_-]{1,24}$/.test(look.id) || seen.has(look.id)) throw new Error(`looks.json: look ${index} has no usable id, or one that is used twice`);
    seen.add(look.id);
    if (typeof look.what !== 'string' || look.what.trim() === '' || look.what.length > 160) throw new Error(`looks.json: look "${look.id}" needs a short text in "what"`);
    const region = look.region;
    const view = LOOK_VIEWS.find((side) => side === region?.view);
    if (!region || !view || !isSpan(region.x) || !isSpan(region.y)) throw new Error(`looks.json: look "${look.id}" needs a front, left or back region with x and y ranges`);
    return { id: look.id, what: look.what.trim(), region: { view, x: { min: region.x.min, max: region.x.max }, y: { min: region.y.min, max: region.y.max } } };
  });
}

/** The `--closeups` list of the worker's `build`: one render per look, under the look's id. */
export const closeupsOfLooks = (looks: readonly LookRef[]) => looks.map((look) => ({ id: look.id, view: look.region.view, x: look.region.x, y: look.region.y }));

export interface SourceCell { sourceRun: string; product: string; model: string }

export const RUN_ID = /^[a-z0-9_-]{1,40}$/;

/**
 * The cells of earlier runs that can be scored again: every `<spike>/<sourceRun>/<product>/<model>/done.json`, for the
 * given products and, when `models` is given, those models. Folders that are not a builder's cell (`_anchors`, a
 * rescore run's own `rescore`, an experiment run's own `experiment`) are passed over. Runs keep the order they were
 * asked in.
 */
export function sourceCells(spikeDir: string, sourceRuns: readonly string[], products: readonly string[], models: readonly string[] | null): SourceCell[] {
  const cells: SourceCell[] = [];
  for (const sourceRun of sourceRuns) {
    if (!RUN_ID.test(sourceRun)) continue;
    for (const product of [...products].sort()) {
      const dir = join(spikeDir, sourceRun, product);
      if (!existsSync(dir)) continue;
      for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name === 'rescore' || entry.name === 'experiment') continue;
        if (models && !models.includes(entry.name)) continue;
        if (existsSync(join(dir, entry.name, 'done.json'))) cells.push({ sourceRun, product, model: entry.name });
      }
    }
  }
  return cells;
}

/** The ledger's cell name of one rescored cell: its spend is counted apart from the builder's own cell. */
export const rescoreCellName = (cell: Pick<SourceCell, 'sourceRun' | 'model'>): string => `rescore/${cell.sourceRun}/${cell.model}`;

/** A hash of named values (in the order given) and of the photos, each photo by its own hash. */
export function hashInputs(fields: Readonly<Record<string, unknown>>, photos: readonly Buffer[]): string {
  const hash = createHash('sha256');
  hash.update(JSON.stringify(fields));
  for (const photo of photos) hash.update(createHash('sha256').update(photo).digest());
  return hash.digest('hex').slice(0, 24);
}

/** A hash of everything that decides what a stored referee answer means. Renders are left out: they are not bit-stable. */
export function inputsHash(parts: { referee: string; effort: string; task: string; schema: unknown; looks: string; draft: string; surface: string; photos: readonly Buffer[] }): string {
  const { photos, ...rest } = parts;
  return hashInputs(rest, photos);
}

/** The sources that are newer than what was built from them (`builtMs` null: nothing was built). */
export function newerThan(sources: readonly { path: string; mtimeMs: number }[], builtMs: number | null): string[] {
  if (builtMs === null) return sources.map((source) => source.path);
  return sources.filter((source) => source.mtimeMs > builtMs).map((source) => source.path);
}

/**
 * Why the scene engine must be built before a run, or null when its build is current. The worker and these prompts
 * read the blueprint code from `packages/scene-engine/dist`: with sources newer than that, a run would build and
 * describe something other than the code says, and its paid answers would be void.
 */
export function sceneEngineStale(repo: string): string | null {
  const sourceDir = join(repo, 'packages', 'scene-engine', 'src', 'blueprint');
  const built = join(repo, 'packages', 'scene-engine', 'dist', 'blueprint.js');
  const fix = 'run `pnpm --filter @keyif/scene-engine build` first';
  if (!existsSync(sourceDir)) return `preflight: ${relative(repo, sourceDir)} is missing`;
  const sources = (readdirSync(sourceDir, { recursive: true }) as string[])
    .map((name) => join(sourceDir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => ({ path: relative(repo, path), mtimeMs: statSync(path).mtimeMs }));
  if (!existsSync(built)) return `preflight: ${relative(repo, built)} does not exist: ${fix}`;
  const newer = newerThan(sources, statSync(built).mtimeMs);
  if (newer.length === 0) return null;
  return `preflight: ${newer.length} file(s) under ${relative(repo, sourceDir)} are newer than ${relative(repo, built)} (${newer.slice(0, 3).join(', ')}${newer.length > 3 ? ', ...' : ''}): ${fix}`;
}
