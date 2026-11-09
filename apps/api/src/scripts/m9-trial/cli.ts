import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  RoomDocumentSchema,
  SCENE_CAPABILITIES_HEADER,
  SceneDocumentSchema,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { OPENING_PRODUCT_TOLERANCE, type KitchenFromScanResult } from '@keyif/scene-engine';
import {
  DEFAULT_LINE_SLUG,
  annotateKitchen,
  applyKitchen,
  kitchenLabels,
  loadKitchenCatalog,
  type ApiLike,
  type KitchenCatalog,
} from './kitchen';
import {
  DEFAULT_DOOR_STYLE,
  DEFAULT_WINDOW_STYLE,
  bindDoors,
  bindWindows,
  floorChoice,
  loadDoorProducts,
  loadWindowProducts,
  loadSurfaceBySlug,
  suggestFloors,
  withFloor,
  type DoorProduct,
  type DoorRow,
  type WindowRow,
  type FloorChoice,
  type FloorSuggestion,
} from './finishes';
import {
  CURTAIN_OVER_DOOR_REASON,
  blockedObjects,
  buildTrialScene,
  validateTrialScene,
  type TrialBuild,
  type TrialPlan,
  type TrialProduct,
  type TrialRow,
  type TrialValidation,
} from './trial-scene';

/**
 * M9-1e part 2: writes a COPY of the owner's design with the A-B-C trial choices applied, so it can be opened in the real
 * editor on the phone. The original design is never written.
 *
 *   dry run (default, writes only local report files):
 *     tsx src/scripts/m9-trial/cli.ts --env <file with M9_TEST_EMAIL / M9_TEST_PASSWORD> [--plan plan.json] [--design <id>]
 *   apply (duplicate + PUT the new scene to the copy):
 *     tsx src/scripts/m9-trial/cli.ts --env <file> --apply
 *   undo (soft-deletes a copy this tool made; refuses any other design):
 *     tsx src/scripts/m9-trial/cli.ts --env <file> --undo <designId>
 *
 * Options: --api <base> (default http://127.0.0.1:3500/api/v1; a non-loopback host needs --allow-remote-api),
 * --web <editor base> (default http://ulass-macbook-pro.local:5573), --room <id>, --design <id>, --plan <plan.json>,
 * --out <dir>, --exclude <id8,id8,..>, --no-server-check, --kitchen (kitchenFromScan runs for the kitchen boxes),
 * --line <slug> (default renoda-standart),
 * --doors (a catalogue door product on every DOOR opening it fits within 5 cm; --door-style <slug substring, default
 * amerikan-panel>, --door-tolerance <cm>, --balcony-door-style <slug substring, e.g. beyaz> also offers the balcony doors),
 * --windows (a catalogue window product on every WINDOW opening it fits within 5 cm; --window-style <slug substring, default
 * beyaz>, --window-tolerance <cm>), --floor <surface product slug> (+ --floor-variant <name substring>) sets the floor
 * the way the editor's catalogue picker does; a list of the local parke products by lightness is printed with --floor-suggest.
 * Every copy this tool creates is recorded in ~/m9-match-data/trial/<room>/build/created.jsonl; `--undo` only deletes
 * designs listed there (and named "M9 deneme A-B-C ..."). The password and the tokens are never printed or written.
 */

const DEFAULT_ROOM = '01a1bd1f-31d3-76d8-94fb-78ed70fbce5f';
const DEFAULT_DESIGN = '01a1bd1f-3287-7098-85ba-d2244740234a';
export const NAME_PREFIX = 'M9 deneme A-B-C';
// What the web editor declares on every design write (apps/web/src/editor/editor.api.ts SUPPORTED_SCENE_CAPABILITIES);
// custom-furniture-v1 and v2 are the ones a kitchen run needs (v2 for run.worktop).
const CAPABILITIES = [
  'custom-furniture-v1',
  'custom-furniture-v2',
  'modular-v1',
  'recess-ceiling-v1',
];

export interface CliArgs {
  mode: 'dry-run' | 'apply' | 'undo';
  envFile: string;
  api: string;
  allowRemoteApi: boolean;
  web: string;
  roomId: string;
  designId: string;
  planPath: string;
  ledgerPath: string;
  outDir: string | null;
  exclude: Set<string>;
  serverCheck: boolean;
  kitchen: boolean;
  line: string;
  doors: boolean;
  doorStyle: string;
  /** Metres. */
  doorTolerance: number;
  /** Slug substring of the balcony door products also offered to `--doors`; null = off. */
  balconyDoorStyle: string | null;
  windows: boolean;
  windowStyle: string;
  /** Metres. */
  windowTolerance: number;
  floor: string | null;
  floorVariant: string | null;
  floorSuggest: boolean;
  undoId?: string;
}

export class UsageError extends Error {}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/;

export function parseArgs(argv: readonly string[], home = homedir()): CliArgs {
  const args = argv[0] === '--' ? argv.slice(1) : argv;
  const out: CliArgs = {
    mode: 'dry-run',
    envFile: '',
    api: 'http://127.0.0.1:3500/api/v1',
    allowRemoteApi: false,
    web: 'http://ulass-macbook-pro.local:5573',
    roomId: DEFAULT_ROOM,
    designId: DEFAULT_DESIGN,
    planPath: '',
    ledgerPath: '',
    outDir: null,
    exclude: new Set(),
    serverCheck: true,
    kitchen: false,
    line: DEFAULT_LINE_SLUG,
    doors: false,
    doorStyle: DEFAULT_DOOR_STYLE,
    doorTolerance: OPENING_PRODUCT_TOLERANCE,
    balconyDoorStyle: null,
    windows: false,
    windowStyle: DEFAULT_WINDOW_STYLE,
    windowTolerance: OPENING_PRODUCT_TOLERANCE,
    floor: null,
    floorVariant: null,
    floorSuggest: false,
  };
  let planGiven = false;
  let applyFlag = false;
  const value = (flag: string, i: number): string => {
    const v = args[i];
    if (!v || v.startsWith('--')) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    switch (a) {
      case '--env':
        out.envFile = value(a, ++i);
        break;
      case '--api':
        out.api = value(a, ++i).replace(/\/+$/, '');
        break;
      case '--allow-remote-api':
        out.allowRemoteApi = true;
        break;
      case '--web':
        out.web = value(a, ++i).replace(/\/+$/, '');
        break;
      case '--room':
        out.roomId = value(a, ++i);
        break;
      case '--design':
        out.designId = value(a, ++i);
        break;
      case '--plan':
        out.planPath = value(a, ++i);
        planGiven = true;
        break;
      case '--out':
        out.outDir = value(a, ++i);
        break;
      case '--line':
        out.line = value(a, ++i);
        break;
      case '--exclude':
        value(a, ++i)
          .split(',')
          .filter(Boolean)
          .forEach((id) => out.exclude.add(id.trim()));
        break;
      case '--apply':
        applyFlag = true;
        out.mode = 'apply';
        break;
      case '--undo':
        out.undoId = value(a, ++i);
        out.mode = 'undo';
        break;
      case '--no-server-check':
        out.serverCheck = false;
        break;
      case '--kitchen':
        out.kitchen = true;
        break;
      case '--doors':
        out.doors = true;
        break;
      case '--door-style':
        out.doorStyle = value(a, ++i).toLowerCase();
        break;
      case '--door-tolerance': {
        const cm = Number(value(a, ++i));
        if (!Number.isFinite(cm) || cm < 0 || cm > 50)
          throw new UsageError('--door-tolerance is a number of centimetres, 0 to 50');
        out.doorTolerance = cm / 100;
        break;
      }
      case '--balcony-door-style':
        out.balconyDoorStyle = value(a, ++i).toLowerCase();
        break;
      case '--windows':
        out.windows = true;
        break;
      case '--window-style':
        out.windowStyle = value(a, ++i).toLowerCase();
        break;
      case '--window-tolerance': {
        const cm = Number(value(a, ++i));
        if (!Number.isFinite(cm) || cm < 0 || cm > 50)
          throw new UsageError('--window-tolerance is a number of centimetres, 0 to 50');
        out.windowTolerance = cm / 100;
        break;
      }
      case '--floor':
        out.floor = value(a, ++i);
        break;
      case '--floor-variant':
        out.floorVariant = value(a, ++i);
        break;
      case '--floor-suggest':
        out.floorSuggest = true;
        break;
      default:
        throw new UsageError(`unknown argument ${a}`);
    }
  }
  if (!out.envFile) throw new UsageError('--env <file> is required');
  if (out.floorVariant && !out.floor) throw new UsageError('--floor-variant needs --floor <slug>');
  if (applyFlag && out.undoId) throw new UsageError('--apply and --undo are exclusive');
  let host: string;
  try {
    host = new URL(out.api).hostname;
  } catch {
    throw new UsageError(`--api is not a URL: ${out.api}`);
  }
  if (!LOOPBACK.test(host) && !out.allowRemoteApi)
    throw new UsageError(
      `--api host "${host}" is not loopback; the test account's password would be sent there. Pass --allow-remote-api to allow it.`,
    );
  const roomDir = join(home, 'm9-match-data', 'trial', out.roomId);
  if (!planGiven) out.planPath = join(roomDir, 'plan.json');
  out.ledgerPath = join(roomDir, 'build', 'created.jsonl');
  return out;
}

/** KEY=VALUE lines; quotes stripped; no expansion, no export. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    let v = line.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))
      v = v.slice(1, -1);
    out[
      line
        .slice(0, eq)
        .replace(/^export\s+/, '')
        .trim()
    ] = v;
  }
  return out;
}

// ---------------------------------------------------------------- HTTP (secrets never leave this closure)

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(`${status} ${code}: ${message}`);
  }
}

function client(base: string) {
  let token = '';
  async function call<T>(
    method: string,
    path: string,
    opts: { body?: unknown; anonymous?: boolean; capabilities?: boolean } = {},
  ): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
    if (!opts.anonymous && token) headers.Authorization = `Bearer ${token}`;
    if (opts.capabilities) headers[SCENE_CAPABILITIES_HEADER] = CAPABILITIES.join(',');
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!res.ok) {
      const e = (json ?? {}) as { code?: string; message?: string; details?: unknown };
      throw new ApiError(
        res.status,
        e.code ?? 'HTTP',
        String(e.message ?? res.statusText).slice(0, 300),
        e.details,
      );
    }
    return json as T;
  }
  return {
    call,
    async login(email: string, password: string): Promise<void> {
      const tokens = await call<{ accessToken: string }>('POST', '/auth/login', {
        body: { email, password },
        anonymous: true,
      });
      token = tokens.accessToken;
    },
  };
}

// ---------------------------------------------------------------- the ledger of created copies

export interface LedgerEntry {
  id: string;
  name: string;
  sourceDesignId: string;
  api: string;
  createdAt: string;
}

export interface Ledger {
  has(id: string): Promise<boolean>;
  add(entry: LedgerEntry): Promise<void>;
}

/** JSON lines in `created.jsonl`; an unreadable file counts as empty (so undo refuses rather than guesses). */
export function fileLedger(path: string): Ledger {
  const read = async (): Promise<LedgerEntry[]> => {
    try {
      return (await readFile(path, 'utf8'))
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line) as LedgerEntry];
          } catch {
            return [];
          }
        });
    } catch {
      return [];
    }
  };
  return {
    has: async (id) => (await read()).some((e) => e.id === id),
    add: async (entry) => {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      await appendFile(path, JSON.stringify(entry) + '\n', { mode: 0o600 });
    },
  };
}

// ---------------------------------------------------------------- reads

export interface ServerIssue {
  severity: 'BLOCK' | 'WARNING';
  code: string;
  itemIds: string[];
  message?: string;
}

export interface DesignRead {
  id: string;
  roomId: string;
  name: string;
  version: number;
  scene: unknown;
}

async function loadSource(api: ApiLike, args: CliArgs) {
  const design = await api.call<DesignRead>('GET', `/designs/${args.designId}`);
  if (design.roomId !== args.roomId)
    throw new Error(`design ${args.designId} belongs to room ${design.roomId}, not ${args.roomId}`);
  const roomView = await api.call<{ id: string; document: unknown }>(
    'GET',
    `/rooms/${args.roomId}`,
  );
  const room: RoomDocument = RoomDocumentSchema.parse(roomView.document);
  const scene: SceneDocument = SceneDocumentSchema.parse(design.scene);
  return { design, room, scene };
}

async function loadProducts(api: ApiLike, plan: TrialPlan): Promise<Map<string, TrialProduct>> {
  const ids = [
    ...new Set(
      plan.groups.flatMap((g) =>
        g.b_decision === 'benzer' && g.candidates[0] ? [g.candidates[0].product_id] : [],
      ),
    ),
  ];
  const out = new Map<string, TrialProduct>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const rows = await api.call<TrialProduct[]>(
      'GET',
      `/products/batch?ids=${encodeURIComponent(chunk.join(','))}`,
      { anonymous: true },
    );
    // The editor swaps in the lighter mobile derivative for every device tier; the trial shows what the phone loads.
    for (const p of rows) {
      const asset = p.asset as
        (TrialProduct['asset'] & { mobileGlbUrl?: string | null }) | null | undefined;
      out.set(
        p.id,
        asset ? { ...p, asset: { ...asset, glbUrl: asset.mobileGlbUrl ?? asset.glbUrl } } : p,
      );
    }
  }
  return out;
}

// ---------------------------------------------------------------- build + validate + drop-BLOCK loop

export type ServerCheck =
  { ok: boolean; blocks: ServerIssue[]; warnings: ServerIssue[] } | { error: string } | null;

export interface BuildOutcome {
  build: TrialBuild;
  validation: TrialValidation;
  serverCheck: ServerCheck;
  /** object id -> reason, the replacements the validators refused. */
  dropped: Map<string, string>;
  kitchen: KitchenFromScanResult | null;
  /** One row per DOOR opening when `--doors` ran. */
  doors: DoorRow[] | null;
  /** One row per WINDOW opening when `--windows` ran. */
  windows: WindowRow[] | null;
}

/** `--doors` / `--windows` / `--floor` inputs, loaded once (the round loop re-applies them to each rebuilt scene). */
export interface FinishInputs {
  doors?: { products: readonly DoorProduct[]; style: string; tolerance: number; balconyStyle?: string };
  windows?: { products: readonly DoorProduct[]; style: string; tolerance: number };
  floor?: FloorChoice;
}

/**
 * Build, validate (local engine + the API's read-only `check`) and take out the replacements behind BLOCKs, until none is
 * left: a save with a BLOCK is a 400. Per round only the lower-scoring of two colliding replacements goes. A BLOCK that
 * names no replacement of ours (a kitchen module, for instance) cannot be fixed here: the loop ends and apply refuses.
 */
export async function buildWithBlockLoop(
  api: ApiLike,
  input: {
    designId: string;
    room: RoomDocument;
    scene: SceneDocument;
    plan: TrialPlan;
    products: ReadonlyMap<string, TrialProduct>;
    exclude: ReadonlySet<string>;
    serverCheck: boolean;
    kitchen?: { catalog: KitchenCatalog; labels: ReadonlyMap<string, string> };
    finishes?: FinishInputs;
    maxRounds?: number;
  },
): Promise<BuildOutcome> {
  const { room, scene, plan, products } = input;
  const dropped = new Map<string, string>();
  const maxRounds = input.maxRounds ?? 12;
  for (let round = 0; ; round++) {
    let build = buildTrialScene({
      room,
      scene,
      plan,
      products,
      options: { exclude: input.exclude, drop: dropped },
    });
    let kitchen: KitchenFromScanResult | null = null;
    if (input.kitchen) {
      const applied = applyKitchen(
        build.scene,
        room,
        input.kitchen.labels,
        input.kitchen.catalog,
        products,
      );
      build = { ...build, scene: applied.scene };
      annotateKitchen(build.rows, applied.result);
      kitchen = applied.result;
    }
    let doors: DoorRow[] | null = null;
    if (input.finishes?.doors) {
      const bound = bindDoors(room, build.scene, input.finishes.doors.products, {
        style: input.finishes.doors.style,
        tolerance: input.finishes.doors.tolerance,
        ...(input.finishes.doors.balconyStyle ? { balconyStyle: input.finishes.doors.balconyStyle } : {}),
      });
      build = { ...build, scene: bound.scene };
      doors = bound.rows;
    }
    let windows: WindowRow[] | null = null;
    if (input.finishes?.windows) {
      const bound = bindWindows(room, build.scene, input.finishes.windows.products, {
        style: input.finishes.windows.style,
        tolerance: input.finishes.windows.tolerance,
      });
      build = { ...build, scene: bound.scene };
      windows = bound.rows;
    }
    if (input.finishes?.floor) build = { ...build, scene: withFloor(build.scene, input.finishes.floor.ref) };
    const validation = validateTrialScene(
      room,
      build.scene,
      products,
      input.kitchen
        ? { dims: input.kitchen.catalog.dims, templates: input.kitchen.catalog.templates }
        : {},
    );
    const issues: ServerIssue[] = [...validation.blocks];
    let serverCheck: ServerCheck = null;
    if (input.serverCheck) {
      try {
        // Read-only: `check` validates and prices a scene against the design without saving it.
        const res = await api.call<{ validation: { ok: boolean; issues: ServerIssue[] } }>(
          'POST',
          `/designs/${input.designId}/check`,
          { body: { scene: build.scene }, capabilities: true },
        );
        serverCheck = {
          ok: res.validation.ok,
          blocks: res.validation.issues.filter((i) => i.severity === 'BLOCK'),
          warnings: res.validation.issues.filter((i) => i.severity === 'WARNING'),
        };
        issues.push(...res.validation.issues);
      } catch (e) {
        serverCheck = { error: e instanceof Error ? e.message : String(e) };
      }
    }
    const fresh = [...blockedObjects(build.rows, issues)].filter(([id]) => !dropped.has(id));
    if (!fresh.length || round >= maxRounds) {
      if (fresh.length)
        throw new Error('could not clear the BLOCK issues by dropping replacements');
      return { build, validation, serverCheck, dropped, kitchen, doors, windows };
    }
    for (const [id, reason] of fresh) dropped.set(id, reason);
  }
}

/** Apply is refused on a schema error, a BLOCK, or a server check that did not answer (unless it was switched off). */
export function assertApplicable(
  validation: TrialValidation,
  serverCheck: ServerCheck,
  serverCheckWanted: boolean,
): void {
  if (!validation.schemaOk || validation.blocks.length)
    throw new Error('refusing to apply: the local validation has a schema error or BLOCK issues');
  if (serverCheckWanted) {
    if (!serverCheck || 'error' in serverCheck)
      throw new Error(
        `refusing to apply: the server check did not answer${serverCheck && 'error' in serverCheck ? ` (${serverCheck.error})` : ''}; fix the API or pass --no-server-check`,
      );
    if (!serverCheck.ok)
      throw new Error('refusing to apply: the server check reports BLOCK issues');
  }
}

// ---------------------------------------------------------------- apply and undo (injected client, ledger, log)

export interface Deps {
  api: ApiLike;
  ledger: Ledger;
  log: (line: string) => void;
  now?: () => Date;
}

export async function runApply(
  deps: Deps,
  args: Pick<CliArgs, 'web' | 'api'>,
  source: Pick<DesignRead, 'id'>,
  sourceScene: SceneDocument,
  next: SceneDocument,
): Promise<{ id: string; name: string }> {
  const { api, ledger, log } = deps;
  const copy = await api.call<DesignRead>('POST', `/designs/${source.id}/duplicate`);
  log(`duplicated: ${copy.id} (version ${copy.version})`);
  const discard = async (why: string) => {
    // The copy is ours and carries nothing yet: do not leave a half-made "(kopya)" in the owner's list.
    if (!copy.id || copy.id === source.id) return;
    await api.call('DELETE', `/designs/${copy.id}`).then(
      () => log(`apply failed (${why}); the new copy ${copy.id} was soft-deleted again`),
      () =>
        log(`apply failed (${why}) AND removing the copy failed; remove it with --undo ${copy.id}`),
    );
  };
  try {
    if (copy.id === source.id) throw new Error('duplicate answered with the source id');
    const name = `${NAME_PREFIX} ${(deps.now?.() ?? new Date()).toISOString().slice(0, 16).replace('T', ' ')}`;
    // Recorded before anything else is written, so a later failure can still be undone.
    await ledger.add({
      id: copy.id,
      name,
      sourceDesignId: source.id,
      api: args.api,
      createdAt: (deps.now?.() ?? new Date()).toISOString(),
    });
    if (JSON.stringify(SceneDocumentSchema.parse(copy.scene)) !== JSON.stringify(sourceScene))
      throw new Error('the copy does not hold the source scene; not writing');
    const saved = await api.call<{
      version: number;
      validation?: { issues: { severity: string }[] };
    }>('PUT', `/designs/${copy.id}`, {
      body: { scene: next, baseVersion: copy.version, name },
      capabilities: true,
    });
    const issues = saved.validation?.issues ?? [];
    log(
      `saved: version ${saved.version}, server validation BLOCK ${issues.filter((i) => i.severity === 'BLOCK').length} WARN ${issues.filter((i) => i.severity === 'WARNING').length}`,
    );
    log(`NEW DESIGN: ${copy.id}`);
    log(`name: ${name}`);
    log(`editor: ${args.web}/editor/${copy.id}`);
    log(`undo:   --env <file> --undo ${copy.id}`);
    return { id: copy.id, name };
  } catch (e) {
    await discard(e instanceof Error ? e.message.slice(0, 120) : 'error');
    throw e;
  }
}

export async function runUndo(
  deps: Deps,
  args: Pick<CliArgs, 'undoId' | 'designId' | 'roomId'>,
): Promise<void> {
  const { api, ledger, log } = deps;
  const id = args.undoId!;
  if (id === args.designId) throw new Error('refusing to delete the source design');
  if (!(await ledger.has(id)))
    throw new Error(`refusing: ${id} is not in the ledger of copies this tool created`);
  const design = await api.call<DesignRead>('GET', `/designs/${id}`);
  if (design.roomId !== args.roomId) throw new Error('that design is in another room; refusing');
  if (!design.name.startsWith(NAME_PREFIX))
    throw new Error(
      `refusing: "${design.name}" is not a trial copy (name must start with "${NAME_PREFIX}")`,
    );
  await api.call('DELETE', `/designs/${id}`);
  log(
    `soft-deleted trial copy ${id} ("${design.name}"). The source design ${args.designId} was not touched.`,
  );
}

// ---------------------------------------------------------------- report

export interface DryRunReport {
  created_at: string;
  mode: string;
  design: { id: string; name: string; version: number };
  room: string;
  counts: {
    objects: number;
    replaced: number;
    skipped: number;
    swappedByPlan: number;
    placementsAfter: number;
    itemsBefore: number;
    itemsAfter: number;
    kitchenModules: number;
    kitchenRuns: number;
  };
  skipReasons: Record<string, number>;
  validation: TrialValidation;
  serverCheck: ServerCheck;
  kitchen: {
    summary: KitchenFromScanResult['report']['summary'];
    runs: KitchenFromScanResult['report']['runs'];
    finishes: KitchenFromScanResult['report']['finishes'];
    boxes: KitchenFromScanResult['report']['boxes'];
    otherBlocks: { code: string; itemIds: string[]; message: string }[];
    warnings: number;
  } | null;
  doors: DoorRow[] | null;
  windows: WindowRow[] | null;
  floor: { slug: string; variant: string | null; from: string; ref: FloorChoice['ref'] } | null;
  floorSuggestions: FloorSuggestion[] | null;
  rows: TrialRow[];
}

const short = (s: string | null, n: number) => (s ?? '').slice(0, n).padEnd(n);

export function renderTable(rows: readonly TrialRow[]): string {
  const head = `${'object'.padEnd(8)} ${'category'.padEnd(22)} ${'grp'.padEnd(4)} ${'n'.padEnd(2)} ${'status'.padEnd(8)} ${'product'.padEnd(34)} ${'item'.padEnd(8)} sc ${'err% w/d/h'.padEnd(20)} note`;
  const lines = rows.map((r) => {
    const err = r.sizeErrorPct
      ? r.sizeErrorPct.map((v) => (v > 0 ? `+${v}` : `${v}`)).join('/')
      : '-';
    const note =
      r.status === 'replaced'
        ? [
            r.planSwapped ? 'plan-swapped w/d' : '',
            r.planHeightOff ? 'height-unreliable' : '',
            r.sizeErrorPct &&
            Math.max(Math.abs(r.sizeErrorPct[0]), Math.abs(r.sizeErrorPct[1])) > 20
              ? 'size>20% at scale 1'
              : '',
          ]
            .filter(Boolean)
            .join(', ')
        : r.kitchen
          ? `${r.reason.startsWith('dropped') ? `${r.reason}; ` : ''}kitchen: ${r.kitchen}`
          : r.reason;
    return `${short(r.shortId, 8)} ${short(r.category, 22)} ${short(r.group, 4)} ${String(r.groupSize).padEnd(2)} ${short(r.status, 8)} ${short(r.productName, 34)} ${short(r.itemId, 8)} ${r.status === 'replaced' ? ' 1' : ' -'} ${err.padEnd(20)} ${note}`;
  });
  return [head, ...lines].join('\n');
}

/** The curtain boxes dropped as "over a door" (a legitimate single-leaf balcony door shows up here), one labelled line; null when none. */
export function curtainDoorSkipLine(rows: readonly TrialRow[]): string | null {
  const hits = rows.filter((r) => r.status === 'skipped' && r.reason.startsWith(CURTAIN_OVER_DOOR_REASON));
  if (!hits.length) return null;
  return (
    `CURTAIN BOXES DROPPED OVER A DOOR (${hits.length}; check none is a real curtain beside a narrow balcony door): ` +
    hits.map((r) => `${r.shortId} ${r.category} -> ${r.reason.slice(CURTAIN_OVER_DOOR_REASON.length + 2)}`).join(' | ')
  );
}

function skipSummary(rows: readonly TrialRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows)
    if (r.status === 'skipped') {
      const key = (
        r.reason.startsWith('dropped') ? r.reason : r.reason.replace(/:.*$/, '')
      ).replace(/\d+(\.\d+)?/g, '#');
      out[key] = (out[key] ?? 0) + 1;
    }
  return out;
}

async function writeReport(
  outDir: string,
  report: DryRunReport,
  scene: SceneDocument,
): Promise<string> {
  await mkdir(outDir, { recursive: true, mode: 0o700 });
  await writeFile(join(outDir, 'dry-run.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  await writeFile(join(outDir, 'dry-run.txt'), renderTable(report.rows) + '\n', { mode: 0o600 });
  await writeFile(join(outDir, 'scene.json'), JSON.stringify(scene), { mode: 0o600 });
  return outDir;
}

// ---------------------------------------------------------------- main

const stamp = () => new Date().toISOString();

async function main(args: CliArgs): Promise<void> {
  const env = parseEnv(await readFile(args.envFile, 'utf8'));
  const email = env.M9_TEST_EMAIL;
  const password = env.M9_TEST_PASSWORD;
  if (!email || !password)
    throw new UsageError('the env file must define M9_TEST_EMAIL and M9_TEST_PASSWORD');
  const api = client(args.api);
  await api.login(email, password);
  const log = (line: string) => console.log(line);
  log(`logged in as ${email}`);
  const deps: Deps = { api, ledger: fileLedger(args.ledgerPath), log };

  if (args.mode === 'undo') return runUndo(deps, args);

  const plan = JSON.parse(await readFile(args.planPath, 'utf8')) as TrialPlan;
  if (plan.room_id !== args.roomId)
    throw new Error(`plan is for room ${plan.room_id}, not ${args.roomId}`);
  const { design, room, scene } = await loadSource(api, args);
  const products = await loadProducts(api, plan);
  const kitchen = args.kitchen
    ? { catalog: await loadKitchenCatalog(api, args.line), labels: kitchenLabels(plan) }
    : undefined;
  const finishes: FinishInputs = {};
  if (args.doors)
    finishes.doors = {
      products: await loadDoorProducts(api),
      style: args.doorStyle,
      tolerance: args.doorTolerance,
      ...(args.balconyDoorStyle ? { balconyStyle: args.balconyDoorStyle } : {}),
    };
  if (args.windows)
    finishes.windows = {
      products: await loadWindowProducts(api),
      style: args.windowStyle,
      tolerance: args.windowTolerance,
    };
  if (args.floor)
    finishes.floor = floorChoice(
      scene.floor,
      await loadSurfaceBySlug(api, args.floor),
      args.floorVariant ?? undefined,
    );
  const floorSuggestions =
    args.floorSuggest || args.floor ? await suggestFloors(api) : null;
  const out = await buildWithBlockLoop(api, {
    designId: design.id,
    room,
    scene,
    plan,
    products,
    exclude: args.exclude,
    serverCheck: args.serverCheck,
    ...(kitchen ? { kitchen } : {}),
    ...(finishes.doors || finishes.windows || finishes.floor ? { finishes } : {}),
  });
  const { build, validation, serverCheck } = out;
  const k = out.kitchen;

  const report: DryRunReport = {
    created_at: stamp(),
    mode: args.mode,
    design: { id: design.id, name: design.name, version: design.version },
    room: args.roomId,
    counts: {
      objects: build.rows.length,
      replaced: build.added,
      skipped: build.skipped,
      swappedByPlan: build.rows.filter((r) => r.status === 'replaced' && r.planSwapped).length,
      placementsAfter: validation.placements,
      itemsBefore: scene.items.length,
      itemsAfter: build.scene.items.length,
      kitchenModules: k?.items.length ?? 0,
      kitchenRuns: k?.kitchenRuns.length ?? 0,
    },
    skipReasons: skipSummary(build.rows),
    validation,
    serverCheck,
    kitchen: k
      ? {
          summary: k.report.summary,
          runs: k.report.runs,
          finishes: k.report.finishes,
          boxes: k.report.boxes,
          otherBlocks: k.validation.otherBlocks.map((b) => ({
            code: b.code,
            itemIds: b.itemIds,
            message: b.message,
          })),
          warnings: k.validation.warnings.length,
        }
      : null,
    doors: out.doors,
    windows: out.windows,
    floor: finishes.floor
      ? {
          slug: finishes.floor.product.slug,
          variant: finishes.floor.variant?.name ?? null,
          from: scene.floor.productId ?? scene.floor.key,
          ref: finishes.floor.ref,
        }
      : null,
    floorSuggestions,
    rows: build.rows,
  };
  const outDir = resolve(
    args.outDir ??
      join(
        homedir(),
        'm9-match-data',
        'trial',
        args.roomId,
        'build',
        stamp().replace(/[:.]/g, '-'),
      ),
  );
  await writeReport(outDir, report, build.scene);

  log(renderTable(build.rows));
  log('');
  log(
    `items: ${scene.items.length} -> ${build.scene.items.length}  (B replaced ${build.added}, skipped ${build.skipped}, plan-swapped ${report.counts.swappedByPlan}, kitchen modules ${report.counts.kitchenModules} in ${report.counts.kitchenRuns} run(s))`,
  );
  log(`skip reasons: ${JSON.stringify(report.skipReasons)}`);
  const curtainSkips = curtainDoorSkipLine(build.rows);
  if (curtainSkips) log(curtainSkips);
  if (report.kitchen) {
    log(
      `kitchen: boxes matched ${report.kitchen.summary.matched}, partial ${report.kitchen.summary.partial}, unmatched ${report.kitchen.summary.unmatched}; max err ${report.kitchen.summary.maxAbsErrCm} cm; finishes ${JSON.stringify({ front: report.kitchen.finishes.frontFinish, carcass: report.kitchen.finishes.carcass, handle: report.kitchen.finishes.handle, worktop: report.kitchen.finishes.worktop })}`,
    );
    for (const b of report.kitchen.boxes)
      log(
        `  ${b.objectId.slice(0, 8)} ${b.category.padEnd(22)} ${b.status.padEnd(9)} modules ${b.moduleIds.length} ${b.hidden ? 'hidden ' : ''}[${b.reasons.join(',')}]`,
      );
    for (const b of report.kitchen.otherBlocks)
      log(`  adapter otherBlock ${b.code} ${b.itemIds.join(',').slice(0, 40)} ${b.message}`);
  }
  if (out.doors) {
    log(`doors (--doors, style "${args.doorStyle}"${args.balconyDoorStyle ? `, balcony "${args.balconyDoorStyle}"` : ''}, tolerance ${Math.round(args.doorTolerance * 100)} cm):`);
    for (const d of out.doors)
      log(
        `  door ${d.openingId.slice(0, 8)} wall${d.wallIndex ?? '?'} ${d.offset.toFixed(2)}/${d.width.toFixed(2)} x${d.height.toFixed(2)} ${d.status.padEnd(7)} ${d.slug ?? '-'} ${d.reason}`,
      );
  }
  if (out.windows) {
    log(`windows (--windows, style "${args.windowStyle}", tolerance ${Math.round(args.windowTolerance * 100)} cm):`);
    for (const w of out.windows)
      log(
        `  window ${w.openingId.slice(0, 8)} wall${w.wallIndex ?? '?'} ${w.offset.toFixed(2)}/${w.width.toFixed(2)} x${w.height.toFixed(2)} ${w.status.padEnd(7)} ${w.slug ?? '-'} ${w.fit ?? '-'} dW ${w.dWidth === null ? '-' : Math.round(w.dWidth * 100)} dH ${w.dHeight === null ? '-' : Math.round(w.dHeight * 100)} | ${w.reason}${w.reason.includes(w.sillNote) ? '' : `; ${w.sillNote}`}`,
      );
  }
  if (report.floor)
    log(
      `floor (--floor): ${report.floor.from} -> ${report.floor.slug}${report.floor.variant ? ` [${report.floor.variant}]` : ''} (productId ${report.floor.ref.productId?.slice(0, 8)}, fallback key ${report.floor.ref.key})`,
    );
  if (floorSuggestions) {
    log('floor suggestions (local parke, lightest first; L = mean colour-map lightness 0-100):');
    for (const f of floorSuggestions.slice(0, 12))
      log(
        `  L ${f.lightness ? String(f.lightness.l).padStart(5) : '    ?'} ${f.lightness?.hex ?? '       '} ${f.slug}${f.variant ? `  [variant: ${f.variant}]` : ''}  ${f.name}`,
      );
  }
  log(
    `local validateScene: schema ${validation.schemaOk ? 'ok' : `INVALID ${validation.schemaError}`}; BLOCK ${validation.blocks.length}; WARN ${validation.warnings.length}`,
  );
  for (const i of validation.blocks) log(`  BLOCK ${i.code} ${i.itemIds.join(',')} ${i.message}`);
  for (const i of validation.warnings)
    log(`  WARN  ${i.code} ${i.itemIds.join(',').slice(0, 40)} ${i.message}`);
  if (serverCheck)
    log(
      `server check: ${'error' in serverCheck ? `ERROR ${serverCheck.error}` : `ok=${serverCheck.ok} BLOCK ${serverCheck.blocks.length} WARN ${serverCheck.warnings.length}`}`,
    );
  log(`report: ${outDir}`);

  if (args.mode !== 'apply') {
    log('dry run: nothing was written to the API. Re-run with --apply to create the copy.');
    return;
  }
  assertApplicable(validation, serverCheck, args.serverCheck);
  await runApply(deps, args, design, scene, build.scene);
}

if (require.main === module) {
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    console.error(
      'usage: tsx src/scripts/m9-trial/cli.ts --env <file> [--apply | --undo <designId>] [--kitchen] [--doors [--door-style s] [--balcony-door-style s] [--door-tolerance cm]] [--windows [--window-style s] [--window-tolerance cm]] [--floor <slug> [--floor-variant v]] [--floor-suggest] [--plan plan.json] [--exclude id8,id8] [--no-server-check] [--allow-remote-api]',
    );
    process.exit(2);
  }
  main(args).catch((e: unknown) => {
    console.error(
      e instanceof ApiError
        ? `API error ${e.message}${e.details ? ` ${JSON.stringify(e.details).slice(0, 600)}` : ''}`
        : e instanceof Error
          ? e.message
          : String(e),
    );
    process.exit(e instanceof UsageError ? 2 : 1);
  });
}
