/**
 * CV2-16d1 `convert-openings` (spec section 2.1, offline, Mac or ai-server): the fixed GLBs + renders + `fix_openings.py` receipts
 * of the openings file become the delta files (`openings-manifest.json`, `openings-selection.json`, `openings-scale-evidence.json`,
 * `openings-freeze-report.json`, `descriptors.jsonl`) plus `objects/<sha256>` for every object to upload. Prints the pin values the
 * freeze commit fills into `OPENING_DELTA_PINS` (raw file shas; the upload plan sha comes from the importer's `verify --delta openings --freeze`).
 *
 *   convert-openings --root R --openings F --glb-dir D --image-dir D --receipts F --handoff F --roles F --leaves F
 *                    --out-dir D --revision X [--mobile-dir D] [--image-ext webp] [--set g1a|g3a]
 *
 * CV2-16g3a: `--set` (default g1a) selects the registered set (`OPENING_SETS`); `g3a` is the textile set of 33 curtain pairs (no opening block).
 */
import { mkdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';
import { CategoryRolesSchema, sha256, stableJson } from '@keyif/catalog-manifest';
import { openingSetOf } from '@keyif/catalog-manifest/opening-sets';
import { descriptorJsonl } from './descriptors.js';
import { parseJson } from './errors.js';
import { normalizedPath, readUnderRoot, writeOutputs } from './inspect.js';
import { parseHandoff } from './descriptor-provenance.js';
import { convertOpeningFixtures } from './opening-descriptors.js';

export interface OpeningCliContext {
  root: string;
  take: (key: string, optional?: boolean) => string;
  finishFlags: () => void;
  load: (path: string) => Promise<{ bytes: Buffer }>;
}

async function writeObject(dir: string, sha: string, bytes: Buffer): Promise<void> {
  const handle = await open(
    resolve(dir, sha),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(bytes);
  } finally {
    await handle.close();
  }
}

export async function runConvertOpenings(cli: OpeningCliContext): Promise<number> {
  const { root, take } = cli;
  const openings = take('--openings');
  const glbDir = take('--glb-dir');
  const imageDir = take('--image-dir');
  const receipts = take('--receipts');
  const handoff = take('--handoff');
  const roles = take('--roles');
  const leavesFile = take('--leaves');
  const outDir = take('--out-dir');
  const revision = take('--revision');
  const mobileDir = take('--mobile-dir', true);
  const imageExt = take('--image-ext', true) || 'webp';
  const setName = take('--set', true) || undefined;
  cli.finishFlags();
  const set = openingSetOf(setName);
  if (!/^(webp|png|jpg|jpeg)$/.test(imageExt)) throw new Error('invalid_cli_flag');

  const read = async (dir: string, file: string) =>
    readUnderRoot(root, normalizedPath(root, `${dir}/${file}`), { hardReadCap: 64 * 1024 * 1024 });
  const names = [...set.assetIds];
  const glbs = new Map<string, Buffer>();
  const mobileGlbs = new Map<string, Buffer>();
  const images = new Map<string, { studio: Buffer; room: Buffer }>();
  for (const name of names) {
    glbs.set(name, await read(glbDir, `${name}.glb`));
    if (mobileDir) mobileGlbs.set(name, await read(mobileDir, `${name}.mobile.glb`));
    images.set(name, {
      studio: await read(imageDir, `${name}-studio.${imageExt}`),
      room: await read(imageDir, `${name}-room.${imageExt}`),
    });
  }
  const openingsBytes = (await cli.load(openings)).bytes;
  const receiptsBytes = (await cli.load(receipts)).bytes;
  const roleTable = CategoryRolesSchema.parse(
    parseJson((await cli.load(roles)).bytes.toString('utf8')),
  );
  const leaves = z
    .array(z.string())
    .parse(parseJson((await cli.load(leavesFile)).bytes.toString('utf8')));
  if (!leaves.length || leaves.some((slug) => !Object.hasOwn(roleTable, slug)))
    throw new Error('category_role_keys_mismatch');
  const out = await convertOpeningFixtures({
    openingsBytes,
    glbs,
    ...(mobileDir ? { mobileGlbs } : {}),
    images,
    receiptsBytes,
    handoff: parseHandoff((await cli.load(handoff)).bytes),
    roles: roleTable,
    leaves,
    revision,
    set: set.name,
  });

  const out2 = normalizedPath(root, outDir);
  await mkdir(resolve(root, out2, 'objects'), { recursive: true });
  const files = [
    ['openings-manifest.json', out.files.manifest],
    ['openings-selection.json', out.files.selection],
    ['openings-scale-evidence.json', out.files.evidence],
    ['openings-freeze-report.json', out.files.freezeReport],
    ['descriptors.jsonl', descriptorJsonl(out.descriptors)],
  ] as const;
  await writeOutputs(
    files.map(([name, content]) => ({ path: resolve(root, out2, name), content })),
  );
  for (const [sha, bytes] of out.objects)
    await writeObject(resolve(root, out2, 'objects'), sha, bytes);

  // The pin values for the freeze commit. The upload plan pin needs the importer: after the other pins are filled in,
  // the importer's `verify --delta openings --delta-dir <out> --freeze` prints it (the inspector never imports the importer).
  const raw = Object.fromEntries(files.map(([name, content]) => [name, sha256(content)]));
  const blockers = out.admissible
    ? []
    : (out.freezeReport.gate as { seedBlockers: string[] }).seedBlockers;
  console.info(
    stableJson({
      mode: 'convert-openings',
      admissible: out.admissible,
      blockers,
      uploadBytes: out.freezeReport.uploadBytes,
      objects: out.objects.size,
      pins: {
        openingsSourcesSha256: sha256(openingsBytes),
        selectionSha256: raw['openings-selection.json'],
        manifestSha256: raw['openings-manifest.json'],
        freezeReportSha256: raw['openings-freeze-report.json'],
        fixReceiptsSha256: sha256(receiptsBytes),
        handoffSha256: parseHandoff((await cli.load(handoff)).bytes).sha256,
      },
      measured: out.freezeReport.measured.map((m) => ({
        modelId: m.modelId,
        zMin: m.zMin,
        zMax: m.zMax,
        xCentre: m.xCentre,
        yMin: m.yMin,
      })),
    }).trim(),
  );
  return out.admissible ? 0 : 2;
}
