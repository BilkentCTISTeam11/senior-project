#!/usr/bin/env python3
"""CV2-05f S5: policy screens + A-shape additions bundle (`keyif.a09-final/1`) over the verified S1..S4 shard summaries.

Loads A's `build-a09-final-manifest.py` BYTES once (sha pinned, interface checked) and uses only its pure helpers (`Store`,
`encode`, `digest`, `strict`, `bounds_size`, `publish`, `need`, `GateError`, `image_size`). It does NOT subclass `Builder`:
that class asserts A's 285/267 universe and the A-03 visual evidence paths. Nothing here reads a network, DB or R2.
"""
import argparse
import collections
import hashlib
import importlib.util
import inspect
import json
from pathlib import Path
import sys
import types
import unicodedata

HERE = Path(__file__).absolute().parent
A_SHA = 'f51e38193e63c53ba6f5a1b08a15da7748701566981ee21cb44bc97fe940556f'
SHARED_KINDS = ('fixtures_base', 'fixtures_fix', 'fixtures_fix2', 'abo_mapped', 'abo_families')
SOURCE_URL = 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html'
TERMS_URL = 'https://creativecommons.org/licenses/by/4.0/'
BULK_KINDS = dict(policy='bulk_profile', candidates='bulk_candidates', sibling='bulk_sibling_of_seeded', flags='bulk_flag_decisions', families='bulk_families')


def load_a(file):
    file = Path(file).absolute()
    if 'renoda-veri' in file.parts or any(p.is_symlink() for p in (file, *file.parents)):
        raise ValueError('unsafe_a_builder_path')
    raw = file.read_bytes()  # one read: execute these authenticated bytes
    if hashlib.sha256(raw).hexdigest() != A_SHA:
        raise ValueError('a_builder_hash_mismatch')
    module = types.ModuleType('cv2_05f_pinned_a09')
    module.__file__ = str(file)
    exec(compile(raw, str(file), 'exec'), module.__dict__)
    names = ('Store', 'publish', 'encode', 'digest', 'strict', 'bounds_size', 'need', 'GateError', 'image_size', 'SCHEMA', 'MEASURED_BASIS_NOTE', 'SOURCES')
    if not all(hasattr(module, n) for n in names) or module.SCHEMA != 'keyif.a09-final/1':
        raise ValueError('a_builder_interface_changed')
    for fn, params in (('publish', ('output', 'files', 'store')), ('bounds_size', ('bounds',)), ('image_size', ('raw',))):
        if tuple(inspect.signature(getattr(module, fn)).parameters) != params:
            raise ValueError('a_builder_interface_changed')
    return module


def load_runner():
    spec = importlib.util.spec_from_file_location('cv2_05f_runner_for_builder', HERE / 'run-cv2-05f.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def map_code(table, code):
    """tool code or tool status -> lowercase A09 reason, else None (the caller quarantines as evidence_invalid and reports it)."""
    return table['codes'].get(code) or table['statuses'].get(code)


def primary_reason(reasons, table):
    order = {r: i for i, r in enumerate(table['precedence'])}
    return sorted(reasons, key=lambda r: (order.get(r, len(order)), r))[0]


class Build:
    def __init__(self, runner, ctx, a, store, table, mapped, families, roles, calibration, flag_decisions=None):
        self.r, self.ctx, self.a, self.s, self.table = runner, ctx, a, store, table
        self.mapped = {m['id']: m for m in mapped}
        self.families, self.roles, self.cal = families, roles, calibration
        self.policy = ctx.policy
        self.policy_sha = ctx.control['policySha256']
        self.released = {d['id'] for d in (flag_decisions or {}).get('decisions', []) if d.get('decision') == 'fine'}
        self.unmapped = collections.Counter()
        self.mobile_warnings = collections.Counter()
        self.flag_effective = set()
        blocking = self.policy['frontScreen'].get('blocking', True)
        if not isinstance(blocking, bool):
            raise ValueError('policy_front_blocking_not_boolean')
        self.front_blocking = blocking
        self.margins = []

    # ---------------------------------------------------------------- file helpers
    def pin(self, path, kind):
        raw = Path(path).read_bytes()
        sha = self.a.digest(raw)
        self.s.read(str(path), sha, kind)
        ref = self.s.ref(str(path))
        return dict(root=ref['root'], path=ref['path'], sha256=sha), len(raw)

    def artifact(self, spec, kind):
        ref, size = self.pin(spec['path'], kind)
        if spec['sha256'] != ref['sha256']:
            raise self.a.GateError('hash_mismatch')
        return dict(ref, kind=kind), size

    def json_of(self, spec):
        return self.a.strict(self.r.base.read(spec['path'], spec['sha256']))

    # ---------------------------------------------------------------- pools and front screen
    def prepare(self, items):
        cand = self.ctx.candidates
        live = [c for c in cand.values() if not c['prequarantine']]
        self.pool = collections.defaultdict(lambda: dict(largest=[], height=[], depth=[]))
        extra = [dict(category=r['category'], ext=r['ext']) for r in self.cal['references']]
        for c in [dict(category=c['slug'], ext=c['ext']) for c in live] + extra:
            ax = self.r.screens.axes_from_ext(c['ext'])
            p = self.pool[c['category']]
            p['largest'].append(max(ax.values()))
            p['height'].append(ax['height'])
            p['depth'].append(ax['depth'])
        self.features, rows = {}, []
        for sid, item in items.items():
            spec = item['receipts'].get('s1f')
            if spec:
                f = self.json_of(spec)
                self.features[sid] = f
                c = cand[sid[4:]]
                rows.append(dict(id=sid, category=c['slug'], family=c['family'], c=f['c']))
        refs = [dict(id='ref-' + r['id'], category=r['category'], family=r.get('family'), c=r['c']) for r in self.cal['references']]
        self.front = self.r.screens.front_screen(rows, refs, self.policy)
        for sid in self.released:
            if self.front['verdicts'].get(sid) == 'front_suspect_flipped':
                self.front['verdicts'][sid] = 'front_screened'
        self.front['flagged'] = sorted(i for i, v in self.front['verdicts'].items() if v == 'front_suspect_flipped')
        self.dhash = {}
        for sid, item in items.items():
            spec = item['receipts'].get('s1f_images')
            if spec:
                self.dhash[sid] = {i['sha256']: i['dhash'] for i in self.json_of(spec)['images']}

    # ---------------------------------------------------------------- one record
    def record(self, cid, item):
        a, c, sid = self.a, self.ctx.candidates[cid], 'abo-' + cid
        role = self.roles.get(c['slug'])
        reasons, flags = set(), []
        try:
            anchor, mount, _ = self.r.contracts.anchor_for(self.ctx.defaults, sid, c['slug'], c.get('mountOverride'))
        except ValueError:      # a slug missing from the mount table is a quarantine, not a stop
            reasons.add('category_not_canonical_leaf')
            mount = role['defaultMount'] if role else 'floor'
        if role is not None and role['mounts'] == ['surface']:
            mount = 'surface'
        receipts = item.get('receipts', {})
        # --- tool-side outcomes
        if item['status'] == 'skipped':
            reasons.add(item['reason'])
        elif not item['passed']:
            for code in item.get('codes') or [item['status']]:
                mapped = map_code(self.table, code)
                if mapped is None:
                    self.unmapped[code] += 1
                reasons.add(mapped or 'evidence_invalid')
        refs = {}
        for key, kind in (('s1', 'original_a01'), ('s3', 'a04_receipt'), ('s4', 'final_a01_receipt'), ('s1f', 'front_screen_receipt')):
            if key in receipts:
                refs[key] = self.artifact(receipts[key], kind)[0]
        s4 = self.json_of(receipts['s4']) if 's4' in receipts else None
        has_primary = bool(s4 and s4['status'] == 'numeric_pass' and 's3' in refs)
        primary = mobile = dims = basis = None
        images, distinct, front = [], 0, None
        if has_primary:
            primary, _ = self.asset(s4['primary'], 'primary')
            if s4.get('mobile'):
                mobile, _ = self.asset(s4['mobile'], 'mobile')
            try:
                size = a.bounds_size(primary['bounds'])
                ax = dict(width=c['ext'][0], depth=c['ext'][2], height=c['ext'][1])
                dims = size
                basis = dict(kind='source_model_extent', values=ax, evidenceSha256=self.ctx.control['inputs']['mapped']['sha256'])
            except a.GateError:
                reasons.add('bounds_invalid')
                size = None
            if size:
                self.screens(cid, sid, c, size, mount, reasons, flags)
            images, distinct = self.images(sid, c, reasons)
            f = self.features.get(sid)
            if f and 's1f' in refs:
                s1 = self.json_of(receipts['s1'])
                front = dict(value='+Z', evidenceSha256=refs['s1f']['sha256'], sourceSha256=s1['input_sha256'], finalPrimarySha256=primary['sha256'], lineageSha256=refs['s3']['sha256'], basis='numeric_front_screen_v1', reviewer=self.ctx.reviewer)
            if not mobile:
                reasons.add('mobile_missing')
        if c['slug'] not in self.roles:
            reasons.add('category_not_canonical_leaf')
        verdict = self.front['verdicts'].get(sid)
        if verdict == 'front_unscreened' and has_primary:
            flags.append(dict(code='front_unscreened', detail='no consensus sign for the category'))
        pt = self.pt_conflict(c)
        if pt:
            flags.append(dict(code='category_pt_conflict', detail=pt))
        flags += [dict(code='numeric_gate_only', detail=dict(profile='bulk-abo-1', policySha256=self.policy_sha)), dict(code='visual_not_checked', detail=None)]
        flags.sort(key=lambda f: f['code'])
        mobile_reason = None
        if has_primary and not mobile:
            codes = {w.get('code') for w in s4.get('warnings', [])}
            drift = any('BOUNDS_DRIFT' in (w.get('reasons') or []) for w in s4.get('warnings', []))
            mobile_reason = 'BOUNDS_DRIFT' if drift else 'MOBILE_DERIVATIVE_FAILED' if 'MOBILE_DERIVATIVE_FAILED' in codes else 'NOT_PRODUCED'
            for w in s4.get('warnings', []):
                for code in (w.get('reasons') or [w.get('code')]):
                    self.mobile_warnings[code] += 1
        licence = dict(id='CC-BY-4.0', termsUrl=TERMS_URL, author='Amazon.com', sourceUrl=SOURCE_URL, changes=self.policy['changeNotice'], attribution='Amazon.com — CC-BY-4.0')
        accepted = not reasons
        modifications = []
        if 's3' in refs and has_primary:
            q = self.json_of(receipts['s3'])
            modifications.append(dict(kind='a04_translation' if q['action'] == 'translate_parent' else 'a04_preserve_bytes', receipt={k: refs['s3'][k] for k in ('root', 'path', 'sha256')}, note='translate to bottom centre' if q['action'] == 'translate_parent' else 'bytes preserved (already bottom centre)'))
        if has_primary and c.get('source_class') == 'repaired':
            repair_ref, _ = self.pin(Path(c['primary']['path']).parent / 'receipt.json', 'a01_repair_receipt')
            modifications.insert(0, dict(kind='a01_repair', receipt=repair_ref, note='A-01 simplification of the budget-failed source (retry53)'))
        record = dict(schema=a.SCHEMA, sourceId=sid, source='abo', modelId=cid, upstreamItemId=c['item_id'], familyKey=unicodedata.normalize('NFC', c['family']),
                      status='accepted' if accepted else 'quarantined', reasons=['gates_passed_with_flags'] if accepted else sorted(reasons), flags=flags, selectedSeed=False,
                      categorySlug=c['slug'], mount=mount, role='object', originPolicy='editor_bbox_bottom_center', primary=primary, mobile=mobile, mobileMissingReason=mobile_reason, images=images,
                      dimensions=dims, scaleBasis=basis, licence=licence, modifications=modifications,
                      receipts=dict(a01=self.ref3(refs.get('s1')), a03=[], a04=self.ref3(refs.get('s3')), a06=self.ref3(refs.get('s4'))), visual=dict(state='not_checked', ledger=None),
                      attestations=dict(front=front) if front else {}, sourceArtifacts=[refs[k] for k in ('s4', 's3', 's1', 's1f') if k in refs], distinctEligibleImages=distinct)
        return record

    @staticmethod
    def ref3(ref):
        return None if ref is None else {k: ref[k] for k in ('root', 'path', 'sha256')}

    def asset(self, spec, kind):
        ref, size = self.pin(spec['path'], kind)
        stats = spec['stats']
        return dict(ref, bytes=spec['bytes'], triangles=stats['triangleCount'], maxTexturePx=int(stats['maxTextureSize']), bounds=dict(min=stats['bounds']['min'], max=stats['bounds']['max'])), size

    def screens(self, cid, sid, c, size, mount, reasons, flags):
        sc, pol, pool = self.r.screens, self.policy, self.pool[c['slug']]
        if sc.scale_basis_mismatch(c['ext'], size):
            reasons.add('scale_basis_mismatch')
        if sc.scale_outlier(sc.largest_dimension(c['ext']), pool['largest'], pol):
            reasons.add('scale_outlier')
        if sc.geometry_suspect(size, pool['height'], pool['depth'], pol):
            reasons.add('mount_geometry_suspect')
        if sc.category_cap_exceeded(size, c['slug'], pol):
            reasons.add('category_cap_exceeded')
        role = self.roles.get(c['slug'])
        if role is not None and mount not in role['mounts']:
            reasons.add('mount_default_conflict')
        flipped = self.front['verdicts'].get(sid) == 'front_suspect_flipped'
        if flipped:
            self.flag_effective.add(sid)
            if self.front_blocking:
                reasons.add('front_suspect_flipped')
            else:      # information only (owner decision 2026-10-29: 0 of 34 flagged samples had a front problem): the manifest vocabulary's information flag, no quarantine
                flags.append(dict(code='front_unscreened', detail='numeric screen suspects a flipped front; not blocking in this run (policy frontScreen.blocking=false)'))
        self.margins.append(dict(id=sid, category=c['slug'], slugMapped=c.get('slugMapped', c['slug']), categoryRule=c.get('categoryRule'), mountRule=c.get('mountRule'), mount=mount, frontFlagged=flipped, family=c['family'], siblingOfSeeded=bool(c.get('siblingOfSeeded')), refCount=sum(1 for r in self.cal['references'] if r['category'] == c['slug']),
                                 margins=dict(front=self.front_margin(sid, c), scale=sc.scale_margin(sc.largest_dimension(c['ext']), pool['largest'], pol), geometry=sc.geometry_margin(size, pool['height'], pool['depth'], pol))))

    def front_margin(self, sid, c):
        """|(|c| - minAbsC)| / minAbsC for items of a consensus category (distance to the flag threshold); None when the front is unscreened."""
        f = self.features.get(sid)
        if not f or self.front['verdicts'].get(sid) == 'front_unscreened':
            return None
        edge = self.policy['frontScreen']['minAbsC']
        return abs(abs(f['c']) - edge) / edge

    def images(self, sid, c, reasons):
        a, out, seen = self.a, [], {}
        for image in c['images']:
            ref, size = self.pin(image['path'], 'abo_image')
            if ref['sha256'] != image['sha256']:
                raise a.GateError('hash_mismatch')
            width, height = a.image_size(Path(image['path']).read_bytes())
            licence = dict(id='CC-BY-4.0', termsUrl=TERMS_URL, author='Amazon.com', sourceUrl=SOURCE_URL, changes=self.policy['changeNotice'], attribution='Amazon.com — CC-BY-4.0')
            out.append(dict(ref, bytes=size, width=width, height=height, role='catalogue_photo', licence=licence, author='Amazon.com', sourceUrl=SOURCE_URL, changes=self.policy['changeNotice']))
            seen[image['sha256']] = (width, height)
        distinct = sum(1 for w, h in seen.values() if min(w, h) >= self.policy['images']['minShortEdge'])
        if distinct < self.policy['images']['minDistinct']:
            reasons.add('image_set_insufficient')
        hashes = self.dhash.get(sid)
        if hashes and not reasons & {'image_set_insufficient'}:
            sample = [dict(sha256=i['sha256'], dhash=hashes[i['sha256']], width=i['width'], height=i['height']) for i in out if i['sha256'] in hashes]
            if self.r.screens.images_near_duplicate(sample, self.policy):
                reasons.add('images_near_duplicate')
        return out, distinct

    def pt_conflict(self, c):
        table = self.cal.get('ptSlugs', {}).get(c.get('pt') or '')
        if not table or c['slug'] in table:
            return None
        return dict(pt=c['pt'], slug=c['slug'])


def build(runner, ctx, a, store, base_inputs_raw, mapped_sha, flag_decisions_spec=None, margins_out=None):
    """All records, SUMMARY, INPUTS, scale exports and report for the verified S4 chain; raises if any shard is incomplete."""
    r = runner
    r.verify_chain(ctx, 's4')
    state = r.load_state(ctx)
    items = {}
    for index in range(len(ctx.shards)):
        r.need(str(index) in state['stages'].get('s4', {}), 'shard_incomplete')
        items.update(r.verified_summary(ctx, state, 's4', index)['items'])
    need = a.need
    need(set(items) == {'abo-' + c for c in ctx.candidates}, 'item_set_mismatch')
    inputs = ctx.control['inputs']
    mapped = a.strict(r.base.read(inputs['mapped']['path'], inputs['mapped']['sha256']))
    families = a.strict(r.base.read(inputs['families']['path'], inputs['families']['sha256']))
    roles = a.strict(r.base.read(inputs['roles']['path'], inputs['roles']['sha256']))
    calibration = a.strict(r.base.read(ctx.control_dir / 'calibration-v1.json', ctx.control['calibrationSha256']))
    reasons_table = a.strict(r.base.read(ctx.tools / 'reason-codes.json'))
    flags = a.strict(r.base.read(flag_decisions_spec['path'], flag_decisions_spec['sha256'])) if flag_decisions_spec else None
    need(all(c['family'] in families for c in ctx.candidates.values()), 'candidate_family_not_in_families')      # every candidate family (detached or not) is a key of the families input
    rules = r.category_rules.compile_rules(r.base.read(ctx.tools / 'category-rules.json'))
    detached = any(c.get('familyMapped') for c in ctx.candidates.values())      # what the run actually did (the rules file may name ids that are not in this run)
    b = Build(r, ctx, a, store, reasons_table, mapped, families, roles, calibration, flags)
    b.prepare(items)
    records = [b.record(sid[4:], items[sid]) for sid in sorted(items)]
    base_pins = [p for p in a.strict(base_inputs_raw)['artifacts'] if p.get('kind') in SHARED_KINDS]
    need(sorted(p['kind'] for p in base_pins if p['kind'] in ('abo_mapped', 'fixtures_base', 'fixtures_fix', 'fixtures_fix2')) == ['abo_mapped', 'fixtures_base', 'fixtures_fix', 'fixtures_fix2'], 'base_inputs_incomplete')
    need(next(p for p in base_pins if p['kind'] == 'abo_mapped')['sha256'] == mapped_sha, 'abo_mapped_pin_mismatch')
    bulk = []
    for key, name, kind in (('policy', ctx.policy_name, BULK_KINDS['policy']), ('candidates', ctx.candidates_name, BULK_KINDS['candidates']), ('sibling', 'sibling_of_seeded.json', BULK_KINDS['sibling'])):
        ref, size = b.pin(ctx.control_dir / name, kind)
        bulk.append(dict(ref, bytes=size, kind=kind))
    if detached:
        # Reviewed family detachments (item overrides with a `family`): the manifest `familyKey`s follow the candidates, so the families input of the control is the AMENDED file. It must be
        # exactly A's pinned `abo_families` file (base INPUTS, kept as it is) with the pinned detachments applied; it is pinned next to the bulk inputs as `bulk_families` (the gate takes
        # it as `--families`, checks it against `BULK_REVIEWED_PINS.familiesSha256` and proves it differs from A's file only in ids of this bundle).
        base_fam = next((p for p in base_pins if p['kind'] == 'abo_families'), None)
        need(base_fam is not None, 'base_inputs_families_missing')
        original = a.strict(r.base.read(store.path(base_fam), base_fam['sha256']))
        need(r.encode(r.category_rules.amend_families(original, rules)) == r.base.read(inputs['families']['path'], inputs['families']['sha256']), 'families_not_the_pinned_amendment')
        ref, size = b.pin(Path(inputs['families']['path']), BULK_KINDS['families'])
        bulk.append(dict(ref, bytes=size, kind=BULK_KINDS['families']))
    if flag_decisions_spec:
        ref, size = b.pin(flag_decisions_spec['path'], BULK_KINDS['flags'])
        bulk.append(dict(ref, bytes=size, kind=BULK_KINDS['flags']))
    # provenance pins of the run itself (spec 4.3): shards, excluded families, calibration, mount table, reason mapping, tool list, control, S4 summaries
    extras = [(ctx.control_dir / 'shards-v1.json', 'bulk_shards'), (ctx.control_dir / 'excluded-families.json', 'bulk_excluded_families'), (ctx.control_dir / 'calibration-v1.json', 'bulk_calibration'),
              (ctx.control_path, 'bulk_control'), (Path(ctx.control['inputs']['roles']['path']), 'bulk_roles'), (ctx.tools / 'bulk-mount-defaults.json', 'bulk_mount_defaults'), (ctx.tools / 'reason-codes.json', 'bulk_reason_codes'),
              (ctx.tools / runner.TOOLS_LIST, 'bulk_tools_list'), (ctx.tools / 'category-rules.json', 'bulk_category_rules'), (ctx.tools / 'category-mount-widening.json', 'bulk_mount_widening')] + [(runner.summary_path(ctx, 's4', i), 'bulk_s4_summary') for i in range(len(ctx.shards))]
    for path, kind in extras:
        ref, size = b.pin(path, kind)
        bulk.append(dict(ref, bytes=size, kind=kind))
    pins = {}
    for record in records:
        for artifact in record['sourceArtifacts']:
            pins[(artifact['root'], artifact['path'])] = dict(artifact, bytes=Path(store.path(artifact)).stat().st_size)
    artifacts = sorted([*base_pins, *bulk, *pins.values()], key=lambda p: (p['root'], p['path'], p['kind']))
    keys = [(p['root'], p['path'], p['kind']) for p in artifacts]
    need(len(set(keys)) == len(keys), 'duplicate_input_pin')
    reasons, flag_ids = collections.defaultdict(list), collections.defaultdict(list)
    for rec in records:
        if rec['status'] != 'accepted':
            for code in rec['reasons']:
                reasons[code].append(rec['sourceId'])
        for f in rec['flags']:
            flag_ids[f['code']].append(rec['sourceId'])
    statuses = dict(collections.Counter(x['status'] for x in records))
    summary = dict(schema=a.SCHEMA, records=len(records), expectedVisualNotCheckedBaseline=0, observedA08aVisualNotChecked=None, declaredRoots=sorted([*store.roots, 'output']),
                   sources=dict(collections.Counter(x['source'] for x in records)), statuses=statuses,
                   sourceStatusCounts={src: dict(collections.Counter(x['status'] for x in records if x['source'] == src)) for src in sorted(a.SOURCES.values())},
                   quarantinesAndRejections=dict(reasons), flags=dict(flag_ids), categoryConflictIds=[], selectionDiff=dict(aOnly=[], bOnly=[]), bPhotoFailureListCount=0, bPhotoFailuresAbsentFromUniverse=[],
                   photoCrosswalk=[], information=dict(ownerApprovedMeasuredScaleBasis=dict(basisNote=a.MEASURED_BASIS_NOTE, sources={'renoda-sam3d': [], 'renoda-fixture': []})), inputHashes=artifacts, importReady=False)
    nominal = dict(schemaVersion=1, kind='approved_nominal', provenance=a.MEASURED_BASIS_NOTE, records=[])
    manifest = b''.join(a.encode(x) for x in records)
    summary['manifestSha256'] = a.digest(manifest)
    report_md = ['# A-09 final manifest report (CV2-05f bulk additions, numeric gates only)', '', f'Records: {len(records)}. Statuses: {json.dumps(statuses, sort_keys=True)}.', '',
                 'Every record is numeric-gate-only: front by numeric screen, appearance not reviewed.', '']
    for code, ids in sorted(reasons.items()):
        report_md += [f'### {code} ({len(ids)})', '', ', '.join(ids), '']
    files = {'final-manifest-v1.jsonl': manifest, 'SUMMARY.json': a.encode(summary), 'INPUTS.json': a.encode(dict(schema='keyif.a09-input-pins/1', artifacts=artifacts)),
             'sam-approved-nominal.json': a.encode(nominal), 'fixture-approved-nominal.json': a.encode(nominal), 'A-09-final-manifest-report.md': ('\n'.join(report_md) + '\n').encode()}
    if margins_out is not None:
        margins_out.extend(sorted(b.margins, key=lambda m: m['id']))
    return files, summary, report(b, records, items, reasons_table)


def report(b, records, items, table):
    """Counts that must reconcile: accepted + quarantined = candidates; per-primary-reason totals = quarantined."""
    per_primary, per_category, families = collections.Counter(), collections.defaultdict(lambda: collections.Counter()), collections.defaultdict(lambda: [0, 0])
    for rec in records:
        per_category[rec['categorySlug']][rec['status']] += 1
        families[rec['familyKey']][0] += 1
        if rec['status'] == 'accepted':
            families[rec['familyKey']][1] += 1
        else:
            per_primary[primary_reason(rec['reasons'], table)] += 1
    quarantined = sum(1 for r in records if r['status'] != 'accepted')
    if sum(per_primary.values()) != quarantined or quarantined + sum(1 for r in records if r['status'] == 'accepted') != len(records):
        raise ValueError('report_reconcile_mismatch')
    per_tool = collections.Counter()
    for item in items.values():
        if not item['passed']:
            for code in item.get('codes') or [item.get('reason') or item['status']]:
                per_tool[f"{item['last_stage']}:{code}"] += 1
    corrections = [c for c in b.ctx.candidates.values() if c.get('categoryRule')]
    mount_rules = [c for c in b.ctx.candidates.values() if c.get('mountOverride')]
    return dict(schema='keyif.cv2-05f-build-report/1', candidates=len(records),
                categoryCorrections=dict(rules=sorted(collections.Counter(c['categoryRule'] for c in corrections).items()), table=sorted(collections.Counter(f"{c['slugMapped']} -> {c['slug']}" for c in corrections).items()), count=len(corrections)),
                mountOverrides=dict(rules=sorted(collections.Counter(c['mountRule'] for c in mount_rules).items()), table=sorted(collections.Counter(f"{c['slug']}: {b.ctx.defaults['categories'][c['slug']]['mount']} -> {c['mountOverride']}" for c in mount_rules).items()), count=len(mount_rules)), perToolCode=dict(sorted(per_tool.items())), mobileWarnings=dict(sorted(b.mobile_warnings.items())),
                notes=['images_near_duplicate is a re-encode/resize screen (9x8 difference hash); a zero count does not mean there are no crops of one photo',
                       'perToolCode counts the raw tool code behind each non-passed item by the stage that produced it; perPrimaryReason counts the mapped manifest reason'], accepted=len(records) - quarantined, quarantined=quarantined, perPrimaryReason=dict(sorted(per_primary.items())),
                perCategory={k: dict(v) for k, v in sorted(per_category.items())}, families=dict(total=len(families), withAccepted=sum(1 for t, ok in families.values() if ok)),
                frontCoverage=b.front['coverage'], frontFlagged=sorted(b.flag_effective), frontFlaggedBlocking=b.front_blocking, frontFlaggedAccepted=sum(1 for r in records if r['status'] == 'accepted' and r['sourceId'] in b.flag_effective), frontDecidableShare=b.front['decidable_share'], unmappedToolCodes=dict(b.unmapped), policySha256=b.policy_sha)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--base', type=Path, required=True)
    parser.add_argument('--tools-list-sha256', required=True)
    parser.add_argument('--control', type=Path, required=True)
    parser.add_argument('--control-sha256', required=True)
    parser.add_argument('--a-builder', type=Path)
    parser.add_argument('--flag-decisions')
    parser.add_argument('--flag-decisions-sha256')
    parser.add_argument('--output-name', default='bundle-v1')
    args = parser.parse_args(argv)
    try:
        runner = load_runner()
        ctx = runner.Ctx(args.base, args.tools_list_sha256, args.control, args.control_sha256)
        _, pins = runner.tools_listing(ctx.tools)
        if hashlib.sha256(Path(__file__).read_bytes()).hexdigest() != pins['build-cv2-05f-manifest.py']:
            raise ValueError('builder_self_hash_mismatch')
        a = load_a(args.a_builder or ctx.tools / 'build-a09-final-manifest.py')
        catalog = ctx.base.parent
        store = a.Store(dict(catalog=catalog, abo=catalog.parent / 'seed-abo', fixtures=catalog.parent / 'seed-fixtures', sam=catalog.parent / 'seed-sam3d'))
        inputs = ctx.control['inputs']
        base_inputs = runner.base.read(inputs['baseInputs']['path'], inputs['baseInputs']['sha256'])
        spec = dict(path=args.flag_decisions, sha256=runner.base.pin_required(args.flag_decisions_sha256)) if args.flag_decisions else None
        margins = []
        files, summary, report_value = build(runner, ctx, a, store, base_inputs, inputs['mapped']['sha256'], spec, margins)
        out = ctx.base / args.output_name
        a.publish(str(out), files, store)
        runner.base.new_file(ctx.base / (args.output_name + '.report.json'), a.encode(report_value))
        runner.base.new_file(ctx.base / (args.output_name + '.margins.jsonl'), b''.join(a.encode(m) for m in margins))
        print(json.dumps(dict(records=summary['records'], statuses=summary['statuses'], manifestSha256=summary['manifestSha256'], unmappedToolCodes=report_value['unmappedToolCodes']), sort_keys=True))
        return 0
    except (ValueError, OSError, KeyError, TypeError, IndexError, StopIteration) as error:
        print(json.dumps(dict(success=False, reason=str(error))), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
