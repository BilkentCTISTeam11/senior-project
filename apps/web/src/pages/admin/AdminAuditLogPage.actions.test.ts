import { describe, expect, it } from 'vitest';
import en from '../../i18n/locales/en.json';
import tr from '../../i18n/locales/tr.json';
import { SYSTEM_AUDIT_ACTOR } from './AdminAuditLogPage';

/**
 * Every action the API can write to the admin audit log has a label in both languages: the page falls back to the raw
 * code (`asset.reject_auto`) when the label is missing. The API's sources are read as text (never run), as
 * `photoModel/serverParsers.test.ts` reads them; never a spec, a fixture, the generated client or the test helpers.
 */
const apiSources = import.meta.glob<string>(
  [
    '../../../../api/src/**/*.ts',
    '!../../../../api/src/**/*.spec.ts',
    '!../../../../api/src/**/__fixtures__/**',
    '!../../../../api/src/generated/**',
    '!../../../../api/src/testing/**',
  ],
  { query: '?raw', import: 'default', eager: true },
);
const schema = Object.values(import.meta.glob<string>('../../../../api/prisma/schema.prisma', { query: '?raw', import: 'default', eager: true }))[0] ?? '';

/** A file that writes an audit row: through `AuditService.record` or straight into the table. */
const WRITES = /\baudit\??\.record\(|\badminAuditLog\.create\(/;
// A hyphen too: `match-calibration.export`.
const ACTION_LITERAL = /'([a-z][a-z_-]*(?:\.[a-z_-]+)+)'/g;
const TEMPLATE = /`([a-z][a-z_-]*(?:\.[a-z_-]+)*\.)\$\{[^`]*\}`/g;
/**
 * `action:` that is not an action the file writes: a select flag, an action read back and passed on, the entry's own field
 * type (`AuditEntry.action: string;`) and the vendor decision's parameter type (its values are the `vendor.` template's).
 */
// P0 merge (main): the professional decision's parameter type and two filters that read rows back (`action: { startsWith … }`,
// `action: { in: […] }`) are not writes either.
const NOT_WRITTEN = new Set(['true', 'h.action', 'entry.action', 'string;', 'VendorAction', 'ProfessionalAction', "{ startsWith: 'professional.'", '{ in: [setAction']);

const sourceOf = (suffix: string) => {
  const found = Object.entries(apiSources).find(([path]) => path.endsWith(suffix));
  if (!found) throw new Error(`no API source ${suffix}`);
  return found[1];
};
const quoted = (text: string) => [...text.matchAll(/'([^']+)'/g)].map((match) => match[1]!);

/**
 * The actions a template literal can make, read from the source the template takes its value from. A template whose
 * prefix is not here fails the test: its values have to be read from their source here first.
 */
function templateValues(prefix: string): string[] | null {
  switch (prefix) {
    case 'vendor.': {
      // `decide(id, action: VendorAction, …)`: `vendor.${action}`.
      const type = /type VendorAction = ([^;]+);/.exec(sourceOf('admin/admin-vendors.controller.ts'))?.[1] ?? '';
      return quoted(type);
    }
    case 'message_report.': {
      // `message_report.${dto.decision.toLowerCase()}`, the decision a key of DECISIONS.
      const body = /const DECISIONS = \{([^}]*)\}/.exec(sourceOf('admin/admin-message-reports.controller.ts'))?.[1] ?? '';
      return [...body.matchAll(/(\w+):/g)].map((match) => match[1]!.toLowerCase());
    }
    case 'home.': {
      // `home.${dto.status.toLowerCase()}`, a HomeModuleStatus.
      const body = /enum HomeModuleStatus \{([^}]*)\}/.exec(schema)?.[1] ?? '';
      return body.split(/\s+/).filter((word) => /^[A-Z_]+$/.test(word)).map((word) => word.toLowerCase());
    }
    case 'model_request.': {
      // `model_request.${dto.status.toLowerCase()}`, written only after a claim from one of FROM[status]: an empty list
      // (SUBMITTED, DELIVERED) never claims, so never writes.
      const body = /const FROM: Record<ModelRequestStatus, ModelRequestStatus\[\]> = \{([^}]*)\}/.exec(sourceOf('admin/admin-model-requests.controller.ts'))?.[1] ?? '';
      return [...body.matchAll(/(\w+): \[([^\]]*)\]/g)].filter((match) => match[2]!.trim() !== '').map((match) => match[1]!.toLowerCase());
    }
    case 'professional.': {
      // P0 merge (main, PRO-V1-1): `professional.${action}`, a ProfessionalAction.
      const type = /type ProfessionalAction = ([^;]+);/.exec(sourceOf('professional/professional.service.ts'))?.[1] ?? '';
      return quoted(type);
    }
    default:
      return null;
  }
}

function writtenActions(sources: Record<string, string> = apiSources) {
  const constants = new Map<string, string>();
  for (const source of Object.values(sources)) {
    // P0 merge (main): also a camelCase `const setAction = '…'` (commerce/commission.controller.ts).
    for (const match of source.matchAll(/\bconst ([A-Z][A-Z0-9_]*_ACTION|[a-z][A-Za-z]*Action) = '([^']+)'/g)) constants.set(match[1]!, match[2]!);
  }
  const actions = new Set<string>();
  const unknownTemplates: string[] = [];
  const unread: string[] = [];
  const take = (segment: string, where: string) => {
    let rest = segment;
    for (const match of segment.matchAll(TEMPLATE)) {
      const values = templateValues(match[1]!);
      if (!values || values.length === 0) unknownTemplates.push(`${where}: ${match[0]}`);
      else for (const value of values) actions.add(`${match[1]}${value}`);
      rest = rest.replace(match[0], '');
    }
    const literals = [...rest.matchAll(ACTION_LITERAL)].map((match) => match[1]!);
    for (const literal of literals) actions.add(literal);
    if (literals.length > 0 || rest !== segment) return;
    const bare = rest.trim();
    const constant = constants.get(bare);
    // P0 merge (main): a choice between constants (`cond ? resetAction : setAction`) writes each of them.
    const named = NOT_WRITTEN.has(bare) ? [] : (bare.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []).filter((word) => constants.has(word));
    if (constant) actions.add(constant);
    else if (named.length > 0) for (const word of named) actions.add(constants.get(word)!);
    else if (!NOT_WRITTEN.has(bare)) unread.push(`${where}: action: ${bare}`);
  };
  for (const [path, source] of Object.entries(sources)) {
    if (!WRITES.test(source)) continue;
    const declared = /\bconst action =([^;]+);/.test(source);
    // `action: <value>` (a template is read whole; anything else up to the next comma, brace or line end).
    for (const match of source.matchAll(/(?<![\w.])action:\s*/g)) {
      const from = match.index! + match[0].length;
      const end = source[from] === '`' ? source.indexOf('`', from + 1) + 1 : source.slice(from).search(/[,}\n]/) + from;
      const segment = source.slice(from, end);
      // An empty value is read from the file's `const action = …;` below; without one it is unread.
      if (segment.trim() === '') {
        if (!declared) unread.push(`${path}: action: (empty, no const action)`);
        continue;
      }
      take(segment, path);
    }
    // Review m10: the `action,` / `action }` shorthand is read from its `const action = …;` below. A file that writes the log
    // with the shorthand and has no such declaration is unread: its action could not be checked, so the test fails.
    // P0 merge (main): where the file's write is a known template over `action` (`professional.${action}`), a bare `action`
    // is that parameter passed on, and the template has already been read.
    const templated = [...source.matchAll(TEMPLATE)].some((match) => match[0].includes('${action}') && (templateValues(match[1]!)?.length ?? 0) > 0);
    if (!declared && !templated) {
      for (const match of source.matchAll(/(?<![\w.$'"`])(?<!\$\{)\baction\s*(?=[,}]|\r?\n)/g)) {
        const line = source.slice(0, match.index).split('\n').length;
        unread.push(`${path}:${line}: shorthand action without const action`);
      }
    }
    for (const match of source.matchAll(/\bconst action =([^;]+);/g)) take(match[1]!, path);
  }
  return { actions: [...actions].sort(), unknownTemplates, unread };
}

type Labels = Record<string, unknown>;
const labelsOf = (locale: unknown): Labels => ((locale as { admin: { audit: { actions: Labels } } }).admin.audit.actions);

describe('admin audit log labels', () => {
  const { actions, unknownTemplates, unread } = writtenActions();

  it('reads every action the API writes', () => {
    expect(unknownTemplates).toEqual([]);
    expect(unread).toEqual([]);
    // A floor: a reader that stopped finding actions would pass the label check with nothing to check.
    // 104 when this was written (2026-11-15).
    expect(actions.length).toBeGreaterThanOrEqual(100);
    for (const known of ['asset.judge_request', 'asset.reject_auto', 'capture_evidence.expire', 'photo_model.caps_reset', 'evidence.view', 'vendor.reopen', 'home.archived', 'model_request.in_progress', 'message_report.no_violation', 'review.remove']) {
      expect(actions).toContain(known);
    }
    // Not audit actions: the entitlement checks' names live in files that also write the log.
    expect(actions).not.toContain('room.create');
  });

  it('review m10: a writer that passes `action` as a bare shorthand without a `const action` is unread (fails), not skipped', () => {
    const write = (body: string) => writtenActions({ 'x.service.ts': `async run() { ${body} }` });
    expect(write('await this.audit.record({ actorId: id, action, targetType: \'asset\' });').unread).toEqual(['x.service.ts:1: shorthand action without const action']);
    expect(write('await this.audit.record({\n  actorId: id,\n  action\n});').unread).toHaveLength(1);
    expect(write('await this.audit.record({action, actorId: id});').unread).toHaveLength(1);
    // Read from its declaration when there is one; a template's `${action}` is not a shorthand.
    expect(write('const action = \'asset.size_recheck\'; await this.audit.record({ actorId: id, action, targetType: \'asset\' });'))
      .toMatchObject({ unread: [], actions: ['asset.size_recheck'] });
    expect(write('await this.audit.record({ actorId: id, action: `vendor.${action}` });').unread).toEqual([]);
  });

  it('names the actor of the API\'s own rows as the API does', () => {
    const actors = [...Object.values(apiSources).join('\n').matchAll(/\bconst SYSTEM_AUDIT_ACTOR = '([^']+)'/g)].map((match) => match[1]);
    expect(actors).toEqual([SYSTEM_AUDIT_ACTOR]);
  });

  it.each([
    ['tr', tr],
    ['en', en],
  ])('labels every action in %s', (_name, locale) => {
    const labels = labelsOf(locale);
    const missing = actions.filter((action) => {
      const label = labels[action.replace(/\./g, '_')];
      return typeof label !== 'string' || label.trim() === '';
    });
    expect(missing).toEqual([]);
  });
});
