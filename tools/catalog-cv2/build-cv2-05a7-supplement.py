#!/usr/bin/env python3
"""Pinned A Builder subclass for the 15 CV2-05a7 completion records. No A source edits."""
import argparse
import copy
import hashlib
import inspect
import json
from pathlib import Path
import sys
import types

A_SHA = 'f51e38193e63c53ba6f5a1b08a15da7748701566981ee21cb44bc97fe940556f'
EQUIVALENTS_SHA = 'bdc60dc99891c6875c6ed635b4883bc503f983d9abd6898dc12cb2268f3063c2'
IDS = ('basin-countertop-rect', 'basin-pedestal', 'bin-steel-50l', 'coffee-machine-espresso', 'coffee-maker-drip', 'fan-tower', 'faucet-basin', 'fixture-hob-ceramic-60', 'fixture-hob-gas-60', 'hob-ceramic-77', 'hob-induction-portable', 'split-ac-indoor', 'toaster-oven', 'tv-40-stand', 'water-heater-instant-3l')
HOBS = ('fixture-hob-ceramic-60', 'fixture-hob-gas-60')
BASE_COMPLETED_PIN = 'acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b'
BASE_MANIFEST_PIN = '0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f'


def dedupe_artifacts(artifacts):
    seen, result = set(), []
    for artifact in artifacts:
        key = (artifact['root'], artifact['path'], artifact['sha256'], artifact['kind'])
        if key not in seen:
            seen.add(key)
            result.append(artifact)
    return result


def load_a(file):
    file = Path(file).absolute()
    if 'renoda-veri' in file.parts or any(p.is_symlink() for p in (file, *file.parents)):
        raise ValueError('unsafe_a_builder_path')
    raw = file.read_bytes()  # exactly one read; execute these authenticated bytes, not a second path load
    if hashlib.sha256(raw).hexdigest() != A_SHA:
        raise ValueError('a_builder_hash_mismatch')
    module = types.ModuleType('cv2_pinned_a09')
    module.__file__ = str(file)
    exec(compile(raw, str(file), 'exec'), module.__dict__)
    interface_check(module)
    return module


def interface_check(a):
    names = ('Builder', 'Store', 'publish', 'encode', 'digest', 'need', 'GateError', 'SCHEMA', 'DROPS', 'CLOCK', 'VANITY')
    if not all(hasattr(a, name) for name in names) or not all(callable(getattr(a, name, None)) for name in ('Store', 'publish', 'encode', 'digest', 'need', 'GateError')):
        raise ValueError('a_builder_interface_changed')
    expected = {'__init__': ('self', 'store', 'pack'), 'build_record': ('self', 'sid', 'row'), 'build': ('self',), 'make_scale_files': ('self', 'records')}
    if any(not callable(getattr(a.Builder, name, None)) or tuple(inspect.signature(getattr(a.Builder, name)).parameters) != params for name, params in expected.items()):
        raise ValueError('a_builder_interface_changed')
    if a.SCHEMA != 'keyif.a09-final/1':
        raise ValueError('a_builder_interface_changed')


def subclass(a):
    interface_check(a)

    class SupplementBuilder(a.Builder):
        def __init__(self, store, pack, ids):
            a.need(tuple(sorted(ids)) == IDS and len(ids) == 15, 'supplement_id_set')
            extra_names = {'cv2_05a7_a01', 'cv2_05a7_scale', 'cv2_05a7_equivalents', 'cv2_05a7_owner_decisions'}
            # A eagerly JSON-decodes every input; the owner decision is a Markdown artifact.
            # Keep the original constructor's input set unchanged, then authenticate our additions.
            original_pack = dict(pack, inputs={key: value for key, value in pack['inputs'].items() if key not in extra_names})
            super().__init__(store, original_pack)  # retain all A 285/267 assertions
            self.pack, self.inputs = pack, pack['inputs']
            for key in extra_names - {'cv2_05a7_owner_decisions'}:
                self.loaded[key] = store.json(self.inputs[key], key)
            store.artifact(self.inputs['cv2_05a7_owner_decisions'], 'cv2_05a7_owner_decisions')
            store.artifact(pack['cv2_05a7_base_input_pack'], 'input_pack')
            a.need(set(ids) <= set(self.universe), 'supplement_missing_from_universe')
            self.universe = {sid: dict(copy.deepcopy(self.universe[sid]), partition='cv2_05a7_completion') for sid in ids}
            for sid, row in a.index(a.rows(self.loaded['cv2_05a7_a01'])).items():
                a.need(sid not in self.final and sid in self.universe, 'final_identity_conflict')
                self.final[sid] = (row, self.inputs['cv2_05a7_a01'])
            for sid in HOBS:
                model = sid.removeprefix('fixture-')
                a.need(model in self.fixtures and self.fixtures[model].get('kind') == 'hob', 'hob_fixture_kind')
                self.fixtures[model] = dict(copy.deepcopy(self.fixtures[model]), kind='hob_surface_cv2_05a7')

        def extra(self, spec, kind, parsed=False):
            # A record may already cite this path. Never change its authenticated kind after
            # super.build_record has captured its sourceArtifacts (B requires exact pin parity).
            reference = self.s.ref(spec)
            old = self.s.seen.get((reference['root'], reference['path']))
            kind = old['kind'] if old else kind
            raw = self.s.read(reference, spec['sha256'], kind)
            return a.strict(raw) if parsed else raw

        def scale_lineage(self, sid, record):
            # Store.json/read/artifact authenticate EVERY extra input and retain source artifact refs.
            equivalent_raw = self.extra(self.inputs['cv2_05a7_equivalents'], 'cv2_05a7_equivalents')
            a.need(a.digest(equivalent_raw) == EQUIVALENTS_SHA, 'cv2_05a7_scale_lineage_broken')
            equivalent = next(item for item in a.strict(equivalent_raw)['items'] if item['id'] == sid)
            scale_summary = self.extra(self.inputs['cv2_05a7_scale'], 'cv2_05a7_scale', True)
            entry = scale_summary['items'][sid]
            a.need(entry['passed'] is True, 'cv2_05a7_scale_lineage_broken')
            receipt_ref = entry['receipt']
            receipt = self.extra(receipt_ref, 'cv2_05a7_scale_receipt', True)
            a.need(receipt.get('source_id') == sid and receipt.get('status') == 'staged' and receipt.get('terminal') is True and receipt.get('import_ready') is False, 'cv2_05a7_scale_lineage_broken')
            a01 = self.extra(record['receipts']['a01'], 'original_a01', True)
            a02 = self.a02[sid]
            basis = receipt['source_basis']
            a.need(basis in ('a02_source', 'a02_staged') and (basis != 'a02_staged' or sid == 'toaster-oven'), 'cv2_05a7_scale_lineage_broken')
            source = a02['output'] if basis == 'a02_staged' else dict(path=a02['source_path'], sha256=a02['input_sha256'])
            self.s.read(source['path'], source['sha256'], 'cv2_05a7_scale_source', cap=128 * 1024**2)
            self.extra(receipt['output'], 'cv2_05a7_scale_output')
            link = a01['metadata']['cv2_05a7_lineage']
            a.need(receipt['output']['sha256'] == a01['input_sha256'] and receipt['input_sha256'] == source['sha256'] and receipt['source_path'] == source['path'] and receipt['scale'] == equivalent['scale'] and receipt['equivalents_sha256'] == EQUIVALENTS_SHA and link == dict(scale_receipt_path=str(self.s.path(receipt_ref)), scale_receipt_sha256=receipt_ref['sha256'], scale=equivalent['scale'], source_basis=basis, equivalents_sha256=EQUIVALENTS_SHA), 'cv2_05a7_scale_lineage_broken')
            return dict(kind='cv2_05a7_uniform_scale', receipt=dict(self.s.ref(receipt_ref), sha256=receipt_ref['sha256']), note='owner-approved uniform scale; measured final nominal dimensions')

        def build_record(self, sid, row):
            record = super().build_record(sid, row)
            start = len(self.s.log)
            try:
                if sid in HOBS:
                    spec = self.inputs['cv2_05a7_owner_decisions']
                    self.s.artifact(spec, 'cv2_05a7_owner_decisions')
                    record['modifications'].append(dict(kind='cv2_05a7_surface_binding', receipt=dict(self.s.ref(spec), sha256=spec['sha256']), note='CV2-05a5 section 4: owner approves ordinary SURFACE ocak; recessed mounting remains CV2-09'))
                elif 'final_a01_missing' in record['reasons']:
                    pass
                elif record['receipts']['a01']:
                    record['modifications'].append(self.scale_lineage(sid, record))
                else:
                    raise a.GateError('cv2_05a7_scale_lineage_broken')
            except (a.GateError, OSError, ValueError, KeyError, TypeError, IndexError, StopIteration) as error:
                reason = str(error) if sid in HOBS and isinstance(error, a.GateError) else 'cv2_05a7_scale_lineage_broken'
                record['reasons'] = sorted(set(record['reasons']) - {'gates_passed', 'gates_passed_with_flags'} | {reason})
                record['status'] = 'quarantined'
            final = self.final.get(sid, (None,))[0]
            if final and final.get('mobile') is None:
                codes = {warning.get('code') for warning in final.get('warnings', [])}
                reason = 'MOBILE_DERIVATIVE_FAILED' if 'MOBILE_DERIVATIVE_FAILED' in codes else 'NOT_PRODUCED'
                record['mobileMissingReason'] = reason
                for flag in record['flags']:
                    if flag['code'] == 'mobile_missing': flag['detail'] = reason
            # Human G2 is required for this completion, even though A permits unchecked baseline items.
            if record['visual']['state'] != 'pass' and record['status'] == 'accepted':
                record['status'] = 'quarantined'
                record['reasons'] = ['cv2_05a7_g2_decision_missing']
            used = set(self.s.log[start:])
            record['sourceArtifacts'].extend(copy.deepcopy(self.s.seen[key]) for key in sorted(used))
            record['sourceArtifacts'] = dedupe_artifacts(record['sourceArtifacts'])
            a.need('equivalentProduct' not in record.get('referenceDimensions', {}), 'equivalent_product_forbidden')
            return record

        def build(self):
            files, summary = super().build()
            # A appends top-level inputs after build_record; deduplicate the final publication too.
            records = [a.strict(line) for line in files['final-manifest-v1.jsonl'].splitlines() if line.strip()]
            for record in records:
                record['sourceArtifacts'] = dedupe_artifacts(record['sourceArtifacts'])
            files['final-manifest-v1.jsonl'] = b''.join(a.encode(record) for record in records)
            summary['manifestSha256'] = a.digest(files['final-manifest-v1.jsonl'])
            files['SUMMARY.json'] = a.encode(summary)
            files['A-09-final-manifest-report.md'] = files['A-09-final-manifest-report.md'].replace(b'Universe: 15. A-08a visual-not-checked baseline: 76.', b'Universe: 15 (CV2-05a7 supplement). A-08a visual-not-checked baseline: 76.')
            return files, summary

    return SupplementBuilder


def make_pack(a, store, base, extra, staged_a01=None):
    """All A REFs remain value/byte-equivalent; only S7's documented additions replace maps."""
    final_inputs = base.parent / 'a09-20261026/final-v1/INPUTS.json'
    # Authenticate INPUTS via its own pinned COMPLETED marker before using its input_pack observation.
    completed_path = final_inputs.with_name('COMPLETED.json')
    completed_raw = store.path(str(completed_path)).read_bytes()
    sha = a.digest(completed_raw)
    a.need(sha == BASE_COMPLETED_PIN, 'base_completed_pin')
    completed = a.strict(store.read(str(completed_path), sha, 'base_completed'))
    a.need(completed.get('schema') == a.SCHEMA, 'base_completed_schema')
    manifest = store.read(str(final_inputs.with_name('final-manifest-v1.jsonl')), completed['files']['final-manifest-v1.jsonl'], 'base_manifest')
    a.need(a.digest(manifest) == BASE_MANIFEST_PIN, 'base_manifest_pin')
    pins = a.strict(store.read(str(final_inputs), completed['files']['INPUTS.json'], 'base_inputs'))
    matches = [pin for pin in pins['artifacts'] if pin.get('kind') == 'input_pack']
    a.need(len(matches) == 1, 'input_pack_pin_missing')
    original_path = base.parent / 'a09-20261026/control-v1/build-inputs.json'
    original = a.strict(store.read(str(original_path), matches[0]['sha256'], 'input_pack'))
    pack = copy.deepcopy(original)
    pack['cv2_05a7_base_input_pack'] = dict(store.ref(str(original_path)), sha256=matches[0]['sha256'], kind='input_pack')
    required = {'cv2_05a7_a01', 'cv2_05a7_scale', 'cv2_05a7_equivalents', 'cv2_05a7_owner_decisions'}
    a.need(set(extra['inputs']) == required and not (required & set(pack['inputs'])), 'supplement_pack_inputs')
    for key, spec in extra['inputs'].items():
        if key == 'cv2_05a7_a01' and staged_a01 is not None:
            a.need(store.ref(spec) == store.ref(str(base / 'control-v1/cv2-05a7-final-a01.jsonl'))
                   and spec['sha256'] == a.digest(staged_a01), 'staged_a01_pin')
        else:
            store.artifact(spec)
    pack['inputs'].update(copy.deepcopy(extra['inputs']))
    pack['visualLedgers'] = copy.deepcopy(original.get('visualLedgers', [])) + [copy.deepcopy(extra['ledger'])]
    store.artifact(extra['ledger'], 'visual_ledger')
    for key in ('renderReceipts', 'a09cReceipts', 'images'):
        pack[key] = copy.deepcopy(extra[key])
    a.need(set(pack['renderReceipts']) <= set(IDS) and set(pack['a09cReceipts']) <= set(IDS) and set(pack['images']) <= set(IDS), 'pack_unknown_id')
    for sid, images in pack['images'].items():
        if sid not in HOBS: a.need(all(image['role'] == 'studio_render' for image in images), 'sam_room_receipt_required')
    pack['modifications'], pack['overrides'] = {}, {}
    pack['samModelLicence'] = dict(copy.deepcopy(original['samModelLicence']), changes=original['samModelLicence']['changes'] + '; uniformly scaled to an owner-approved equivalent size')
    return pack


def pack_from_base(a, store, base, publish=True):
    base = store.path(str(Path(base).absolute()))
    a.need(base.is_dir(), 'base_directory_missing')
    def reference(path):
        raw = store.path(str(path)).read_bytes()
        return dict(store.ref(str(path)), sha256=a.digest(raw))
    def stage(name):
        return a.strict(store.artifact(reference(base / (name + '-v1/SUMMARY.json'))))
    finals, renders, rooms = stage('a01-final'), stage('render-final'), stage('room')
    final_rows = [a.strict(store.artifact(finals['items'][sid]['receipt'])) for sid in IDS if finals['items'][sid]['passed']]
    # A01 failures remain absent from the index, and therefore remain quarantined by A's gates.
    output = base / 'control-v1/cv2-05a7-final-a01.jsonl'
    store.path(str(output))
    a.need(output.parent.is_dir() and not output.exists(), 'exclusive_output_required')
    raw = b''.join(a.encode(row) for row in final_rows)
    input_refs = dict(cv2_05a7_a01=dict(store.ref(str(output)), sha256=a.digest(raw)), cv2_05a7_scale=reference(base / 'scale-v1/SUMMARY.json'), cv2_05a7_equivalents=reference(base / 'control-v1/CV2-05a6-sam-equivalents.json'), cv2_05a7_owner_decisions=reference(base / 'control-v1/CV2-05a5-final-manifest-adapter.md'))
    a.need(input_refs['cv2_05a7_equivalents']['sha256'] == EQUIVALENTS_SHA, 'equivalents_hash')
    images = {}
    # Effective fixture image precedence is inherited from A's pack; SAM gets only its studio image.
    original = a.strict(store.path(str(base.parent / 'a09-20261026/control-v1/build-inputs.json')).read_bytes())
    for sid in IDS:
        images[sid] = [copy.deepcopy(image) for image in original.get('images', {}).get(sid, []) if sid in HOBS or image.get('role') == 'studio_render']
    extra = dict(inputs=input_refs, ledger=reference(base / 'ledger-v1/ledger.json'), renderReceipts={sid: [renders['items'][sid]['receipt']] for sid in IDS if renders['items'][sid]['passed']}, a09cReceipts={sid: rooms['items'][sid]['receipt'] for sid in IDS if sid not in HOBS and rooms['items'][sid]['passed']}, images=images)
    pack = make_pack(a, store, base, extra, staged_a01=raw)
    a.encode(pack)  # Fail serialization before publishing the retry-sensitive A01 index.
    if not publish:
        return pack, output, raw
    with output.open('xb') as stream: stream.write(raw)
    return pack


def publish_pack(a, store, out, pack, index, index_raw):
    """Publish only validated bytes; the retry-sensitive A01 index is the final write."""
    out, index = store.path(str(out)), store.path(str(index))
    a.need(out != index and not out.exists() and not index.exists(), 'exclusive_output_required')
    raw = a.encode(pack)
    created = []
    try:
        for file, payload in ((out, raw), (index, index_raw)):
            with file.open('xb') as stream:
                created.append(file)
                stream.write(payload)
    except OSError:
        # Only paths exclusively created by this call are removed, so a failed publication
        # can retry without deleting pre-existing operator files.
        for file in reversed(created):
            store.path(str(file)).unlink()
        raise


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', action='append', required=True)
    parser.add_argument('--a-builder', type=Path, default=Path(__file__).with_name('build-a09-final-manifest.py'))
    parser.add_argument('--base', type=Path)
    parser.add_argument('--inputs'); parser.add_argument('--inputs-sha256'); parser.add_argument('--out')
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--make-pack', action='store_true'); mode.add_argument('--check', action='store_true'); mode.add_argument('--output-root')
    args = parser.parse_args(argv)
    try:
        a = load_a(args.a_builder)
        pairs = [root.split('=', 1) for root in args.root]
        a.need(all(len(pair) == 2 for pair in pairs) and len({pair[0] for pair in pairs}) == len(pairs), 'root_argument')
        store = a.Store(dict(pairs))
        if args.make_pack:
            a.need(args.base is not None and args.out is not None, 'make_pack_paths_required')
            base = store.path(str(args.base.absolute()))
            out = store.path(str(Path(args.out).absolute()))
            a.need(base.is_dir() and out.parent.is_dir() and not out.exists(), 'exclusive_output_required')
            pack, index, index_raw = pack_from_base(a, store, base, publish=False)
            publish_pack(a, store, out, pack, index, index_raw)
            print(a.digest(a.encode(pack))); return 0
        raw = store.read(args.inputs, args.inputs_sha256, 'cv2_05a7_input_pack')
        pack = a.strict(raw)
        a.need(pack.get('schema') == 'keyif.a09-build-inputs/1', 'input_pack_schema')
        files, summary = subclass(a)(store, pack, IDS).build()
        if args.output_root: a.publish(args.output_root, files, store)
        print(json.dumps(dict(records=summary['records'], statuses=summary['statuses'], manifestSha256=summary['manifestSha256']), sort_keys=True)); return 0
    except (ValueError, OSError, KeyError, TypeError, IndexError, AttributeError, StopIteration) as error:
        print(json.dumps(dict(success=False, reason=str(error))), file=sys.stderr); return 1


if __name__ == '__main__': sys.exit(main())
