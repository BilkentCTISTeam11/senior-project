#!/usr/bin/env node
/**
 * CV2-05v-5: read-only coverage report of the variant-label rules over the real ABO families.
 *
 *   pnpm --filter @keyif/catalog-manifest build
 *   node tools/catalog-cv2/report-variant-labels.mjs \
 *     --assets docs/tasks/catalog/assets \
 *     --facts  <abo-listing-facts-r1.json>        (tools/catalog-cv2/extract-abo-listing-facts.py)
 *     --out    <empty private directory>
 *
 * Inputs (all private, never committed): assets/abo-families.json (family key -> model ids), assets/abo-mapped.json (names,
 * images, measured extents), assets/seed-curated-abo.json (the seeded anchors), the pinned listing facts, and the committed
 * category role table and seed import defaults of packages/catalog-manifest/data.
 *
 * It runs `deriveFamilyOptionSet` for every family with more than one model and prints a JSON summary on stdout. The private
 * directory receives `labels.json` (per model: label, axis, flags; no source text) and `unmapped-tokens.json` (the listing
 * values no dictionary word matched, with counts: source text, keep it private). Nothing is written elsewhere; no network.
 *
 * Stand-ins while the frozen bulk files (selection-r4-families.json, image sha256) are not in the tree: the anchor of a family
 * is its seeded model, else the lowest model id; "first image" is the ABO image id of the first photo (equal ids = the same
 * file); the member mount is the category's default mount (the bulk pipeline gives one mount per category); extents are
 * x = width, y = height, z = depth of the measured bounds.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
const lib = await import(new URL('../../packages/catalog-manifest/dist/index.js', import.meta.url));
const labels = await import(
  new URL('../../packages/catalog-manifest/dist/variant-labels.js', import.meta.url)
);
const { deriveFamilyOptionSet, deriveFamilyPrice, deriveSiblingName, deriveSiblingSlug } = labels;
const { derivePublicName, byteCompare } = lib;
const seedImport = await import(
  new URL('../../packages/catalog-manifest/dist/seed-import.js', import.meta.url)
);

function args() {
  const out = {};
  const a = process.argv.slice(2);
  for (let i = 0; i < a.length; i += 2) {
    if (!a[i].startsWith('--') || a[i + 1] === undefined) throw new Error(`bad argument ${a[i]}`);
    out[a[i].slice(2)] = a[i + 1];
  }
  for (const k of ['assets', 'facts', 'out']) if (!out[k]) throw new Error(`--${k} is required`);
  return out;
}
const opt = args();
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const families = readJson(join(opt.assets, 'abo-families.json'));
const mapped = new Map(readJson(join(opt.assets, 'abo-mapped.json')).map((r) => [r.id, r]));
const facts = readJson(opt.facts);
const roles = readJson(join(root, 'packages/catalog-manifest/data/category-roles.json'));
const defaults = readJson(join(root, 'packages/catalog-manifest/data/seed-import-defaults.json'));
const seeded = new Set();
(function walk(o) {
  if (Array.isArray(o)) o.forEach(walk);
  else if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o)) {
      if (k === 'id' && typeof v === 'string') seeded.add(v);
      else walk(v);
    }
  }
})(readJson(join(opt.assets, 'seed-curated-abo.json')));
if (readdirSync(opt.out).length !== 0) throw new Error('--out must be an empty directory');
mkdirSync(opt.out, { recursive: true });

const sha = (s) => createHash('sha256').update(s).digest('hex');
const sourceOf = (id, category) => {
  const rec = mapped.get(id);
  if (!rec) throw new Error(`model ${id} is not in abo-mapped.json`);
  const [x, y, z] = rec.ext;
  return {
    modelId: id,
    privateName: rec.name,
    listing: facts.models[id] ?? {},
    dims: { width: x, height: y, depth: z },
    mount: roles[category]?.defaultMount ?? 'floor',
    firstImageSha256: rec.images?.[0] ?? '',
  };
};

const total = { families: 0, multi: 0, singles: 0, models: 0, multiModels: 0, siblings: 0 };
const byAxis = {};
const chipFamilies = [];
let chipMembers = 0;
let heldMembers = 0;
let familiesWithHeld = 0;
const chipSizeHistogram = {};
const chipFamiliesByCategory = {};
let mountDifferingFamilies = 0;
const chipReasons = {};
const unmappedAll = { colour: new Map(), material: new Map() };
const unmappedChip = { colour: new Map(), material: new Map() };
const labelsOut = {};
const anchors = { seeded: 0, lowestId: 0 };
const priceStats = {
  members: 0,
  sameSize: 0,
  scaledUp: 0,
  scaledDown: 0,
  clampedLow: 0,
  clampedHigh: 0,
  noDefaults: 0,
};
const nameStats = { checked: 0, over120: 0, cut: 0 };
const varyCount = { colour: 0, material: 0, size: 0 };
const lengthStats = { max: 0, over30: 0 };
let determinismMismatch = 0;
const stableHash = createHash('sha256');
const started = Date.now();
const bump = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);

for (const key of Object.keys(families).sort(byteCompare)) {
  const ids = [...families[key]].sort(byteCompare);
  total.families += 1;
  total.models += ids.length;
  if (ids.length < 2) {
    total.singles += 1;
    continue;
  }
  total.multi += 1;
  total.multiModels += ids.length;
  total.siblings += ids.length - 1;
  const category = key.split('|')[0];
  const seededAnchor = ids.find((id) => seeded.has(id));
  const anchorId = seededAnchor ?? ids[0];
  anchors[seededAnchor ? 'seeded' : 'lowestId'] += 1;
  const members = ids.map((id) => sourceOf(id, category));
  const set = deriveFamilyOptionSet(members, anchorId);
  // determinism: reversed input must give the same result
  const again = deriveFamilyOptionSet([...members].reverse(), anchorId);
  const fingerprint = (s) =>
    JSON.stringify([...s.options.values()].sort((a, b) => a.sortOrder - b.sortOrder));
  if (fingerprint(set) !== fingerprint(again)) determinismMismatch += 1;
  stableHash.update(fingerprint(set));

  byAxis[set.axis] = (byAxis[set.axis] ?? 0) + 1;
  for (const d of ['colour', 'material', 'size']) if (set.varying[d]) varyCount[d] += 1;
  const opts = [...set.options.values()];
  const chips = opts.filter((o) => o.photoChip);
  if (chips.length > 0)
    chipFamilies.push({ key: sha(key).slice(0, 12), members: opts.length, chips: chips.length });
  chipMembers += chips.length;
  if (opts.some((o) => o.held)) familiesWithHeld += 1;
  if (chips.length > 0)
    chipFamiliesByCategory[category] = (chipFamiliesByCategory[category] ?? 0) + 1;
  const bucket =
    chips.length === 0 ? '0' : chips.length === 1 ? '1' : chips.length === 2 ? '2' : '3+';
  chipSizeHistogram[bucket] = (chipSizeHistogram[bucket] ?? 0) + 1;
  if (set.varying.mount) mountDifferingFamilies += 1;
  for (const o of opts) {
    if (o.held) heldMembers += 1;
    for (const note of o.notes)
      if (note.startsWith('photo_chip') || note === 'label_indistinguishable')
        chipReasons[note] = (chipReasons[note] ?? 0) + 1;
    for (const kind of ['colour', 'material'])
      for (const t of o.unmapped[kind]) {
        bump(unmappedAll[kind], t);
        if (o.photoChip) bump(unmappedChip[kind], t);
      }
    lengthStats.max = Math.max(lengthStats.max, [...o.label].length);
    if ([...o.label].length > 30) lengthStats.over30 += 1;
    labelsOut[o.modelId] = {
      sortOrder: o.sortOrder,
      label: o.label,
      axis: o.axis,
      colourHex: o.colourHex,
      facetToken: o.facetToken,
      materialKeys: o.materialKeys,
      photoChip: o.photoChip,
      held: o.held,
    };
  }
  // names and prices (price base: the seed defaults of the category; the family key stands in for the product key)
  const leaf = defaults.leaves[category];
  const anchorSource = members.find((m) => m.modelId === anchorId);
  const anchorPublicName = derivePublicName({
    source: 'abo',
    privateSourceName: anchorSource.privateName,
  });
  for (const m of members) {
    if (m.modelId === anchorId) continue;
    const memberOption = set.options.get(m.modelId);
    const name = deriveSiblingName(anchorPublicName, memberOption.label);
    nameStats.checked += 1;
    if ([...name].length > 120) nameStats.over120 += 1;
    if (name.length < `${anchorPublicName}, ${memberOption.label}`.length) nameStats.cut += 1;
    deriveSiblingSlug(name, m.modelId);
    if (!leaf) {
      priceStats.noDefaults += 1;
      continue;
    }
    const base = seedImport.seedProductDefaults(
      `abo:family:${sha(key).slice(0, 32)}`,
      category,
      defaults,
    ).price;
    const price = deriveFamilyPrice(
      { importPrice: base, dims: anchorSource.dims },
      { dims: m.dims },
      {
        anchorMount: anchorSource.mount,
        memberMount: m.mount,
        step: defaults.priceRoundingTry,
        band: leaf.priceTry,
      },
    );
    priceStats.members += 1;
    if (price === base) priceStats.sameSize += 1;
    else if (price > base) priceStats.scaledUp += 1;
    else priceStats.scaledDown += 1;
    if (price === leaf.priceTry.min && base !== price) priceStats.clampedLow += 1;
    if (price === leaf.priceTry.max && base !== price) priceStats.clampedHigh += 1;
  }
}

const top = (map, n) =>
  [...map.entries()].sort((a, b) => b[1] - a[1] || byteCompare(a[0], b[0])).slice(0, n);
const sumValues = (map) => [...map.values()].reduce((a, b) => a + b, 0);
writeFileSync(join(opt.out, 'labels.json'), `${JSON.stringify(labelsOut)}\n`);
writeFileSync(
  join(opt.out, 'unmapped-tokens.json'),
  `${JSON.stringify({ note: 'PRIVATE: listing source text', all: { colour: top(unmappedAll.colour, 1000), material: top(unmappedAll.material, 1000) }, photoChipMembers: { colour: top(unmappedChip.colour, 1000), material: top(unmappedChip.material, 1000) } }, null, 1)}\n`,
);
const report = {
  inputs: {
    families: Object.keys(families).length,
    mappedModels: mapped.size,
    factsModels: Object.keys(facts.models).length,
    seededModels: seeded.size,
  },
  total,
  anchors,
  mountDifferingFamilies,
  axisOfWordLabelMembersByFamily: Object.fromEntries(Object.entries(byAxis).sort()),
  familiesWhereDimensionVaries: varyCount,
  photoChip: {
    familiesWithAtLeastOneChip: chipFamilies.length,
    chipMembers,
    heldMembers,
    familiesWithHeldMember: familiesWithHeld,
    chipsPerAffectedFamily: chipSizeHistogram,
    chipFamiliesByCategory: Object.fromEntries(
      Object.entries(chipFamiliesByCategory).sort((a, b) => b[1] - a[1] || byteCompare(a[0], b[0])),
    ),
    reasons: chipReasons,
  },
  unmappedListingValues: {
    colour: {
      distinct: unmappedAll.colour.size,
      occurrences: sumValues(unmappedAll.colour),
      onPhotoChipMembers: sumValues(unmappedChip.colour),
    },
    material: {
      distinct: unmappedAll.material.size,
      occurrences: sumValues(unmappedAll.material),
      onPhotoChipMembers: sumValues(unmappedChip.material),
    },
  },
  labels: lengthStats,
  names: nameStats,
  price: priceStats,
  determinismMismatch,
  outputSha256: stableHash.digest('hex'),
  seconds: Math.round((Date.now() - started) / 100) / 10,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
