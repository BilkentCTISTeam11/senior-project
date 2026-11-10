import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// CV2-22 section 6.4: the placement rule of a catalogue leaf is built by applying the frozen rule files in
// migration order (NOT by a union), so a later narrowing (yatak-basligi, televizyon) is not undone by an
// earlier file. Each file's SQL semantics is replayed here without a database; the scratch-DB equality
// check against the real SQL chain lives in the reviewed runner of the W0b PR.
export type Anchor = 'FLOOR' | 'WALL' | 'CEILING' | 'SURFACE';
export interface Rule {
  defaultAnchor: Anchor;
  allowed: Anchor[];
}
export type RuleChain = Map<string, Rule>;

const seed = resolve(__dirname, '../../prisma/seed');
const readJson = <T>(name: string): T => JSON.parse(readFileSync(resolve(seed, name), 'utf8')) as T;
const anchor = (mount: string) => mount.toUpperCase() as Anchor;

interface RoleFile {
  roles: Record<string, { role: string; mounts: string[]; defaultMount: string }>;
}
export interface TreeFile {
  categories: {
    slug: string;
    parentSlug: string | null;
    leaf: { anchors: Anchor[] } | null;
  }[];
  existingLeafRules?: { slug: string; anchors: Anchor[] }[];
}
interface NarrowingFile {
  rules: {
    slug: string;
    from: { allowed: Anchor[]; default: Anchor };
    to: { allowed: Anchor[]; default: Anchor };
  }[];
}

interface Cv222WideningFile {
  rows: { slug: string; pre: { allowed: Anchor[]; default: Anchor }; append: Anchor }[];
}

/** M3: append-anchor widening, state-guarded exactly like the SQL (allowed SET and default must still equal the frozen pre state). */
function applyCv222Widening(chain: RuleChain, file: Cv222WideningFile) {
  const name = RULE_CHAIN_FILES.cv222Widening;
  if (!Array.isArray(file.rows))
    throw new Error(`placement-rule-chain: ${name} does not have the expected shape (rows)`);
  for (const row of file.rows) {
    if (
      typeof row.slug !== 'string' ||
      !Array.isArray(row.pre?.allowed) ||
      !ANCHORS.includes(row.append)
    )
      throw new Error(
        `placement-rule-chain: ${name} does not have the expected shape (${row.slug})`,
      );
    const rule = chain.get(row.slug);
    if (rule && rule.defaultAnchor === row.pre.default && sameSet(rule.allowed, row.pre.allowed))
      rule.allowed.push(row.append);
  }
}

export const RULE_CHAIN_FILES = {
  placement: 'category-placement-v1.json', // 20261024100000
  wideningV1: 'category-mount-widening-v1.json', // 20261027200000
  narrowingV2: 'category-mount-narrowing-v2.json', // 20261028150000
  wideningV3: 'category-mount-widening-v3.json', // 20261031090000
  cv216Tree: 'catalog-cv216-tree-v1.json', // 20261102120100
  cv222Tree: 'catalog-cv222-tree-v1.json', // M2, lands with step 2 (W0a)
  cv222Widening: 'catalog-cv222-widening-v1.json', // M3, lands with step 2 (W0a)
} as const;

export const TREE_FILES = [RULE_CHAIN_FILES.cv216Tree, RULE_CHAIN_FILES.cv222Tree] as const;

/** `ON CONFLICT DO NOTHING` insert of a rule (placement, tree files). */
function insertRule(chain: RuleChain, slug: string, rule: Rule) {
  if (!chain.has(slug))
    chain.set(slug, { defaultAnchor: rule.defaultAnchor, allowed: [...rule.allowed] });
}

/** Append-anchor semantics of the widening migrations: insert when missing, else append what is missing. */
function widen(chain: RuleChain, file: RoleFile) {
  for (const [slug, role] of Object.entries(file.roles)) {
    const mounts = role.mounts.map(anchor);
    const rule = chain.get(slug);
    if (!rule) {
      chain.set(slug, { defaultAnchor: anchor(role.defaultMount), allowed: mounts });
      continue;
    }
    for (const mount of mounts) if (!rule.allowed.includes(mount)) rule.allowed.push(mount);
  }
}

const sameSet = (a: readonly Anchor[], b: readonly Anchor[]) =>
  a.length === b.length && a.every((x) => b.includes(x));

const ANCHORS: readonly string[] = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];

/** Pins the tree-file shape the replay depends on; a different shape (a future M2 file) fails loudly. */
export function assertTreeShape(name: string, file: TreeFile) {
  const fail = (what: string) => {
    throw new Error(`placement-rule-chain: ${name} does not have the expected shape (${what})`);
  };
  if (!Array.isArray(file.categories)) fail('categories');
  for (const c of file.categories) {
    if (typeof c.slug !== 'string') fail('slug');
    if (c.leaf !== null) {
      const anchors = c.leaf?.anchors;
      if (
        !Array.isArray(anchors) ||
        anchors.length === 0 ||
        !anchors.every((a) => ANCHORS.includes(a))
      )
        fail(`leaf.anchors of ${c.slug}`);
    }
  }
  for (const r of file.existingLeafRules ?? [])
    if (!Array.isArray(r.anchors) || r.anchors.length === 0) fail(`existingLeafRules ${r.slug}`);
}

function applyTree(chain: RuleChain, name: string, file: TreeFile) {
  assertTreeShape(name, file);
  for (const category of file.categories)
    if (category.leaf)
      insertRule(chain, category.slug, {
        defaultAnchor: category.leaf.anchors[0]!,
        allowed: category.leaf.anchors,
      });
  for (const rule of file.existingLeafRules ?? [])
    insertRule(chain, rule.slug, { defaultAnchor: rule.anchors[0]!, allowed: rule.anchors });
}

/** The frozen chain in migration order. Files that do not exist yet (CV2-22 steps 2/3) are skipped. */
export function replayRuleChain(): RuleChain {
  const chain: RuleChain = new Map();
  for (const [slug, role] of Object.entries(readJson<RoleFile>(RULE_CHAIN_FILES.placement).roles))
    if (role.role !== 'material')
      insertRule(chain, slug, {
        defaultAnchor: anchor(role.defaultMount),
        allowed: role.mounts.map(anchor),
      });
  widen(chain, readJson<RoleFile>(RULE_CHAIN_FILES.wideningV1));
  for (const rule of readJson<NarrowingFile>(RULE_CHAIN_FILES.narrowingV2).rules) {
    const current = chain.get(rule.slug);
    // State-guarded UPDATE: only a rule that still equals the frozen "from" value is narrowed.
    if (
      current &&
      current.defaultAnchor === rule.from.default &&
      sameSet(current.allowed, rule.from.allowed)
    )
      chain.set(rule.slug, { defaultAnchor: rule.to.default, allowed: [...rule.to.allowed] });
  }
  widen(chain, readJson<RoleFile>(RULE_CHAIN_FILES.wideningV3));
  applyTree(chain, RULE_CHAIN_FILES.cv216Tree, readJson<TreeFile>(RULE_CHAIN_FILES.cv216Tree));
  if (existsSync(resolve(seed, RULE_CHAIN_FILES.cv222Tree)))
    applyTree(chain, RULE_CHAIN_FILES.cv222Tree, readJson<TreeFile>(RULE_CHAIN_FILES.cv222Tree));
  if (existsSync(resolve(seed, RULE_CHAIN_FILES.cv222Widening)))
    applyCv222Widening(chain, readJson<Cv222WideningFile>(RULE_CHAIN_FILES.cv222Widening));
  return chain;
}

/** Every slug of the canonical seed plus the frozen tree files, with its parent. */
export function loadSlugParents(): Map<string, string | null> {
  const parents = new Map<string, string | null>();
  const canonical = JSON.parse(
    readFileSync(resolve(seed, '../../../../seed/catalog.json'), 'utf8'),
  ) as {
    categories: { slug: string; parentSlug: string | null }[];
  };
  for (const c of canonical.categories) parents.set(c.slug, c.parentSlug);
  for (const name of TREE_FILES)
    if (existsSync(resolve(seed, name)))
      for (const c of readJson<TreeFile>(name).categories) parents.set(c.slug, c.parentSlug);
  return parents;
}
