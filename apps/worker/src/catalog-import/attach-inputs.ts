/**
 * CV2-05v-6c: where the attach commands get their inputs. `loadAttachSet` is the disk glue (the planner and the verification are pure,
 * wave 2 spec 9.2): it reads the pinned run-2 inputs, the families and labels files, the sibling bundle and the stage output of one
 * scratch directory, verifies each against its pin and returns the plain struct the commands consume.
 *
 * Scratch layout (`--scratch DIR`, mounted read-only on the server):
 *   in/{manifests,registry,report,sibling_of_seeded,selection-r4-bulk,selection-r4-families,variant-labels-r1}.json
 *   bundle/seed-export.tar (+ .sha256)   the SIBLING bytes, same tar format as the seed bundle (`files/<sha256>`)
 *   out/stage.json, out/derived/<sha256>.glb   `StageSchema` output for the sibling models (height maps, derived mobile files)
 */
import { join } from 'node:path';
import { parseStrictJson, sha256 } from '@keyif/catalog-manifest';
import type { SeedObject } from '@keyif/catalog-manifest/seed-import';
import { StageSchema, type Stage } from '@keyif/catalog-manifest/seed-import';
import {
  attachMemberSources,
  verifyAttachInputs,
  type AttachInputBytes,
  type AttachReviewedData,
  type FamilyAttachPins,
  type VerifiedAttachInputs,
} from '@keyif/catalog-manifest/family-attach';
import type { StagedRecord } from './apply.js';
import type { AttachPlanBase } from './attach.js';
import { openBundle, parseSidecar, readMember, TAR_NAME, type Bundle } from './bundle.js';
import { readRegular } from './fsutil.js';

/** Everything the commands need from one scratch set. */
export interface AttachSet {
  base: AttachPlanBase;
  /** Per sibling model: the measured height map and the mobile file's facts. */
  staged: Readonly<Record<string, StagedRecord>>;
  bytesOf: (object: SeedObject) => Promise<Buffer>;
}
/** Code-level seams for tests (never reachable from argv): synthetic pins and reviewed data, or a prepared set. */
export interface AttachDeps {
  attachPins?: FamilyAttachPins;
  attachData?: AttachReviewedData;
  /** A prepared set (synthetic DB-checks): the CLI then reads no scratch directory. */
  attachSet?: AttachSet;
}

const INPUT_FILES = {
  manifests: 'manifests.json',
  registry: 'registry.json',
  report: 'report.json',
  siblingOfSeeded: 'sibling_of_seeded.json',
  selectionR4Bulk: 'selection-r4-bulk.json',
  selectionR4Families: 'selection-r4-families.json',
  variantLabels: 'variant-labels-r1.json',
} as const satisfies Record<keyof AttachInputBytes, string>;
const need = (ok: boolean, code: string) => {
  if (!ok) throw new Error(code);
};

/** The files the SIBLING bundle must hold, exactly: every non-anchor model's primary, non-derived mobile and images. */
export function requiredSiblingFiles(verified: VerifiedAttachInputs) {
  const required = new Map<string, { bytes: number; kind: 'glb' | 'image' }>();
  const add = (sha: string, bytes: number, kind: 'glb' | 'image') => {
    const known = required.get(sha);
    need(!known || (known.bytes === bytes && known.kind === kind), 'bundle_index_mismatch');
    required.set(sha, { bytes, kind });
  };
  for (const family of verified.families) {
    if (family.members.length < 2) continue;
    for (const modelKey of family.members) {
      if (modelKey === family.anchor) continue;
      const { record } = verified.records.get(modelKey)!;
      add(record.primary!.sha256, record.primary!.bytes, 'glb');
      if (record.mobile && !('derivation' in record.mobile))
        add(record.mobile.sha256, record.mobile.bytes, 'glb');
      for (const image of record.images) add(image.sha256, image.bytes, 'image');
    }
  }
  return required;
}

/** Like `verifyBundle` for the seed: exactly the required files, sizes and index agree. Returns the image formats of the bundle. */
export function verifySiblingBundle(bundle: Bundle, verified: VerifiedAttachInputs) {
  const required = requiredSiblingFiles(verified);
  const names = [...bundle.members.keys()].filter((n) => n !== 'index.json');
  for (const sha of required.keys())
    need(bundle.members.has(`files/${sha}`), 'bundle_file_missing');
  for (const name of names) need(required.has(name.slice('files/'.length)), 'bundle_file_extra');
  need(Object.keys(bundle.index.files).length === required.size, 'bundle_index_mismatch');
  const imageFormats: Record<string, string> = {};
  let bytes = 0;
  for (const [sha, want] of required) {
    need(bundle.members.get(`files/${sha}`)!.size === want.bytes, 'bundle_hash_mismatch');
    const entry = Object.hasOwn(bundle.index.files, sha) ? bundle.index.files[sha] : undefined;
    need(
      !!entry && entry.bytes === want.bytes && entry.kind === want.kind,
      'bundle_index_mismatch',
    );
    if (want.kind === 'image') imageFormats[sha] = entry!.format;
    else need(entry!.format === 'glb', 'bundle_index_mismatch');
    bytes += want.bytes;
  }
  return { imageFormats, files: required.size, bytes };
}

/** The sibling models of the multi-member families (the models a stage record must exist for). */
export function siblingModelKeys(verified: VerifiedAttachInputs): string[] {
  return verified.families
    .filter((f) => f.members.length >= 2)
    .flatMap((f) => f.members.filter((m) => m !== f.anchor))
    .sort();
}

/** `stage.json` proof for the attach: belongs to these inputs and this bundle, covers every sibling model, derived files intact. */
export async function loadAttachStage(
  outDir: string,
  verified: VerifiedAttachInputs,
  bundleSha256: string | null,
): Promise<Stage> {
  const raw = await readRegular(join(outDir, 'stage.json'), 32 * 1024 * 1024).catch((error) => {
    throw new Error('stage_missing', { cause: error });
  });
  const stage = StageSchema.parse(parseStrictJson(raw.toString('utf8')));
  need(
    stage.inputs.manifestsSha256 === verified.hashes.manifests &&
      stage.inputs.registrySha256 === verified.hashes.registry &&
      stage.inputs.reportSha256 === verified.hashes.report &&
      stage.inputs.defaultsSha256 === verified.hashes.defaults,
    'stage_inputs_mismatch',
  );
  if (bundleSha256 !== null)
    need(stage.inputs.bundleSha256 === bundleSha256, 'stage_bundle_mismatch');
  const siblings = siblingModelKeys(verified);
  const have = Object.keys(stage.records).sort();
  need(
    have.length === siblings.length && have.every((k, i) => k === siblings[i]),
    'stage_records_mismatch',
  );
  for (const d of Object.values(stage.derived)) {
    const bytes = await readRegular(join(outDir, 'derived', `${d.sha256}.glb`)).catch((error) => {
      throw new Error('stage_derived_mismatch', { cause: error });
    });
    need(bytes.length === d.bytes && sha256(bytes) === d.sha256, 'stage_derived_mismatch');
  }
  return stage;
}

/**
 * Reads, pins and cross-checks one scratch set. `needBytes` additionally opens and verifies the bundle (upload only; plan, apply
 * and report need the facts, not the bytes), but a stage that names a bundle is always compared with the one on disk when present.
 */
export async function loadAttachSet(
  scratch: string,
  deps: AttachDeps,
  options: { needBytes: boolean },
): Promise<AttachSet> {
  const raw = Object.fromEntries(
    await Promise.all(
      (Object.entries(INPUT_FILES) as [keyof AttachInputBytes, string][]).map(
        async ([key, file]) => [key, await readRegular(join(scratch, 'in', file))] as const,
      ),
    ),
  ) as unknown as AttachInputBytes;
  const verified = verifyAttachInputs(raw, deps.attachPins, deps.attachData);
  const out = join(scratch, 'out');
  let bundle: Bundle | null = null;
  let bundleFormats: Record<string, string> = {};
  const bundlePath = join(scratch, 'bundle', TAR_NAME);
  if (options.needBytes) {
    bundle = await openBundle(bundlePath);
    const sidecar = await readRegular(join(scratch, 'bundle', `${TAR_NAME}.sha256`), 4096).then(
      (b) => parseSidecar(b.toString('utf8')),
      () => {
        throw new Error('bundle_sidecar_missing');
      },
    );
    need(sidecar === bundle.tarSha256, 'bundle_sidecar_mismatch');
    bundleFormats = verifySiblingBundle(bundle, verified).imageFormats;
  }
  const stage = await loadAttachStage(out, verified, bundle?.tarSha256 ?? null);
  // Image formats: the stage records them for every file it measured; the bundle (when open) is the authority for the siblings.
  // An ANCHOR image is never keyed, uploaded or planned by the attach (a created sibling copies nothing from its anchor), so a
  // format for it is only needed to satisfy the member schema; `jpeg` stands in when no stage knows it.
  const formats: Record<string, string> = { ...stage.imageFormats, ...bundleFormats };
  const anchors = new Set(verified.families.map((f) => f.anchor));
  for (const modelKey of anchors)
    for (const image of verified.records.get(modelKey)?.record.images ?? [])
      formats[image.sha256] ??= 'jpeg';
  const members = attachMemberSources(verified, formats);
  const derivedMobile = Object.fromEntries(
    Object.entries(stage.derived).map(([k, d]) => [k, { sha256: d.sha256, bytes: d.bytes }]),
  );
  return {
    base: {
      inputs: {
        manifestsSha256: verified.hashes.manifests,
        registrySha256: verified.hashes.registry,
        reportSha256: verified.hashes.report,
        gateSha256: verified.hashes.gate,
        selectionR4BulkSha256: verified.hashes.selectionR4Bulk,
        selectionR4FamiliesSha256: verified.hashes.selectionR4Families,
        variantLabelsSha256: verified.hashes.variantLabels,
        defaultsSha256: verified.hashes.defaults,
        categoryRolesSha256: verified.hashes.categoryRoles,
      },
      families: verified.families,
      members,
      labels: verified.labels,
      defaults: verified.defaults,
      roles: verified.roles,
      derivedMobile,
    },
    staged: stage.records as Record<string, StagedRecord>,
    bytesOf: async (object) => {
      if (!bundle) throw new Error('bundle_required');
      if (bundle.members.has(`files/${object.sha256}`)) return readMember(bundle, object.sha256);
      // Derived mobile files travel with the scratch set (and are re-hashed by `putVerified`).
      return readRegular(join(out, 'derived', `${object.sha256}.glb`));
    },
  };
}
