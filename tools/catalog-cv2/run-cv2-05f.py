#!/usr/bin/env python3
"""CV2-05f bulk ABO pipeline controller (S0..S4 + render-sample + verify). No network, database or implicit acceptance.

Reuses the hardened container functions of `run-cv2-05a7.py` BY PINNED BYTES (sha-checked, interface-checked, never
copied, F17) and adapts them with exactly three documented differences: the `--name` prefix, the computed watchdog and
the F8 flags (`--cpu-shares`, `--blkio-weight`); the output cap is raised to 8 MiB for the batch stages (F2).
Nothing runs on the ai-server from the repo: the owner runs this later through the SSH pane (see CV2-05f1-validation.md).
"""
import argparse
import collections
import contextlib
import fcntl
import hashlib
import importlib.util
import inspect
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
import types
import uuid
from concurrent.futures import ThreadPoolExecutor

HERE = Path(__file__).absolute().parent
BASE05A7_SHA = 'ca016e2dd7f869b04bf8dc944e2c8be94a2686e79e77c822bd0636ec0ec8dcf8'
OUTPUT_CAP = 8 * 1024 * 1024
SCHEMA_STAGE = 'keyif.cv2-05f-stage/1'
SCHEMA_STATE = 'keyif.cv2-05f-state/1'
SCHEMA_CONTROL = 'keyif.cv2-05f-control/1'
STAGE_ORDER = ['s1', 's1f', 's2', 's3', 's4']
STAGE_PREV = {'s1': None, 's1f': 's1', 's2': 's1f', 's3': 's2', 's4': 's3'}
A_TOOL_NAMES = ('prepare.mjs', 'normalize-origin.mjs', 'decode-evidence.mjs', 'render-evidence.py', 'keyif-a01-runtime.json', 'build-a09-final-manifest.py')
B_TOOL_NAMES = ('run-cv2-05a7.py', 'run-cv2-05f.py', 'front-features.mjs', 'cv2-05f-contracts.py', 'cv2-05f-screens.py', 'cv2-05f-category-rules.py', 'category-rules.json', 'category-mount-widening.json', 'build-cv2-05f-manifest.py',
                'sample-cv2-05f.py', 'bulk-mount-defaults.json', 'excluded-families.json', 'reason-codes.json')
TOOLS_LIST = 'cv2-05f-tools.sha256'
BATCH_STAGES = ('s1', 's1f', 's2', 's4')
EXPECTED_COUNTS = dict(candidates=7299, newFamilies=4559, newFamilySingletons=3406, excludedFamilyMembers=9, siblingsNonPerde=717)


def load_module(path, name, sha=None):
    raw = Path(path).read_bytes()
    if sha is not None and hashlib.sha256(raw).hexdigest() != sha:
        raise ValueError('pinned_module_hash_mismatch')
    module = types.ModuleType(name)
    module.__file__ = str(path)
    exec(compile(raw, str(path), 'exec'), module.__dict__)
    return module


def load_sibling(file, name):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def interface_check(base):
    needed = ('container_argv', 'run_container', 'bounded_execute', 'check_tools_list', 'declared_roots', 'confined', 'safe', 'read', 'ref', 'new_file',
              'strict', 'encode', 'digest', 'need', 'rows', 'checked_json', 'pin_required', 'TOOLS', 'WORKER', 'BLENDER', 'WORKER_MODULE', 'WORKER_SHA', 'MAX_CONTAINER_OUTPUT', 'load_base')
    if not all(hasattr(base, name) for name in needed):
        raise ValueError('base_runner_interface_changed')
    expected = ('tool_dir', 'writable', 'readonly', 'entrypoint', 'arguments', 'room', 'a01', 'roots')
    if tuple(inspect.signature(base.container_argv).parameters) != expected:
        raise ValueError('base_runner_interface_changed')
    if tuple(inspect.signature(base.run_container).parameters)[:5] != ('tool_dir', 'writable', 'inputs', 'entrypoint', 'arguments'):
        raise ValueError('base_runner_interface_changed')


base = load_module(HERE / 'run-cv2-05a7.py', 'cv2_05a7_pinned', BASE05A7_SHA)
interface_check(base)
# Worker image replacement (run log "Rebuild of the pinned worker image"). The 05a7 image `sha256:84202a62...` no longer exists on the
# ai-server. Containers now run the rebuild of commit e1190a9 by its full image id. A's receipt (`keyif-a01-runtime.json`, byte-identical) and
# A's tools (`normalize-origin.mjs` PIN, `render-evidence.py` WORKER_IMAGE) still carry the old id as a LINEAGE label: they compare the
# receipt with a literal and never talk to docker, so RECEIPT_IMAGE_ID is only that label. What really identifies the running image is
# enforced fail-closed by `preflight` (worker_identity): full id (never a tag), label revision, in-container glb.js sha256 and export list.
RECEIPT_IMAGE_ID = base.WORKER
WORKER_IMAGE_ID = 'sha256:a1b959f9c1c20bce1916e1118ff6386aa7dbdb108532edee44838ca575006a12'
WORKER_REVISION = 'e1190a9fed86'
WORKER_REVISION_LABEL = 'org.opencontainers.image.revision'
WORKER_EXPORTS = ('buildMobileDerivative', 'buildParametricBox', 'computeBounds', 'computeHeightMap', 'inspectGlb', 'normalizeGlb', 'readGlb', 'validateGlb', 'writeGlb')
WORKER_GLB_SHA256 = base.WORKER_SHA  # module constant: the pin never follows later assignments to base.WORKER_SHA
IMAGE_ID_RE = re.compile(r'sha256:[0-9a-f]{64}')
base.WORKER = WORKER_IMAGE_ID  # our loaded copy only; `container_argv` reads this module global at call time
base.MAX_CONTAINER_OUTPUT = OUTPUT_CAP  # our loaded copy only; the stated, tested F2 cap
contracts = load_sibling('cv2-05f-contracts.py', 'cv2_05f_contracts')
screens = load_sibling('cv2-05f-screens.py', 'cv2_05f_screens')
category_rules = load_sibling('cv2-05f-category-rules.py', 'cv2_05f_category_rules')

need, digest, encode, strict, rows_of, safe = base.need, base.digest, base.encode, base.strict, base.rows, base.safe
ORIG_ARGV = base.container_argv
ORIG_TOOLS = dict(base.TOOLS)  # 05a7's A-tool pins as loaded (tests may patch the runtime receipt pin on `base.TOOLS`)
_CALL = threading.local()


def watchdog_seconds(stage, items, concurrency):
    """F2: S3 (one container per item) keeps 180 s; batch stages max(180, 60 * ceil(items / concurrency))."""
    need(items >= 0 and concurrency >= 1, 'watchdog_input')
    return 180 if stage == 's3' else max(180, 60 * math.ceil(items / concurrency))


def adapt_argv(argv, name, timeout, blkio=False, room=False):
    """The three documented differences from the 05a7 argv (F8, F2, name prefix); everything else is untouched."""
    argv = list(argv)
    new_name = name.replace('cv2-05a7-', 'cv2-05f-', 1)
    argv[argv.index('--name') + 1] = new_name
    at = argv.index('--pids-limit=128') + 1
    extra = ['--cpu-shares=128'] + (['--blkio-weight=10'] if blkio else [])
    argv[at:at] = extra
    return argv, new_name, timeout


def f05_container_argv(tool_dir, writable, readonly, entrypoint, arguments, *, room=False, a01=False, roots=None):
    argv, name, timeout = ORIG_ARGV(tool_dir, writable, readonly, entrypoint, arguments, room=room, a01=a01, roots=roots)
    image = argv[argv.index('--entrypoint') + 2]  # docker runs by full image id, never by tag
    need(image in (WORKER_IMAGE_ID, base.BLENDER) and IMAGE_ID_RE.fullmatch(image), 'container_image_not_a_pinned_id')
    return adapt_argv(argv, name, getattr(_CALL, 'timeout', None) or timeout, getattr(_CALL, 'blkio', False))


def tools_listing(tools):
    tools = safe(tools)
    raw = base.read(tools / TOOLS_LIST)
    pins = {}
    for line in raw.decode().splitlines():
        if not line or line.startswith('#'):
            continue
        sha, name = line.split('  ', 1)
        need(re.fullmatch('[0-9a-f]{64}', sha) and name not in ('.', '..') and '/' not in name and name not in pins, 'tools_hash_list_shape')
        pins[name] = sha
    return raw, pins


def check_tools_list(tools, expected_sha, require_room=False):
    """Pinned, exact file set: A's reviewed tools, the pinned 05a7 runner and B's own tools. Raises on any drift."""
    tools = safe(tools)
    raw, pins = tools_listing(tools)
    need(digest(raw) == base.pin_required(expected_sha), 'hash_mismatch')
    need(set(A_TOOL_NAMES) | set(B_TOOL_NAMES) <= set(pins), 'tools_hash_list_incomplete')
    for name, sha in pins.items():
        base.read(tools / name, sha)
    for name in A_TOOL_NAMES:
        if name in base.TOOLS:
            need(pins[name] == base.TOOLS[name], 'a_tool_pin_changed')
    need(pins['run-cv2-05a7.py'] == BASE05A7_SHA, 'base_runner_pin_changed')
    need(digest(base.read(__file__)) == pins['run-cv2-05f.py'], 'runner_self_hash_mismatch')
    for name in ('cv2-05f-contracts.py', 'cv2-05f-screens.py', 'cv2-05f-category-rules.py'):  # imported from HERE: must be the pinned bytes wherever the runner was started
        need(digest(base.read(HERE / name)) == pins[name], 'sibling_module_mismatch')
    need({f.name for f in tools.iterdir()} == set(pins) | {TOOLS_LIST} and all(f.is_file() for f in tools.iterdir()), 'tools_file_set_mismatch')
    return digest(raw)


base.container_argv = f05_container_argv
base.check_tools_list = check_tools_list


def make_tools_list(a_tools, b_tools=HERE):
    """Lines of cv2-05f-tools.sha256 from A's reviewed bytes (checked against the 05a7 pins) and this directory."""
    lines = []
    for name in A_TOOL_NAMES:
        sha = digest(Path(a_tools, name).read_bytes())
        need(sha == base.TOOLS[name], 'a_tool_pin_mismatch')
        lines.append(f'{sha}  {name}')
    for name in B_TOOL_NAMES:
        lines.append(f'{digest(Path(b_tools, name).read_bytes())}  {name}')
    return '# CV2-05f reviewed tool pins. The list digest is pinned externally (R0/R1); this file cannot list its own hash.\n' + '\n'.join(sorted(lines, key=lambda l: l.split('  ', 1)[1])) + '\n'


# ----------------------------------------------------------------------------- control, state, observations

class Hooks:
    """Injectable environment (tests replace every member)."""
    def __init__(self, sleep=time.sleep, loadavg=lambda: os.getloadavg()[0], disk_free=lambda p: shutil.disk_usage(p).free, cpu_count=lambda: os.cpu_count() or 1, clock=lambda: int(time.time())):
        self.sleep, self.loadavg, self.disk_free, self.cpu_count, self.clock = sleep, loadavg, disk_free, cpu_count, clock


class BaseCtx:
    """Everything a container call needs (no control file yet): used by `calibrate` and, extended, by every stage."""
    def __init__(self, basedir, tools_sha, execute=None, hooks=None, concurrency=2, policy=None, blkio=False, tools_dir=None, verify_tools=True):
        self.base = safe(basedir)
        self.tools = safe(tools_dir) if tools_dir else self.base / 'tools-reviewed-v1'
        self.control_dir = self.base / 'control-v1'
        self.tools_sha = base.pin_required(tools_sha)
        self.roots = base.declared_roots(self.base)
        self.execute = execute or base.bounded_execute
        self.hooks = hooks or Hooks()
        if verify_tools:      # False only for the read-only view of the previous tools in `rebind`
            check_tools_list(self.tools, tools_sha)
        need(1 <= concurrency <= 4, 'concurrency_range')
        self.concurrency, self.blkio, self.policy = concurrency, bool(blkio), policy
        need(policy is None or policy['limits']['outputCapBytes'] == OUTPUT_CAP, 'policy_output_cap_mismatch')
        self.runtime = self.tools / 'keyif-a01-runtime.json'
        self.lock = threading.Lock()


class Ctx(BaseCtx):
    def __init__(self, basedir, tools_sha, control_path, control_sha, execute=None, hooks=None, concurrency=None, tools_dir=None, verify_tools=True):
        super().__init__(basedir, tools_sha, execute, hooks, tools_dir=tools_dir, verify_tools=verify_tools)
        control_path = safe(control_path)
        need(control_path.parent == self.control_dir, 'control_location')
        raw = base.read(control_path, base.pin_required(control_sha))
        self.control = strict(raw)
        c = self.control
        need(c.get('schema') == SCHEMA_CONTROL and c.get('toolsListSha256') == tools_sha, 'control_identity')
        need(c['workerImage'] == WORKER_IMAGE_ID and c['blenderImage'] == base.BLENDER, 'control_image_pin')
        identity = c.get('workerIdentity') or {}  # Y3: no stage without a recorded, passed worker_identity()
        need(identity.get('image') == WORKER_IMAGE_ID and identity.get('revision') == WORKER_REVISION and identity.get('glbSha256') == WORKER_GLB_SHA256
             and identity.get('exports') == len(WORKER_EXPORTS), 'worker_identity_not_attested')
        self.control_sha = control_sha
        self.control_path = control_path
        self.candidates_name = c.get('candidatesFile', 'candidates-v1.jsonl')   # candidates-v2.jsonl after the category corrections
        need(re.fullmatch(r'candidates-v[0-9]+\.jsonl', self.candidates_name), 'control_candidates_file')
        self.policy_name = c.get('policyFile', 'cv2-05f-policy.json')     # cv2-05f-policy-v2.json after the front-screen policy change
        need(re.fullmatch(POLICY_NAME, self.policy_name), 'control_policy_file')
        pins = {self.candidates_name: c['candidatesSha256'], 'shards-v1.json': c['shardsSha256'], self.policy_name: c['policySha256'],
                'calibration-v1.json': c['calibrationSha256'], 'excluded-families.json': c['excludedFamiliesSha256'], 'sibling_of_seeded.json': c['siblingOfSeededSha256']}
        self.pins = {self.control_dir / name: base.pin_required(sha) for name, sha in pins.items()}
        self.rehash_controls()
        self.candidates = {r['id']: r for r in rows_of(base.read(self.control_dir / self.candidates_name))}
        self.shards = strict(base.read(self.control_dir / 'shards-v1.json'))['shards']
        self.policy = strict(base.read(self.control_dir / self.policy_name))
        need(self.policy['limits']['outputCapBytes'] == OUTPUT_CAP, 'policy_output_cap_mismatch')
        self.defaults = strict(base.read(self.tools / 'bulk-mount-defaults.json'))
        self.concurrency = concurrency or c.get('concurrency', 2)
        need(1 <= self.concurrency <= 4, 'concurrency_range')
        self.blkio = bool(c.get('blkio', False))
        self.reviewer = contracts.reviewer_for(digest(base.read(self.tools / 'front-features.mjs')), c['calibrationSha256'])

    def rehash_controls(self):
        for path, sha in self.pins.items():
            base.read(path, sha)

    def shard_ids(self, index):
        return list(self.shards[index]['ids'])


def observe(ctx, event, **fields):
    """Append-only, hash-chained observation log: one O_APPEND write of one whole line, fsynced."""
    path = ctx.base / 'observations.jsonl'
    with ctx.lock:
        raw = path.read_bytes() if path.exists() else b''
        need(not raw or raw.endswith(b'\n'), 'observations_torn_run_repair')
        last = raw.splitlines()[-1] if raw else b''
        entry = dict(fields, event=event, ts=ctx.hooks.clock(), prev=digest(last))
        fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        try:
            os.write(fd, json.dumps(entry, sort_keys=True, separators=(',', ':'), allow_nan=False).encode() + b'\n')
            os.fsync(fd)
        finally:
            os.close(fd)
    return entry


def read_observations(base_dir):
    path = Path(base_dir) / 'observations.jsonl'
    raw = path.read_bytes() if path.exists() else b''
    need(not raw or raw.endswith(b'\n'), 'observations_torn_run_repair')
    entries, last = [], b''
    for line in raw.splitlines():
        entry = strict(line)
        need(entry.get('prev') == digest(last), 'observations_chain_broken')
        entries.append(entry)
        last = line
    return entries


def atomic_exclusive(path, raw):
    """Write to a temp name, fsync, then link into place: the target is either absent or complete, never partial."""
    path = safe(path, exists=False)
    temp = path.with_name(path.name + '.tmp-' + digest(os.urandom(16))[:12])
    with temp.open('xb') as stream:
        stream.write(raw)
        stream.flush()
        os.fsync(stream.fileno())
    try:
        os.link(temp, path)
    finally:
        os.unlink(temp)


_LOCKS = {}
_EXCLUSIVE = {'depth': 0}


@contextlib.contextmanager
def locked(base_dir):
    """Single-instance lock (flock on $B/drive.lock) for every command that writes; re-entrant inside one process."""
    key = str(Path(base_dir).absolute())
    if key in _LOCKS:
        _LOCKS[key][1] += 1
        try:
            yield False
        finally:
            _LOCKS[key][1] -= 1
        return
    fd = os.open(Path(key) / 'drive.lock', os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(fd)
        raise ValueError('another_instance_running') from None
    os.ftruncate(fd, 0)
    os.write(fd, f'pid {os.getpid()}\n'.encode())
    _LOCKS[key] = [fd, 1]
    try:
        yield True
    finally:
        del _LOCKS[key]
        os.close(fd)  # closing the descriptor releases the flock


@contextlib.contextmanager
def exclusive(ctx):
    """lock + (outermost only) refuse to start while any cv2-05f container still runs."""
    with locked(ctx.base):
        if _EXCLUSIVE['depth'] == 0:
            out = ctx.execute(['docker', 'ps', '--filter', 'name=cv2-05f-', '-q'], check=True, capture_output=True, timeout=30).stdout
            need(not (out or b'').strip(), 'cv2_05f_containers_running')
        _EXCLUSIVE['depth'] += 1
        try:
            yield
        finally:
            _EXCLUSIVE['depth'] -= 1


def state_path(ctx):
    return ctx.base / 'STATE.json'


def load_state(ctx):
    path = state_path(ctx)
    if not path.exists():
        return dict(schema=SCHEMA_STATE, control_sha256=ctx.control_sha, stages={})
    state = strict(path.read_bytes())
    need(state.get('schema') == SCHEMA_STATE and state.get('control_sha256') == ctx.control_sha, 'state_identity')
    return state


def save_state(ctx, state):
    path = state_path(ctx)
    temp = path.with_name('STATE.json.tmp')
    with temp.open('wb') as stream:
        stream.write(encode(state))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)


def shard_name(index):
    return f'shard-{index:03d}'


def stage_dir(ctx, stage, index):
    return ctx.base / f'{stage}-v1' / shard_name(index)


def summary_path(ctx, stage, index):
    return stage_dir(ctx, stage, index) / 'SUMMARY.json'


def verified_summary(ctx, state, stage, index):
    """The SUMMARY of (stage, shard) iff its sha equals STATE and the last observation; raises when tampered."""
    expected = state['stages'].get(stage, {}).get(str(index))
    need(expected is not None, 'previous_summary_missing')
    spec = base.ref(summary_path(ctx, stage, index))
    need(spec['sha256'] == expected, 'previous_summary_hash_mismatch')
    done = [e for e in read_observations(ctx.base) if e['event'] == 'stage_done' and e['stage'] == stage and e['shard'] == index]
    need(done and done[-1]['summary_sha256'] == expected, 'previous_summary_observation_mismatch')
    value = strict(base.read(spec['path'], expected))
    need(value.get('schema') == SCHEMA_STAGE and value['stage'] == stage and value['shard'] == index and set(value['items']) == {source_id(c) for c in ctx.shard_ids(index)}, 'previous_summary_identity')
    return value


def verify_chain(ctx, through='s4'):
    """Every recorded (stage, shard) summary must match STATE and the observation chain; earlier stages must exist."""
    state = load_state(ctx)
    stages = STAGE_ORDER[:STAGE_ORDER.index(through) + 1]
    count = 0
    for stage in stages:
        for key in sorted(state['stages'].get(stage, {}), key=int):
            verified_summary(ctx, state, stage, int(key))
            prev = STAGE_PREV[stage]
            need(prev is None or key in state['stages'].get(prev, {}), 'chain_gap')
            count += 1
    return count


# ----------------------------------------------------------------------------- guards and containers

def guard(ctx, label):
    """F8: between items (never mid-container) pause while load > 70% of nproc or free disk < 80 GiB; pauses are logged
    (first and then every `pauseLogEverySeconds`) and bounded by `maxPauseSeconds`, after which the run stops with a clear reason."""
    limits = ctx.policy['limits']
    waited = 0
    while True:
        cores = ctx.hooks.cpu_count()
        load, free = ctx.hooks.loadavg(), ctx.hooks.disk_free(ctx.base)
        why = 'disk' if free < limits['freeDiskMinGiB'] * 1024**3 else 'load' if load > limits['loadMaxFraction'] * cores else None
        if not why:
            return
        need(waited <= limits['maxPauseSeconds'], f'guard_pause_limit_{why}')
        if waited % limits['pauseLogEverySeconds'] == 0:
            observe(ctx, 'pause', reason=why, label=label, load1=round(load, 3), cores=cores, free_bytes=int(free), waited_seconds=waited)
        ctx.hooks.sleep(30)
        waited += 30


INFRASTRUCTURE_EXITS = (125, 126, 127)
INFRASTRUCTURE_MARKERS = ('docker:', 'Cannot connect', 'No such image', 'Unable to find image', 'No space left', 'no space left', 'Error response from daemon')


def infrastructure_fault(message):
    """True when a `container_failed` message is the platform's fault, not the item's: daemon unreachable or erroring (`docker:`,
    `Cannot connect`, exit 125-127), image missing, disk full. Such faults must stop the run, never quarantine items."""
    text = str(message)
    exit_code = re.search(r' exit=(\d+)$', text)
    return any(marker in text for marker in INFRASTRUCTURE_MARKERS) or (exit_code is not None and int(exit_code.group(1)) in INFRASTRUCTURE_EXITS)


def run_c(ctx, entrypoint, arguments, writable, inputs, *, stage, a01=False, items=1, timeout=None):
    guard(ctx, stage)
    _CALL.timeout = timeout or watchdog_seconds(stage, items, ctx.concurrency)
    _CALL.blkio = ctx.blkio
    _CALL.exit = None

    def traced(argv, **kw):
        try:
            return ctx.execute(argv, **kw)
        except subprocess.CalledProcessError as error:
            if argv[:2] == ['docker', 'run']:
                _CALL.exit = error.returncode
            raise

    try:
        return base.run_container(ctx.tools, writable, inputs, entrypoint, arguments, tools_list_sha256=ctx.tools_sha, roots=ctx.roots, a01=a01, execute=traced)
    except ValueError as error:
        if str(error).startswith('container_failed') and _CALL.exit is not None:
            raise ValueError(f'{error} exit={_CALL.exit}') from None   # the 05a7 message drops the exit code
        raise
    finally:
        _CALL.timeout = None
        _CALL.blkio = False
        _CALL.exit = None


def rehash_sources(ctx, ids):
    """F19: the primary and every catalogue image of the items are re-hashed against candidates-v1 (before and after every stage)."""
    for sid in ids:
        row = ctx.candidates[sid[4:] if sid.startswith('abo-') else sid]
        for spec in ([row['primary']] if row.get('primary') else []) + list(row.get('images') or []):
            base.read(spec['path'], spec['sha256'])


def source_id(cid):
    return 'abo-' + cid


def prepare_stage_dir(ctx, stage, index):
    """Fresh exclusive directory; an incomplete one is moved whole to `*-failed-attempt-N`, never deleted or trusted."""
    path = stage_dir(ctx, stage, index)
    path.parent.mkdir(mode=0o700, exist_ok=True)
    if path.exists():
        need(not (path / 'SUMMARY.json').exists(), 'stage_complete_not_in_state_run_repair')
        n = 1
        while path.with_name(path.name + f'-failed-attempt-{n}').exists():
            n += 1
        path.rename(path.with_name(path.name + f'-failed-attempt-{n}'))
        observe(ctx, 'archived_incomplete', stage=stage, shard=index, attempt=n)
    path.mkdir(mode=0o700)
    (path / 'in').mkdir()
    (path / 'work').mkdir()
    return path


def item_entry(prev, stage, outcome):
    entry = dict(prev, last_stage=stage)
    entry.update(outcome)
    entry['receipts'] = dict(prev.get('receipts', {}), **outcome.get('receipts', {}))
    entry['passed'] = outcome['status'] in ('numeric_pass', 'features_ready', 'contract_ok', 'staged')
    entry['terminal'] = True
    return entry


def initial_items(ctx, index):
    items = {}
    for cid in ctx.shard_ids(index):
        row = ctx.candidates[cid]
        if row.get('prequarantine'):
            items[source_id(cid)] = dict(last_stage='s0', status='skipped', passed=False, terminal=True, reason=row['prequarantine'], codes=[], receipts={})
        else:
            items[source_id(cid)] = dict(last_stage='s0', status='selected', passed=True, terminal=True, codes=[], receipts={})
    return items


def previous_items(ctx, state, stage, index):
    prev = STAGE_PREV[stage]
    if prev is None:
        return initial_items(ctx, index)
    return verified_summary(ctx, state, prev, index)['items']


def finish_stage(ctx, state, stage, index, directory, items, extra=None):
    value = dict(schema=SCHEMA_STAGE, stage=stage, shard=index, items={k: items[k] for k in sorted(items)}, inputs=dict(
        control_sha256=ctx.control_sha, tools_list_sha256=ctx.tools_sha), import_ready=False)
    if extra:
        value['stats'] = extra
    atomic_exclusive(directory / 'SUMMARY.json', encode(value))
    sha = digest(base.read(directory / 'SUMMARY.json'))
    state['stages'].setdefault(stage, {})[str(index)] = sha
    observe(ctx, 'stage_done', stage=stage, shard=index, summary_sha256=sha, items=len(items), passed=sum(1 for i in items.values() if i['passed']))
    save_state(ctx, state)
    return value


def codes_of(receipt):
    codes = list(receipt.get('reasons') or [])
    return codes or [receipt.get('status', 'incomplete_child')]


# ----------------------------------------------------------------------------- stages

def run_prepare(ctx, directory, rows, mode, stage, source_dirs):
    rows_file = directory / 'in' / 'rows.jsonl'
    base.new_file(rows_file, b''.join(encode(r) for r in rows))
    runtime = strict(base.read(ctx.runtime))
    out = directory / 'work' / 'prepare'
    args = [str(ctx.tools / 'prepare.mjs'), '--input', str(rows_file), '--output', str(out), '--worker-module', base.WORKER_MODULE, '--expected-worker-sha256', runtime['workerSha256'],
            '--runtime-receipt', str(ctx.runtime), '--mode', mode, '--concurrency', str(ctx.concurrency)]
    run_c(ctx, 'node', args, directory / 'work', [rows_file, ctx.runtime, *sorted(set(source_dirs))], stage=stage, a01=True, items=len(rows))
    return out


def stage_s1(ctx, state, index):
    directory = prepare_stage_dir(ctx, 's1', index)
    items = previous_items(ctx, state, 's1', index)
    active = [cid for cid in ctx.shard_ids(index) if items[source_id(cid)]['passed']]
    outcomes = {}
    if active:
        rows = [dict(schema_version=1, source_id=source_id(cid), source_path=ctx.candidates[cid]['primary']['path']) for cid in active]
        out = run_prepare(ctx, directory, rows, 'inspect', 's1', [str(Path(r['source_path']).parent) for r in rows])
        for cid in active:
            sid = source_id(cid)
            receipt_path = out / sid / 'receipt.json'
            need(receipt_path.is_file(), 'prepare_receipt_missing')
            spec = base.ref(receipt_path)
            q = strict(base.read(receipt_path))
            need(q.get('source_id') == sid and q.get('input_sha256') == ctx.candidates[cid]['primary']['sha256'] and q.get('import_ready') is False and q.get('mode') == 'inspect', 'prepare_receipt_identity')
            if q['status'] == 'numeric_pass':
                need(q['primary']['sha256'] == q['input_sha256'] and q.get('mobile') is None, 'inspect_primary_not_preserved')
                base.read(q['primary']['path'], q['primary']['sha256'])
                outcomes[sid] = dict(status='numeric_pass', codes=[], receipts=dict(s1=spec))
            else:
                outcomes[sid] = dict(status=q['status'], codes=codes_of(q), receipts=dict(s1=spec))
    for sid, outcome in outcomes.items():
        items[sid] = item_entry(items[sid], 's1', outcome)
    return finish_stage(ctx, state, 's1', index, directory, items)


def s1_receipt(item):
    return strict(base.read(item['receipts']['s1']['path'], item['receipts']['s1']['sha256']))


def stage_s1f(ctx, state, index):
    directory = prepare_stage_dir(ctx, 's1f', index)
    items = previous_items(ctx, state, 's1f', index)
    active = [cid for cid in ctx.shard_ids(index) if items[source_id(cid)]['passed']]
    outcomes = {}
    if active:
        rows, image_dirs = [], set()
        for cid in active:
            sid, q = source_id(cid), s1_receipt(items[source_id(cid)])
            images = [dict(path=i['path'], sha256=i['sha256']) for i in ctx.candidates[cid]['images']]
            image_dirs.update(str(Path(i['path']).parent) for i in images)
            rows.append(dict(schema_version=1, source_id=sid, source_path=q['primary']['path'], input_sha256=q['primary']['sha256'], images=images))
        rows_file = directory / 'in' / 'rows.jsonl'
        base.new_file(rows_file, b''.join(encode(r) for r in rows))
        out = directory / 'work' / 'ff'
        args = [str(ctx.tools / 'front-features.mjs'), '--input', str(rows_file), '--output', str(out), '--worker-module', base.WORKER_MODULE, '--runtime-receipt', str(ctx.runtime)]
        inputs = [rows_file, ctx.runtime, *sorted(image_dirs), *sorted({str(Path(r['source_path']).parent.parent) for r in rows})]
        run_c(ctx, 'node', args, directory / 'work', inputs, stage='s1f', items=len(rows))
        results = {r['source_id']: r for r in rows_of(base.read(out / 'results.jsonl'))}
        need(set(results) == {source_id(c) for c in active}, 's1f_results_identity')
        for cid in active:
            sid, r = source_id(cid), results[source_id(cid)]
            if r['status'] != 'features_ready':
                outcomes[sid] = dict(status='decode_failure', codes=['decode_failure'], receipts={})
                continue
            features = base.ref(out / f'{sid}.front-features.json')
            hashes = base.ref(out / f'{sid}.image-hashes.json')
            need(features['sha256'] == r['features_sha256'] and hashes['sha256'] == r['image_hashes_sha256'], 's1f_receipt_hash')
            outcomes[sid] = dict(status='features_ready', codes=[], receipts=dict(s1f=features, s1f_images=hashes))
    for sid, outcome in outcomes.items():
        items[sid] = item_entry(items[sid], 's1f', outcome)
    return finish_stage(ctx, state, 's1f', index, directory, items)


def stage_s2(ctx, state, index):
    directory = prepare_stage_dir(ctx, 's2', index)
    items = previous_items(ctx, state, 's2', index)
    active = [cid for cid in ctx.shard_ids(index) if items[source_id(cid)]['passed']]
    contract_rows, outcomes, mounts = [], {}, {}
    for cid in active:
        sid = source_id(cid)
        try:
            row, mount = contracts.build_contract(sid, ctx.candidates[cid]['slug'], s1_receipt(items[sid]), items[sid]['receipts']['s1'], items[sid]['receipts']['s1f'], ctx.reviewer, ctx.defaults, ctx.candidates[cid].get('mountOverride'))
        except ValueError as error:
            if str(error) != 'category_missing_from_mount_defaults':
                raise
            outcomes[sid] = dict(status='quarantined', codes=['CATEGORY_NOT_IN_MOUNT_TABLE'], receipts={})
            continue
        need(not contracts.human_looking(row), 'human_looking_reviewer')
        contract_rows.append(row)
        mounts[sid] = mount
    if contract_rows:
        rows_file = directory / 'in' / 'rows.jsonl'
        base.new_file(rows_file, b''.join(encode(r) for r in contract_rows))
        script = ['--input-type=module', '-e', contracts.CONTRACT_SCRIPT, 'cv2-contract-validation', str(ctx.tools / 'normalize-origin.mjs'), str(rows_file)]
        reasons = strict(run_c(ctx, 'node', script, directory / 'work', [rows_file], stage='s2', items=len(contract_rows)))
        need(isinstance(reasons, list) and len(reasons) == len(contract_rows), 's2_contract_validation_shape')
        for row, reason in zip(contract_rows, reasons):
            sid = row['source_id']
            if reason is not None:
                outcomes[sid] = dict(status='quarantined', codes=[reason], receipts={})
                continue
            path = directory / f'{sid}.json'
            base.new_file(path, encode(row))
            outcomes[sid] = dict(status='contract_ok', codes=[], mount=mounts[sid], receipts=dict(s2=base.ref(path)))
    for sid, outcome in outcomes.items():
        items[sid] = item_entry(items[sid], 's2', outcome)
    return finish_stage(ctx, state, 's2', index, directory, items)


def stage_s3(ctx, state, index):
    directory = prepare_stage_dir(ctx, 's3', index)
    items = previous_items(ctx, state, 's3', index)
    active = [cid for cid in ctx.shard_ids(index) if items[source_id(cid)]['passed']]
    work = directory / 'work'

    def one(cid):
        sid = source_id(cid)
        spec = items[sid]['receipts']['s2']
        row = strict(base.read(spec['path'], spec['sha256']))
        inputs = [spec['path'], row['source_path'], row['a01_receipt']['path'], row['front_evidence']['view_receipt_path']]
        retries, failure, target = ctx.policy['limits']['containerRetries'], None, None
        for attempt in range(retries + 1):
            target = work / (sid if attempt == 0 else f'{sid}.retry{attempt}')   # the tool refuses an existing output directory
            args = [str(ctx.tools / 'normalize-origin.mjs'), '--input', spec['path'], '--output', str(target), '--worker-module', base.WORKER_MODULE, '--runtime-receipt', str(ctx.runtime)]
            try:
                run_c(ctx, 'node', args, work, inputs, stage='s3', timeout=watchdog_seconds('s3', 1, 1))
                failure = None
                break
            except ValueError as error:
                # only a container timeout or failure is an item outcome; integrity errors (hash, tools, pins) stay fatal
                if not str(error).startswith(('container_timeout', 'container_failed')):
                    raise
                if infrastructure_fault(error):
                    raise ValueError('container_infrastructure_fault ' + str(error)[-300:]) from None   # no retry, no quarantine
                failure = str(error)
                observe(ctx, 'item_container_failed', stage='s3', item=sid, attempt=attempt, message=failure[-300:])
        if failure is not None:
            path = work / f'{sid}.failure.json'
            base.new_file(path, encode(dict(source_id=sid, attempts=retries + 1, message=failure[-4096:])))
            return sid, dict(status='quarantined', codes=['CONTAINER_FAILED'], receipts=dict(s3_failure=base.ref(path)))
        spec_out = base.ref(target / 'receipt.json')
        q = strict(base.read(target / 'receipt.json'))
        need(q.get('source_id') == sid and q.get('terminal') is True and q.get('import_ready') is False and q['source']['sha256'] == row['input_sha256'], 'a04_receipt_identity')
        if q['status'] == 'staged':
            base.read(q['output']['path'], q['output']['sha256'])
            return sid, dict(status='staged', codes=[], action=q['action'], translation=q['translation'], receipts=dict(s3=spec_out))
        need(q['status'] == 'quarantined', 'a04_status')
        return sid, dict(status='quarantined', codes=[q.get('reason') or 'quarantined'], receipts=dict(s3=spec_out))

    with ThreadPoolExecutor(max_workers=ctx.concurrency) as pool:
        results = list(pool.map(one, active))
    failed = sum(1 for _, outcome in results if outcome['codes'] == ['CONTAINER_FAILED'])
    limit = max(5, math.ceil(0.02 * len(ctx.shard_ids(index))))
    # many failing item containers in one shard point at the platform, not at the files: stop, chain nothing
    need(failed <= limit, f'container_failures_systemic {failed}>{limit} in shard {index}')
    for sid, outcome in results:
        items[sid] = item_entry(items[sid], 's3', outcome)
    return finish_stage(ctx, state, 's3', index, directory, items)


def mobile_code(receipt):
    """The most specific tool code behind a missing mobile: BOUNDS_DRIFT / MOBILE_VALIDATION warnings, else MOBILE_DERIVATIVE_FAILED."""
    warnings = receipt.get('warnings') or []
    if any('BOUNDS_DRIFT' in (w.get('reasons') or []) for w in warnings):
        return 'BOUNDS_DRIFT'
    return 'MOBILE_VALIDATION' if any(w.get('code') == 'MOBILE_VALIDATION' for w in warnings) else 'MOBILE_DERIVATIVE_FAILED'


TOL_MOBILE = dict(triangles=25000, texture=1024, bytes=5 * 1024**2)


def stage_s4(ctx, state, index):
    directory = prepare_stage_dir(ctx, 's4', index)
    items = previous_items(ctx, state, 's4', index)
    active = [cid for cid in ctx.shard_ids(index) if items[source_id(cid)]['passed']]
    outcomes = {}
    if active:
        rows, dirs = [], set()
        for cid in active:
            sid = source_id(cid)
            spec = items[sid]['receipts']['s3']
            q = strict(base.read(spec['path'], spec['sha256']))
            s1 = s1_receipt(items[sid])
            rows.append(dict(schema_version=1, source_id=sid, source_path=q['output']['path'], a04_lineage=dict(receipt_path=spec['path'], receipt_sha256=spec['sha256'], action=q['action'], translation=q['translation'], pre_a04_input_sha256=s1['input_sha256'])))
            dirs.add(str(Path(q['output']['path']).parent.parent))
        out = run_prepare(ctx, directory, rows, 'repair', 's4', dirs)
        for row in rows:
            sid = row['source_id']
            path = out / sid / 'receipt.json'
            need(path.is_file(), 'prepare_receipt_missing')
            spec = base.ref(path)
            q = strict(base.read(path))
            staged_sha = strict(base.read(items[sid]['receipts']['s3']['path']))['output']['sha256']
            need(q.get('source_id') == sid and q.get('input_sha256') == staged_sha and q.get('import_ready') is False and q.get('mode') == 'repair', 'prepare_receipt_identity')
            if q['status'] != 'numeric_pass':
                outcomes[sid] = dict(status=q['status'], codes=codes_of(q), receipts=dict(s4=spec))
                continue
            primary, mobile = q['primary'], q.get('mobile')
            if primary['sha256'] != q['input_sha256']:  # A-01 may only rebuild when S1 saw errors, which it did not
                outcomes[sid] = dict(status='quarantined', codes=['PRIMARY_CHANGED'], receipts=dict(s4=spec))
                continue
            base.read(primary['path'], primary['sha256'])
            if mobile is None:
                outcomes[sid] = dict(status='quarantined', codes=[mobile_code(q)], receipts=dict(s4=spec))
                continue
            base.read(mobile['path'], mobile['sha256'])
            ms = mobile['stats']
            if ms['triangleCount'] > TOL_MOBILE['triangles'] or ms['maxTextureSize'] > TOL_MOBILE['texture'] or mobile['bytes'] > TOL_MOBILE['bytes']:
                outcomes[sid] = dict(status='quarantined', codes=['MOBILE_VALIDATION'], receipts=dict(s4=spec))
                continue
            outcomes[sid] = dict(status='numeric_pass', codes=[], receipts=dict(s4=spec))
    for sid, outcome in outcomes.items():
        items[sid] = item_entry(items[sid], 's4', outcome)
    return finish_stage(ctx, state, 's4', index, directory, items)


STAGE_FUNCS = dict(s1=stage_s1, s1f=stage_s1f, s2=stage_s2, s3=stage_s3, s4=stage_s4)


def live_ids(ctx, index):
    return [source_id(c) for c in ctx.shard_ids(index) if not ctx.candidates[c].get('prequarantine')]


def run_stage(ctx, stage, index, state=None):
    with exclusive(ctx):
        state = state or load_state(ctx)
        if str(index) in state['stages'].get(stage, {}):
            verified_summary(ctx, state, stage, index)
            return None
        ctx.rehash_controls()
        rehash_sources(ctx, live_ids(ctx, index))     # F19: primaries and images, before ...
        observe(ctx, 'stage_start', stage=stage, shard=index)
        result = STAGE_FUNCS[stage](ctx, state, index)
        ctx.rehash_controls()
        rehash_sources(ctx, live_ids(ctx, index))     # ... and after every stage
        return result


def drive(ctx, through='s4', shards=None):
    """Normal mode (F9): STATE chain verified at every step, stops at the first integrity failure."""
    need(through in STAGE_ORDER, 'through_stage')
    with exclusive(ctx):
        need('supersede_pending' not in load_state(ctx), 'supersede_pending_repeat_supersede')
        verify_chain(ctx, through)
        ran = []
        for index in (shards if shards is not None else range(len(ctx.shards))):
            for stage in STAGE_ORDER[:STAGE_ORDER.index(through) + 1]:
                state = load_state(ctx)
                if str(index) in state['stages'].get(stage, {}):
                    verified_summary(ctx, state, stage, index)
                    continue
                # a stage directory without a SUMMARY is an incomplete attempt: prepare_stage_dir archives it whole
                run_stage(ctx, stage, index, state)
                ran.append((stage, index))
        return ran


def repair(ctx):
    """Documented repair path for the two crash windows (never deletes anything).

    1. a torn last observation line (crash during the append) is moved to `observations.jsonl.torn-N` and the log truncated to the last full line;
    2. a complete SUMMARY that STATE does not list (crash between the SUMMARY and the STATE write) is adopted after its identity is re-verified;
       a missing `stage_done` observation is appended with `adopted: true`.
    A SUMMARY that is partial cannot exist (it is linked into place whole); a directory without SUMMARY is archived by the next `drive`.
    """
    actions = []
    with exclusive(ctx):
        log = ctx.base / 'observations.jsonl'
        raw = log.read_bytes() if log.exists() else b''
        if raw and not raw.endswith(b'\n'):
            cut = raw.rfind(b'\n') + 1
            n = 1
            while (ctx.base / f'observations.jsonl.torn-{n}').exists():
                n += 1
            base.new_file(ctx.base / f'observations.jsonl.torn-{n}', raw[cut:])
            with log.open('r+b') as stream:
                stream.truncate(cut)
                stream.flush()
                os.fsync(stream.fileno())
            actions.append(dict(action='torn_log_moved', file=f'observations.jsonl.torn-{n}', bytes=len(raw) - cut))
        read_observations(ctx.base)    # the remaining chain must be intact
        state = load_state(ctx)
        done = {(e['stage'], e['shard']): e for e in read_observations(ctx.base) if e['event'] == 'stage_done'}
        for stage in STAGE_ORDER:
            for index in range(len(ctx.shards)):
                path = summary_path(ctx, stage, index)
                if str(index) in state['stages'].get(stage, {}) or not path.exists():
                    continue
                spec = base.ref(path)
                value = strict(base.read(path, spec['sha256']))
                need(value.get('schema') == SCHEMA_STAGE and value['stage'] == stage and value['shard'] == index and set(value['items']) == {source_id(c) for c in ctx.shard_ids(index)}, 'repair_summary_identity')
                prev = STAGE_PREV[stage]
                need(prev is None or str(index) in state['stages'].get(prev, {}), 'repair_chain_gap')
                old = done.get((stage, index))
                need(old is None or old['summary_sha256'] == spec['sha256'], 'repair_observation_mismatch')
                state['stages'].setdefault(stage, {})[str(index)] = spec['sha256']
                if old is None:
                    observe(ctx, 'stage_done', stage=stage, shard=index, summary_sha256=spec['sha256'], items=len(value['items']), passed=sum(1 for i in value['items'].values() if i['passed']), adopted=True)
                save_state(ctx, state)
                actions.append(dict(action='summary_adopted', stage=stage, shard=index, observation_added=old is None))
    return actions


# ----------------------------------------------------------------------------- S0: discover, select, pilot, preflight

def probe_blkio(execute=base.bounded_execute):
    """True when docker reports blkio weight support (F8); the flag is dropped and the reason logged otherwise."""
    result = execute(['docker', 'info', '--format', '{{json .}}'], check=True, capture_output=True, timeout=30)
    info = json.loads(result.stdout or b'{}')
    return not any('blkio weight' in str(w).lower() for w in info.get('Warnings') or [])


def discover(base_dir, abo_root, catalog_root, *, execute=base.bounded_execute, hooks=None, meminfo='/proc/meminfo'):
    """R1a: read-only facts (no network, no download, nothing written): digests, images, cores, memory, disk, blkio, ABO metadata discovery."""
    hooks = hooks or Hooks()
    abo_root, catalog_root = safe(abo_root), safe(catalog_root)
    manifest = base.read(abo_root / 'out/manifest.jsonl')
    manifest_rows = rows_of(manifest)
    status = {}
    for row in manifest_rows:
        status[row.get('status')] = status.get(row.get('status'), 0) + 1
    images = {}
    for image in (base.WORKER, base.BLENDER):
        out = execute(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], check=True, capture_output=True, timeout=10).stdout.decode().strip()
        need(out == image, 'container_image_pin')
        images[image] = True
    memory = None
    try:
        for line in Path(meminfo).read_text().splitlines():
            if line.startswith('MemTotal:'):
                memory = int(line.split()[1]) * 1024
    except OSError:
        memory = None
    final = catalog_root / 'a09-20261026/final-v1'
    retry = catalog_root / 'a01-20261023/retry53-results-v1/run-01'
    found = []
    for root in [abo_root, *([abo_root / 'in'] if (abo_root / 'in').is_dir() else [])]:
        for pattern in ('*metadata*', '*.csv*', '*.json*', '*listing*', '*images*'):
            found += [str(hit) for hit in sorted(root.glob(pattern))[:20]]
    free = hooks.disk_free(catalog_root)
    return dict(tools_pins={k: v for k, v in base.TOOLS.items()}, worker_image=base.WORKER, blender_image=base.BLENDER, images_present=images, cores=hooks.cpu_count(), load1=hooks.loadavg(),
                memory_bytes=memory, free_bytes=int(free), blkio=probe_blkio(execute), manifest=dict(sha256=digest(manifest), rows=len(manifest_rows), statuses=status),
                retry53_summary_sha256=digest(base.read(retry / 'results.jsonl')) if (retry / 'results.jsonl').is_file() else None,
                final_v1=dict(manifest_sha256=base.BASE_MANIFEST_SHA, completed_sha256=base.BASE_COMPLETED_SHA, verified=bool(base.load_base(catalog_root))) if final.is_dir() else None,
                abo_metadata_candidates=sorted(set(found))[:50], note='read-only discovery; nothing was written, downloaded or hashed beyond the listed files')


def compute_candidates(mapped, families, seeded_ids, final_abo_ids, roles, manifest_by_id, retry_by_id, stat_file, mount_defaults=None, expect=None, shard_size=250, abo_root='', catalog_root='', rules=None, widened_roles=None, mount_defaults_by_category=None):
    """S0 as pure set arithmetic over pinned lists (never typed): E = ABO ids of final-v1 u seeded ids, C = mapped \\ E."""
    ids = [r['id'] for r in mapped]
    need(len(ids) == len(set(ids)), 'mapped_duplicate_id')
    need(set(seeded_ids) <= set(final_abo_ids) and set(final_abo_ids) <= set(ids), 'seeded_not_subset_of_final_v1')
    excluded = set(final_abo_ids) | set(seeded_ids)
    need(excluded <= set(ids), 'excluded_not_in_mapped')
    family_of = {m: key for key, members in families.items() for m in members}
    need(set(family_of) == set(ids) and sum(len(v) for v in families.values()) == len(ids), 'families_do_not_partition_mapped')
    by_id = {r['id']: r for r in mapped}
    seeded_families = {family_of[i] for i in seeded_ids}
    excluded_unseeded = sorted(i for i in excluded if family_of[i] not in seeded_families)
    excluded_families = {family_of[i]: sorted(families[family_of[i]]) for i in excluded_unseeded}
    dropped = {m for fam in excluded_families for m in families[fam]} - excluded
    sibling_ids = sorted(i for i in ids if i not in excluded and family_of[i] in seeded_families)
    candidates = []
    for cid in sorted(i for i in ids if i not in excluded):
        row = by_id[cid]
        entry = dict(id=cid, item_id=row['item_id'], slug=row['slug'], family=family_of[cid], name=row['name'], pt=row.get('pt'), ext=row['ext'], source_class='ok', prequarantine=None, primary=None, images=[], siblingOfSeeded=cid in sibling_ids)
        if rules is not None:      # category corrections (owner decisions 2026-10-29): the corrected slug drives the role check and every later stage
            category_rules.apply_to_candidate(rules, entry, widened_roles, mount_defaults_by_category)
        role = roles.get(entry['slug'])
        manifest = manifest_by_id.get(cid)
        if cid in dropped:
            entry['prequarantine'] = 'owner_drop_family'
        elif role is None or role['role'] != 'object':
            entry['prequarantine'] = 'role_unsupported'
        elif manifest is None:
            entry['prequarantine'] = 'file_missing'
        elif manifest.get('status') == 'ok':
            path = f'{abo_root}/out/glb/{cid}.glb'
            exists, sha, size = stat_file(path)
            if not exists:
                entry['prequarantine'] = 'file_missing'
            elif manifest.get('bytesPrimary') is not None and manifest['bytesPrimary'] != size:
                entry['prequarantine'] = 'hash_mismatch'
            else:
                entry['primary'] = dict(path=path, sha256=sha, bytes=size)
        else:
            repair = retry_by_id.get(cid)
            if repair and repair.get('status') == 'numeric_pass':
                entry['source_class'] = 'repaired'
                exists, sha, size = stat_file(repair['primary']['path'])
                if not exists:
                    entry['prequarantine'] = 'file_missing'
                elif sha != repair['primary']['sha256']:
                    entry['prequarantine'] = 'hash_mismatch'
                else:
                    entry['primary'] = dict(path=repair['primary']['path'], sha256=sha, bytes=size)
            else:
                entry['prequarantine'] = 'budget_failed'
        if manifest and not entry['prequarantine']:
            for image in manifest.get('images') or []:
                path = f'{abo_root}/out/img/{image["file"]}'
                exists, sha, size = stat_file(path)
                if exists:
                    entry['images'].append(dict(file=image['file'], path=path, sha256=sha, bytes=size))
        candidates.append(entry)
    for n, start in enumerate(range(0, len(candidates), shard_size)):
        for entry in candidates[start:start + shard_size]:
            entry['shard'] = n
    new_models = [c for c in candidates if not c['siblingOfSeeded'] and c['slug'] != 'perde']
    counts = dict(candidates=len(candidates), newFamilies=len({c['family'] for c in new_models}),
                  newFamilySingletons=sum(1 for n in __import__('collections').Counter(c['family'] for c in new_models).values() if n == 1),
                  excludedFamilyMembers=len(dropped), siblingsNonPerde=sum(1 for c in candidates if c['siblingOfSeeded'] and c['slug'] != 'perde'), siblingsTotal=len(sibling_ids),
                  prequarantine=dict(__import__('collections').Counter(c['prequarantine'] for c in candidates if c['prequarantine'])))
    for key, value in (expect or {}).items():
        need(counts[key] == value, f'tripwire_{key}_{counts[key]}_expected_{value}')
    shards = dict(schema='keyif.cv2-05f-shards/1', shardSize=shard_size, shards=[dict(index=n, ids=[c['id'] for c in candidates if c['shard'] == n]) for n in range(math.ceil(len(candidates) / shard_size))])
    return dict(candidates=candidates, shards=shards, excludedFamilies=excluded_families, siblings=sibling_ids, counts=counts, droppedMembers=sorted(dropped))


def pilot_subset(candidates, size, risky_ids, seed):
    """Stratified pilot: >= 1 per non-perde category (non-quarantined), the risky ids, then a seeded fill; pilot outputs are discarded."""
    live = [c for c in candidates if not c['prequarantine']]
    rank = lambda c: screens.rank_key(seed, 'pilot', c['id'])
    chosen = {}
    for slug in sorted({c['slug'] for c in live if c['slug'] != 'perde'}):
        chosen[min((c for c in live if c['slug'] == slug), key=rank)['id']] = True
    for cid in risky_ids:
        need(any(c['id'] == cid for c in live), 'pilot_risky_id_unknown')
        chosen[cid] = True
    for c in sorted(live, key=rank):
        if len(chosen) >= size:
            break
        chosen.setdefault(c['id'], True)
    return sorted(chosen)


def stat_server(path):
    p = safe(path, exists=False)
    if not p.is_file():
        return False, None, None
    raw = base.read(p)
    return True, digest(raw), len(raw)


def select(base_dir, abo_root, catalog_root, inputs, *, expect=EXPECTED_COUNTS, shard_size=250, pilot=None, stat_file=stat_server):
    """Writes candidates-v1.jsonl, shards-v1.json, excluded-families.json, sibling_of_seeded.json (exclusive, pinned later)."""
    pin = lambda key: base.read(inputs[key]['path'], base.pin_required(inputs[key]['sha256']))
    mapped, families = strict(pin('mapped')), strict(pin('families'))
    selection = strict(pin('selection'))
    seeded = sorted(r['modelId'] for r in selection['records'] if r['source'] == 'abo')
    final = {k[4:] for k in base.load_base(safe(catalog_root))[0] if k.startswith('abo-')}
    retry_dir = safe(catalog_root) / 'a01-20261023/retry53-results-v1/run-01'
    retry = {}
    for row in mapped:
        receipt = retry_dir / row['id'] / 'receipt.json'
        if receipt.is_file():
            retry[row['id']] = strict(base.read(receipt))
    manifest = {r['id']: r for r in rows_of(base.read(safe(abo_root) / 'out/manifest.jsonl'))}
    committed = strict(base.read(HERE / 'excluded-families.json'))
    rules = category_rules.compile_rules(base.read(HERE / 'category-rules.json'))
    roles_doc = strict(pin('roles'))
    widened = category_rules.widen_roles(roles_doc, base.read(HERE / 'category-mount-widening.json'))
    defaults = {k: v['mount'] for k, v in strict(base.read(HERE / 'bulk-mount-defaults.json'))['categories'].items()}
    result = compute_candidates(mapped, families, seeded, final, roles_doc, manifest, retry, stat_file, expect=expect, shard_size=shard_size, abo_root=str(safe(abo_root)), catalog_root=str(safe(catalog_root)), rules=rules, widened_roles=widened, mount_defaults_by_category=defaults)
    return write_select(base_dir, result, committed, shard_size, pilot)


def write_select(base_dir, result, committed, shard_size=250, pilot=None):
    """Exclusive writes of the S0 control files; the derived excluded families must equal the committed expectation."""
    base_dir = safe(base_dir, exists=False)
    control = base_dir / 'control-v1'
    need(result['excludedFamilies'] == committed['families'], 'excluded_families_differ_from_committed')
    candidates = result['candidates']
    shards = result['shards']
    if pilot:
        keep = set(pilot_subset(candidates, pilot['size'], pilot.get('risky', []), pilot['seed']))
        candidates = [c for c in candidates if c['id'] in keep]
        for n, start in enumerate(range(0, len(candidates), shard_size)):
            for entry in candidates[start:start + shard_size]:
                entry['shard'] = n
        shards = dict(schema='keyif.cv2-05f-shards/1', shardSize=shard_size, shards=[dict(index=n, ids=[c['id'] for c in candidates if c['shard'] == n]) for n in range(math.ceil(len(candidates) / shard_size))])
    control.mkdir(mode=0o700, parents=True, exist_ok=True)
    files = {'candidates-v1.jsonl': b''.join(encode(c) for c in candidates), 'shards-v1.json': encode(shards),
             'excluded-families.json': encode(dict(committed, families=result['excludedFamilies'])),
             'sibling_of_seeded.json': (json.dumps(dict(schema='keyif.cv2-05f-sibling-of-seeded/1', modelIds=result['siblings']), separators=(',', ':')) + '\n').encode()}
    for name, raw in files.items():
        base.new_file(control / name, raw)
    return dict(counts=result['counts'], sha256={name: digest(raw) for name, raw in files.items()})


def probe_script(module=None):
    """node -e script: hash the module bytes BEFORE import() executes it, then import and print one JSON line (sha256, sorted exports, process.versions)."""
    return ("const fs=require('node:fs'),c=require('node:crypto');const f=" + json.dumps(module or base.WORKER_MODULE) + ";"
            "const h=c.createHash('sha256').update(fs.readFileSync(f)).digest('hex');"
            "import(f).then(m=>console.log(JSON.stringify({sha256:h,exports:Object.keys(m).sort(),versions:process.versions})))")


PROBE_SCRIPT = probe_script()


def probe_argv(name):
    """Throwaway, read-only, network-less probe of the worker image, addressed by its full id."""
    return ['docker', 'run', '--rm', '--pull=never', '--name', name, '--network=none', '--ipc=none', '--read-only', '--cap-drop=ALL',
            '--security-opt=no-new-privileges', '--cpus=1', '--memory=1g', '--memory-swap=1g', '--pids-limit=64', '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=64m', '--env', 'HOME=/tmp',
            '--entrypoint', 'node', WORKER_IMAGE_ID, '-e', PROBE_SCRIPT]


def worker_identity(execute=base.bounded_execute):
    """Fail-closed identity of the replacement worker image (the 05a7 image is gone): full id, revision label, glb.js sha256, export list.

    The label is a build-time typo guard, not evidence; the evidence is the full image id in every argv plus the glb.js hash of this probe
    (hashed before the module is executed). The probe container is stopped and killed if the client dies or times out (it would block `exclusive()`)."""
    need(IMAGE_ID_RE.fullmatch(WORKER_IMAGE_ID) and base.WORKER == WORKER_IMAGE_ID, 'worker_image_not_a_pinned_id')
    fmt = '{{.Id}}\t{{index .Config.Labels "' + WORKER_REVISION_LABEL + '"}}'
    out = execute(['docker', 'image', 'inspect', '--format', fmt, WORKER_IMAGE_ID], check=True, capture_output=True, timeout=10).stdout.decode().strip()
    image_id, _, revision = out.partition('\t')
    need(image_id == WORKER_IMAGE_ID, 'container_image_pin')
    need(revision == WORKER_REVISION, 'worker_revision_label_mismatch')
    name = f'cv2-05f-probe-{uuid.uuid4().hex[:12]}'
    try:
        probe = execute(probe_argv(name), check=True, capture_output=True, timeout=120).stdout.decode().strip().splitlines()
    except BaseException:
        for verb in (['stop', '--time', '5'], ['kill']):
            try:
                execute(['docker', *verb, name], check=False, capture_output=True, timeout=30)
            except BaseException:  # best effort: the original failure is what matters
                pass
        raise
    facts = strict(probe[-1].encode()) if probe else {}
    need(facts.get('sha256') == WORKER_GLB_SHA256, 'worker_module_sha_mismatch')
    need(facts.get('exports') == sorted(WORKER_EXPORTS), 'worker_exports_mismatch')
    versions = facts.get('versions') if isinstance(facts.get('versions'), dict) else {}
    return dict(image=WORKER_IMAGE_ID, revision=revision, glbSha256=facts['sha256'], exports=len(facts['exports']),
                runtime={k: versions.get(k) for k in ('node', 'v8', 'openssl', 'modules', 'uv', 'zlib') if k in versions})


def preflight(base_dir, tools_sha, execute=base.bounded_execute):
    """Tools list, A's pins, A's receipt (lineage id, module, exports), the Blender image and the replacement worker identity."""
    base_dir = safe(base_dir)
    tools = base_dir / 'tools-reviewed-v1'
    check_tools_list(tools, tools_sha)
    for name, sha in base.TOOLS.items():
        if name in A_TOOL_NAMES:
            base.read(tools / name, sha)
    runtime = strict(base.read(tools / 'keyif-a01-runtime.json', base.TOOLS['keyif-a01-runtime.json']))
    need(runtime['imageId'] == RECEIPT_IMAGE_ID and runtime['workerModule'] == base.WORKER_MODULE and runtime['workerSha256'] == base.WORKER_SHA, 'runtime_identity')
    need(sorted(runtime.get('exports', [])) == sorted(WORKER_EXPORTS), 'runtime_exports')
    out = execute(['docker', 'image', 'inspect', '--format', '{{.Id}}', base.BLENDER], check=True, capture_output=True, timeout=10).stdout.decode().strip()
    need(out == base.BLENDER, 'container_image_pin')
    return dict(success=True, worker=worker_identity(execute))


# ----------------------------------------------------------------------------- render-sample (S7) and verify

RENDER_TIMEOUT = 900


def render_sample(ctx, sample_ids, out_name='render-v1'):
    with exclusive(ctx):
        return _render_sample(ctx, sample_ids, out_name)


def _render_sample(ctx, sample_ids, out_name):
    """3 views at 1000 px for the sheet cards only: decode-evidence (meshopt only) then A's render-evidence.py in the pinned Blender."""
    verify_chain(ctx, 's4')
    state = load_state(ctx)
    out = ctx.base / out_name
    out.mkdir(mode=0o700)
    (out / 'in').mkdir()
    (out / 'out').mkdir()
    index_of = {cid: s['index'] for s in ctx.shards for cid in s['ids']}
    results = {}
    for cid in sorted(sample_ids):
        sid = source_id(cid)
        item = verified_summary(ctx, state, 's4', index_of[cid])['items'][sid]
        need(item['passed'], 'sample_item_not_passed')
        s4 = strict(base.read(item['receipts']['s4']['path'], item['receipts']['s4']['sha256']))
        primary = s4['primary']
        raw = base.read(primary['path'], primary['sha256'])
        need(raw[:4] == b'glTF', 'primary_not_glb')
        import struct
        document = strict(raw[20:20 + struct.unpack_from('<I', raw, 12)[0]])
        row = dict(schema_version=1, source_id=sid, source_path=primary['path'], input_sha256=primary['sha256'], expected_bounds=primary['stats']['bounds'], expected_triangle_count=primary['stats']['triangleCount'], blender_image_digest=base.BLENDER)
        inputs = [primary['path']]
        if 'EXT_meshopt_compression' in document.get('extensionsUsed', []):
            decode_in = out / 'in' / f'{sid}-decode.json'
            base.new_file(decode_in, encode(dict(schema_version=1, source_id=sid, source_path=primary['path'], input_sha256=primary['sha256'])))
            decoded = out / 'out' / f'{sid}-decoded'
            run_c(ctx, 'node', [str(ctx.tools / 'decode-evidence.mjs'), '--input', str(decode_in), '--output', str(decoded), '--worker-module', base.WORKER_MODULE, '--runtime-receipt', str(ctx.runtime)], out / 'out', [decode_in, ctx.runtime, primary['path']], stage='render', timeout=180)
            row['decoder_receipt'] = base.ref(decoded / 'receipt.json')
            inputs.append(decoded)
        row_file = out / 'in' / f'{sid}.json'
        base.new_file(row_file, encode(row))
        target = out / 'out' / sid
        args = ['--background', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1', '--threads', '2', '--python', str(ctx.tools / 'render-evidence.py'), '--', '--input', str(row_file), '--output', str(target)]
        run_c(ctx, 'blender', args, out / 'out', [row_file, ctx.runtime, *inputs], stage='render', timeout=RENDER_TIMEOUT)
        receipt = strict(base.read(target / 'receipt.json'))
        need(receipt.get('source_id') == sid and receipt.get('status') == 'evidence_only' and receipt.get('terminal') is True and receipt['source']['sha256'] == primary['sha256'] and len(receipt.get('views', [])) == 3, 'render_receipt_contract')
        for view in receipt['views']:
            base.read(view['path'], view['sha256'])
        results[sid] = base.ref(target / 'receipt.json')
    base.new_file(out / 'SUMMARY.json', encode(dict(schema='keyif.cv2-05f-render/1', items=results, import_ready=False)))
    return results


def verify(ctx, through='s4', rehash=True):
    """Chain, per-shard identity, source re-hash and the reconcile line: every candidate id accounted for exactly once."""
    chained = verify_chain(ctx, through)
    state = load_state(ctx)
    done = [i for i in range(len(ctx.shards)) if all(str(i) in state['stages'].get(s, {}) for s in STAGE_ORDER[:STAGE_ORDER.index(through) + 1])]
    passed, failed, reasons, seen, per_tool = 0, 0, {}, set(), {}
    for index in done:
        for sid, item in verified_summary(ctx, state, through, index)['items'].items():
            need(sid not in seen, 'duplicate_item')
            seen.add(sid)
            if item['passed']:
                passed += 1
            else:
                failed += 1
                key = item.get('reason') or (item.get('codes') or [item['status']])[0]
                reasons[key] = reasons.get(key, 0) + 1
                for code in item.get('codes') or [item.get('reason') or item['status']]:
                    label = f"{item['last_stage']}:{code}"
                    per_tool[label] = per_tool.get(label, 0) + 1
    if rehash:
        rehash_sources(ctx, sorted(seen))
    need(sum(reasons.values()) == failed, 'per_reason_sum_mismatch')
    expected = sum(len(ctx.shards[i]['ids']) for i in done)
    need(len(seen) == expected and passed + failed == expected, 'reconcile_mismatch')
    return dict(summaries=chained, shards_complete=len(done), shards_total=len(ctx.shards), items=expected, passed=passed, failed=failed, reasons=dict(sorted(reasons.items())), perToolCode=dict(sorted(per_tool.items())))


# ----------------------------------------------------------------------------- calibration (step C) and control

def calibrate(bctx, references_path, references_sha, seed):
    """Step C: reference-only front features -> consensus table, shuffled-sign control, reference flag rate.

    Candidate results are never read here. Writes control-v1/calibration-v1.json exclusively; the policy is committed
    with its sha after this and before the pilot (2.3.7). The reference set has at most 9 models per category, so the
    consensus here uses `calibrationMinInformative`; S5 uses `minInformative` on the candidate pool. The dHash limit is
    derived from the sha-distinct, short-edge-eligible reference images only (the same filter S5 applies first).
    """
    with exclusive(bctx):
        return _calibrate(bctx, references_path, references_sha, seed)


def _calibrate(bctx, references_path, references_sha, seed):
    policy = bctx.policy
    refs_in = rows_of(base.read(references_path, base.pin_required(references_sha)))
    need(refs_in and len({r['id'] for r in refs_in}) == len(refs_in), 'references_shape')
    min_edge = policy['images']['minShortEdge']
    excluded_images = 0
    for r in refs_in:
        images = r.get('images', [])
        need(all(isinstance(i.get('width'), int) and isinstance(i.get('height'), int) for i in images), 'reference_image_size_missing')
        kept = screens.eligible_distinct_images(images, min_edge)
        excluded_images += len(images) - len(kept)
        r['images'] = kept
    work = bctx.base / 'calibration-work-v1'
    work.mkdir(mode=0o700)
    (work / 'in').mkdir()
    (work / 'work').mkdir()
    rows = [dict(schema_version=1, source_id='ref-' + r['id'], source_path=r['primary']['path'], input_sha256=r['primary']['sha256'], images=[dict(path=i['path'], sha256=i['sha256']) for i in r['images']]) for r in refs_in]
    image_dirs = sorted({str(Path(i['path']).parent) for r in refs_in for i in r['images']})
    rows_file = work / 'in' / 'rows.jsonl'
    base.new_file(rows_file, b''.join(encode(r) for r in rows))
    out = work / 'work' / 'ff'
    args = [str(bctx.tools / 'front-features.mjs'), '--input', str(rows_file), '--output', str(out), '--worker-module', base.WORKER_MODULE, '--runtime-receipt', str(bctx.runtime)]
    run_c(bctx, 'node', args, work / 'work', [rows_file, bctx.runtime, *image_dirs, *sorted({str(Path(r['primary']['path']).parent) for r in refs_in})], stage='s1f', items=len(rows))
    results = {r['source_id']: r for r in rows_of(base.read(out / 'results.jsonl'))}
    references, distance_sets, closest, record_images = [], [], None, {}
    for r in refs_in:
        entry = results['ref-' + r['id']]
        need(entry['status'] == 'features_ready', 'reference_features_failed')
        features = strict(base.read(out / f'ref-{r["id"]}.front-features.json'))
        references.append(dict(id=r['id'], category=r['category'], family=r.get('family'), c=features['c'], ext=r['ext'], pt=r.get('pt')))
        hashes = strict(base.read(out / f'ref-{r["id"]}.image-hashes.json'))['images']
        by_sha = {h['sha256']: h['dhash'] for h in hashes}
        need(all(i['sha256'] in by_sha for i in r['images']), 'reference_image_hash_missing')
        record_images[r['id']] = [dict(sha256=i['sha256'], dhash=by_sha[i['sha256']], width=i['width'], height=i['height']) for i in r['images']]
        distances = [screens.hamming(x['dhash'], y['dhash']) for n, x in enumerate(hashes) for y in hashes[n + 1:]]
        distance_sets.append(distances)
        if distances and (closest is None or min(distances) < closest['distance']):
            closest = dict(id=r['id'], distance=min(distances))
    table = screens.consensus_table([], references, policy, policy['frontScreen']['calibrationMinInformative'])
    control = screens.shuffled_sign_control(references, [], policy, seed, table=table)
    flag = screens.reference_flag_rate(references, table, policy)
    # Record-level criterion (owner/coordinator decision 2026-10-29, the semantics S5 applies): the threshold is safe when every reference record keeps at least
    # minDistinct perceptually distinct images. Pair-level safety (every PAIR distinct) is reported but is not required: five reference records hold the same photo re-encoded.
    cap = policy['images']['dhashHammingCap']
    pair_safe = screens.max_safe_dhash_threshold(distance_sets, cap)
    safe_threshold = screens.record_level_safe_threshold(list(record_images.values()), policy, cap)
    need(policy['images']['dhashHammingThreshold'] <= safe_threshold, f'dhash_threshold_breaks_reference_record_largest_safe_{safe_threshold}')
    duplicates = screens.dropped_duplicates(record_images, policy)
    pt = {}
    for r in references:
        if r.get('pt'):
            pt.setdefault(r['pt'], {}).setdefault(r['category'], 0)
            pt[r['pt']][r['category']] += 1
    coverage = dict(categories=len(table), withVerdict=sum(1 for t in table.values() if t['consensus']), referencesInVerdictCategories=sum(t['models'] for t in table.values() if t['consensus']))
    value = dict(schema='keyif.cv2-05f-calibration/1', version=contracts.FEATURE_VERSION, seed=seed, references=references, table=table, coverage=coverage, shuffledSignControl=control, referenceFlagRate=flag,
                 ptSlugs=pt, dhash=dict(criterion='record_level_min_distinct', maxSafeThreshold=safe_threshold, pairLevelMaxSafeThreshold=pair_safe, policyThreshold=policy['images']['dhashHammingThreshold'], pairs=sum(len(d) for d in distance_sets), closestPair=closest, excludedImages=excluded_images,
                           droppedDuplicates=duplicates),
                 note='reference-only; consensus on the candidate pool is recomputed at S5; the control tests the rule on injected flips, not real flips')
    base.new_file(bctx.control_dir / 'calibration-v1.json', encode(value))
    return dict(references=len(references), coverage=coverage, control=control, referenceFlagRate=flag, dhash=value['dhash'], sha256=digest(base.read(bctx.control_dir / 'calibration-v1.json')))


def build_references(mapped, families, seeded_ids, final_rows, manifest_by_id, roots, read_file, image_size, min_short_edge=800):
    """Read-only builder of references-v1.jsonl (Q4): the seeded ABO models with the abo-mapped category (not B's override), the
    final-v1 primary (post A-04) and the sha-distinct, short-edge-eligible catalogue images with their sizes."""
    by_id = {m['id']: m for m in mapped}
    family_of = {m: key for key, members in families.items() for m in members}
    result = []
    for cid in sorted(seeded_ids):
        need(cid in by_id and ('abo-' + cid) in final_rows, 'reference_unknown_id')
        primary = final_rows['abo-' + cid].get('primary')
        need(primary is not None and primary['root'] in roots, 'reference_primary_missing')
        path = str(Path(roots[primary['root']]) / primary['path'])
        read_file(path, primary['sha256'])
        images = []
        for image in (manifest_by_id.get(cid) or {}).get('images') or []:
            ipath = str(Path(roots['abo']) / 'out/img' / image['file'])
            raw = read_file(ipath, None)
            width, height = image_size(raw)
            images.append(dict(path=ipath, sha256=digest(raw), width=width, height=height))
        mapped_row = by_id[cid]
        result.append(dict(id=cid, category=mapped_row['slug'], family=family_of[cid], ext=mapped_row['ext'], pt=mapped_row.get('pt'), primary=dict(path=path, sha256=primary['sha256']),
                           images=screens.eligible_distinct_images(images, min_short_edge)))
    return result


def references_run(base_dir, abo_root, catalog_root, inputs, tools_sha):
    base_dir = safe(base_dir)
    check_tools_list(base_dir / 'tools-reviewed-v1', tools_sha)
    pin = lambda key: base.read(inputs[key]['path'], base.pin_required(inputs[key]['sha256']))
    mapped, families, selection = strict(pin('mapped')), strict(pin('families')), strict(pin('selection'))
    seeded = sorted(r['modelId'] for r in selection['records'] if r['source'] == 'abo')
    a_builder = load_module(base_dir / 'tools-reviewed-v1/build-a09-final-manifest.py', 'cv2_05f_a_for_refs', base.TOOLS['build-a09-final-manifest.py'])
    final_rows = base.load_base(safe(catalog_root))[0]
    manifest = {r['id']: r for r in rows_of(base.read(safe(abo_root) / 'out/manifest.jsonl'))}
    roots = dict(catalog=str(safe(catalog_root)), abo=str(safe(abo_root)), fixtures=str(safe(abo_root).parent / 'seed-fixtures'), sam=str(safe(abo_root).parent / 'seed-sam3d'))
    read_file = lambda path, sha: base.read(path, sha) if sha else base.read(path)
    refs = build_references(mapped, families, seeded, final_rows, manifest, roots, read_file, a_builder.image_size)
    control = base_dir / 'control-v1'
    control.mkdir(mode=0o700, exist_ok=True)
    raw = b''.join(encode(r) for r in refs)
    base.new_file(control / 'references-v1.jsonl', raw)
    return dict(references=len(refs), images=sum(len(r['images']) for r in refs), sha256=digest(raw))


def pilot_report(ctx, risky_ids=(), horizon=7299, bound_seconds=3 * 86400):
    """Read-only go/no-go numbers for 05f2a from `observations.jsonl`, STATE and the summaries (section 3.6).

    Per-stage seconds per item (stage_done minus stage_start, both whole seconds), S1->S4 pass-through of the non-risky live items,
    container failures (events) and a projected wall time for `horizon` items. Peak RSS is not recoverable after `--rm`:
    `oom_suspects` counts failure messages mentioning exit 137 / Killed as the "no OOM" proxy.
    """
    obs = read_observations(ctx.base)
    starts, spans = {}, {}
    for e in obs:
        if e['event'] == 'stage_start':
            starts[(e['stage'], e['shard'])] = e['ts']
        elif e['event'] == 'stage_done' and (e['stage'], e['shard']) in starts:
            span = spans.setdefault(e['stage'], dict(seconds=0, items=0))
            span['seconds'] += e['ts'] - starts[(e['stage'], e['shard'])]
            span['items'] += e['items']
    per_item = {stage: (v['seconds'] / v['items'] if v['items'] else 0.0) for stage, v in spans.items()}
    state = load_state(ctx)
    risky = set(risky_ids)
    live = passed = 0
    for index in range(len(ctx.shards)):
        if str(index) not in state['stages'].get('s4', {}):
            continue
        for sid, item in verified_summary(ctx, state, 's4', index)['items'].items():
            if item.get('status') == 'skipped' or sid[4:] in risky:
                continue
            live += 1
            passed += bool(item['passed'])
    failures = [e for e in obs if e['event'] == 'item_container_failed']
    oom = sum(1 for e in failures if '137' in e.get('message', '') or 'Killed' in e.get('message', ''))
    projected = sum(per_item.values()) * horizon
    rate = len({e['item'] for e in failures}) / live if live else 0.0
    return dict(secondsPerItem=dict(sorted(per_item.items())), nonRiskyLiveItems=live, passThroughS1toS4=(passed / live if live else None), containerFailureItems=len({e['item'] for e in failures}),
                containerFailureRate=rate, oomSuspects=oom, projectedWallSeconds=projected, projectedWallDays=projected / 86400,
                go=bool(live) and passed / live >= .70 and rate < .01 and oom == 0 and projected <= bound_seconds,
                criteria='pass-through >= 70%, container failure rate < 1%, no OOM suspect, projected wall time <= 3 days', pauses=sum(1 for e in obs if e['event'] == 'pause'))


def make_control(base_dir, tools_sha, concurrency, blkio, inputs, execute=base.bounded_execute, candidates_file='candidates-v1.jsonl', name='control.json', policy_file='cv2-05f-policy.json'):
    """control-v1/control.json: the only human-typed pins (tools list, candidates, shards, policy, calibration, ...)."""
    base_dir = safe(base_dir)
    control = base_dir / 'control-v1'
    check_tools_list(base_dir / 'tools-reviewed-v1', tools_sha)
    identity = worker_identity(execute)  # Y3: control.json (required by every stage) exists only after the replacement worker has been verified
    sha = lambda name: digest(base.read(control / name))
    need(re.fullmatch(r'candidates-v[0-9]+\.jsonl', candidates_file), 'control_candidates_file')
    need(re.fullmatch(POLICY_NAME, policy_file), 'control_policy_file')
    value = dict(schema=SCHEMA_CONTROL, toolsListSha256=tools_sha, candidatesFile=candidates_file, policyFile=policy_file, candidatesSha256=sha(candidates_file), shardsSha256=sha('shards-v1.json'), policySha256=sha(policy_file),
                 calibrationSha256=sha('calibration-v1.json'), excludedFamiliesSha256=sha('excluded-families.json'), siblingOfSeededSha256=sha('sibling_of_seeded.json'),
                 workerImage=WORKER_IMAGE_ID, workerIdentity=identity, blenderImage=base.BLENDER, concurrency=concurrency, blkio=bool(blkio), inputs=inputs)
    need(re.fullmatch(r'control(-v[0-9]+)?\.json', name), 'control_name')
    base.new_file(control / name, encode(value))
    return dict(sha256=digest(base.read(control / name)))


# ----------------------------------------------------------------------------- category corrections (owner decisions 2026-10-29)

POLICY_NAME = r'cv2-05f-policy(-v[0-9]+)?\.json'
# Policy keys a rebind may change (S5-only: the S1-S4 stages never read them): the status text, the front-screen blocking switch, the calibration note about it and the
# kirlent category caps (policy v3, owner decision 2026-10-30: patio cushions moved into kirlent exceeded the depth cap).
REBIND_POLICY_KEYS = (('status',), ('frontScreen', 'blocking'), ('calibration', 'frontScreenNote'),
                      ('categoryCaps', 'kirlent', 'maxDepthM'), ('categoryCaps', 'kirlent', 'maxHeightM'), ('categoryCaps', 'kirlent', 'maxWidthM'))
RECATEGORISE_FIELDS = {'slug', 'slugMapped', 'categoryRule', 'mountOverride', 'mountRule', 'family', 'familyMapped'}      # family/familyMapped only for reviewed family detachments (item overrides with a `family`)


def production_families_sha(base_dir):
    """sha256 of A's pinned `abo_families` file: the `abo_families` pin of the base INPUTS named by the FIRST control (`control-v1/control.json`, read on purpose: the base INPUTS and
    the original families never change, whichever later control is active). Fails loudly (`production_families_pin_unreadable`) when the control, the INPUTS or the pin cannot be read:
    a silent None would switch the strict override check off."""
    try:
        control = strict(base.read(safe(base_dir) / 'control-v1/control.json'))
        pin = control['inputs']['baseInputs']
        return next(p['sha256'] for p in strict(base.read(pin['path'], pin['sha256']))['artifacts'] if p.get('kind') == 'abo_families')
    except (OSError, ValueError, KeyError, StopIteration, TypeError) as error:
        raise ValueError('production_families_pin_unreadable') from error


def recategorise(base_dir, tools_sha, candidates_sha, roles_path, roles_sha, source='candidates-v1.jsonl', target='candidates-v2.jsonl', roles_target='category-roles-widened.json', rederive=False, families_path=None, families_sha=None, families_target='abo-families-amended.json'):
    """Applies the pinned `category-rules.json` to an existing candidates file: writes `<target>` exclusively and returns the before -> after table.

    Only the correction fields (`slug`, `slugMapped`, `categoryRule`, `mountOverride`, `mountRule`, and for a reviewed family detachment `family`, `familyMapped`: seven in all) may differ from the source rows; the derivation
    (`category_rules.derive_rows`, re-run by `rebind`) refuses family splits, moves into or out of the opening category and any move of a seeded sibling.
    Nothing else (primary hashes, images, shard) is touched, so S1 and S1f outputs stay valid.

    `rederive` (CLI: given `--source-file`) allows a source that is already corrected (a second round, e.g. candidates-v2 -> candidates-v3 with the v2 rules): every row is
    re-derived from its original mapped category `slugMapped`. Without it an already corrected source is refused (`candidates_already_recategorised`). The widened roles
    file is written exclusively unless it already exists with the same bytes (a later round with an unchanged widening).

    Reviewed family detachments (item overrides with a `family`, e.g. the Dalton sofa models filed in an ottoman family): the candidates' `family` follows the override, and the
    run's families file is amended the same way (`category_rules.amend_families`) and written to `families_target` for the control and the A09 gate (`--families`);
    `families_path`/`families_sha` (the pinned original file) are then required."""
    base_dir = safe(base_dir)
    check_tools_list(base_dir / 'tools-reviewed-v1', tools_sha)
    control = base_dir / 'control-v1'
    tools = base_dir / 'tools-reviewed-v1'
    rules = category_rules.compile_rules(base.read(tools / 'category-rules.json'))
    widened = category_rules.widen_roles(strict(base.read(roles_path, base.pin_required(roles_sha))), base.read(tools / 'category-mount-widening.json'))
    defaults = {k: v['mount'] for k, v in strict(base.read(tools / 'bulk-mount-defaults.json'))['categories'].items()}
    rows = rows_of(base.read(control / source, base.pin_required(candidates_sha)))
    out, by_rule = category_rules.derive_rows(rules, rows, widened, defaults, rederive=rederive)
    changed, mount_changed = collections.Counter(), collections.Counter()
    for row, new in zip(rows, out):
        need({k for k in set(new) | set(row) if new.get(k) != row.get(k)} <= RECATEGORISE_FIELDS, 'recategorise_changed_other_fields')
        if new['categoryRule']:
            changed[f"{new['slugMapped']} -> {new['slug']}"] += 1
        if new['mountOverride']:
            mount_changed[f"{new['slug']}: {defaults[new['slug']]} -> {new['mountOverride']}"] += 1
    detached = {r['id'] for r in out if r.get('familyMapped')}
    families_info = None
    original = strict(base.read(families_path, base.pin_required(families_sha))) if families_path is not None and families_sha is not None else None
    strict_mode = original is not None and families_sha == production_families_sha(base_dir)
    if strict_mode:
        # The real run (the families input IS A's pinned file): every item override must name an id of that file. `amend_families` and `derive_rows` stay lenient (shared rules
        # file, test and pilot runs); here a typo or a stale id would silently drop a reviewed decision.
        in_file = {m for members in original.values() for m in members}
        missing = sorted(cid for cid in rules['overrides'] if cid not in in_file)
        need(not missing, 'recategorise_override_id_not_in_families')
    if any('family' in ov for ov in rules['overrides'].values()):
        need(original is not None, 'families_input_required')
        amended_raw = encode(category_rules.amend_families(original, rules))
        if not ((control / families_target).exists() and base.read(control / families_target) == amended_raw):
            base.new_file(control / families_target, amended_raw)
        families_info = dict(file=families_target, sha256=digest(amended_raw), detached=sorted(detached))
    raw = b''.join(encode(r) for r in out)
    base.new_file(control / target, raw)
    roles_raw = encode(widened)
    if not ((control / roles_target).exists() and base.read(control / roles_target) == roles_raw):      # a later round with an unchanged widening reuses the file
        base.new_file(control / roles_target, roles_raw)
    return dict(rows=len(out), changed=sum(changed.values()), table=dict(sorted(changed.items())), byRule=dict(sorted(by_rule.items())), mountOverrides=dict(sorted(mount_changed.items())), target=target, sha256=digest(raw),
                widenedRoles=dict(file=roles_target, sha256=digest(roles_raw)), families=families_info, strict=strict_mode,
                shardsTouched=len({r['shard'] for r in out if r['categoryRule']}), shards=len({r['shard'] for r in out}))


# Tool-list rows that may differ between the tools the S1/S1f outputs were made with and the tools of the corrected run (everything else must be byte-identical:
# the S1/S1f/S2 outputs of the shards that are not superseded were produced by the old bytes of every other tool).
REBIND_ALLOWED_TOOL_CHANGES = {'run-cv2-05f.py', 'cv2-05f-contracts.py', 'build-cv2-05f-manifest.py', 'bulk-mount-defaults.json', 'cv2-05f-category-rules.py', 'category-rules.json', 'category-mount-widening.json'}


def verify_old_tools(tools_dir, list_sha):
    """Every file of the previous tools directory against the previous list, the list against its digest, the exact file set; returns the list rows.
    (The self-hash of the runner and the sibling-module checks of `check_tools_list` do not apply: no tool of this directory is run.)"""
    tools_dir = safe(tools_dir)
    raw, pins = tools_listing(tools_dir)
    need(digest(raw) == base.pin_required(list_sha), 'rebind_old_tools_identity')
    for name, sha in pins.items():
        base.read(tools_dir / name, sha)
    need({f.name for f in tools_dir.iterdir()} == set(pins) | {TOOLS_LIST} and all(f.is_file() for f in tools_dir.iterdir()), 'rebind_old_tools_file_set')
    return pins


def policy_difference(old, new, prefix=()):
    """The set of key paths (tuples) at which two policy documents differ (a changed, added or removed leaf)."""
    out = set()
    for key in set(old) | set(new):
        a, b = old.get(key), new.get(key)
        if (isinstance(a, dict) or a is None) and (isinstance(b, dict) or b is None) and (a is not None or b is not None):    # an added or removed object is compared leaf by leaf
            out |= policy_difference(a or {}, b or {}, prefix + (key,))
        elif a != b:
            out.add(prefix + (key,))
    return out


def rebind(base_dir, tools_sha, old_control_path, old_control_sha, new_control_path, new_control_sha, old_tools_dir, old_tools_sha, execute=None):
    """Re-points STATE.json at a rebuilt control (recategorised candidates), after verifying the whole chain under the OLD control.

    Checked before anything is written: the old tools directory against the old list; the old and the new tools list differ only in `REBIND_ALLOWED_TOOL_CHANGES`;
    the new control differs from the old one only in candidates file/sha, roles input, tools-list sha and worker identity; the new candidates are exactly what the
    NEW pinned rules, widening and mount table derive from the OLD candidates (the same `derive_rows` as `recategorise`, including its family, opening and seeded-sibling
    checks) and the new roles input is the old one plus the pinned widening. Crash-safe and idempotent: the `control_rebound` observation is written first, STATE second;
    a repeat finishes the missing half. No SUMMARY is changed."""
    old_pins = verify_old_tools(old_tools_dir, old_tools_sha)
    old = Ctx(base_dir, old_tools_sha, old_control_path, old_control_sha, execute=execute, tools_dir=old_tools_dir, verify_tools=False)
    new = Ctx(base_dir, tools_sha, new_control_path, new_control_sha, execute=execute)
    _, new_pins = tools_listing(new.tools)
    changed_tools = {n for n in set(old_pins) | set(new_pins) if old_pins.get(n) != new_pins.get(n)}
    need(set(old_pins) <= set(new_pins) and changed_tools <= REBIND_ALLOWED_TOOL_CHANGES, 'rebind_tool_list_differs_beyond_allowed')
    with exclusive(old):
        raw_state = strict(state_path(old).read_bytes())
        if raw_state.get('control_sha256') == new_control_sha:     # a previous run stopped between the two writes (or finished): complete it, never repeat it
            if not any(e['event'] == 'control_rebound' and e.get('new_control_sha256') == new_control_sha for e in read_observations(old.base)):
                observe(new, 'control_rebound', old_control_sha256=old_control_sha, new_control_sha256=new_control_sha, changed=['resumed'])
            verify_chain(new, 's4')
            return dict(rebound=True, old=old_control_sha, new=new_control_sha, changed=['already'], resumed=True)
        verify_chain(old, 's4')
        diff = {k for k in set(old.control) | set(new.control) if old.control.get(k) != new.control.get(k)}
        need(diff <= {'candidatesFile', 'candidatesSha256', 'workerIdentity', 'inputs', 'toolsListSha256', 'policyFile', 'policySha256'}, 'rebind_control_differs_beyond_candidates')
        need(policy_difference(old.policy, new.policy) <= set(REBIND_POLICY_KEYS), 'rebind_policy_differs_beyond_allowed')
        need({k for k in set(old.control['inputs']) | set(new.control['inputs']) if old.control['inputs'].get(k) != new.control['inputs'].get(k)} <= {'roles', 'families'}, 'rebind_inputs_differ_beyond_roles')
        need(set(old.candidates) == set(new.candidates), 'rebind_candidate_set_differs')
        rules = category_rules.compile_rules(base.read(new.tools / 'category-rules.json'))
        old_fam, new_fam = old.control['inputs'].get('families'), new.control['inputs'].get('families')
        detached_before, detached_after = any(r.get('familyMapped') for r in old.candidates.values()), any(r.get('familyMapped') for r in new.candidates.values())
        if old_fam != new_fam or detached_before or detached_after:
            # reviewed family detachments: the families input of the NEW control must be the ORIGINAL families (the old file with the old detachments undone) with exactly the
            # detachments of the pinned rules applied. Judged even when the input is unchanged, and symmetric: a detachment dropped in a later round returns to the original.
            need(not (old_fam != new_fam and not detached_before and not detached_after), 'rebind_families_changed_without_detachment')
            original = category_rules.restore_families(strict(base.read(old_fam['path'], old_fam['sha256'])), old.candidates.values())
            expected = category_rules.amend_families(original, rules)
            new_raw = base.read(new_fam['path'], new_fam['sha256'])
            need(category_rules.canonical_families(strict(new_raw)) == category_rules.canonical_families(expected), 'rebind_families_not_the_pinned_amendment')
            need(not detached_after or encode(expected) == new_raw, 'rebind_families_not_the_pinned_amendment')
            if detached_before and not detached_after:      # a dropped detachment: the families input is A's original file again, byte for byte (the sha of the first control's input)
                first = strict(base.read(safe(base_dir) / 'control-v1/control.json'))['inputs']['families']
                need(new_fam['sha256'] == first['sha256'], 'rebind_families_not_the_original')
        old_roles = strict(base.read(old.control['inputs']['roles']['path'], old.control['inputs']['roles']['sha256']))
        widening_raw = base.read(new.tools / 'category-mount-widening.json')
        # Sound for a later round: is_widened() is true only when the old roles input already holds every mount AND origin rule of the pinned widening, and the next line still
        # requires the NEW roles input to equal that table byte for byte, so a table that is only half widened (or widened differently) falls through to widen_roles and fails.
        widened = old_roles if category_rules.is_widened(old_roles, widening_raw) else category_rules.widen_roles(old_roles, widening_raw)      # a later round: the old roles input already is the widening
        need(encode(widened) == base.read(new.control['inputs']['roles']['path'], new.control['inputs']['roles']['sha256']), 'rebind_roles_not_the_pinned_widening')
        defaults = {k: v['mount'] for k, v in strict(base.read(new.tools / 'bulk-mount-defaults.json'))['categories'].items()}
        derived, _ = category_rules.derive_rows(rules, [old.candidates[cid] for cid in sorted(old.candidates)], widened, defaults, rederive=True)
        need([encode(r) for r in derived] == [encode(new.candidates[r['id']]) for r in derived], 'rebind_candidates_not_the_derivation')
        state = load_state(old)
        need(state['control_sha256'] == old_control_sha, 'rebind_state_not_under_old_control')
        prior = state_path(old).with_name('STATE.json.control-prior-' + old_control_sha[:12])
        if not prior.exists():
            shutil.copy2(state_path(old), prior)
        last = (read_observations(old.base) or [{}])[-1]
        if not (last.get('event') == 'control_rebound' and last.get('new_control_sha256') == new_control_sha):    # a repeat after a crash between the two writes does not log twice
            observe(new, 'control_rebound', old_control_sha256=old_control_sha, new_control_sha256=new_control_sha, changed=sorted(diff | changed_tools))
        save_state(new, dict(state, control_sha256=new_control_sha))
        verify_chain(new, 's4')
    return dict(rebound=True, old=old_control_sha, new=new_control_sha, changed=sorted(diff))


def correction_ids(ctx):
    """Ids whose category or per-item mount was corrected by the rules (the candidates themselves are the diff: no typed list)."""
    return sorted(cid for cid, row in ctx.candidates.items() if row.get('categoryRule') or row.get('mountOverride'))


def supersede(ctx, from_stage):
    """Moves the stage outputs of every shard that contains a corrected item (`correction_ids`), from `from_stage` on, to `*-superseded-N` (never deleted) and drops
    them from STATE, so that the next `drive` recomputes exactly those stages. Crash-safe and resumable: the intent (the entries to drop and the pending renames) is
    saved in STATE first, each rename and its `stage_superseded` observation follow, and a repeat finishes whatever is pending; `drive` refuses while it is pending."""
    need(from_stage in STAGE_ORDER and from_stage != 's1', 'supersede_stage')
    index_of = {cid: s['index'] for s in ctx.shards for cid in s['ids']}
    ids = correction_ids(ctx)
    need(ids, 'supersede_nothing_corrected')
    shards = sorted({index_of[cid] for cid in ids})
    moved = []
    with exclusive(ctx):
        state = load_state(ctx)
        pending = state.get('supersede_pending')
        if pending is None:
            verify_chain(ctx, 's4')
            pending = [[stage, index] for index in shards for stage in STAGE_ORDER[STAGE_ORDER.index(from_stage):]]
            for stage, index in pending:
                state['stages'].get(stage, {}).pop(str(index), None)
            state['supersede_pending'] = pending
            save_state(ctx, state)
            observe(ctx, 'supersede_intent', from_stage=from_stage, shards=shards)
        else:
            need({tuple(p) for p in pending} <= {(stage, index) for index in range(len(ctx.shards)) for stage in STAGE_ORDER}, 'supersede_pending_invalid')
        for stage, index in list(pending):
            path = stage_dir(ctx, stage, index)
            if path.exists():
                n = 1
                while path.with_name(path.name + f'-superseded-{n}').exists():
                    n += 1
                path.rename(path.with_name(path.name + f'-superseded-{n}'))
                moved.append((stage, index, n))
                observe(ctx, 'stage_superseded', stage=stage, shard=index, reason=f'recategorised from {from_stage}')
            pending.remove([stage, index])
            state['supersede_pending'] = pending
            save_state(ctx, state)
        del state['supersede_pending']
        save_state(ctx, state)
    return dict(shards=shards, moved=moved, items=len(ids))


# ----------------------------------------------------------------------------- CLI

def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['tools-list', 'discover', 'select', 'references', 'calibrate', 'control', 'recategorise', 'rebind', 'supersede', 'repair', 'pilot-report', 'preflight', *STAGE_ORDER, 'drive', 'render-sample', 'verify'])
    parser.add_argument('--base', type=Path)
    parser.add_argument('--tools-list-sha256')
    parser.add_argument('--control', type=Path)
    parser.add_argument('--control-sha256')
    parser.add_argument('--concurrency', type=int)
    parser.add_argument('--through', default='s4', choices=STAGE_ORDER)
    parser.add_argument('--shard', type=int, action='append')
    parser.add_argument('--all-shards', action='store_true')
    parser.add_argument('--sample-ids')
    parser.add_argument('--sample-ids-sha256')
    parser.add_argument('--a-tools', type=Path)
    parser.add_argument('--abo-root', type=Path)
    parser.add_argument('--catalog-root', type=Path)
    parser.add_argument('--references')
    parser.add_argument('--references-sha256')
    parser.add_argument('--blkio', action='store_true')
    parser.add_argument('--inputs-json')
    parser.add_argument('--pilot', type=int)
    parser.add_argument('--risky-ids')
    parser.add_argument('--pilot-seed')
    parser.add_argument('--seed')
    parser.add_argument('--candidates-sha256')
    parser.add_argument('--candidates-file', default='candidates-v1.jsonl')
    parser.add_argument('--source-file')     # recategorise: the candidates file to start from (default candidates-v1.jsonl; an explicit file may be already corrected = a later round)
    parser.add_argument('--families-target-file')     # recategorise: where the amended families file is written (default abo-families-amended.json), only with family detachments
    parser.add_argument('--target-file')     # recategorise: the candidates file to write (default candidates-v2.jsonl)
    parser.add_argument('--control-name', default='control.json')
    parser.add_argument('--policy-file', default='cv2-05f-policy.json')
    parser.add_argument('--new-control', type=Path)
    parser.add_argument('--new-control-sha256')
    parser.add_argument('--from-stage')
    parser.add_argument('--old-tools-dir', type=Path)
    parser.add_argument('--old-tools-sha256')
    for key in ('mapped', 'families', 'selection', 'roles'):
        parser.add_argument('--' + key)
        parser.add_argument('--' + key + '-sha256')
    args = parser.parse_args(argv)
    stack = contextlib.ExitStack()
    try:
        if args.command in (*STAGE_ORDER, 'drive', 'repair', 'calibrate', 'render-sample', 'recategorise', 'rebind', 'supersede'):
            stack.enter_context(locked(safe(args.base)))     # single instance, before anything else is read
        if args.command == 'tools-list':
            sys.stdout.write(make_tools_list(safe(args.a_tools)))
            return 0
        if args.command == 'discover':
            value = discover(args.base, args.abo_root, args.catalog_root)
        elif args.command == 'preflight':
            value = preflight(args.base, args.tools_list_sha256)
        elif args.command == 'select':
            check_tools_list(safe(args.base) / 'tools-reviewed-v1', args.tools_list_sha256)
            inputs = {k: dict(path=getattr(args, k), sha256=getattr(args, k + '_sha256')) for k in ('mapped', 'families', 'selection', 'roles')}
            pilot = None
            if args.pilot:
                risky = [l.strip() for l in Path(args.risky_ids).read_text().splitlines() if l.strip()] if args.risky_ids else []
                pilot = dict(size=args.pilot, risky=risky, seed=base.pin_required(args.pilot_seed))
            value = select(args.base, args.abo_root, args.catalog_root, inputs, pilot=pilot, expect=None if pilot else EXPECTED_COUNTS)
        elif args.command == 'references':
            inputs = {k: dict(path=getattr(args, k), sha256=getattr(args, k + '_sha256')) for k in ('mapped', 'families', 'selection')}
            value = references_run(args.base, args.abo_root, args.catalog_root, inputs, args.tools_list_sha256)
        elif args.command == 'calibrate':
            policy = strict(base.read(safe(args.base) / 'control-v1/cv2-05f-policy.json'))
            bctx = BaseCtx(args.base, args.tools_list_sha256, policy=policy, concurrency=args.concurrency or 2)
            value = calibrate(bctx, args.references, args.references_sha256, base.pin_required(args.seed))
        elif args.command == 'control':
            value = make_control(args.base, args.tools_list_sha256, args.concurrency or 2, args.blkio, strict(Path(args.inputs_json).read_bytes()) if args.inputs_json else {},
                                 candidates_file=args.candidates_file, name=args.control_name, policy_file=args.policy_file)
        elif args.command == 'recategorise':
            value = recategorise(args.base, args.tools_list_sha256, args.candidates_sha256, args.roles, args.roles_sha256, source=args.source_file or 'candidates-v1.jsonl',
                                 target=args.target_file or 'candidates-v2.jsonl', rederive=bool(args.source_file), families_path=args.families, families_sha=args.families_sha256,
                                 families_target=args.families_target_file or 'abo-families-amended.json')
        elif args.command == 'rebind':
            value = rebind(args.base, args.tools_list_sha256, args.control, args.control_sha256, args.new_control, args.new_control_sha256, args.old_tools_dir, args.old_tools_sha256)
        else:
            ctx = Ctx(args.base, args.tools_list_sha256, args.control, args.control_sha256, concurrency=args.concurrency)
            shards = None if args.all_shards or not args.shard else args.shard
            if args.command == 'repair':
                value = dict(actions=repair(ctx))
            elif args.command == 'supersede':
                value = supersede(ctx, args.from_stage)
            elif args.command == 'pilot-report':
                risky = [l.strip() for l in Path(args.risky_ids).read_text().splitlines() if l.strip()] if args.risky_ids else []
                value = pilot_report(ctx, risky)
            elif args.command == 'drive':
                value = dict(ran=drive(ctx, args.through, shards))
            elif args.command in STAGE_ORDER:
                need(args.shard or args.all_shards, 'shard_required')
                value = dict(ran=[(args.command, i, bool(run_stage(ctx, args.command, i))) for i in (args.shard or range(len(ctx.shards)))])
            elif args.command == 'verify':
                value = verify(ctx, args.through)
            else:
                ids = [l.strip() for l in base.read(args.sample_ids, base.pin_required(args.sample_ids_sha256)).decode().splitlines() if l.strip()]
                value = render_sample(ctx, ids)
        print(json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True))
        return 0
    except (OSError, ValueError, KeyError, TypeError, IndexError, StopIteration, subprocess.SubprocessError) as error:
        print(json.dumps(dict(success=False, reason=str(error), import_ready=False)), file=sys.stderr)
        return 1
    finally:
        stack.close()


if __name__ == '__main__':
    sys.exit(main())
