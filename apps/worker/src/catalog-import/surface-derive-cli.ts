/**
 * CV2-16b1b §3.2–§3.4 derive CLI (run by hand on the Mac through `tools/catalog-cv216/surfaces/prepare.mjs`).
 *   --selection <abs json> --in <abs fetch root> --out <abs derive root> [--only <key>]
 *       derives every accepted item of the pinned selection: `<out>/<source>/<key>/derive.json`, `<out>/objects/<sha>.webp`,
 *       `<out>/report.json` (dropped items and reasons, the §2 rule-5 near-duplicate check, upstream-colourway merge candidates) and,
 *       when every item derived, the §7 sample sheet `<out>/sheets/sample-sheet.html`.
 *   --compare <group> --selection <abs> --out <abs> [--owner <key>] [--record-dir <abs>]
 *       after a derive run: the §3.4 decision of the two items of `compareGroup` <group>, written to
 *       `<record-dir>/compare-surface-<group>.json` (default `docs/tasks/catalog/cv2-16g/`) and `<out>/sheets/compare-<group>.html`.
 * The selection must be the pinned one (`surface_selection_missing`, `surface_selection_unpinned`, `surface_selection_pin_mismatch`).
 */
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256, stableJson } from '@keyif/catalog-manifest';
import {
  SURFACE_SELECTION_PINS,
  buildTexturedSet,
  deltaE2000,
  loadSurfaceSelection,
  nearDuplicateViolations,
  type DerivedSurfaceItem,
  type SurfaceSelection,
  type SurfaceSelectionItem,
} from '@keyif/catalog-manifest/surface-import';
import { ensurePrivateDir, readRegular } from './fsutil.js';
import {
  compareDecision,
  compareRecord,
  compareSheet,
  deriveItem,
  mergeUpstreamColourways,
  surfaceSampleSheet,
  type CompareCandidate,
  type TileScore,
} from './surface-derive.js';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const DEFAULT_RECORD_DIR = join(REPO, 'docs/tasks/catalog/cv2-16g');

/** Replaces a derived report file atomically (reports are re-written on every run; objects and derive.json are write-once). */
async function writeReplace(path: string, data: string): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, path);
}
const absolute = (value: string | undefined, code: string): string => {
  if (!value || !isAbsolute(value)) throw new Error(code);
  return value;
};

async function loadSelection(path: string): Promise<{ selection: SurfaceSelection; sha: string }> {
  if (!existsSync(path)) throw new Error('surface_selection_missing');
  const bytes = await readFile(path, 'utf8');
  return {
    selection: loadSurfaceSelection(bytes, SURFACE_SELECTION_PINS.w1b),
    sha: sha256(bytes),
  };
}
const accepted = (s: SurfaceSelection) => s.items.filter((i) => i.review.verdict === 'accept');
const textured = (i: SurfaceSelectionItem) => ({
  key: i.key,
  source: i.source,
  leaf: i.leaf,
  tier: i.tier,
  nameTr: i.nameTr,
  materials: [...i.materials],
  colours: [...i.colours],
  styleTags: [...i.styleTags],
  targets: [...i.targets],
  variants: (i.variants ?? []).map((v) => ({
    key: v.key,
    nameTr: v.nameTr,
    colours: [...v.colours],
  })),
});

async function derive(o: { selection: string; input: string; out: string; only?: string }) {
  const { selection, sha } = await loadSelection(o.selection);
  let items = accepted(selection);
  if (o.only !== undefined) {
    items = items.filter((i) => i.key === o.only);
    if (items.length !== 1) throw new Error('not_selected');
  }
  await ensurePrivateDir(o.out);
  const derived: {
    key: string;
    source: string;
    leaf: string;
    lab: number[];
    phash: string;
    totalBytes: number;
    item: DerivedSurfaceItem;
    aoBaked: boolean;
    integrityGaps: string[];
    tileability: TileScore;
    colorQualityStepDown: Record<string, number>;
  }[] = [];
  const dropped: { key: string; source: string; failures: string[]; tileability?: TileScore }[] =
    [];
  for (const sel of items) {
    const itemDir = join(o.input, sel.source, sel.key);
    if (!existsSync(join(itemDir, 'receipt.json'))) {
      dropped.push({ key: sel.key, source: sel.source, failures: ['not_fetched'] });
      continue;
    }
    const variantDirs = Object.fromEntries(
      (sel.variants ?? [])
        .filter((v) => v.kind === 'upstream')
        .map((v) => [v.key, join(o.input, sel.source, v.key)]),
    );
    const res = await deriveItem({ itemDir, selectionItem: sel, variantDirs, out: o.out });
    if (res.ok)
      derived.push({
        key: sel.key,
        source: sel.source,
        leaf: sel.leaf,
        lab: res.lab.map((v) => Math.round(v * 1000) / 1000),
        phash: res.phash,
        totalBytes: res.totalBytes,
        item: res.item,
        aoBaked: res.aoBaked,
        integrityGaps: res.integrityGaps,
        tileability: res.tileability,
        colorQualityStepDown: res.colorQualityStepDown,
      });
    else
      dropped.push({
        key: res.key,
        source: res.source,
        failures: res.failures,
        ...(res.tileability ? { tileability: res.tileability } : {}),
      });
    console.error(`${sel.source}/${sel.key}: ${res.ok ? 'ok' : res.failures.join(', ')}`);
  }
  const nearDuplicates = nearDuplicateViolations(derived, deltaE2000);
  const mergeCandidates = mergeUpstreamColourways(derived.map((d) => d.item));
  let sampleSheet: string | null = null;
  let setError: string | null = null;
  if (o.only === undefined && dropped.length === 0 && derived.length > 0) {
    try {
      const set = buildTexturedSet(
        items.map(textured),
        Object.fromEntries(derived.map((d) => [`${d.source}:${d.key}`, d.item])),
      );
      const sheets = join(o.out, 'sheets');
      await ensurePrivateDir(sheets);
      sampleSheet = join(sheets, 'sample-sheet.html');
      await writeReplace(sampleSheet, surfaceSampleSheet(set));
    } catch (e) {
      setError = e instanceof Error ? e.message : String(e);
    }
  }
  const report = {
    schemaVersion: 1,
    kind: 'surface-derive-report',
    selectionSha256: sha,
    only: o.only ?? null,
    derived: derived.map(({ item: _item, ...d }) => d),
    dropped,
    nearDuplicates,
    mergeCandidates,
    // Review item 5: items without an AO map (colour not darkened); security review L4: upstream checks that did not happen.
    aoSkipped: derived.filter((d) => !d.aoBaked).map((d) => `${d.source}:${d.key}`),
    // Rev 4.2: colour maps re-encoded below q85 to fit the cap (`<source>:<item>` → { mapKey: quality }).
    colorStepDown: Object.fromEntries(
      derived
        .filter((d) => Object.keys(d.colorQualityStepDown).length)
        .map((d) => [`${d.source}:${d.key}`, d.colorQualityStepDown]),
    ),
    integrityGaps: derived
      .filter((d) => d.integrityGaps.length)
      .map((d) => ({ key: `${d.source}:${d.key}`, gaps: d.integrityGaps })),
    sampleSheet: sampleSheet ? 'sheets/sample-sheet.html' : null,
    setError,
  };
  await writeReplace(
    join(o.out, o.only ? `report-${o.only}.json` : 'report.json'),
    stableJson(report),
  );
  console.log(
    JSON.stringify(
      {
        derived: derived.length,
        dropped: dropped.length,
        nearDuplicates: nearDuplicates.length,
        mergeCandidates: mergeCandidates.length,
        setError,
      },
      null,
      2,
    ),
  );
  if (nearDuplicates.length || setError) process.exitCode = 2;
}

async function compare(o: {
  group: string;
  selection: string;
  out: string;
  owner?: string;
  recordDir: string;
}) {
  if (!/^[a-z0-9-]{1,40}$/.test(o.group)) throw new Error('compare_group_invalid');
  const { selection } = await loadSelection(o.selection);
  const pair = accepted(selection).filter((i) => i.compareGroup === o.group);
  if (pair.length !== 2) throw new Error('compare_group_size');
  let reported: { key: string; source: string; failures: string[] }[] = [];
  const reportPath = join(o.out, 'report.json');
  if (existsSync(reportPath))
    reported = (
      JSON.parse((await readRegular(reportPath)).toString('utf8')) as { dropped: typeof reported }
    ).dropped;
  const candidate = async (sel: SurfaceSelectionItem): Promise<CompareCandidate> => {
    const path = join(o.out, sel.source, sel.key, 'derive.json');
    if (existsSync(path)) {
      const d = JSON.parse((await readRegular(path)).toString('utf8')) as DerivedSurfaceItem;
      return {
        key: sel.key,
        source: sel.source,
        upstreamId: sel.upstreamId,
        failures: [],
        totalBytes: d.maps.color.bytes + d.maps.normal.bytes + d.maps.roughness.bytes,
        thumbnailSha256: d.thumbnail.sha256,
      };
    }
    const drop = reported.find((r) => r.key === sel.key && r.source === sel.source);
    return {
      key: sel.key,
      source: sel.source,
      upstreamId: sel.upstreamId,
      failures: drop ? drop.failures : ['not_derived'],
      totalBytes: null,
      thumbnailSha256: null,
    };
  };
  const a = await candidate(pair[0]!);
  const b = await candidate(pair[1]!);
  const decision = compareDecision(a, b, o.owner);
  await ensurePrivateDir(o.recordDir);
  const recordPath = join(o.recordDir, `compare-surface-${o.group}.json`);
  await writeReplace(
    recordPath,
    `${JSON.stringify(compareRecord(o.group, a, b, decision), null, 2)}\n`,
  );
  const sheets = join(o.out, 'sheets');
  await ensurePrivateDir(sheets);
  const sheetPath = join(sheets, `compare-${o.group}.html`);
  await writeReplace(sheetPath, compareSheet([{ group: o.group, a, b, decision }]));
  console.log(
    JSON.stringify({ group: o.group, decision, record: recordPath, sheet: sheetPath }, null, 2),
  );
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    strict: true,
    allowPositionals: false,
    options: {
      selection: { type: 'string' },
      in: { type: 'string' },
      out: { type: 'string' },
      only: { type: 'string' },
      compare: { type: 'string' },
      owner: { type: 'string' },
      'record-dir': { type: 'string' },
    },
  });
  const selection = absolute(values.selection, 'selection_not_absolute');
  const out = absolute(values.out, 'out_not_absolute');
  if (values.compare !== undefined) {
    if (values.only !== undefined) throw new Error('compare_takes_no_only');
    await compare({
      group: values.compare,
      selection,
      out,
      owner: values.owner,
      recordDir:
        values['record-dir'] === undefined
          ? DEFAULT_RECORD_DIR
          : absolute(values['record-dir'], 'record_dir_not_absolute'),
    });
    return;
  }
  if (values.owner !== undefined || values['record-dir'] !== undefined)
    throw new Error('owner_and_record_dir_need_compare');
  await derive({
    selection,
    input: absolute(values.in, 'in_not_absolute'),
    out,
    only: values.only,
  });
}

main().catch((e: unknown) => {
  console.error(`surface-derive: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
