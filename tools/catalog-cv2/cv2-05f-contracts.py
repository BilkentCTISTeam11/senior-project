"""CV2-05f S2: A-04 contract rows with synthetic numeric evidence (F5). Pure, stdlib only, no network.

`normalize-origin.mjs` `contractReason` returns null only for rows whose placement and front evidence are
`approved: true` with a non-empty reviewer, a valid `view_receipt_sha256` and a rationale. Bulk rows were never
looked at by a human, so the evidence is minted here under one fixed, machine-checkable form:

* reviewer  `numeric-gate:cv2-05f-front-features-<12 hex>` (REVIEWER_PATTERN); a human-looking reviewer is refused;
* view_receipt_sha256 = sha256 of that id's S1f front-feature row (not a render receipt);
* rationale = fixed text naming the screen and the pinned feature version.
"""
import hashlib
import json
import re
import subprocess

REVIEWER_PATTERN = re.compile(r'^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$')
FEATURE_VERSION = 'cv2-05f-front-features-v1'
RATIONALE = 'numeric front features v1; no human or render review'
ANCHORS = ('FLOOR', 'WALL', 'CEILING')
NORMALIZE_ORIGIN_SHA = 'bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3'
CONTRACT_SCRIPT = "import fs from 'node:fs';const a=await import(process.argv[2]);console.log(JSON.stringify(fs.readFileSync(process.argv[3],'utf8').trim().split('\\n').filter(Boolean).map(s=>a.contractReason(JSON.parse(s)))));"


def need(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def reviewer_for(front_features_tool_sha256, calibration_sha256):
    """12 hex digits binding the S1f tool and the calibration receipt (not the policy: a policy change must not rewrite S2 rows)."""
    for value in (front_features_tool_sha256, calibration_sha256):
        need(isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value), 'reviewer_pin_shape')
    return 'numeric-gate:cv2-05f-front-features-' + digest(f'{front_features_tool_sha256}:{calibration_sha256}'.encode())[:12]


MOUNT_ANCHOR = dict(floor='FLOOR', wall='WALL', ceiling='CEILING', surface='FLOOR')


def anchor_for(defaults, source_id, category, mount_override=None):
    """(A-04 anchor, manifest mount, SURFACE hint) from the committed table; unknown category stops.

    Precedence: the table's own per-item override, then the candidate's per-item mount (`mountOverride`, chosen from the ABO name by category-rules.json: a SURFACE mount keeps
    the A-04 FLOOR anchor and carries the hint), then the category default."""
    override = defaults.get('itemOverrides', {}).get(source_id)
    entry = defaults['categories'].get(category)
    need(entry is not None, 'category_missing_from_mount_defaults')
    if override is None and mount_override is not None:
        need(mount_override in MOUNT_ANCHOR, 'mount_override_invalid')
        return MOUNT_ANCHOR[mount_override], mount_override, mount_override == 'surface'
    chosen = override or entry
    need(chosen['a04Anchor'] in ANCHORS, 'anchor_invalid')
    return chosen['a04Anchor'], chosen['mount'], bool(entry.get('surfaceHint'))


def build_contract(source_id, category, s1_receipt, s1_receipt_ref, features_ref, reviewer, defaults, mount_override=None):
    """One A-04 contract row for an S1 `numeric_pass` primary (S1 preserves the bytes: its primary sha is the input sha)."""
    need(REVIEWER_PATTERN.fullmatch(reviewer or ''), 'reviewer_pattern')
    need(s1_receipt.get('status') == 'numeric_pass' and s1_receipt.get('source_id') == source_id, 's1_receipt_identity')
    primary = s1_receipt['primary']
    need(primary['sha256'] == s1_receipt['input_sha256'], 's1_primary_not_preserved')
    anchor, mount, hint = anchor_for(defaults, source_id, category, mount_override)
    rationale = f'{RATIONALE}; {category}: {anchor} anchor; front +Z by convention'
    if hint:
        rationale += '; catalogue anchor hint SURFACE (bottom-centre origin is identical)'
    evidence = dict(approved=True, source_sha256=primary['sha256'], reviewer=reviewer, view_receipt_path=features_ref['path'], view_receipt_sha256=features_ref['sha256'], rationale=rationale)
    return dict(schema_version=1, source_id=source_id, source_path=primary['path'], input_sha256=primary['sha256'],
                expected_bounds=primary['stats']['bounds'], expected_dimensions=primary['stats']['size'], a01_receipt=dict(s1_receipt_ref),
                anchor=anchor, binding_class='ordinary_product', origin_policy='editor_bbox_bottom_center', root_approval='numeric_gate',
                placement_evidence=dict(evidence, anchor=anchor), front_evidence=dict(evidence, front_basis='+Z'), import_ready=False), mount


def human_looking(row):
    """True when any evidence block carries a reviewer outside REVIEWER_PATTERN (used by tests and the stage guard)."""
    return any(not REVIEWER_PATTERN.fullmatch(str(row[k].get('reviewer', ''))) for k in ('placement_evidence', 'front_evidence'))


def contract_reasons(node, normalize_origin_path, rows_path):
    """`contractReason` of the PINNED `normalize-origin.mjs` bytes over a JSONL of rows (never a second implementation)."""
    with open(normalize_origin_path, 'rb') as stream:
        need(digest(stream.read()) == NORMALIZE_ORIGIN_SHA, 'normalize_origin_pin')
    result = subprocess.run([node, '--input-type=module', '-e', CONTRACT_SCRIPT, 'cv2-contract-validation', str(normalize_origin_path), str(rows_path)], check=True, capture_output=True, timeout=60)
    return json.loads(result.stdout)
