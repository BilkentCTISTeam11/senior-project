"""run_folds.sh and deploy_detector.sh against fake commands, fake roots and a throw-away git repo."""

import os
import stat
import subprocess
import textwrap
from pathlib import Path

import pytest

TOOLS = Path(__file__).resolve().parents[2] / 'tools'
RUN_FOLDS = Path(__file__).resolve().parents[1] / 'tools/run_folds.sh'
DEPLOY = TOOLS / 'deploy_detector.sh'
COMMIT = 'a' * 40


def script(path, body):
    path.write_text('#!/usr/bin/env bash\n' + textwrap.dedent(body))
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return path


# ---- run_folds.sh ---------------------------------------------------------------------------------

@pytest.fixture
def folds(tmp_path):
    private = tmp_path / 'veri'
    (private / 'exports').mkdir(parents=True)
    (private / 'runs').mkdir()
    for name in ('data', 'train'):
        (tmp_path / name).mkdir()
        (tmp_path / name / '.deployed-commit').write_text(f'commit={COMMIT}\ntree_sha256={"b" * 64}\n')
    calls = tmp_path / 'calls.log'
    fake = script(tmp_path / 'fake_run.sh', f'''
        echo "$*" >> {calls}
        case "$1 $2" in
          "python tools/make_fold_config.py") exit 0 ;;
          "renoda-data export") mkdir -p "$RENODA_PRIVATE_ROOT/exports/$3"; touch "$RENODA_PRIVATE_ROOT/exports/$3/export.json" ;;
          "renoda-train fit")
            shift 2
            while [ $# -gt 0 ]; do case "$1" in --export) e="$2";; --profile) p="$2";; --run-suffix) s="$2";; esac; shift; done
            id="yolox-$e-$p${{s:+-$s}}"
            [ -z "${{FAIL_EXPORT:-}}" ] || [ "$e" != "$FAIL_EXPORT" ] || exit 1
            mkdir -p "$RENODA_PRIVATE_ROOT/runs/$id"
            echo '{{"state":"completed","epoch":1}}' > "$RENODA_PRIVATE_ROOT/runs/$id/status.json" ;;
          "renoda-train evaluate")
            if [ "$6" = test ]; then mkdir -p "$RENODA_PRIVATE_ROOT/runs/$4/test"; touch "$RENODA_PRIVATE_ROOT/runs/$4/test/.evaluated"; fi ;;
        esac
    ''')
    script(tmp_path / 'smi', 'printf "${FAKE_GPU:-}"')
    script(tmp_path / 'mp', '[ -z "${FAKE_UNMOUNTED:-}" ]')
    script(tmp_path / 'fm', 'echo /dev/mapper/renoda-veri')
    env = dict(os.environ, RENODA_PRIVATE_ROOT=str(private), RENODA_DATA_RUN=str(fake), RENODA_TRAIN_RUN=str(fake),
               NVIDIA_SMI=str(tmp_path / 'smi'), MOUNTPOINT=str(tmp_path / 'mp'), FINDMNT=str(tmp_path / 'fm'))
    env.pop('RENODA_DATA_GIT_COMMIT', None)
    env.pop('RENODA_TRAIN_GIT_COMMIT', None)

    def run(*args, **extra):
        command = [str(RUN_FOLDS), '--manifest', 'folds/m.json', '--audit-max-pairs', '9',
                   '--data-dir', str(tmp_path / 'data'), '--train-dir', str(tmp_path / 'train'), *args]
        (tmp_path / 'data/folds').mkdir(exist_ok=True)
        (tmp_path / 'data/folds/m.json').write_text('{}')
        return subprocess.run(command, env={**env, **extra}, capture_output=True, text=True)
    run.calls = lambda: calls.read_text().splitlines() if calls.exists() else []
    run.private = private
    return run


def kinds(lines):
    return [line.split(' --config')[0].split(' --base')[0] for line in lines if not line.startswith('python')]


def test_full_two_folds_order_and_rerun_skips(folds):
    done = folds('--profile', 'full', '--folds', '1,2')
    assert done.returncode == 0, done.stderr + done.stdout
    calls = [c for c in folds.calls() if not c.startswith('python')]
    assert calls == [
        'renoda-data export folds-2026-11-f1 --config configs/folds-2026-11-f1.yaml',
        'renoda-train fit --export folds-2026-11-f1 --profile full --run-suffix v1',
        'renoda-train evaluate --run yolox-folds-2026-11-f1-full-v1 --split val --classes-subset 61',
        'renoda-train evaluate --run yolox-folds-2026-11-f1-full-v1 --split test',
        'renoda-data export folds-2026-11-f2 --config configs/folds-2026-11-f2.yaml',
        'renoda-train fit --export folds-2026-11-f2 --profile full --run-suffix v1',
        'renoda-train evaluate --run yolox-folds-2026-11-f2-full-v1 --split val --classes-subset 61',
        'renoda-train evaluate --run yolox-folds-2026-11-f2-full-v1 --split test']
    assert any('--audit-max-pairs 9' in c for c in folds.calls() if c.startswith('python'))
    before = len(folds.calls())
    again = folds('--profile', 'full', '--folds', '1,2')
    assert again.returncode == 0
    assert all(c.startswith('python') for c in folds.calls()[before:])
    logs = list((folds.private / '.tmp').glob('run_folds-*.log'))
    assert logs and not (folds.private / '.tmp/run_folds.lock').exists()


def test_pilot_never_runs_test_and_has_no_suffix(folds):
    done = folds('--profile', 'pilot', '--folds', '1')
    assert done.returncode == 0, done.stderr
    calls = [c for c in folds.calls() if not c.startswith('python')]
    assert calls[1] == 'renoda-train fit --export folds-2026-11-f1 --profile pilot'
    assert not any('--split test' in c for c in calls) and len(calls) == 3
    assert 'never (pilot)' in folds('--profile', 'pilot', '--folds', '1', '--dry-run').stdout


def test_run_suffix_pattern_and_subset_option(folds):
    folds('--profile', 'full', '--folds', '3', '--run-suffix', 'v2-{n}', '--classes-subset', '61')
    assert 'renoda-train fit --export folds-2026-11-f3 --profile full --run-suffix v2-3' in folds.calls()
    assert 'yolox-folds-2026-11-f3-full-v2-3' in ' '.join(folds.calls())


def test_stops_on_first_error(folds):
    done = folds('--profile', 'full', '--folds', '1,2', FAIL_EXPORT='folds-2026-11-f1')
    assert done.returncode == 1
    assert not any('f2' in c for c in folds.calls())
    assert not any('evaluate' in c for c in folds.calls())


def test_resumes_unfinished_run_but_blocks_stopped(folds):
    run = folds.private / 'runs/yolox-folds-2026-11-f1-full-v1'
    run.mkdir()
    (run / 'status.json').write_text('{"state":"running","epoch":3}')
    assert folds('--profile', 'full', '--folds', '1').returncode == 0
    assert 'renoda-train fit --export folds-2026-11-f1 --profile full --resume --run-suffix v1' in folds.calls()
    (run / 'status.json').write_text('{"state":"stopped"}')
    (run / '.folds-val-done').unlink()
    blocked = folds('--profile', 'full', '--folds', '1')
    assert blocked.returncode == 1 and 'BLOCKED' in blocked.stdout


def test_preflight_refuses_busy_gpu_unmounted_root_and_missing_commit(folds):
    assert folds('--profile', 'full', '--folds', '1', FAKE_GPU='1234\n').returncode == 3
    assert folds('--profile', 'full', '--folds', '1', FAKE_UNMOUNTED='1').returncode == 3
    assert folds.calls() == []


def test_missing_deployed_commit_refused(folds, tmp_path):
    (tmp_path / 'data/.deployed-commit').unlink()
    assert folds('--profile', 'full', '--folds', '1').returncode == 3


def test_dry_run_runs_nothing_and_arguments_are_validated(folds):
    dry = folds('--profile', 'full', '--folds', '1,2', '--dry-run')
    assert dry.returncode == 0 and 'evaluate test: once, after val' in dry.stdout
    assert folds.calls() == [] and not (folds.private / '.tmp').exists()
    for args in (['--profile', 'full'], ['--profile', 'x', '--folds', '1'], ['--profile', 'full', '--folds', '1;rm']):
        assert folds(*args).returncode == 2


def test_scripts_do_not_use_sudo_or_delete():
    for path in (p for p in (RUN_FOLDS, DEPLOY) if p.exists()):  # ml/tools is not shipped to the server
        code = [line for line in path.read_text().splitlines() if not line.lstrip().startswith('#')]
        assert not any('sudo' in line for line in code)
        assert path is RUN_FOLDS or all('--delete-excluded' not in line for line in code)


# ---- deploy_detector.sh ---------------------------------------------------------------------------

def git(repo, *args):
    return subprocess.run(['git', '-C', str(repo), *args], check=True, capture_output=True, text=True,
                          env=dict(os.environ, GIT_AUTHOR_NAME='t', GIT_AUTHOR_EMAIL='t@t', GIT_COMMITTER_NAME='t',
                                   GIT_COMMITTER_EMAIL='t@t')).stdout.strip()


@pytest.fixture
def deploy(tmp_path):
    if not DEPLOY.exists():
        pytest.skip('deploy_detector.sh lives in ml/tools, which is not shipped to the server')
    repo, home = tmp_path / 'repo', tmp_path / 'home'
    for d in ('detector-data', 'detector-train'):
        (repo / 'ml' / d).mkdir(parents=True)
        (repo / 'ml' / d / 'new.txt').write_text(f'new {d}')
        (repo / 'ml' / d / 'pyproject.toml').write_text('x')
        (home / 'renoda' / d / '.venv').mkdir(parents=True)
        (home / 'renoda' / d / '.venv' / 'keep').write_text('venv')
        (home / 'renoda' / d / 'old.txt').write_text('old')
    git(repo, 'init', '-q')
    git(repo, 'add', '.')
    git(repo, 'commit', '-qm', 'x')
    bin_dir = tmp_path / 'bin'
    bin_dir.mkdir()
    script(bin_dir / 'uv', 'echo "uv $*" >> "$HOME/uv.log"; [ -z "${FAKE_UV_FAIL:-}" ] || exit 1; echo "5 passed"')
    script(tmp_path / 'ssh', 'shift 2; exec bash -c "$*"')
    script(tmp_path / 'scp', '''
        shift 2; dest="${2#*:}"; dest="${dest/#\\~/$HOME}"
        if [ -n "${TAMPER:-}" ]; then t="$(mktemp -d)"; tar -xf "$1" -C "$t"; echo x > "$t/ml/detector-data/evil"; tar -cf "$dest" -C "$t" ml
        else cp "$1" "$dest"; fi
    ''')
    env = dict(os.environ, HOME=str(home), PATH=f'{bin_dir}:{os.environ["PATH"]}', DEPLOY_SSH=str(tmp_path / 'ssh'),
               DEPLOY_SCP=str(tmp_path / 'scp'), RENODA_PRIVATE_ROOT=str(home / 'renoda-veri'))

    def run(*args, **extra):
        return subprocess.run([str(DEPLOY), '--repo', str(repo), '--commit', 'HEAD', *args],
                              env={**env, **extra}, capture_output=True, text=True)
    run.home, run.repo = home, repo
    return run


def test_deploy_dry_run_changes_nothing(deploy):
    done = deploy('--dry-run')
    assert done.returncode == 0, done.stderr
    assert 'tree_sha256=' in done.stdout and 'nothing was sent' in done.stdout
    assert not (deploy.home / 'renoda/.deploy-staging').exists()
    assert not (deploy.home / 'renoda/detector-data/new.txt').exists()


def test_deploy_end_to_end_backup_copy_only_and_markers(deploy):
    done = deploy('--backup-label', 'b5b23791')
    assert done.returncode == 0, done.stderr + done.stdout
    commit = git(deploy.repo, 'rev-parse', 'HEAD')
    tree = next(w.split('=')[1] for w in done.stdout.split() if w.startswith('tree_sha256='))
    base = deploy.home / 'renoda'
    for d in ('detector-data', 'detector-train'):
        assert (base / d / 'new.txt').read_text() == f'new {d}'
        assert not (base / d / 'old.txt').exists() and (base / d / '.venv/keep').exists()  # stale removed, venv kept
        assert (base / 'code-backup-b5b23791' / d / 'old.txt').exists()
        assert not (base / 'code-backup-b5b23791' / d / '.venv').exists()
        assert (base / d / '.deployed-commit').read_text().splitlines()[:2] == [f'commit={commit}', f'tree_sha256={tree}']
    assert 'tree sha256 verified' in done.stdout and 'offline uv sync ok' in done.stdout
    assert f'RENODA_DATA_GIT_COMMIT={commit}' in done.stdout
    assert (deploy.home / 'uv.log').read_text().count('UV') == 0 and 'sync --frozen' in (deploy.home / 'uv.log').read_text()
    assert not list(base.glob('*/.deploy-incomplete')) and not (base / 'detector-data/.deploy-incomplete').exists()
    again = deploy('--backup-label', 'b5b23791')
    assert again.returncode == 0 and (base / 'code-backup-b5b23791-2').is_dir()


def test_deploy_refuses_tree_mismatch_and_changes_nothing(deploy):
    done = deploy(TAMPER='1')
    assert done.returncode == 3 and 'tree sha256 mismatch' in done.stderr
    assert not (deploy.home / 'renoda/detector-data/new.txt').exists()


def test_deploy_refuses_active_run_and_review_lock_and_process(deploy):
    runs = deploy.home / 'renoda-veri/runs/r1'
    runs.mkdir(parents=True)
    (runs / '.active').write_text(str(os.getpid()))
    done = deploy()
    assert done.returncode == 3 and 'active runs' in done.stderr
    (runs / '.active').unlink()
    review = deploy.home / 'renoda-veri/homes/M01'
    review.mkdir(parents=True)
    (review / '.review.lock').write_text(str(os.getpid()))
    assert 'review locks held' in deploy().stderr
    (review / '.review.lock').unlink()
    assert not (deploy.home / 'renoda/detector-data/new.txt').exists()
    busy = subprocess.Popen(['bash', '-c', 'exec -a "renoda-train fit" sleep 30'])
    try:
        assert 'process is running' in deploy().stderr
    finally:
        busy.kill()
        busy.wait()


def test_deploy_stops_when_offline_sync_fails(deploy):
    done = deploy(FAKE_UV_FAIL='1')
    assert done.returncode == 3 and 'ask the owner' in done.stderr


def test_deploy_rejects_bad_arguments(deploy):
    assert deploy('--host', 'a b').returncode == 2
    assert deploy('--host', '-oProxyCommand=x').returncode == 2
    assert subprocess.run([str(DEPLOY), '--repo', str(deploy.repo), '--commit', 'nope'], capture_output=True).returncode == 2



def test_deploy_default_backup_label_when_unrecorded_then_from_previous_commit(deploy):
    first = deploy()
    assert first.returncode == 0, first.stderr
    backups = sorted(p.name for p in (deploy.home / 'renoda').glob('code-backup-*'))
    assert len(backups) == 1 and backups[0].startswith('code-backup-unrecorded-')
    previous = (deploy.home / 'renoda/detector-data/.deployed-commit').read_text()[7:15]
    (deploy.repo / 'ml/detector-data/more.txt').write_text('m')
    git(deploy.repo, 'add', '.')
    git(deploy.repo, 'commit', '-qm', 'y')
    assert deploy().returncode == 0
    assert (deploy.home / 'renoda' / f'code-backup-{previous}').is_dir()


def test_deploy_delete_replaces_stale_and_keeps_venv(deploy):
    base = deploy.home / 'renoda'
    (base / 'detector-data/configs').mkdir(parents=True)
    (base / 'detector-data/configs/folds-2026-11-f1.yaml').write_text('generated')
    assert deploy('--backup-label', 'x').returncode == 0
    assert not (base / 'detector-data/old.txt').exists() and not (base / 'detector-data/configs').exists()
    assert (base / 'code-backup-x/detector-data/configs/folds-2026-11-f1.yaml').exists()
    assert (base / 'detector-data/.venv/keep').exists()


def test_failed_preflight_leaves_incomplete_marker_and_prints_restore(deploy):
    done = deploy('--backup-label', 'r', FAKE_UV_FAIL='1')
    base = deploy.home / 'renoda'
    assert done.returncode == 3 and 'rsync -a --delete' in done.stderr and 'code-backup-r' in done.stderr
    assert (base / 'detector-data/.deploy-incomplete').exists() and not (base / 'detector-data/.deployed-commit').exists()
    assert (base / 'detector-train/.deploy-incomplete').exists()


def test_failed_pytest_fails_the_deploy(deploy):
    script(deploy.home.parent / 'bin/uv', 'case "$1" in sync) exit 0;; *) echo "1 failed"; exit 1;; esac')
    done = deploy('--backup-label', 'p')
    assert done.returncode == 3 and 'pytest failed' in done.stderr
    assert not (deploy.home / 'renoda/detector-data/.deployed-commit').exists()


def test_deploy_cleans_old_staging(deploy):
    old = deploy.home / 'renoda/.deploy-staging/oldtree'
    old.mkdir(parents=True)
    (deploy.home / 'renoda/.deploy-staging' / ('f' * 40 + '.tar')).write_text('x')
    assert deploy('--backup-label', 's').returncode == 0
    assert not old.exists() and not (deploy.home / 'renoda/.deploy-staging' / ('f' * 40 + '.tar')).exists()


def test_run_folds_refuses_incomplete_deploy_active_run_and_pending_test(folds, tmp_path):
    (tmp_path / 'train/.deploy-incomplete').write_text('x')
    assert folds('--profile', 'full', '--folds', '1').returncode == 3
    (tmp_path / 'train/.deploy-incomplete').unlink()
    run = folds.private / 'runs/other'
    run.mkdir()
    (run / '.active').write_text(str(os.getpid()))
    assert folds('--profile', 'full', '--folds', '1').returncode == 3
    (run / '.active').unlink()
    assert folds('--profile', 'full', '--folds', '1').returncode == 0
    test = folds.private / 'runs/yolox-folds-2026-11-f2-full-v1/test'
    assert folds('--profile', 'full', '--folds', '2').returncode == 0
    (test / '.evaluated').unlink()
    (test / '.evaluating').write_text('{}')
    before = len(folds.calls())
    blocked = folds('--profile', 'full', '--folds', '2')
    assert blocked.returncode == 1 and 'BLOCKED' in blocked.stdout
    assert not any('--split test' in c for c in folds.calls()[before:])
