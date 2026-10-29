"""Root-run A08b supplemental A01 for two preserve-only products; never promotes assets."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid


def helpers():
    path = Path(__file__).absolute().with_name('build-a08b-pilot-contracts.py')
    spec = importlib.util.spec_from_file_location('a08b_contract_helpers', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def preflight(args):
    b = helpers()
    root = b.safe(args.catalog_root, args.catalog_root)
    a04 = b.load_a04()
    run = b.safe(args.a04_run, root / 'a04-20261024')
    b.need(run == root / 'a04-20261024/pilot-v5', 'SUPPLEMENTAL_V5_REQUIRED')
    output = b.safe(args.output_root, root / 'a08b-20261025', exists=False)
    b.need(output != root / 'a08b-20261025' and output.parent.is_dir()
           and not output.exists(), 'EXCLUSIVE_OUTPUT_REQUIRED')
    originals = {}

    def bound(path, digest, tree):
        # The expected value comes only from a pin or an authenticated parent.
        # Parse these exact validated bytes; never reopen to establish a baseline.
        path = b.safe(path, tree)
        key = str(path)
        b.need(key not in originals or originals[key] == digest, 'CONFLICTING_INPUT_DIGEST')
        originals[key] = digest
        raw = path.read_bytes()
        b.need(hashlib.sha256(raw).hexdigest() == digest, 'HASH_MISMATCH')
        b.need(not (output.is_relative_to(path) or path.is_relative_to(output)), 'INPUT_OUTPUT_OVERLAP')
        return raw

    def bound_json(path, digest, tree):
        return a04.strict_json(bound(path, digest, tree))

    def bound_rows(path, digest, tree):
        return [a04.strict_json(line) for line in bound(path, digest, tree).splitlines() if line.strip()]

    summary = bound_json(run / 'SUMMARY.json', args.summary_sha256, run)
    observations = b.exact(bound_rows(run / 'observations.jsonl', args.observations_sha256, run))
    tools04 = root / 'a04-20261024/tools-reviewed-v5'
    contracts = b.safe(args.contracts, root)
    approved = b.exact(bound_rows(contracts, args.contracts_sha256, root))
    bound(tools04 / 'approved-contracts.jsonl', args.contracts_sha256, root)
    bound(tools04 / 'run-a04-pilot.py', b.A04_WRAPPER_SHA, root)
    bound(tools04 / 'normalize-origin.mjs', b.A04_TOOL_SHA, root)
    bound(tools04 / 'keyif-a01-runtime.json', b.RUNTIME_SHA, root)
    tools = b.safe(args.tools, root / 'a01-20261023')
    bound(tools / 'prepare.mjs', b.PREPARE_SHA, tools)
    pin = bound_json(tools / 'keyif-a01-runtime.json', b.RUNTIME_SHA, tools)
    b.need(all(pin.get(k) == v for k, v in a04.PIN.items()), 'RUNTIME_PIN')
    b.need(summary.get('cohort') is True and summary.get('run_label') == 'v5'
           and summary.get('explicit_candidates') == 3 and summary.get('statuses') == {'staged': 2, 'quarantined': 1}
           and summary.get('expected_results_match') is True and summary.get('all_originals_unchanged') is True
           and summary.get('reviewed_tools_unchanged') is True and summary.get('import_ready') == 0, 'A04_SUMMARY')
    bound(args.inputs, b.SNAPSHOT_SHA, Path('/'))
    pending = b.exact(b.build(root, args.inputs))
    b.need({p.name for p in run.iterdir() if p.is_dir()} == set(b.IDS), 'A04_DIRECTORY_SET')
    rows, primary_stats = [], {}
    activated = {}
    for sid in b.IDS:
        expected = dict(pending[sid], root_approval='approved')
        b.need(approved[sid] == expected, 'APPROVED_CONTRACT_MISMATCH')
        activated[sid] = a04.activate_contract(expected)
    plan04 = dict(sources={sid: Path(pending[sid]['source_path']) for sid in b.IDS}, pin=pin)
    for sid in b.IDS:
        contract = approved[sid]
        literal = b.PINS[sid]
        bound(root / literal['primary'], literal['primary_sha'], root / 'a01-20261023')
        source = bound_json(root / literal['a01'], literal['a01_sha'], root / 'a01-20261023')
        render = bound_json(root / literal['render'], literal['render_sha'], root / 'a03-20261023')
        for view in render['views']:
            bound(Path(view['path']), view['sha256'], root / 'a03-20261023')
        rp = b.safe(run / sid / 'receipt.json', run)
        receipt_digest = observations[sid]['receipt_sha256']
        receipt = bound_json(rp, receipt_digest, run)
        # Full existing A04 proof checks, including excluded opening, raw GLB and original lineage.
        result = a04.verify_result(plan04, dict(output=run, activated=activated), contract, b.A04_TOOL_SHA)
        b.need(observations[sid] == dict(result, source_hash_unchanged=True), 'OBSERVATION_RECEIPT_MISMATCH')
        if sid == b.DOOR:
            b.need(receipt.get('action') is None and not (run / sid / 'staged.glb').is_symlink(), 'OPENING_OUTPUT')
            continue
        staged = run / sid / 'staged.glb'
        bound(staged, contract['input_sha256'], run)
        primary_stats[sid] = source['primary']['stats']
        row = dict(source['metadata'])
        row.update(source_path=str(staged), input_sha256=contract['input_sha256'], import_ready=False,
                   a04_lineage=dict(receipt_path=str(rp), receipt_sha256=receipt_digest, action='preserve_bytes',
                                    translation=receipt['translation'], anchor=contract['anchor'],
                                    pre_a04_input_sha256=contract['input_sha256'],
                                    contract_path=str(contracts), contract_sha256=args.contracts_sha256,
                                    original_a01_receipt=contract['a01_receipt']))
        rows.append(row)
    b.exact(rows, b.ORDINARY)
    plan = dict(b=b, root=root, run=run, output=output, tools=tools, rows=rows, pin=pin,
                originals=originals, primary_stats=primary_stats)
    b.need(unchanged(plan), 'PREFLIGHT_CHANGED')
    return plan


def command(plan, name):
    b, output, tools = plan['b'], plan['output'], plan['tools']
    cmd = ['docker', 'run', '--rm', '--pull=never', '--name', name, '--user', f'{os.getuid()}:{os.getgid()}',
           '--cpus=2', '--memory=3g', '--pids-limit=128', '--network=none', '--read-only',
           '--tmpfs', '/tmp:rw,size=256m', '--entrypoint', 'node']
    for path, readonly in ((tools, True), (output / 'inputs', True), (plan['run'], True), (output / 'results', False)):
        cmd += ['--mount', f'type=bind,src={path},dst={path}' + (',readonly' if readonly else '')]
    return cmd + [plan['pin']['imageId'], str(tools / 'prepare.mjs'), '--input', str(output / 'inputs/repair.jsonl'),
                  '--output', str(output / 'results/run-01'), '--worker-module', plan['pin']['workerModule'],
                  '--expected-worker-sha256', plan['pin']['workerSha256'], '--runtime-receipt', str(tools / 'keyif-a01-runtime.json'),
                  '--concurrency', '2', '--mode', 'repair']


def unchanged(plan):
    b = plan['b']
    door_output = plan['run'] / b.DOOR / 'staged.glb'
    if door_output.exists() or door_output.is_symlink():
        return False
    return all(b.safe(Path(p), Path('/')).is_file() and b.sha(p) == digest for p, digest in plan['originals'].items())


def postflight(plan):
    b = plan['b']
    run = b.safe(plan['output'] / 'results/run-01', plan['output'])
    rows = b.exact(b.read_rows(b.safe(run / 'results.jsonl', run)), b.ORDINARY)
    b.need({p.name for p in run.iterdir() if p.is_dir()} == set(b.ORDINARY), 'FINAL_DIRECTORY_SET')
    runtime = b.read_json(b.safe(run / 'runtime.json', run))
    b.need(runtime == dict(plan['pin'], recipe_version='a01-v1', mode='repair', actualExports=sorted(plan['pin']['exports'])), 'FINAL_RUNTIME')
    receipts = []
    for row in plan['rows']:
        sid = row['source_id']
        rp = b.safe(run / sid / 'receipt.json', run)
        receipt = b.read_json(rp)
        b.need(receipt == rows[sid] and receipt.get('source_id') == sid and receipt.get('schema_version') == 1
               and receipt.get('status') == 'numeric_pass' and receipt.get('terminal') is True
               and receipt.get('mode') == 'repair' and receipt.get('recipe_version') == 'a01-v1'
               and receipt.get('recipe') == 'preserve' and receipt.get('input_sha256') == row['input_sha256']
               and receipt.get('metadata') == row and receipt.get('runtime') == plan['pin']
               and receipt.get('tool_sha256') == b.PREPARE_SHA
               and all(receipt.get(k) is False for k in ('import_ready', 'visual_pass', 'provenance_pass')), 'FINAL_RECEIPT')
        primary = receipt.get('primary') or {}
        primary_path = run / sid / 'primary.glb'
        b.need(primary.get('path') == str(primary_path) and primary.get('sha256') == row['input_sha256']
               and primary.get('errors') == [], 'NON_PRESERVED_PRIMARY_REQUIRES_RENDER')
        b.checked(primary_path, row['input_sha256'], run)
        b.need(primary.get('bytes') == primary_path.stat().st_size, 'PRIMARY_BYTES')
        b.need(primary.get('stats') == plan['primary_stats'][sid], 'PRIMARY_STATS')
        b.need('mobile' in receipt and isinstance(receipt.get('warnings'), list), 'MOBILE_FIELD')
        mobile = receipt['mobile']
        if mobile is None:
            b.need(any(isinstance(w, dict) and w.get('code') in ('MOBILE_VALIDATION', 'MOBILE_DERIVATIVE_FAILED')
                       for w in receipt['warnings']), 'NULL_MOBILE_WARNING_REQUIRED')
            b.need(not (run / sid / 'mobile.glb').exists() and not (run / sid / 'mobile.glb').is_symlink(), 'UNREPORTED_MOBILE')
        else:
            mp = run / sid / 'mobile.glb'
            b.need(mobile.get('path') == str(mp) and mobile.get('errors') == [], 'MOBILE_VALIDATION')
            b.checked(mp, mobile.get('sha256'), run)
            stats = mobile.get('stats', {})
            b.need(mobile.get('bytes') == mp.stat().st_size and 0 < stats.get('triangleCount', 0) <= 25000
                   and 0 <= stats.get('maxTextureSize', -1) <= 1024
                   and mp.stat().st_size <= 5 * 1024**2
                   and stats.get('hasDefaultScene') is True and stats.get('primitivesWithoutNormals') == 0, 'MOBILE_BUDGET')
            expected_bounds = primary['stats']['bounds']
            for axis in range(3):
                tolerance = max(1e-4, (expected_bounds['max'][axis] - expected_bounds['min'][axis]) * .001)
                for side in ('min', 'max'):
                    value = stats.get('bounds', {}).get(side, [None] * 3)[axis]
                    b.need(type(value) in (int, float) and abs(value - expected_bounds[side][axis]) <= tolerance, 'MOBILE_BOUNDS')
        receipts.append(dict(source_id=sid, receipt_path=str(rp), receipt_sha256=b.sha(rp),
                             input_sha256=row['input_sha256'], primary_sha256=primary['sha256'],
                             mobile_sha256=mobile['sha256'] if mobile else None, warnings=receipt['warnings']))
    b.need(unchanged(plan), 'ORIGINALS_CHANGED')
    return receipts


def execute(plan, *, runner=subprocess.run):
    b, output = plan['b'], plan['output']
    # Recheck immediately before creating exclusive directories; interrupted roots cannot resume.
    b.safe(output, plan['root'] / 'a08b-20261025', exists=False)
    b.need(not output.exists() and unchanged(plan), 'PREFLIGHT_CHANGED')
    output.mkdir(mode=0o700)
    (output / 'inputs').mkdir(mode=0o700)
    (output / 'results').mkdir(mode=0o700)
    input_file = output / 'inputs/repair.jsonl'
    b.new_file(input_file, ''.join(json.dumps(r, sort_keys=True, allow_nan=False) + '\n' for r in plan['rows']).encode())
    input_sha = b.sha(input_file)
    input_file.chmod(0o444)
    (output / 'inputs').chmod(0o555)
    name = 'keyif-a08b-' + uuid.uuid4().hex[:12]
    summary = dict(success=False, complete=False, import_ready=0, requested_ids=list(b.ORDINARY),
                   actual_results=0, primary_preserved=0, mobile_built=0, mobile_null=0, evidence=[], failure_reason=None)
    try:
        with (output / 'run.log').open('x') as log:
            try:
                completed = runner(command(plan, name), stdin=subprocess.DEVNULL, stdout=log,
                                   stderr=subprocess.STDOUT, timeout=1200, check=False)
            except subprocess.TimeoutExpired:
                try:
                    stopped = runner(['docker', 'stop', '--time', '5', name], stdin=subprocess.DEVNULL,
                                     capture_output=True, timeout=15, check=False)
                    if stopped.returncode:
                        runner(['docker', 'kill', name], capture_output=True, timeout=10, check=False)
                except subprocess.TimeoutExpired:
                    runner(['docker', 'kill', name], capture_output=True, timeout=10, check=False)
                raise ValueError('COMMAND_TIMEOUT') from None
        b.need(completed.returncode == 0, 'COMMAND_FAILURE')
        evidence = postflight(plan)
        b.need(b.sha(input_file) == input_sha, 'INPUT_ROWS_CHANGED')
        summary.update(success=True, complete=True, actual_results=len(evidence), primary_preserved=len(evidence),
                       mobile_built=sum(e['mobile_sha256'] is not None for e in evidence),
                       mobile_null=sum(e['mobile_sha256'] is None for e in evidence), evidence=evidence)
    except Exception as error:
        summary['failure_reason'] = str(error)
    try:
        summary['originals_unchanged'] = unchanged(plan)
    except Exception:
        summary['originals_unchanged'] = False
    if not summary['originals_unchanged']:
        summary.update(success=False, complete=False, failure_reason='ORIGINALS_CHANGED')
    # Explicit actual counts are diagnostic even on failed/interrupted execution.
    try:
        observed = b.read_rows(output / 'results/run-01/results.jsonl')
        summary['actual_results'] = len(observed)
        summary['actual_ids'] = [r.get('source_id') for r in observed]
    except Exception:
        summary['actual_ids'] = []
    summary['input_rows_sha256'] = input_sha
    summary['original_hashes'] = plan['originals']
    b.new_file(output / 'SUMMARY.json', (json.dumps(summary, sort_keys=True, allow_nan=False) + '\n').encode())
    print(json.dumps(summary, sort_keys=True))
    return 0 if summary['success'] else 1


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    for name in ('catalog-root', 'a04-run', 'output-root', 'tools', 'inputs', 'contracts'):
        p.add_argument('--' + name, type=Path, required=True)
    for name in ('summary-sha256', 'observations-sha256', 'contracts-sha256'):
        p.add_argument('--' + name, required=True)
    return p


def main():
    try:
        return execute(preflight(parser().parse_args()))
    except Exception as error:
        print(json.dumps(dict(success=False, complete=False, import_ready=0, failure_reason=str(error))))
        return 1


if __name__ == '__main__':
    sys.exit(main())
