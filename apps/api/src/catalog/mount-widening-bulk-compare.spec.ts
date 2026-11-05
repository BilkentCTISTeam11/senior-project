import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareFingerprints,
  inverseSqlFrom,
  MIGRATION,
  parseFingerprints,
} from '../../test/mount-widening-bulk-compare.cjs';

const SUM = 'c0ffee';
const BEFORE = `F0|finished|45
F0|unresolved|0
F0|others|45:aaa
F0|new|absent
F1|categories|114:c1
F2a|other-rules|89:r1
F2b|four-rows-without-allowed-and-updated_at|4:r2
F2c|dolap|allowed=FLOOR|default=FLOOR|updated_at=2026-10-30 10:00:00
F2c|klima|allowed=WALL|default=WALL|updated_at=2026-10-30 10:00:00
F2c|vantilator|allowed=FLOOR|default=FLOOR|updated_at=2026-10-30 10:00:00
F2c|vazo-obje|allowed=SURFACE|default=SURFACE|updated_at=2026-10-30 10:00:00
F3|products|267:p1
F4|assets_3d|10:a1
F5|users|3:u1
F6|designs|2:d1
F7|placement_types|12:t1
F8a|other-products|257:o1
FX|all-tables|60:x1
FX|orders|5:x2
F8b|dolap|d1|eligible=true|anchors=FLOOR|mountable=false
F8b|klima|k1|eligible=true|anchors=WALL|mountable=false
F8b|vantilator|v1|eligible=true|anchors=FLOOR|mountable=false
F8b|vazo-obje|z1|eligible=true|anchors=SURFACE|mountable=false
CTX|klima|WALL|1
`;
const AFTER = `F0|finished|46
F0|unresolved|0
F0|others|45:aaa
F0|new|${SUM}
F1|categories|114:c1
F2a|other-rules|89:r1
F2b|four-rows-without-allowed-and-updated_at|4:r2
F2c|dolap|allowed=FLOOR,WALL|default=FLOOR|updated_at=2026-10-30 11:00:00
F2c|klima|allowed=WALL,FLOOR|default=WALL|updated_at=2026-10-30 11:00:00
F2c|vantilator|allowed=FLOOR,SURFACE|default=FLOOR|updated_at=2026-10-30 11:00:00
F2c|vazo-obje|allowed=SURFACE,FLOOR,WALL|default=SURFACE|updated_at=2026-10-30 11:00:00
F3|products|267:p1
F4|assets_3d|10:a1
F5|users|3:u1
F6|designs|2:d1
F7|placement_types|12:t1
F8a|other-products|257:o1
FX|all-tables|60:x1
FX|orders|5:x2
F8b|dolap|d1|eligible=true|anchors=FLOOR,WALL|mountable=true
F8b|klima|k1|eligible=true|anchors=FLOOR,WALL|mountable=true
F8b|vantilator|v1|eligible=true|anchors=FLOOR,SURFACE|mountable=false
F8b|vazo-obje|z1|eligible=true|anchors=FLOOR,WALL,SURFACE|mountable=true
CTX|klima|FLOOR|1
`;
const NOTICE =
  'psql:migration.sql:80: NOTICE:  catalog_mount_widening_bulk: 0 anchor(s) appended, 0 rule(s) inserted\n';
const run = (
  after = AFTER,
  second: string | null = AFTER,
  before = BEFORE,
  notices: string | null = NOTICE,
) =>
  compareFingerprints(parseFingerprints(before), parseFingerprints(after), {
    second: second === null ? null : parseFingerprints(second),
    secondNotices: notices,
    migrationChecksum: SUM,
  });
const edit = (text: string, from: string, to: string) => {
  expect(text).toContain(from);
  return text.replace(from, to);
};

describe('CV2-05f3a fingerprint comparison F0-F9 (pure)', () => {
  it('accepts the expected change and nothing else: G-M GO', () => {
    const result = run();
    expect(result.rows.filter((r) => !r.ok)).toEqual([]);
    expect(result.verdict).toBe('G-M GO');
    expect(result.mountableGained).toBe(3);
  });

  it.each([
    ['a product row changed (F3)', edit(AFTER, 'F3|products|267:p1', 'F3|products|267:p2')],
    ['a category changed (F1)', edit(AFTER, 'F1|categories|114:c1', 'F1|categories|114:c2')],
    ['another rule changed (F2a)', edit(AFTER, 'F2a|other-rules|89:r1', 'F2a|other-rules|89:r9')],
    ['a default or flag of the four rows changed (F2b)', edit(AFTER, '4:r2', '4:r3')],
    ['a user changed (F5)', edit(AFTER, 'F5|users|3:u1', 'F5|users|3:u2')],
    ['a design changed (F6)', edit(AFTER, 'F6|designs|2:d1', 'F6|designs|3:d2')],
    ['media changed (F4)', edit(AFTER, 'F4|assets_3d|10:a1', 'F4|assets_3d|9:a2')],
    ['an unrelated product changed its anchors (F8a)', edit(AFTER, '257:o1', '257:o2')],
    ['the migration checksum is not the file checksum (F0)', edit(AFTER, SUM, 'deadbeef')],
    ['an older migration changed (F0)', edit(AFTER, '45:aaa', '45:bbb')],
    [
      'a wrong anchor was appended (F2c)',
      edit(AFTER, 'allowed=WALL,FLOOR|', 'allowed=WALL,CEILING|'),
    ],
    [
      'the default moved (F2c)',
      edit(
        AFTER,
        'F2c|dolap|allowed=FLOOR,WALL|default=FLOOR',
        'F2c|dolap|allowed=FLOOR,WALL|default=WALL',
      ),
    ],
    [
      'an anchor is missing (F2c)',
      edit(AFTER, 'allowed=SURFACE,FLOOR,WALL', 'allowed=SURFACE,FLOOR'),
    ],
    [
      'a product did not gain the anchor (F8b)',
      edit(
        AFTER,
        'k1|eligible=true|anchors=FLOOR,WALL|mountable=true',
        'k1|eligible=true|anchors=WALL|mountable=false',
      ),
    ],
    [
      'a vantilator became mountable (F8b)',
      edit(
        AFTER,
        'v1|eligible=true|anchors=FLOOR,SURFACE|mountable=false',
        'v1|eligible=true|anchors=FLOOR,SURFACE|mountable=true',
      ),
    ],
    [
      'a product vanished (F8b)',
      edit(AFTER, 'F8b|klima|k1|eligible=true|anchors=FLOOR,WALL|mountable=true\n', ''),
    ],
  ])('refuses %s', (_label, after) => {
    const result = run(after, after);
    expect(result.ok).toBe(false);
    expect(result.verdict).toMatch(/^G-M NO-GO/);
  });

  it('an untouched rule keeps its timestamp, a missing rule is inserted with the widened set', () => {
    const beforeHas = edit(BEFORE, 'F2c|klima|allowed=WALL|', 'F2c|klima|allowed=WALL,FLOOR|');
    const afterSame = edit(
      AFTER,
      'F2c|klima|allowed=WALL,FLOOR|default=WALL|updated_at=2026-10-30 11:00:00',
      'F2c|klima|allowed=WALL,FLOOR|default=WALL|updated_at=2026-10-30 10:00:00',
    );
    const beforeMapped = edit(
      beforeHas,
      'F8b|klima|k1|eligible=true|anchors=WALL|mountable=false',
      'F8b|klima|k1|eligible=true|anchors=FLOOR,WALL|mountable=true',
    );
    expect(run(afterSame, afterSame, beforeMapped).rows.filter((r) => !r.ok)).toEqual([]);
    // a touched timestamp on a rule that already had the anchor is a failure
    expect(run(AFTER, AFTER, beforeMapped).ok).toBe(false);
    const missing = edit(
      BEFORE,
      'F2c|vazo-obje|allowed=SURFACE|default=SURFACE|updated_at=2026-10-30 10:00:00',
      'F2c|vazo-obje|allowed=-|default=-|updated_at=-',
    );
    const missingBefore = edit(
      missing,
      'z1|eligible=true|anchors=SURFACE|mountable=false',
      'z1|eligible=true|anchors=SURFACE|mountable=false',
    );
    expect(run(AFTER, AFTER, missingBefore).rows.filter((r) => !r.ok)).toEqual([]);
  });

  it('an admin extra anchor is kept and the migration anchor is appended after it', () => {
    const before = edit(BEFORE, 'F2c|klima|allowed=WALL|', 'F2c|klima|allowed=WALL,CEILING|');
    const after = edit(
      AFTER,
      'F2c|klima|allowed=WALL,FLOOR|',
      'F2c|klima|allowed=WALL,CEILING,FLOOR|',
    );
    const kept = run(after, after, before);
    expect(kept.rows.find((r) => r.fp === 'F2c klima')?.ok).toBe(true);
  });

  it('F9 is not vacuous: it needs the NOTICE of the second run (0 appended, 0 inserted)', () => {
    expect(run(AFTER, AFTER, BEFORE, null).ok).toBe(false);
    expect(run(AFTER, AFTER, BEFORE, '').ok).toBe(false);
    expect(run(AFTER, AFTER, BEFORE, 'NOTICE:  something else\n').ok).toBe(false);
    expect(
      run(
        AFTER,
        AFTER,
        BEFORE,
        'NOTICE:  catalog_mount_widening_bulk: 5 anchor(s) appended, 0 rule(s) inserted\n',
      ).ok,
    ).toBe(false);
    expect(run(AFTER, AFTER, BEFORE, NOTICE + NOTICE).ok).toBe(false);
    const result = run(AFTER, AFTER, BEFORE, null);
    expect(result.rows.find((r) => r.fp === 'F9 notice')?.ok).toBe(false);
  });

  it('an `absent` table never passes as equal, the catch-all covers every other table', () => {
    for (const line of ['F5|users|3:u1', 'F7|placement_types|12:t1', 'FX|orders|5:x2']) {
      const absent = line.split('|').slice(0, 2).join('|') + '|absent';
      expect(run(edit(AFTER, line, absent), AFTER, edit(BEFORE, line, absent)).ok, line).toBe(
        false,
      );
    }
    expect(run(edit(AFTER, 'FX|orders|5:x2', 'FX|orders|6:x3')).ok).toBe(false);
    expect(run(edit(AFTER, 'FX|all-tables|60:x1', 'FX|all-tables|61:x4')).ok).toBe(false);
    expect(run(AFTER.replace('FX|orders|5:x2\n', '')).ok).toBe(false);
  });

  it('F9 needs the second-run file and flags any change in it', () => {
    expect(run(AFTER, null).ok).toBe(false);
    expect(
      run(AFTER, edit(AFTER, 'updated_at=2026-10-30 11:00:00', 'updated_at=2026-10-30 12:00:00'))
        .ok,
    ).toBe(false);
    expect(run(AFTER, AFTER.replace('CTX|klima|FLOOR|1', 'CTX|klima|FLOOR|2')).ok).toBe(true);
  });

  it('parses only fingerprint lines and refuses duplicates', () => {
    expect(parseFingerprints('noise\nF1|categories|1:a\n\n').size).toBe(1);
    expect(() => parseFingerprints('F1|categories|1:a\nF1|categories|1:a')).toThrow(/duplicate/);
  });

  it('extracts the documented inverse from the committed migration header', () => {
    const sql = readFileSync(
      resolve(__dirname, `../../prisma/migrations/${MIGRATION}/migration.sql`),
      'utf8',
    );
    const inverse = inverseSqlFrom(sql);
    expect(inverse.match(/^UPDATE category_placement_rules r SET/gm)).toHaveLength(4);
    expect(inverse.trimEnd().endsWith(';')).toBe(true);
  });
});
