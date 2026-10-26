#!/usr/bin/env python3
"""A-09b: offline, pinned-input final manifest assembly. No fetch or asset mutation.

Input contract and B mapping: docs/tasks/mobile/A-09-final-manifest-mapping.md.
Only an explicit --output-root creates files; --check is read-only.
"""
import argparse
import collections
import copy
import hashlib
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import struct
import sys
import unicodedata

SCHEMA = 'keyif.a09-final/1'
AXES = ('width', 'depth', 'height')
SOURCES = {'abo': 'abo', 'fixture': 'renoda-fixture', 'sam': 'renoda-sam3d'}
CURTAINS = {'abo-B073P1RDKL', 'abo-B075HXBCKQ', 'abo-B075YLTF7Q'}
DROPS = {'toaster-2-slot', 'fan-pedestal', 'sink-kitchen-steel', 'abo-B07B4Z9BS4'}
CLOCK, VANITY = 'abo-B076VG6LF3', 'abo-B07B4SC2KW'
VANITY_SHA = '0f1c8ba80679ec5d4ac0b68d89996ae1cfd67c721ffdbd57503a2b7941faa06b'
CLOCK_V2_PRIMARY_SHA = '81b1649bd7770bce9ea1bc1f492a6b00d4e1b91b170dade4e71ffdef8c10bbd7'
CLOCK_V2_MOBILE_SHA = '808aae3cbc2c11dd7963e5eb6e6c03499dcfc20b98a5104a1073a72ffd8baa88'
CLOCK_V2_REVIEW_SHA = '9d87d2e709946ac441ce3cf8661bffc4c07bf41fe611b89f825afded860243a0'
CLOCK_V2 = dict(
    landedV2=True,
    manifest=dict(root='catalog', path='a05c-20261026/render-v2/final-manifest-v2.jsonl',
                  sha256='1c1130108d1df99b605017bd3222cee927618e44ffbb61b0147870e15f294afd'),
    a01=dict(root='catalog', path='a05c-20261026/inspection-v2/run-01/abo-B076VG6LF3/receipt.json',
             sha256='aff783b777a457cd1e0cefe31a1f9a2575d7b6bb43d83b34240b332d64c1755e'),
    render=dict(root='catalog', path='a05c-20261026/render-v2/abo-B076VG6LF3/receipt.json',
                sha256='e06128101dacee1381fea305cf06a6c1679cafb14e3f2f7374faeaba068bee6b'),
    modification=dict(root='catalog', path='a05c-20261026/edit-v2/abo-B076VG6LF3/receipt.json',
                      sha256='f418bcfa49858eec20ebd59b1d33d39a032e742e9816bbb217c5cce1bf620ed8'))
ROLES = {'catalogue_photo', 'source_photo', 'studio_render', 'room_render'}
LICENCES = {'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
            'CC-BY-2.0': 'https://creativecommons.org/licenses/by/2.0/',
            'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/'}


class GateError(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise GateError(code)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def encode(value):
    return (json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False,
                       separators=(',', ':')) + '\n').encode()


def strict(raw):
    def pairs(items):
        out = {}
        for k, v in items:
            need(k not in out, 'duplicate_json_key')
            out[k] = v
        return out
    def bad(_):
        raise GateError('nonfinite_json')
    return json.loads(raw, object_pairs_hook=pairs, parse_constant=bad)


def rows(value):
    return value['rows'] if isinstance(value, dict) and 'rows' in value else value


def index(items, key='source_id'):
    out = {}
    for item in items:
        identity = item[key]
        need(isinstance(identity, str) and identity and identity not in out, 'duplicate_or_invalid_identity')
        out[identity] = item
    return out


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def dimensions(value):
    need(isinstance(value, dict) and all(finite(value.get(a)) and 0 < value[a] <= 10 for a in AXES),
         'scale_basis_invalid')
    return {a: value[a] for a in AXES}


def bounds_size(bounds):
    need(isinstance(bounds, dict) and all(isinstance(bounds.get(k), list) and len(bounds[k]) == 3
         and all(finite(v) for v in bounds[k]) for k in ('min', 'max')), 'bounds_invalid')
    return dimensions({a: bounds['max'][i] - bounds['min'][i]
                       for a, i in [('width', 0), ('depth', 2), ('height', 1)]})


class Store:
    """All reads confined to declared, disjoint roots. Retain first authenticated hashes."""
    def __init__(self, roots):
        self.roots = {}
        self.seen = {}
        self.log = []
        for name, value in roots.items():
            need(re.fullmatch(r'[a-z][a-z0-9_-]*', name), 'root_name')
            p = Path(value).absolute()
            need(p != Path('/') and p != Path.home(), 'root_too_broad')
            need('renoda-veri' not in p.parts, 'forbidden_root')
            self.no_links(p)
            need(p.is_dir(), 'root_missing')
            need(all(not p.is_relative_to(q) and not q.is_relative_to(p) for q in self.roots.values()),
                 'overlapping_roots')
            self.roots[name] = p

    @staticmethod
    def no_links(path):
        for p in (path, *path.parents):
            need(not p.is_symlink(), 'symlink_forbidden')

    def ref(self, value):
        if isinstance(value, dict):
            root, path = value.get('root'), value.get('path')
            if root is None:
                return self.ref(path)
            need(root in self.roots and isinstance(path, str), 'path_root')
            posix = PurePosixPath(path)
            need(path and not posix.is_absolute() and '..' not in posix.parts
                 and str(posix) == path and not any(ord(c) < 32 for c in path), 'path_invalid')
            return dict(root=root, path=path)
        need(isinstance(value, str) and Path(value).is_absolute(), 'path_invalid')
        p = Path(value)
        need('..' not in p.parts and not any(ord(c) < 32 for c in value), 'path_invalid')
        matches = [(k, p.relative_to(v).as_posix()) for k, v in self.roots.items() if p.is_relative_to(v)]
        need(len(matches) == 1, 'path_outside_roots')
        return dict(root=matches[0][0], path=matches[0][1])

    def path(self, ref):
        r = self.ref(ref)
        p = self.roots[r['root']] / r['path']
        self.no_links(p)
        return p

    def read(self, ref, sha, kind='evidence', cap=32 * 1024**2):
        r = self.ref(ref)
        need(isinstance(sha, str) and re.fullmatch('[0-9a-f]{64}', sha), 'hash_pin_missing')
        p = self.path(r)
        need(p.is_file() and p.stat().st_size <= cap, 'file_missing_or_too_large')
        with p.open('rb') as f:
            raw = f.read(cap + 1)
        need(len(raw) <= cap and digest(raw) == sha, 'hash_mismatch')
        key = (r['root'], r['path'])
        need(key not in self.seen or self.seen[key]['sha256'] == sha, 'conflicting_hash_pin')
        self.seen[key] = dict(r, sha256=sha, bytes=len(raw), kind=kind)
        self.log.append(key)
        return raw

    def artifact(self, spec, kind='evidence'):
        return self.read(spec, spec.get('sha256'), spec.get('kind', kind))

    def json(self, spec, kind='evidence'):
        raw = self.artifact(spec, kind)
        return [strict(l) for l in raw.splitlines() if l.strip()] if spec['path'].endswith('.jsonl') else strict(raw)

    def recheck(self):
        for spec in list(self.seen.values()):
            self.artifact(spec)


def licence(spdx, author, source_url, changes='unmodified', terms=None):
    return dict(id=spdx, termsUrl=terms or LICENCES.get(spdx), author=author,
                sourceUrl=source_url, changes=changes, attribution=f'{author} — {spdx}')


def licence_complete(item):
    return isinstance(item, dict) and item.get('id') in {*LICENCES, 'LicenseRef-Meta-SAM'} and all(isinstance(item.get(k), str) and item[k].strip()
        for k in ('id', 'termsUrl', 'author', 'sourceUrl', 'changes', 'attribution')) and all(
        item[k].startswith('https://') for k in ('termsUrl', 'sourceUrl'))


def image_size(raw):
    if raw.startswith(b'\x89PNG\r\n\x1a\n') and len(raw) >= 24 and raw[12:16] == b'IHDR':
        return struct.unpack('>II', raw[16:24])
    need(raw.startswith(b'\xff\xd8'), 'image_format_invalid')
    offset = 2
    while offset + 4 <= len(raw):
        need(raw[offset] == 255, 'jpeg_invalid')
        while offset < len(raw) and raw[offset] == 255:
            offset += 1
        need(offset < len(raw), 'jpeg_invalid')
        marker = raw[offset]
        offset += 1
        if marker in (0xd8, 0xd9) or 0xd0 <= marker <= 0xd7:
            continue
        n = int.from_bytes(raw[offset:offset + 2], 'big')
        need(n >= 2 and offset + n <= len(raw), 'jpeg_invalid')
        if marker in (0xc0, 0xc1, 0xc2):
            need(n >= 8, 'jpeg_invalid')
            h, w = struct.unpack('>HH', raw[offset + 3:offset + 7])
            return w, h
        need(marker != 0xda, 'jpeg_size_missing')
        offset += n
    raise GateError('image_size_missing')


def glb_parts(raw):
    need(len(raw) >= 28 and raw[:4] == b'glTF', 'glb_invalid')
    version, length, n, tag = struct.unpack_from('<4I', raw, 4)
    need(version == 2 and length == len(raw) and tag == 0x4e4f534a and n % 4 == 0, 'glb_invalid')
    end = 20 + n
    need(end + 8 <= len(raw), 'glb_invalid')
    bn, bt = struct.unpack_from('<II', raw, end)
    need(bt == 0x004e4942 and end + 8 + bn == len(raw), 'glb_invalid')
    return strict(raw[20:end]), raw[20:end], raw[end:]


def verify_blend_change(old, new, mobile):
    a, aj, ab = glb_parts(old)
    b, bj, bb = glb_parts(new)
    m, _, _ = glb_parts(mobile)
    need(len(old) == len(new) and old[:20] == new[:20] and ab == bb, 'glass_patch_invalid')
    need(len(a.get('materials', [])) == len(b.get('materials', [])) > 0, 'glass_patch_invalid')
    changed = []
    expected = copy.deepcopy(a)
    for i, (before, after) in enumerate(zip(a['materials'], b['materials'])):
        if before != after:
            need(before.get('alphaMode') == 'MASK' and after.get('alphaMode') == 'BLEND', 'glass_patch_invalid')
            expected['materials'][i]['alphaMode'] = 'BLEND'
            changed.append(i)
    need(changed and expected == b, 'glass_patch_invalid')
    # Exact lexical substitution plus consumed JSON padding; no exporter/rewriting accepted.
    patched = aj.rstrip(b' ')
    need(patched.count(b'"alphaMode":"MASK"') == len(changed), 'glass_patch_invalid')
    patched = patched.replace(b'"alphaMode":"MASK"', b'"alphaMode":"BLEND"')
    need(len(patched) <= len(aj) and patched.ljust(len(aj), b' ') == bj, 'glass_patch_invalid')
    need(m.get('materials') and all(x.get('alphaMode') == 'BLEND' for x in m['materials']), 'glass_mobile_not_blend')


def fixture_scale(row):
    params = row.get('params', {})
    need(isinstance(params, dict), 'generator_params_invalid')
    aliases = {'width': [('width', 1), ('width_mm', .001), ('length_mm', .001), ('w_mm', .001)],
               'depth': [('depth', 1), ('depth_mm', .001), ('d_mm', .001)],
               'height': [('height', 1), ('height_mm', .001), ('h_mm', .001)]}
    known = {key for a in aliases.values() for key, _ in a}
    need(not any(k not in known and re.search(r'(width|height|depth|length|size|thickness|_mm$)', k)
                 for k in params), 'unknown_generator_size_param')
    dims = row.get('dims_m', [])
    need(len(dims) == 3, 'generator_dimensions_missing')
    declared = dimensions(dict(zip(AXES, dims)))
    values, default, outer = {}, [], []
    for axis, keys in aliases.items():
        nums = []
        for key, factor in keys:
            if key in params:
                try:
                    v = float(params[key]) * factor
                except (ValueError, TypeError):
                    raise GateError('generator_params_invalid') from None
                need(finite(v) and 0 < v <= 10 and not isinstance(params[key], bool), 'generator_params_invalid')
                nums.append(v)
        need(not nums or max(nums) - min(nums) <= 1e-9, 'generator_params_conflict')
        if axis == 'width' and row.get('kind') in ('panel_radiator', 'towel_radiator'):
            need(not nums or nums[0] <= declared[axis] + max(.005, declared[axis] * .05),
                 'radiator_body_exceeds_outer')
            values[axis] = declared[axis]
            outer.append(axis)
        elif nums:
            values[axis] = nums[0]
        else:
            values[axis] = declared[axis]
            default.append(axis)
    result = dict(source='renoda-fixture', modelId=row['name'], values=values,
                  params=params, declaredDimensions=declared)
    groups = []
    if default:
        groups.append(dict(provenance='gen_fixture.py defaults', axes=default))
    if outer:
        groups.append(dict(provenance='gen_fixture.py outer size (body param excludes fittings)', axes=outer))
    if groups:
        result['defaults'] = groups
    return result


class Builder:
    def __init__(self, store, pack):
        self.s, self.pack = store, pack
        self.inputs = pack['inputs']
        self.loaded = {k: store.json(v, k) for k, v in self.inputs.items()}
        self.reconciliation = self.loaded['reconciliation']
        self.universe = index(self.reconciliation['rows'])
        need(len(self.universe) == 285, 'universe_must_be_285')
        need(collections.Counter(r.get('source_kind') for r in self.universe.values()) ==
             {'abo': 216, 'fixture': 36, 'sam': 33}, 'universe_source_counts')
        self.final = {}
        for name in ('final_a01', 'supplemental_a01'):
            for sid, row in index(rows(self.loaded[name])).items():
                need(sid not in self.final and sid in self.universe, 'final_identity_conflict')
                self.final[sid] = (row, self.inputs[name])
        self.mapped = index(self.loaded['abo_mapped'], 'id')
        self.sam = index(self.loaded['sam_sources'], 'name')
        self.a02 = index(rows(self.loaded['a02']))
        self.abo_photos = index(rows(self.loaded['abo_manifest']), 'id')
        self.fixtures = {}
        for name in ('fixtures_base', 'fixtures_fix', 'fixtures_fix2'):
            self.fixtures.update(index(rows(self.loaded[name]), 'name'))
        self.visuals = []
        for spec in pack.get('visualLedgers', []):
            self.visuals.extend((r, spec) for r in rows(store.json(spec, 'visual_ledger')))
        for coverage in pack.get('rootReviewCoverage', []):
            review = coverage['review']
            store.artifact(review, 'root_visual_review')
            holds = set(coverage['holdSourceIds'])
            for spec in coverage['renders']:
                render = store.json(spec, 'root_review_render')
                sid = render['source_id']
                need(sid in self.universe and render.get('status') == 'evidence_only', 'root_review_coverage_invalid')
                self.visuals.append((dict(source_id=sid, primary_sha256=render['source']['sha256'],
                     appearance_decision='hold' if sid in holds else 'pass'), review))
        self.a09c = pack.get('a09cReceipts', {})
        self.overrides = dict(pack.get('overrides', {}))
        if 'catalog' in store.roots:
            self.overrides.setdefault(CLOCK, copy.deepcopy(CLOCK_V2))
        need(set(self.overrides) <= {CLOCK, VANITY}, 'unauthorised_override')
        self.b_selection = set(self.loaded['b_selection']['sourceIds'])
        need(len(self.b_selection) == 267 and len(self.loaded['b_selection']['sourceIds']) == 267,
             'b_selection_must_be_267')
        need(set(collections.Counter(self.universe[s]['source_kind'] if s in self.universe else
                 ('abo' if s.startswith('abo-') else 'fixture' if s.startswith('fixture-') else 'sam') for s in self.b_selection).items()) ==
             {('abo', 212), ('sam', 29), ('fixture', 26)}, 'b_selection_source_counts')
        self.b_photo_failures = set(self.loaded['b_photo_failures']['sourceIds'])
        self.scale_files = self.make_scale_files()

    def make_scale_files(self):
        sam = []
        self.sam_scale_errors = {}
        for sid, row in sorted(self.a02.items()):
            if sid == 'washer-front-white':
                continue
            v = row.get('target_dimensions')
            if v:
                try:
                    sam.append(dict(source='renoda-sam3d', modelId=sid, values=dimensions(v)))
                except GateError as e:
                    self.sam_scale_errors[sid] = str(e)
        fixture, self.fixture_errors = [], {}
        for name, row in sorted(self.fixtures.items()):
            try:
                fixture.append(fixture_scale(row))
            except GateError as e:
                self.fixture_errors[name] = str(e)
        return {'sam-approved-nominal.json': dict(schemaVersion=1, kind='approved_nominal',
                    provenance='A-02 approved generated nominal; not manufacturer measurements', records=sam),
                'fixture-generator-params.json': dict(schemaVersion=1, kind='generator_params', records=fixture)}

    def asset(self, obj, mobile=False):
        need(isinstance(obj, dict), 'mobile_missing' if mobile else 'primary_missing')
        raw = self.s.read(obj['path'], obj['sha256'], 'mobile' if mobile else 'primary', cap=5 * 1024**2)
        need(len(raw) == obj['bytes'], 'asset_bytes_mismatch')
        stats = obj['stats']
        t, px = stats.get('triangleCount'), stats.get('maxTextureSize')
        need(type(t) is int and 0 < t <= (25000 if mobile else 50000), 'mobile_triangles' if mobile else 'primary_triangles')
        need(type(px) is int and 0 <= px <= (1024 if mobile else 2048), 'mobile_texture' if mobile else 'primary_texture')
        need(obj.get('errors') == [] and stats.get('hasDefaultScene') is True
             and stats.get('primitivesWithoutNormals') == 0, 'asset_validation_failed')
        size = bounds_size(stats['bounds'])
        need(all(abs(size[a] - stats.get('size', {}).get(a, -1)) <= 1e-6 for a in AXES), 'dimensions_mismatch')
        return dict(self.s.ref(obj['path']), sha256=digest(raw), bytes=len(raw), triangles=t,
                    maxTexturePx=px, bounds=stats['bounds']), raw

    def photo(self, obj, role):
        need(role in ROLES, 'image_role_invalid')
        raw = self.s.read(obj['path'], obj['sha256'], 'image')
        w, h = image_size(raw)
        need(w > 0 and h > 0 and w * h <= 100_000_000, 'image_pixels_invalid')
        need((w, h) == (obj['width'], obj['height']) and len(raw) == obj['bytes'], 'image_metadata_mismatch')
        lic = obj.get('licence')
        if isinstance(lic, str):
            spdx = {'CC BY 4.0': 'CC-BY-4.0', 'CC BY 2.0': 'CC-BY-2.0', 'CC0': 'CC0-1.0', 'CC0 1.0': 'CC0-1.0'}.get(lic, lic)
            lic = licence(spdx, obj.get('author'), obj.get('source_url'), obj.get('changes', 'unmodified'), obj.get('licence_url'))
        need(licence_complete(lic), 'image_licence_missing')
        if role in ('studio_render', 'room_render'):
            need(lic['id'] == 'CC0-1.0' and lic['author'] == 'Renoda', 'render_licence_invalid')
        return dict(self.s.ref(obj['path']), sha256=digest(raw), bytes=len(raw), width=w, height=h,
                    role=role, licence=lic, author=lic['author'], sourceUrl=lic['sourceUrl'], changes=lic['changes'])

    def receipt(self, spec, sid, kind):
        q = self.s.json(spec, kind)
        need(q.get('source_id') == sid, 'receipt_identity_mismatch')
        return q

    def render(self, spec, sid, primary_sha):
        q = self.receipt(spec, sid, 'render_receipt')
        need(q.get('source', {}).get('sha256') == primary_sha and q.get('status') == 'evidence_only'
             and q.get('terminal') is True and len(q.get('views', [])) >= 1, 'render_hash_mismatch')
        for v in q['views']:
            self.s.read(v['path'], v['sha256'], 'render_view')
        return dict(self.s.ref(spec), sha256=spec['sha256'])

    @staticmethod
    def texture_receipt_ok(receipt):
        need(receipt.get('status') == 'edited_evidence_only' and receipt.get('terminal') is True
             and receipt.get('raw_comparison', {}).get('pass') is True
             and receipt.get('typed_data', {}).get('pass') is True, 'texture_modification_receipt_invalid')

    def bind_clock_v2(self, spec, receipt, base):
        manifest = self.s.json(spec['manifest'], 'a05c_v2_manifest')
        need(len(manifest) == 1 and manifest[0].get('source_id') == CLOCK, 'clock_v2_manifest_invalid')
        row = manifest[0]
        for key, expected in [('inspection_receipt', spec['a01']), ('render_receipt', spec['render']),
                              ('edit_receipt', spec['modification'])]:
            need(self.s.ref(row[key]) == self.s.ref(expected) and row[key]['sha256'] == expected['sha256'],
                 'clock_v2_manifest_invalid')
        for key, expected_sha in [('primary', CLOCK_V2_PRIMARY_SHA), ('mobile', CLOCK_V2_MOBILE_SHA)]:
            obj = row['output' if key == 'primary' else key]
            need(obj == receipt[key] and obj['sha256'] == expected_sha, 'clock_v2_manifest_invalid')
        need(row['source']['sha256'] == base['primary']['sha256'], 'clock_v2_manifest_invalid')
        review = self.pack.get('clockRootReview', dict(root='catalog',
            path='a09-20261026/control-v1/A-05c-clock-brand-task.md', sha256=CLOCK_V2_REVIEW_SHA))
        need(review.get('sha256') == CLOCK_V2_REVIEW_SHA, 'clock_v2_review_pin')
        self.s.artifact(review, 'a05c_v2_root_visual_review')
        self.visuals.append((dict(source_id=CLOCK, primary_sha256=CLOCK_V2_PRIMARY_SHA,
                                 appearance_decision='pass'), review))

    def override(self, sid, base):
        spec = self.overrides.get(sid)
        need(spec, 'visible_brand_mark' if sid == CLOCK else 'glass_invisible')
        receipt = self.receipt(spec['a01'], sid, 'override_a01')
        need(receipt.get('status') == 'numeric_pass' and receipt.get('terminal') is True, 'override_numeric_failed')
        p, raw = self.asset(receipt.get('primary'))
        m, mobile = self.asset(receipt.get('mobile'), True)
        need(p['sha256'] != base['primary']['sha256'] and receipt['input_sha256'] == p['sha256'], 'override_not_new')
        need(m['sha256'] != p['sha256'], 'mobile_equals_primary')
        self.render(spec['render'], sid, p['sha256'])
        if sid == CLOCK:
            root = self.s.ref(base['primary']['path'])['root']
            for ref in (p, m, spec['a01'], spec['render'], spec['modification']):
                resolved = self.s.ref(ref)
                need(resolved['root'] == root and PurePosixPath(resolved['path']).parts[0] == 'a05c-20261026',
                     'clock_lineage_missing')
            need(m['sha256'] != (base.get('mobile') or {}).get('sha256'), 'clock_mobile_not_new')
            edit = self.receipt(spec['modification'], sid, 'a05c')
            self.texture_receipt_ok(edit)
            need(edit.get('output', {}).get('sha256') == p['sha256'] or
                 edit.get('primary', {}).get('sha256') == p['sha256'], 'clock_lineage_missing')
            need(receipt['metadata'].get('a05c_lineage', {}).get('edit_receipt_sha256') ==
                 spec['modification']['sha256'] and edit.get('source', {}).get('sha256') ==
                 base['primary']['sha256'] and edit.get('raw_comparison', {}).get('pass') is True
                 and edit.get('typed_data', {}).get('pass') is True, 'clock_lineage_missing')
        else:
            need(p['sha256'] == VANITY_SHA, 'glass_promotion_hash')
            edit = self.receipt(spec['modification'], sid, 'a08d')
            marker = self.s.json(spec['marker'], 'a08d_completion')
            need(marker.get('status') == 'complete_experiment' and marker.get('terminal') is True, 'glass_marker_invalid')
            entry = next((x for x in marker.get('results', []) if x.get('source_id') == sid), {})
            need(entry.get('receipt', {}).get('sha256') == spec['modification']['sha256']
                 and entry.get('glb', {}).get('sha256') == p['sha256'], 'glass_marker_invalid')
            self.s.artifact(marker['summary'], 'a08d_summary')
            self.s.artifact(edit['snapshot'], 'a08d_snapshot')
            self.s.artifact(edit['tool'], 'a08d_tool')
            lineage = receipt['metadata'].get('a08d_lineage', {})
            need(lineage.get('patch_receipt', {}).get('sha256') == spec['modification']['sha256']
                 and lineage.get('marker_sha256') == spec['marker']['sha256'], 'glass_lineage_missing')
            prior = self.receipt(lineage['prior_a06_receipt'], sid, 'a06')
            need(prior == base and edit.get('source', {}).get('sha256') == base['primary']['sha256']
                 and edit.get('output', {}).get('sha256') == p['sha256'], 'glass_lineage_missing')
            _, old = self.asset(base['primary'])
            verify_blend_change(old, raw, mobile)
        if sid == CLOCK and spec.get('landedV2') is True:
            self.bind_clock_v2(spec, receipt, base)
        # Overrides require an explicit exact-hash pass, never a pending-review flag.
        need(any(r.get('source_id') == sid and r.get('primary_sha256') == p['sha256'] and
                 r.get('appearance_decision') in ('pass', 'pass_contact_sheet') for r, _ in self.visuals),
             'visible_brand_mark' if sid == CLOCK else 'glass_invisible')
        return receipt, spec['a01']

    def build_record(self, sid, row):
        source = SOURCES[row['source_kind']]
        model = sid.removeprefix('abo-') if source == 'abo' else sid.removeprefix('fixture-')
        read_start = len(self.s.log)
        record = dict(schema=SCHEMA, sourceId=sid, source=source, modelId=model, upstreamItemId=None,
                      familyKey=None, status='accepted', reasons=[], flags=[], selectedSeed=True,
                      categorySlug=row.get('category_hint'), mount=None, role='object',
                      originPolicy='editor_bbox_bottom_center', primary=None, mobile=None,
                      mobileMissingReason=None, images=[], dimensions=None, scaleBasis=None,
                      licence=None, modifications=[], receipts=dict(a01=None, a03=[], a04=None, a06=None),
                      visual=dict(state='not_checked', ledger=None), attestations={}, sourceArtifacts=[])
        def fail(code):
            if code not in record['reasons']:
                record['reasons'].append(code)
        def flag(code, detail):
            record['flags'].append(dict(code=code, detail=detail))
        def attempt(fn, fallback=None):
            try:
                return fn()
            except (GateError, OSError, ValueError, KeyError, TypeError, IndexError, AttributeError, struct.error) as e:
                fail(str(e) if isinstance(e, GateError) else 'evidence_invalid')
                return fallback
        owner_drop = sid in DROPS or row.get('owner_drop') is True
        partition = row.get('partition')
        binding_excluded = partition == 'a04_binding_quarantine' or (source == 'renoda-fixture' and
            self.fixtures.get(model, {}).get('kind') in ('door', 'window', 'oven', 'hob'))
        if binding_excluded:
            fail('excluded_binding')
        if partition in ('replaced_predecessor', 'legacy_curated_model_failure_outside_266',
                         'sam_numerical_failure_outside_266'):
            fail({'replaced_predecessor': 'replaced_predecessor',
                  'legacy_curated_model_failure_outside_266': 'legacy_asset_failure',
                  'sam_numerical_failure_outside_266': 'a02_fit_failed'}[partition])
        selected = not owner_drop and not binding_excluded and partition not in ('replaced_predecessor', 'a04_binding_quarantine',
                    'legacy_curated_model_failure_outside_266', 'sam_numerical_failure_outside_266')
        record['selectedSeed'] = selected
        if selected != (sid in self.b_selection):
            flag('selection_difference', dict(aSelected=selected, bSelected=sid in self.b_selection))
        facts = row.get('facts', {})
        if 'category_review_vs_sparse_metadata_conflict' in row.get('issues', []):
            flag('category_review_vs_sparse_metadata_conflict', facts.get('category', {}))
        if sid in CURTAINS:
            record['categorySlug'] = 'tablo'
            flag('b_curtain_exclusion_conflict', 'Owner keeps reviewed artwork; B policy reconciliation pending')
        base, final_ref = self.final.get(sid, (None, None))
        final = base
        if base and sid in (CLOCK, VANITY):
            replacement = attempt(lambda: self.override(sid, base))
            if replacement:
                final, final_ref = replacement
                mod = self.overrides[sid]['modification']
                record['modifications'].append(dict(kind='a05c' if sid == CLOCK else 'a08d',
                       receipt=dict(self.s.ref(mod), sha256=mod['sha256']), note='verified replacement'))
        if final:
            def lineage():
                need(final.get('status') == 'numeric_pass' and final.get('terminal') is True, 'final_numeric_failed')
                rp = self.s.ref(str(Path(final['primary']['path']).parent / 'receipt.json'))
                # An indexed receipt is authoritative only if its on-disk copy equals the pinned row.
                raw = self.s.path(rp).read_bytes()
                self.s.read(rp, digest(raw), 'final_a01_receipt')
                need(strict(raw) == final, 'final_receipt_mismatch')
                record['receipts']['a06'] = dict(rp, sha256=digest(raw))
                meta = final['metadata']
                if sid not in CURTAINS:
                    record['categorySlug'] = meta.get('category_slug') or record['categorySlug']
                # A-05c v2 starts from A-06; its authenticated edit source preserves that origin lineage.
                link = base['metadata']['a04_lineage'] if sid == CLOCK and final is not base else meta['a04_lineage']
                ref = dict(path=link['receipt_path'], sha256=link['receipt_sha256'])
                a04 = self.receipt(ref, sid, 'a04_receipt')
                need(a04.get('status') == 'staged' and a04.get('output', {}).get('sha256') == base['input_sha256']
                     and base['primary']['sha256'] == base['input_sha256'], 'a04_lineage_broken')
                record['receipts']['a04'] = dict(self.s.ref(ref['path']), sha256=ref['sha256'])
                original_ref = a04['metadata']['a01_receipt']
                original = self.receipt(original_ref, sid, 'original_a01')
                need(original.get('primary', {}).get('sha256') == a04['metadata']['input_sha256'], 'a01_lineage_broken')
                self.s.artifact(original['primary'], 'pre_a04_primary')
                self.s.artifact(a04['output'], 'a04_staged')
                record['receipts']['a01'] = dict(self.s.ref(original_ref), sha256=original_ref['sha256'])
                record['modifications'].append(dict(kind='a04_translation', receipt=record['receipts']['a04'],
                                                      note=a04['action']))
                mods = self.pack.get('modifications', {}).get(sid, [])
                if sid in {'abo-B07Y2C57KD', 'abo-B082MY2MX3', 'fridge-combi'}:
                    need(any(m.get('kind') == ('a05b' if sid == 'fridge-combi' else 'a05') for m in mods),
                         'texture_modification_lineage_missing')
                for mod in self.pack.get('modifications', {}).get(sid, []):
                    change = self.receipt(mod['receipt'], sid, mod['kind'])
                    if mod['kind'] in ('a05', 'a05b', 'a05c'):
                        self.texture_receipt_ok(change)
                    need(change.get('output', {}).get('sha256') == original['primary']['sha256'] or
                         change.get('primary', {}).get('sha256') == original['primary']['sha256'],
                         'texture_modification_lineage_broken')
                    record['modifications'].append(dict(kind=mod['kind'], receipt=dict(self.s.ref(mod['receipt']),
                                                       sha256=mod['receipt']['sha256']), note=mod['note']))
                return a04
            a04 = attempt(lineage)
            primary = attempt(lambda: self.asset(final.get('primary')))
            if primary:
                record['primary'], _ = primary
                record['dimensions'] = bounds_size(record['primary']['bounds'])
                if a04:
                    b = record['primary']['bounds']
                    residual = max(abs((b['min'][0] + b['max'][0]) / 2), abs(b['min'][1]),
                                   abs((b['min'][2] + b['max'][2]) / 2))
                    tolerance = 1e-4 if a04['action'] == 'preserve_bytes' else 1e-6
                    if residual > tolerance:
                        fail('origin_residual')
                    contract = a04['metadata']
                    anchor = contract.get('anchor')
                    mount = {'FLOOR': 'floor', 'WALL': 'wall', 'CEILING': 'ceiling'}.get(anchor)
                    rationale = contract.get('placement_evidence', {}).get('rationale', '')
                    role = self.loaded['category_roles'].get(record['categorySlug'], {})
                    if 'SURFACE' in rationale and 'surface' in role.get('mounts', []):
                        mount = 'surface'
                    record['mount'] = mount
                    if not role:
                        flag('category_missing_from_b', record['categorySlug'])
                    elif mount not in role.get('mounts', []):
                        flag('mount_policy_conflict', dict(mount=mount, allowed=role.get('mounts')))
                    ev = contract.get('front_evidence', {})
                    if ev.get('approved') is True and ev.get('front_basis') == '+Z':
                        front_ref = dict(path=ev['view_receipt_path'], sha256=ev['view_receipt_sha256'])
                        if attempt(lambda: self.render(front_ref, sid, ev.get('source_sha256'))):
                            record['attestations']['front'] = dict(value='+Z', evidenceSha256=front_ref['sha256'],
                                sourceSha256=ev['source_sha256'], finalPrimarySha256=record['primary']['sha256'],
                                lineageSha256=record['receipts']['a04']['sha256'])
                    else:
                        flag('front_not_attested', 'No approved A-04 +Z evidence')
            if final.get('mobile') is None:
                record['mobileMissingReason'] = ('BOUNDS_DRIFT' if sid == 'abo-B0857JPHNF' else
                     'MOBILE_DERIVATIVE_FAILED' if sid == 'toilet-close-coupled' else 'NOT_PRODUCED')
                flag('mobile_missing', record['mobileMissingReason'])
            else:
                mobile = attempt(lambda: self.asset(final['mobile'], True))
                if mobile:
                    record['mobile'], _ = mobile
                    if record['primary']:
                        if record['mobile']['sha256'] == record['primary']['sha256']:
                            fail('mobile_equals_primary')
                        pb, mb = record['primary']['bounds'], record['mobile']['bounds']
                        if any(abs(pb[side][i] - mb[side][i]) > max(1e-4, (pb['max'][i] - pb['min'][i]) * .001)
                               for i in range(3) for side in ('min', 'max')):
                            fail('mobile_bounds_drift')
            psha = (record['primary'] or {}).get('sha256')
            render_specs = self.overrides[sid].get('render') if final is not base else None
            candidates = [render_specs] if render_specs else self.pack.get('renderReceipts', {}).get(sid, facts.get('render', {}).get('receipts', []))
            for spec in candidates:
                ref = attempt(lambda spec=spec: self.render(spec, sid, psha))
                if ref:
                    record['receipts']['a03'].append(ref)
            if not record['receipts']['a03']:
                fail('exact_hash_render_missing')
            matching = [(v, ref) for v, ref in self.visuals
                        if v.get('source_id') == sid and v.get('primary_sha256') == psha]
            # Holds at the same hash always win over passes.
            holds = [(v, ref) for v, ref in matching if v.get('appearance_decision') in ('hold', 'fail')]
            passes = [(v, ref) for v, ref in matching if v.get('appearance_decision') in ('pass', 'pass_contact_sheet')]
            if holds:
                record['visual'] = dict(state='fail', ledger=dict(self.s.ref(holds[0][1]), sha256=holds[0][1]['sha256']))
                fail('visual_asset_failure')
            elif passes:
                ref = passes[-1][1]
                self.s.artifact(ref, 'visual_ledger')
                record['visual'] = dict(state='pass', ledger=dict(self.s.ref(ref), sha256=ref['sha256']))
                record['attestations']['appearance'] = dict(value='pass', evidenceSha256=ref['sha256'], primarySha256=psha)
            else:
                flag('visual_not_checked', 'No exact-final-hash root pass; root review pending')
        else:
            fail('final_a01_missing')
            record['mobileMissingReason'] = 'NOT_PRODUCED'
        attempt(lambda: self.add_source(record, row, attempt, fail, flag))
        if owner_drop:
            record.update(status='rejected', selectedSeed=False)
            fail('owner_drop_visual_hold')
        elif record['reasons']:
            record['status'] = 'quarantined'
        else:
            record['reasons'] = ['gates_passed_with_flags' if record['flags'] else 'gates_passed']
        record['reasons'].sort()
        used = set(self.s.log[read_start:])
        record['sourceArtifacts'].extend(self.s.seen[k] for k in sorted(used))
        return record

    def add_source(self, record, row, attempt, fail, flag):
        sid, source, model = record['sourceId'], record['source'], record['modelId']
        evidence = None
        if source == 'abo':
            mapped = self.mapped.get(model)
            if not mapped:
                fail('abo_mapping_missing')
            else:
                record['upstreamItemId'] = mapped['item_id']
                keys = [k for k, ids in self.loaded['abo_families'].items() if mapped['item_id'] in ids]
                if len(keys) != 1:
                    fail('family_missing_or_ambiguous')
                else:
                    record['familyKey'] = unicodedata.normalize('NFC', keys[0])
                ext = mapped['ext']
                evidence = dict(kind='source_model_extent', values=dict(width=ext[0], depth=ext[2], height=ext[1]),
                                evidenceSha256=self.inputs['abo_mapped']['sha256'])
                if mapped.get('slug') != record['categorySlug']:
                    flag('b_mapped_category_difference', dict(a=record['categorySlug'], b=mapped.get('slug')))
            record['licence'] = licence('CC-BY-4.0', 'Amazon.com', 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
                                        'origin translation; optimisation; mobile derivative; see modifications')
            # A list is the A-08a inspected contract; B list is ONLY seed-abo/out/manifest.jsonl images.
            photos = row.get('facts', {}).get('photos', {}).get('photos', [])
            for p in photos:
                image = attempt(lambda p=p: self.photo(p, 'catalogue_photo'))
                if image:
                    record['images'].append(image)
            listed = self.abo_photos.get(model, {}).get('images', [])
            b_names = [p['file'] for p in listed]
            b_hashes = []
            for name in b_names:
                def b_photo(name=name):
                    ref = dict(root='abo', path='out/img/' + name)
                    path = self.s.path(ref)
                    need(path.is_file() and path.stat().st_size <= 32 * 1024**2, 'b_photo_missing')
                    raw = path.read_bytes()
                    self.s.read(ref, digest(raw), 'b_photo_crosswalk_observation')
                    w, h = image_size(raw)
                    return dict(file=name, sha256=digest(raw), width=w, height=h)
                try:
                    b_hashes.append(b_photo())
                except (GateError, OSError, ValueError, struct.error):
                    flag('b_photo_crosswalk_incomplete', name)
            b_distinct = len({p['sha256'] for p in b_hashes if min(p['width'], p['height']) >= 800})
            record['photoCrosswalk'] = dict(aPaths=[p['path'] for p in record['images']], bFiles=b_names,
                bRehearsalFailure=sid in self.b_photo_failures, bPhotos=b_hashes, bDistinctEligible=b_distinct,
                samePhotoList=sorted(Path(p['path']).name for p in record['images']) == sorted(b_names))
        else:
            filename = 'sam-approved-nominal.json' if source == 'renoda-sam3d' else 'fixture-generator-params.json'
            value = next((v for v in self.scale_files[filename]['records'] if v['modelId'] == model), None)
            if value:
                evidence = dict(kind=self.scale_files[filename]['kind'], values=value['values'],
                                evidenceSha256=digest(encode(self.scale_files[filename])))
                record['sourceArtifacts'].append(dict(root='output', path=filename, kind=evidence['kind'],
                                                      sha256=evidence['evidenceSha256']))
            else:
                fail('scale_basis_missing')
                if model in getattr(self, 'sam_scale_errors', {}):
                    fail(self.sam_scale_errors[model])
                if model in self.fixture_errors:
                    fail(self.fixture_errors[model])
            if source == 'renoda-fixture':
                record['licence'] = licence('CC0-1.0', 'Renoda', 'https://creativecommons.org/publicdomain/zero/1.0/',
                                            'generated; origin translation; mobile derivative')
            else:
                provenance = self.sam.get(model)
                if not provenance:
                    fail('sam_provenance_missing')
                else:
                    record['photoProvenance'] = dict(sourceUrl=provenance.get('photo'), licence=provenance.get('licence'),
                        author=provenance.get('author'), changes='brand logos painted out of the model input',
                        paintedInputRetained=False)
                    if not all(record['photoProvenance'].get(k) for k in ('sourceUrl', 'licence', 'author')):
                        fail('sam_provenance_missing')
                model_licence = self.pack.get('samModelLicence')
                record['licence'] = model_licence
                if not model_licence or model_licence.get('id') != 'LicenseRef-Meta-SAM' or not self.pack.get('samTermsEvidence'):
                    fail('model_licence_missing')
                else:
                    attempt(lambda: self.s.artifact(self.pack['samTermsEvidence'], 'sam_terms_provenance'))
                    record['generator'] = dict(endpoint='fal-ai/sam-3/3d-objects',
                                              metaLicenceUrl=self.pack.get('metaLicenceUrl'),
                                              falTermsUrl=self.pack.get('falTermsUrl'))
                    if not all(record['generator'].values()):
                        fail('model_licence_missing')
            specs = list(self.pack.get('images', {}).get(sid, []))
            room_receipt = getattr(self, 'a09c', {}).get(sid)
            if source == 'renoda-sam3d' and room_receipt:
                def room_image():
                    q = self.receipt(room_receipt, sid, 'a09c_room_receipt')
                    need(q.get('source_sha256') == (record['primary'] or {}).get('sha256')
                         and q.get('source_hash_unchanged') is True and q.get('model_unchanged') is True
                         and q.get('licence') == 'CC0-1.0' and q.get('author') == 'Renoda'
                         and q.get('status') == 'rendered_pending_review', 'a09c_receipt_invalid')
                    raw = self.s.read(q['image_path'], q['image_sha256'], 'a09c_room_image')
                    return dict(path=q['image_path'], sha256=q['image_sha256'], bytes=len(raw),
                        width=q['width'], height=q['height'], role='room_render',
                        licence=licence('CC0-1.0', 'Renoda', 'https://creativecommons.org/publicdomain/zero/1.0/',
                                        'Renoda generated room render'))
                room = attempt(room_image)
                if room:
                    specs.append(room)
            # SAM room renders must arrive through their authenticated A-09c receipts.
            if source == 'renoda-sam3d' and any(p.get('role') == 'room_render' for p in
                                               self.pack.get('images', {}).get(sid, [])):
                fail('a09c_receipt_missing')

            for p in specs:
                if p.get('role') not in ('studio_render', 'room_render'):
                    fail('render_role_invalid')
                    continue
                im = attempt(lambda p=p: self.photo(p, p['role']))
                if im:
                    record['images'].append(im)
            if source == 'renoda-sam3d' and not any(p['role'] == 'room_render' for p in record['images']):
                flag('sam_room_render_pending', 'A-09c room render not supplied; source photos are provenance only')
        record['scaleBasis'] = evidence
        if evidence:
            attempt(lambda: dimensions(evidence['values']))
            if record['dimensions'] and any(abs(record['dimensions'][a] - evidence['values'][a]) >
                  max(.005, evidence['values'][a] * .05) for a in AXES):
                fail('scale_outside_tolerance')
        if not licence_complete(record['licence']):
            fail('model_licence_missing')
        valid = {p['sha256'] for p in record['images'] if min(p['width'], p['height']) >= 800}
        if len(valid) < 2:
            if source == 'renoda-sam3d' and len(valid) == 1 and any(p['role'] == 'studio_render' for p in record['images']) and any(f['code'] == 'sam_room_render_pending' for f in record['flags']):
                flag('image_set_pending', dict(distinctEligible=len(valid), required=2))
            else:
                fail('image_set_insufficient')
        record['distinctEligibleImages'] = len(valid)

    def build(self):
        records = [self.build_record(sid, r) for sid, r in sorted(self.universe.items())]
        artifacts = sorted(self.s.seen.values(), key=lambda a: (a['root'], a['path']))
        top_refs = [dict(self.s.ref(v), sha256=v['sha256'], kind=k) for k, v in self.inputs.items()]
        for r in records:
            r['sourceArtifacts'].extend(top_refs)
        reasons, flags = collections.defaultdict(list), collections.defaultdict(list)
        for r in records:
            if r['status'] != 'accepted':
                for code in r['reasons']:
                    reasons[code].append(r['sourceId'])
            for f in r['flags']:
                flags[f['code']].append(r['sourceId'])
        selected = {r['sourceId'] for r in records if r['selectedSeed']}
        summary = dict(schema=SCHEMA, records=len(records), expectedVisualNotCheckedBaseline=76,
            observedA08aVisualNotChecked=self.reconciliation['summary']['current_counts']['visual'].get('not_checked'),
            declaredRoots=sorted([*self.s.roots, 'output']),
            sources=dict(collections.Counter(r['source'] for r in records)),
            statuses=dict(collections.Counter(r['status'] for r in records)),
            sourceStatusCounts={src: dict(collections.Counter(r['status'] for r in records if r['source'] == src))
                                for src in sorted(SOURCES.values())},
            quarantinesAndRejections=dict(reasons),
            flags=dict(flags), categoryConflictIds=[r['sourceId'] for r in records if any(
                f['code'] == 'category_review_vs_sparse_metadata_conflict' for f in r['flags'])],
            selectionDiff=dict(aOnly=sorted(selected - self.b_selection), bOnly=sorted(self.b_selection - selected)),
            bPhotoFailureListCount=len(self.b_photo_failures),
            bPhotoFailuresAbsentFromUniverse=sorted(self.b_photo_failures - set(self.universe)),
            photoCrosswalk=[dict(sourceId=r['sourceId'], **r['photoCrosswalk'],
                distinctEligible=r['distinctEligibleImages']) for r in records if 'photoCrosswalk' in r],
            inputHashes=artifacts, importReady=False)
        files = {name: encode(value) for name, value in self.scale_files.items()}
        files['final-manifest-v1.jsonl'] = b''.join(encode(r) for r in records)
        summary['manifestSha256'] = digest(files['final-manifest-v1.jsonl'])
        files['SUMMARY.json'] = encode(summary)
        files['INPUTS.json'] = encode(dict(schema='keyif.a09-input-pins/1', artifacts=artifacts))
        report = ['# A-09 final manifest report', '', 'Prepared data only; no live publication.', '',
                  f'Universe: {len(records)}. A-08a visual-not-checked baseline: 76.', '',
                  '## Status counts', '', json.dumps(summary['statuses'], sort_keys=True), '',
                  '## Flags', '']
        for code, ids in sorted(flags.items()):
            report.extend([f'### {code} ({len(ids)})', '', ', '.join(ids), ''])
        report.extend(['## Flag details', ''])
        for r in records:
            for f in r['flags']:
                report.append(f"- {r['sourceId']}: {f['code']}: {json.dumps(f['detail'], ensure_ascii=False, sort_keys=True)}")
        report.extend(['', '## Quarantines and rejections', ''])
        for code, ids in sorted(reasons.items()):
            report.extend([f'### {code} ({len(ids)})', '', ', '.join(ids), ''])
        report.extend(['## Selection difference', '', json.dumps(summary['selectionDiff'], sort_keys=True), '',
                       '## ABO photo crosswalk', '',
                       'A: exact A-08a inspected photo contract, never merged with B. B: all images listed',
                       'in the pinned seed-abo/out/manifest.jsonl for that model. Compare byte hashes and',
                       'short edge >=800; filenames alone do not prove distinct content.', '',
                       '| ID | A eligible distinct | Same list | B failure |', '|---|---:|---|---|'])
        for r in summary['photoCrosswalk']:
            report.append(f"| {r['sourceId']} | {r['distinctEligible']} | {r['samePhotoList']} | {r['bRehearsalFailure']} |")
        files['A-09-final-manifest-report.md'] = ('\n'.join(report) + '\n').encode()
        self.s.recheck()
        return files, summary


def publish(output, files, store):
    p = Path(output).absolute()
    Store.no_links(p)
    need(p.parent.is_dir() and not p.exists(), 'exclusive_output_required')
    need(all(not root.is_relative_to(p) for root in store.roots.values()), 'output_overlaps_input_root')
    need(all(not store.path(ref).is_relative_to(p) for ref in store.seen.values()), 'output_overlaps_input_file')
    store.recheck()
    p.mkdir(mode=0o700)
    for name, raw in files.items():
        with (p / name).open('xb') as f:
            f.write(raw)
    for name, raw in files.items():
        need((p / name).read_bytes() == raw, 'output_verification_failed')
    store.recheck()
    marker = encode(dict(schema=SCHEMA, files={n: digest(raw) for n, raw in sorted(files.items())}))
    with (p / 'COMPLETED.json').open('xb') as f:
        f.write(marker)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--root', action='append', required=True, metavar='NAME=PATH')
    ap.add_argument('--inputs', required=True, help='Input pack path, inside a declared root')
    ap.add_argument('--inputs-sha256', required=True)
    choice = ap.add_mutually_exclusive_group(required=True)
    choice.add_argument('--check', action='store_true', help='Read/hash/build in memory; writes nothing')
    choice.add_argument('--output-root', help='Fresh exclusive directory; may be below catalog, never an input ancestor')
    args = ap.parse_args(argv)
    try:
        pairs = [v.split('=', 1) for v in args.root]
        need(all(len(p) == 2 for p in pairs) and len({p[0] for p in pairs}) == len(pairs), 'root_argument')
        store = Store(dict(pairs))
        pack = strict(store.read(args.inputs, args.inputs_sha256, 'input_pack'))
        need(pack.get('schema') == 'keyif.a09-build-inputs/1', 'input_pack_schema')
        print('A08a expected visual_not_checked baseline: 76 (owner directive: flag, not policy quarantine)', file=sys.stderr)
        files, summary = Builder(store, pack).build()
        if args.output_root:
            publish(args.output_root, files, store)
        print(json.dumps({k: summary[k] for k in ('records', 'statuses', 'sources', 'manifestSha256')}, sort_keys=True))
        return 0
    except (GateError, OSError, ValueError, KeyError, TypeError, IndexError, AttributeError) as e:
        print('A09_FAILED: ' + (str(e) if isinstance(e, GateError) else type(e).__name__), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
