'use strict';
/**
 * CV2-05f3a: the pure comparison of the fingerprint files produced by `mount-widening-bulk-fingerprints.sql` (spec section 7.2, F0-F9).
 * No database, no file system access except `inverseSqlFrom` (a string function). Shared by the local runner `run-mount-widening-bulk.cjs`
 * (which is also the CLI for a live-copy rehearsal: `node run-mount-widening-bulk.cjs compare before.txt after.txt [second.txt]`) and unit-tested
 * in src/catalog/mount-widening-bulk-compare.spec.ts.
 */
const MIGRATION = '20261031090000_catalog_mount_widening_bulk';
/** Anchors the migration appends per category, in append order (section 4.1). */
const ADDED = {
  klima: ['FLOOR'],
  dolap: ['WALL'],
  vantilator: ['SURFACE'],
  'vazo-obje': ['FLOOR', 'WALL'],
};
/** The widened rule of a category whose rule row did not exist (the first row inserts the full set). */
const WIDENED = {
  klima: { allowed: ['WALL', 'FLOOR'], default: 'WALL' },
  dolap: { allowed: ['FLOOR', 'WALL'], default: 'FLOOR' },
  vantilator: { allowed: ['FLOOR', 'SURFACE'], default: 'FLOOR' },
  'vazo-obje': { allowed: ['SURFACE', 'FLOOR', 'WALL'], default: 'SURFACE' },
};
const ANCHOR_ORDER = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];
const EQUAL_PREFIXES = ['F1|', 'F2a|', 'F2b|', 'F3|', 'F4|', 'F5|', 'F6|', 'F7|', 'F8a|', 'FX|'];

/** `F2c|klima|allowed=WALL|...` -> Map(key -> full line value). Keys are the line up to the last `|`-separated value group. */
function parseFingerprints(text) {
  const lines = new Map();
  for (const raw of String(text).split('\n')) {
    const line = raw.trim();
    if (!line || !/^(F\d+[a-c]?|FX|CTX)\|/.test(line)) continue;
    const parts = line.split('|');
    let key;
    if (parts[0] === 'F2c') key = `F2c|${parts[1]}`;
    else if (parts[0] === 'F8b') key = `F8b|${parts[1]}|${parts[2]}`;
    else if (parts[0] === 'CTX') key = line;
    else key = `${parts[0]}|${parts[1]}`;
    if (lines.has(key)) throw new Error(`duplicate fingerprint line: ${key}`);
    lines.set(key, line);
  }
  return lines;
}

const field = (line, name) => {
  const hit = (line || '').split('|').find((p) => p.startsWith(`${name}=`));
  return hit === undefined ? undefined : hit.slice(name.length + 1);
};
const lineValue = (line) => (line === undefined ? undefined : line.split('|').slice(2).join('|'));
const anchors = (text) =>
  text === undefined || text === '-' || text === '' ? [] : text.split(',');
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * @param {Map<string,string>} before fingerprints before the migration
 * @param {Map<string,string>} after fingerprints after `migrate deploy`
 * @param {{second?: Map<string,string>|null, secondNotices?: string|null, migrationChecksum?: string|null}} options second = fingerprints after a second run of the body (F9);
 *   secondNotices = the psql stderr of that run: it must hold the NOTICE `0 anchor(s) appended, 0 rule(s) inserted` (the F9 evidence)
 * @returns {{rows: {fp: string, ok: boolean, expected: string, actual: string}[], ok: boolean, verdict: string}}
 */
function compareFingerprints(
  before,
  after,
  { second = null, secondNotices = null, migrationChecksum = null } = {},
) {
  const rows = [];
  const add = (fp, ok, expected, actual) => rows.push({ fp, ok: Boolean(ok), expected, actual });
  const keys = (map, prefix) => [...map.keys()].filter((k) => k.startsWith(prefix)).sort();

  // F0
  const f0 = (map, name) => lineValue(map.get(`F0|${name}`));
  const fin0 = Number(f0(before, 'finished'));
  const fin1 = Number(f0(after, 'finished'));
  add('F0 finished', Number.isFinite(fin0) && fin1 === fin0 + 1, `${fin0} + 1`, String(fin1));
  add(
    'F0 unresolved',
    f0(before, 'unresolved') === '0' && f0(after, 'unresolved') === '0',
    '0 / 0',
    `${f0(before, 'unresolved')} / ${f0(after, 'unresolved')}`,
  );
  add(
    'F0 other migrations',
    f0(before, 'others') !== undefined && f0(before, 'others') === f0(after, 'others'),
    f0(before, 'others') ?? '(missing)',
    f0(after, 'others') ?? '(missing)',
  );
  add(
    'F0 new migration',
    f0(before, 'new') === 'absent' &&
      f0(after, 'new') !== 'absent' &&
      (migrationChecksum === null || f0(after, 'new') === migrationChecksum),
    `absent -> ${migrationChecksum ?? '(any checksum)'}`,
    `${f0(before, 'new')} -> ${f0(after, 'new')}`,
  );

  // F1, F2a, F2b, F3-F7, F8a: equal
  for (const prefix of EQUAL_PREFIXES) {
    const names = [...new Set([...keys(before, prefix), ...keys(after, prefix)])];
    if (names.length === 0)
      add(`${prefix.slice(0, -1)} present`, false, 'at least one fingerprint line', 'none');
    for (const key of names) {
      const b = before.get(key);
      const a = after.get(key);
      // `absent` (a table the fingerprint expected is not there) is never an acceptable "equal": a vacuous pass is a failure.
      const absent = lineValue(b) === 'absent' || lineValue(a) === 'absent';
      add(
        key.replace('|', ' '),
        b !== undefined && b === a && !absent,
        lineValue(b) ?? '(missing)',
        absent ? `${lineValue(a) ?? '(missing)'} (absent table)` : (lineValue(a) ?? '(missing)'),
      );
    }
  }

  // F2c: pre ∪ added, append order; the default and updated_at of an untouched rule stay
  const expectedAllowed = new Map();
  for (const slug of Object.keys(ADDED)) {
    const b = before.get(`F2c|${slug}`);
    const a = after.get(`F2c|${slug}`);
    if (b === undefined || a === undefined) {
      add(
        `F2c ${slug}`,
        false,
        'a line before and after',
        `${b ?? '(missing)'} / ${a ?? '(missing)'}`,
      );
      continue;
    }
    const preRaw = field(b, 'allowed');
    let want;
    let wantDefault;
    if (preRaw === '-') {
      want = [...WIDENED[slug].allowed];
      wantDefault = WIDENED[slug].default;
    } else {
      want = anchors(preRaw);
      for (const anchor of ADDED[slug]) if (!want.includes(anchor)) want.push(anchor);
      wantDefault = field(b, 'default');
    }
    expectedAllowed.set(slug, want);
    const gotAllowed = anchors(field(a, 'allowed'));
    const changed = !sameList(anchors(preRaw), want) || preRaw === '-';
    const updatedOk = changed
      ? field(a, 'updated_at') !== field(b, 'updated_at')
      : field(a, 'updated_at') === field(b, 'updated_at');
    add(
      `F2c ${slug}`,
      sameList(gotAllowed, want) && field(a, 'default') === wantDefault && updatedOk,
      `allowed ${want.join(',')} default ${wantDefault} updated_at ${changed ? 'changed' : 'unchanged'}`,
      `allowed ${gotAllowed.join(',')} default ${field(a, 'default')} updated_at ${field(a, 'updated_at') === field(b, 'updated_at') ? 'unchanged' : 'changed'}`,
    );
  }

  // F8b: effective anchors gain exactly the appended anchors of the product's category; mountable follows the SQL twin; ids unchanged
  const ids0 = keys(before, 'F8b|');
  const ids1 = keys(after, 'F8b|');
  add(
    'F8b product set',
    sameList(ids0, ids1),
    `${ids0.length} products`,
    `${ids1.length} products`,
  );
  let mountableGained = 0;
  for (const key of ids0) {
    const b = before.get(key);
    const a = after.get(key);
    if (a === undefined) continue;
    const slug = key.split('|')[1];
    const gained = ANCHOR_ORDER.filter(
      (x) =>
        !anchors(field(b, 'anchors')).includes(x) && (expectedAllowed.get(slug) || []).includes(x),
    );
    const want = ANCHOR_ORDER.filter(
      (x) => anchors(field(b, 'anchors')).includes(x) || gained.includes(x),
    );
    const eligible = field(b, 'eligible') === 'true';
    const wantMountable =
      eligible && want.includes('WALL') && (want.includes('FLOOR') || want.includes('SURFACE'));
    const gotAnchors = anchors(field(a, 'anchors'));
    if (field(b, 'mountable') === 'false' && field(a, 'mountable') === 'true') mountableGained += 1;
    add(
      key.replace('|', ' '),
      sameList(gotAnchors, want) &&
        field(a, 'mountable') === String(wantMountable) &&
        field(a, 'eligible') === field(b, 'eligible'),
      `anchors ${want.join(',')} mountable ${wantMountable}`,
      `anchors ${gotAnchors.join(',')} mountable ${field(a, 'mountable')}`,
    );
  }

  // F9: a second run of the body changes nothing
  if (second) {
    const names = [...new Set([...after.keys(), ...second.keys()])]
      .filter((k) => !k.startsWith('CTX|'))
      .sort();
    const diff = names.filter((k) => after.get(k) !== second.get(k));
    add(
      'F9 second run',
      diff.length === 0,
      '0 changed lines (incl. updated_at of the four rows)',
      diff.length === 0
        ? '0 changed lines'
        : `${diff.length} changed: ${diff.slice(0, 3).join('; ')}`,
    );
  } else {
    add('F9 second run', false, 'a fingerprint file of the second run', '(not provided)');
  }
  // F9 evidence: the fingerprints of a second run only prove "nothing changed" if the body really ran; its NOTICE says so.
  const noticeLines = String(secondNotices ?? '')
    .split('\n')
    .filter(
      (line) =>
        line.includes('catalog_mount_widening_bulk:') && line.includes('anchor(s) appended'),
    );
  add(
    'F9 notice',
    secondNotices !== null &&
      noticeLines.length === 1 &&
      /: 0 anchor\(s\) appended, 0 rule\(s\) inserted\s*$/.test(noticeLines[0]),
    'exactly one NOTICE "0 anchor(s) appended, 0 rule(s) inserted"',
    secondNotices === null
      ? '(no notices file)'
      : noticeLines.length === 0
        ? '(no such NOTICE: the body did not run?)'
        : noticeLines.join(' / '),
  );

  const failed = rows.filter((row) => !row.ok);
  const ok = failed.length === 0;
  return {
    rows,
    ok,
    mountableGained,
    verdict: ok
      ? 'G-M GO'
      : `G-M NO-GO (${failed.length} of ${rows.length} fingerprint checks differ)`,
  };
}

/** The documented inverse: the `--|` lines of the migration header. */
function inverseSqlFrom(migrationSql) {
  return migrationSql
    .split('\n')
    .filter((line) => line.startsWith('--| '))
    .map((line) => line.slice(4))
    .join('\n');
}

module.exports = {
  MIGRATION,
  ADDED,
  WIDENED,
  parseFingerprints,
  compareFingerprints,
  inverseSqlFrom,
};
