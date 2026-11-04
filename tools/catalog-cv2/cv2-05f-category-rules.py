"""CV2-05f category and mount corrections (pure). The ABO `abo-mapped.json` category is partly wrong (the sample review found 17 of 160 cards in Part A and 14 of 83 in
Part B in a wrong category or mount). `category-rules.json` holds the deterministic, owner-reviewed corrections (category rules, per-item mount rules) and
`category-mount-widening.json` the allowed-mount widening they need; this module compiles and applies them. No file or network access."""
import copy
import json
import re

SCHEMA = 'keyif.cv2-05f-category-rules/1'
VERSION = 'cv2-05f-category-rules-v2'
VERSIONS = ('cv2-05f-category-rules-v1', VERSION)   # v2 (2026-10-30) only appends rules and the minWidthM/minDepthM size conditions; every v1 rule keeps its meaning
WIDENING_SCHEMA = 'keyif.cv2-05f-mount-widening/1'
WIDENING_VERSION = 'cv2-05f-mount-widening-v1'
MOUNTS = ('floor', 'wall', 'ceiling', 'surface')
GEOMETRY = ('minHeightM', 'maxHeightM', 'maxDepthM', 'minWidthM', 'minDepthM')   # optional size conditions on the row's `ext` = [width, height, depth] in metres (a rule with a size condition never fires on a row without `ext`)
MOUNT_ANCHOR = dict(floor='FLOOR', wall='WALL', ceiling='CEILING', surface='FLOOR')   # surface keeps the A-04 FLOOR anchor with the SURFACE hint (bottom-centre origin is identical)


def fail(reason):
    raise ValueError(reason)


def _no_duplicates(pairs):
    out = {}
    for key, value in pairs:
        if key in out:
            fail('category_rules_duplicate_key')
        out[key] = value
    return out


def _rx(value):
    return re.compile(value, re.I) if value else None


def compile_rules(raw):
    """Strict parse + compile; an unknown field, a bad regular expression or a rule without a target stops."""
    doc = json.loads(raw, object_pairs_hook=_no_duplicates)
    if doc.get('schema') != SCHEMA or doc.get('version') not in VERSIONS:
        fail('category_rules_schema')
    if doc['version'] == VERSIONS[0] and any(key in rule for rule in doc['rules'] for key in ('minWidthM', 'minDepthM')):
        fail('category_rules_v1_size_condition')      # the width/depth conditions exist from v2 on; a v1-labelled file must not use them
    ids = set()
    rules = []
    for rule in doc['rules']:
        if set(rule) - {'id', 'to', 'from', 'pt', 'name', 'notName', 'source', *GEOMETRY} or not {'id', 'to', 'from'} <= set(rule) or rule['id'] in ids or not rule['from']:
            fail('category_rule_shape')
        if rule.get('name') is None and rule.get('pt') is None and not any(key in rule for key in GEOMETRY):
            fail('category_rule_needs_name_or_pt')
        if any(key in rule and (isinstance(rule[key], bool) or not isinstance(rule[key], (int, float)) or rule[key] <= 0) for key in GEOMETRY):
            fail('category_rule_geometry')
        ids.add(rule['id'])
        rules.append(dict(rule, _name=_rx(rule.get('name')), _not=_rx(rule.get('notName'))))
    mount_rules = []
    for rule in doc.get('mountRules', []):
        if set(rule) - {'id', 'category', 'mount', 'name', 'notName', 'source'} or not {'id', 'category', 'mount', 'name'} <= set(rule) or rule['id'] in ids or rule['mount'] not in MOUNTS or not rule['category']:
            fail('mount_rule_shape')
        ids.add(rule['id'])
        mount_rules.append(dict(rule, _name=_rx(rule['name']), _not=_rx(rule.get('notName'))))
    overrides = doc.get('itemOverrides', {})
    for key, value in overrides.items():
        if not re.fullmatch(r'[A-Za-z0-9]{10}', key) or set(value) not in ({'to', 'why'}, {'to', 'why', 'family'}):
            fail('category_override_shape')
        family = value.get('family')
        if 'family' in value and (not isinstance(family, str) or not family.strip() or family != family.strip() or len(family.encode()) > 128 or '|' not in family):
            fail('category_override_family')      # a new family key like the registry's ('<slug>|<normalised name>'), at most 128 bytes
    seeded = doc.get('seededFamilies', {})
    freeze = seeded.get('mountFreeze', {})
    if set(seeded) - {'note', 'mountFreeze'} or any(m not in MOUNTS for m in freeze.values()):
        fail('seeded_families_shape')
    return dict(rules=rules, mountRules=mount_rules, overrides=overrides, mountFreeze=dict(freeze), ids=sorted(ids))


def classify(compiled, row):
    """(slug, rule id or None) for one candidate row {id, slug, pt, name, ext}; the abo-mapped slug when nothing fires."""
    override = compiled['overrides'].get(row['id'])
    if override is not None:
        return (override['to'], 'override') if override['to'] != row['slug'] else (row['slug'], None)
    for rule in compiled['rules']:
        if row['slug'] not in rule['from'] or rule['to'] == row['slug']:
            continue
        if rule.get('pt') and row.get('pt') not in rule['pt']:
            continue
        if rule['_name'] is not None and not rule['_name'].search(row['name']):
            continue
        if rule['_not'] is not None and rule['_not'].search(row['name']):
            continue
        if any(key in rule for key in GEOMETRY):
            ext = row.get('ext')
            if not ext or len(ext) != 3:
                continue
            if ('minHeightM' in rule and ext[1] < rule['minHeightM']) or ('maxHeightM' in rule and ext[1] > rule['maxHeightM']) or ('maxDepthM' in rule and ext[2] > rule['maxDepthM']):
                continue
            if ('minWidthM' in rule and ext[0] < rule['minWidthM']) or ('minDepthM' in rule and ext[2] < rule['minDepthM']):
                continue
        return rule['to'], rule['id']
    return row['slug'], None


def classify_mount(compiled, slug, name, allowed, default):
    """(mount, rule id) when a mount rule picks a mount that differs from the category default and is allowed for the corrected category; else (None, None).

    allowed: the mounts the (widened) role table allows for `slug`; default: the category default of the mount table."""
    for rule in compiled['mountRules']:
        if slug not in rule['category'] and '*' not in rule['category']:
            continue
        if not rule['_name'].search(name) or (rule['_not'] is not None and rule['_not'].search(name)):
            continue
        if rule['mount'] in allowed and rule['mount'] != default:
            return rule['mount'], rule['id']
    return None, None


def apply_to_candidate(compiled, entry, roles=None, defaults=None):
    """Corrects `entry['slug']` in place (keeping the mapped value in `slugMapped` and the rule id in `categoryRule`) and, when the widened `roles` and the mount
    `defaults` (category -> default mount) are given, picks the per-item mount (`mountOverride`, `mountRule`; null = the category default).

    A sibling of a seeded (live) anchor is frozen: it keeps its category and, where the category default changed in this run (`mountFreeze`), the seeded
    anchor's mount, so that a family never splits between the live seed and the bulk run."""
    mapped = entry['slug']
    if entry.get('siblingOfSeeded'):
        entry['slugMapped'] = mapped
        entry['categoryRule'] = None
        frozen = compiled['mountFreeze'].get(mapped)
        entry['mountOverride'] = frozen if roles is not None and frozen and frozen != (defaults or {}).get(mapped) else None
        entry['mountRule'] = 'seeded-family-follows-anchor' if entry['mountOverride'] else None
        return entry
    slug, rule = classify(compiled, dict(id=entry['id'], slug=mapped, pt=entry.get('pt'), name=entry.get('name') or '', ext=entry.get('ext')))
    family = compiled['overrides'].get(entry['id'], {}).get('family')
    if family is not None and family != entry.get('family'):      # a reviewed family detachment (item override): the mapped family stays in `familyMapped`
        entry['familyMapped'] = entry.get('family')
        entry['family'] = family
    entry['slugMapped'] = mapped
    entry['categoryRule'] = rule
    entry['slug'] = slug
    if roles is not None:
        allowed = set((roles.get(slug) or {}).get('mounts') or [])
        mount, mount_rule = classify_mount(compiled, slug, entry.get('name') or '', allowed, (defaults or {}).get(slug))
        entry['mountOverride'] = mount
        entry['mountRule'] = mount_rule
    return entry


def widen_roles(roles, widening_raw):
    """The role table the bulk run uses: the repository table plus the owner-approved mount widening (defaults and every other row untouched)."""
    widening = json.loads(widening_raw, object_pairs_hook=_no_duplicates)
    if widening.get('schema') != WIDENING_SCHEMA or widening.get('version') != WIDENING_VERSION:
        fail('mount_widening_schema')
    out = copy.deepcopy(roles)
    for category, spec in sorted(widening['categories'].items()):
        role = out.get(category)
        if role is None or role.get('role') != 'object':
            fail('mount_widening_unknown_category')
        for mount in spec['add']:
            if mount not in MOUNTS or mount in role['mounts'] or mount not in widening['origin']:
                fail('mount_widening_invalid_mount')
            role['mounts'] = [*role['mounts'], mount]
            role['originRules'] = dict(role.get('originRules') or {}, **{mount: dict(widening['origin'][mount])})
    return out


def is_widened(roles, widening_raw):
    """True when `roles` already holds every mount and origin rule of the pinned widening (the roles input of a later correction round); the table is then used as it is."""
    widening = json.loads(widening_raw, object_pairs_hook=_no_duplicates)
    if widening.get('schema') != WIDENING_SCHEMA or widening.get('version') != WIDENING_VERSION:
        fail('mount_widening_schema')
    for category, spec in widening['categories'].items():
        role = roles.get(category)
        if role is None or role.get('role') != 'object':
            return False
        for mount in spec['add']:
            if mount not in role['mounts'] or (role.get('originRules') or {}).get(mount) != widening['origin'].get(mount):
                return False
    return True


def derive_rows(compiled, rows, roles, defaults, rederive=False):
    """The one derivation of the corrected candidates (used by `recategorise` and re-run by `rebind`): returns (new rows, per-rule counts).

    Stops when the rows are already corrected (unless `rederive`: a second correction round, where a corrected row is re-derived from its original mapped
    category `slugMapped` and the five correction fields are recomputed, so that the result does not depend on the earlier round), when a rule or mount target is unknown to the mount table or the role table, when a row moves into
    or out of the opening category, when a sibling of a seeded anchor would change, or when a family would end up in two categories or two mounts."""
    for rule in compiled['rules']:
        if rule['to'] not in defaults or rule['to'] not in roles:
            fail('category_rule_target_unknown')
    for rule in compiled['mountRules']:
        if rule['mount'] not in MOUNTS:
            fail('mount_rule_target_unknown')
    for override in compiled['overrides'].values():
        if override['to'] not in defaults or override['to'] not in roles:
            fail('category_override_target_unknown')
    families, out, counts = {}, [], {}
    for row in rows:
        if 'slugMapped' in row:
            if not rederive:
                fail('candidates_already_recategorised')
            row = dict(row, slug=row['slugMapped'])      # the original mapped category (the five correction fields are overwritten by apply_to_candidate)
            if 'familyMapped' in row:      # a family detachment of the earlier round is recomputed from the original family
                row['family'] = row.pop('familyMapped')
        if row.get('siblingOfSeeded') and 'family' in compiled['overrides'].get(row['id'], {}):
            fail('recategorise_seeded_sibling_moved')
        new = apply_to_candidate(compiled, dict(row), roles, defaults)
        if (new['slug'] == 'perde') != (row['slug'] == 'perde'):
            fail('recategorise_opening_category')
        if row.get('siblingOfSeeded') and (new['categoryRule'] or new['slug'] != row['slug']):
            fail('recategorise_seeded_sibling_moved')
        if new['mountOverride'] and new['mountOverride'] not in roles[new['slug']]['mounts']:
            fail('recategorise_mount_not_allowed')
        families.setdefault(new['family'], set()).add((new['slug'], new['mountOverride'] or defaults[new['slug']]))      # the (possibly detached) family
        for key in (new['categoryRule'], new['mountRule']):
            if key:
                counts[key] = counts.get(key, 0) + 1
        out.append(new)
    split = sorted(f for f, values in families.items() if len({v[0] for v in values}) > 1)
    if split:
        fail(f'recategorise_family_split_{len(split)}')
    mixed = sorted(f for f, values in families.items() if len({v[1] for v in values}) > 1)
    if mixed:
        fail(f'recategorise_family_mount_split_{len(mixed)}')
    return out, counts


def amend_families(families, compiled):
    """The families file of a run with reviewed family detachments: `families` is the pinned {family key: [member ids]} of the run, the item overrides with a `family` move their
    id to that key. Pure and deterministic (a new key is appended after the existing ones, member lists are sorted, an emptied family disappears). Overrides for ids that are in no
    family of this file are ignored (the rules file is shared by pilot and test runs; `derive_rows` ignores overrides of absent candidates the same way). Stops when a new key already
    exists in the file or when ids of one new key come from different families. Nothing to move: returns the input unchanged."""
    owner = {m: key for key, members in families.items() for m in members}
    moves = {cid: ov['family'] for cid, ov in compiled['overrides'].items() if 'family' in ov and cid in owner}
    if not moves:
        return families
    out = {key: list(members) for key, members in families.items()}
    sources = {}
    for cid, new_key in sorted(moves.items()):
        if new_key in families:
            fail('family_amendment_key_exists')
        if sources.setdefault(new_key, owner[cid]) != owner[cid]:
            fail('family_amendment_mixed_sources')
        out[owner[cid]].remove(cid)
        out.setdefault(new_key, []).append(cid)
    return {key: sorted(members) for key, members in out.items() if members}      # canonical member order: the same bytes whatever the order of the input file


def canonical_families(families):
    """The comparison form of a families file: empty families dropped, member lists sorted (key order does not matter for dict equality)."""
    return {key: sorted(members) for key, members in families.items() if members}


def restore_families(families, rows):
    """The families file before the detachments recorded in `rows` (candidates with `familyMapped`): every such id moves back to its mapped family. Used by `rebind` to
    judge a later round: the new rules are applied to this original, never to an already amended file."""
    out = {key: list(members) for key, members in families.items()}
    for row in rows:
        if row.get('familyMapped'):
            if row['id'] not in out.get(row['family'], ()):
                fail('family_restore_id_not_in_family')
            out[row['family']].remove(row['id'])
            out.setdefault(row['familyMapped'], []).append(row['id'])
    return {key: members for key, members in out.items() if members}
