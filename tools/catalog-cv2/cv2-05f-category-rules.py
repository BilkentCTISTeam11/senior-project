"""CV2-05f category and mount corrections (pure). The ABO `abo-mapped.json` category is partly wrong (the sample review found 17 of 160 cards in Part A and 14 of 83 in
Part B in a wrong category or mount). `category-rules.json` holds the deterministic, owner-reviewed corrections (category rules, per-item mount rules) and
`category-mount-widening.json` the allowed-mount widening they need; this module compiles and applies them. No file or network access."""
import copy
import json
import re

SCHEMA = 'keyif.cv2-05f-category-rules/1'
VERSION = 'cv2-05f-category-rules-v1'
WIDENING_SCHEMA = 'keyif.cv2-05f-mount-widening/1'
WIDENING_VERSION = 'cv2-05f-mount-widening-v1'
MOUNTS = ('floor', 'wall', 'ceiling', 'surface')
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
    if doc.get('schema') != SCHEMA or doc.get('version') != VERSION:
        fail('category_rules_schema')
    ids = set()
    rules = []
    for rule in doc['rules']:
        if set(rule) - {'id', 'to', 'from', 'pt', 'name', 'notName', 'source'} or not {'id', 'to', 'from'} <= set(rule) or rule['id'] in ids or not rule['from']:
            fail('category_rule_shape')
        if rule.get('name') is None and rule.get('pt') is None:
            fail('category_rule_needs_name_or_pt')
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
        if not re.fullmatch(r'[A-Za-z0-9]{10}', key) or set(value) != {'to', 'why'}:
            fail('category_override_shape')
    return dict(rules=rules, mountRules=mount_rules, overrides=overrides, ids=sorted(ids))


def classify(compiled, row):
    """(slug, rule id or None) for one candidate row {id, slug, pt, name}; the abo-mapped slug when nothing fires."""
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
    `defaults` (category -> default mount) are given, picks the per-item mount (`mountOverride`, `mountRule`; null = the category default)."""
    mapped = entry['slug']
    slug, rule = classify(compiled, dict(id=entry['id'], slug=mapped, pt=entry.get('pt'), name=entry.get('name') or ''))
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
