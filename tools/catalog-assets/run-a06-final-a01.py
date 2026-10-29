"""A-06: final A-01 on A-04 cohort staged outputs (repair mode -> preserved primary + 25k/1024 mobile).

Server-side, root-run. Reads the reviewed A-01 tools (tools-reviewed-r5), the A-04 cohort v4 staged
outputs and their A-01 lineage. Writes only new directories under ~/catalog-assets/a06-20261025/.
No originals, A-04 outputs or earlier results are modified. All acceptance flags stay false.
"""
import collections, hashlib, json, os, subprocess, sys
from pathlib import Path

HOME = Path.home() / 'catalog-assets'
TOOLS = HOME / 'a01-20261023/tools-reviewed-r5'
A04 = HOME / 'a04-20261024/pilot-v4'
BASE = HOME / 'a06-20261025'
EXPECTED_TOOLS = {'prepare.mjs': '88f293c08503083714cba55730f5f5198be3c936bf8eab990cb6b13b67a71d90',
                  'keyif-a01-runtime.json': '5a1d3857db0c15a96668c4fd56c938b35d8cc75a02d18e7ee894177f884f9e84'}
A04_TOOL_SHA = 'bbb1d7fbdacf88a1b522a8462f69fe35972503124436e471aeb7318313fb7cc3'


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def need(ok, code):
    if not ok:
        raise SystemExit(code)


def build_rows():
    """One A-01 row per staged A-04 output, carrying the original A-01 metadata plus A-04 lineage."""
    summary = json.loads((A04 / 'SUMMARY.json').read_text())
    need(summary.get('expected_results_match') is True and summary.get('statuses') == {'staged': 253, 'quarantined': 10}, 'A04_SUMMARY')
    rows = []
    for line in (A04 / 'observations.jsonl').read_text().splitlines():
        obs = json.loads(line)
        if obs['status'] != 'staged':
            continue
        sid = obs['source_id']
        receipt_path = A04 / sid / 'receipt.json'
        raw = receipt_path.read_bytes()
        need(hashlib.sha256(raw).hexdigest() == obs['receipt_sha256'], 'A04_RECEIPT_HASH')
        receipt = json.loads(raw)
        need(receipt['status'] == 'staged' and receipt['tool_sha256'] == A04_TOOL_SHA and receipt['import_ready'] is False, 'A04_RECEIPT')
        staged = A04 / sid / 'staged.glb'
        need(not staged.is_symlink() and staged.resolve().parent == (A04 / sid).resolve(), 'A04_STAGED_PATH')
        need(sha(staged) == receipt['output']['sha256'], 'A04_STAGED_HASH')
        contract = receipt['metadata']
        raw = Path(contract['a01_receipt']['path']).read_bytes()
        need(hashlib.sha256(raw).hexdigest() == contract['a01_receipt']['sha256'], 'A01_LINEAGE_HASH')
        a01 = json.loads(raw)
        need(a01['primary']['sha256'] == contract['input_sha256'], 'A01_LINEAGE_PRIMARY')
        row = dict(a01['metadata'])
        need(row['source_id'] == sid, 'A01_LINEAGE_ID')
        row.update(source_path=str(staged), input_sha256=receipt['output']['sha256'],
                   a04_lineage=dict(receipt_path=str(receipt_path), receipt_sha256=obs['receipt_sha256'],
                                    action=receipt['action'], translation=receipt['translation'],
                                    anchor=contract['anchor'], pre_a04_input_sha256=contract['input_sha256']),
                   import_ready=False)
        rows.append(row)
    need(len(rows) == 253 and len({r['source_id'] for r in rows}) == 253, 'ROW_COUNT')
    return rows


def main():
    for name, digest in EXPECTED_TOOLS.items():
        need(sha(TOOLS / name) == digest, 'TOOL_HASH_' + name)
    rows = build_rows()
    inputs, outputs = BASE / 'inputs-v1', BASE / 'results-v1'
    BASE.mkdir(mode=0o700, exist_ok=False)
    for d in (inputs, outputs):
        d.mkdir(mode=0o700, exist_ok=False)
    (inputs / 'repair.jsonl').write_text(''.join(json.dumps(r, sort_keys=True) + '\n' for r in rows))
    pin = json.loads((TOOLS / 'keyif-a01-runtime.json').read_text())
    name = 'keyif-a06-final-a01'
    cmd = ['docker', 'run', '--rm', '--pull=never', '--name', name, '--user', f'{os.getuid()}:{os.getgid()}',
           '--cpus=2', '--memory=3g', '--pids-limit=128', '--network=none', '--read-only',
           '--tmpfs', '/tmp:rw,size=256m', '--entrypoint', 'node']
    for path, ro in [(TOOLS, True), (inputs, True), (A04, True), (outputs, False)]:
        cmd += ['--mount', f'type=bind,src={path},dst={path}' + (',readonly' if ro else '')]
    cmd += [pin['imageId'], str(TOOLS / 'prepare.mjs'), '--input', str(inputs / 'repair.jsonl'),
            '--output', str(outputs / 'run-01'), '--worker-module', pin['workerModule'],
            '--expected-worker-sha256', pin['workerSha256'], '--runtime-receipt', str(TOOLS / 'keyif-a01-runtime.json'),
            '--concurrency', '2', '--mode', 'repair']
    with (outputs / 'run.log').open('x') as log:
        try:
            r = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT, timeout=7 * 3600)
            code = r.returncode
        except subprocess.TimeoutExpired:
            subprocess.run(['docker', 'stop', '--time', '5', name], capture_output=True, timeout=30)
            code = 'timeout'
    results_file = outputs / 'run-01/results.jsonl'
    res = [json.loads(l) for l in results_file.read_text().splitlines() if l.strip()] if results_file.exists() else []
    primary_preserved = sum(1 for x in res if x.get('status') == 'numeric_pass' and x['primary']['sha256'] == x['input_sha256'])
    summary = dict(exit=code, rows=len(rows), statuses=dict(collections.Counter(x['status'] for x in res)),
                   primary_preserved=primary_preserved,
                   mobile_built=sum(1 for x in res if x.get('mobile')),
                   recipe_preserve=sum(1 for x in res if x.get('recipe') == 'preserve'),
                   mobile_warnings=sum(len(x.get('warnings') or []) for x in res),
                   receipts_on_disk=len(list((outputs / 'run-01').glob('*/receipt.json'))) if (outputs / 'run-01').exists() else 0,
                   import_ready=sum(bool(x.get('import_ready')) for x in res),
                   a04_outputs_unchanged=all(sha(r['source_path']) == r['input_sha256'] for r in rows))
    with (outputs / 'SUMMARY.json').open('x') as f:
        f.write(json.dumps(summary, sort_keys=True) + '\n')
    print('A06_FINAL_A01', json.dumps(summary, sort_keys=True), flush=True)
    ok = code == 0 and summary['statuses'] == {'numeric_pass': 253} and primary_preserved == 253 and summary['a04_outputs_unchanged']
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
