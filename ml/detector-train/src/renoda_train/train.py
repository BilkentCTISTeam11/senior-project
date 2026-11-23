"""Private training lifecycle, epoch-granularity resume and bounded stop policies."""

import contextlib
import hashlib
import json
import math
import os
import random
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import torch
from renoda_data import data as lifecycle
from renoda_data.privacy import offline, pipeline_lock
from torch.utils.data import DataLoader

from . import shared_compare as sh
from .data import ExportDataset, RepeatFactorSampler, collate, dynamic_rescale_batch
from .evaluate import (
    SCORE_DEFINITIONS,
    evaluate_dataset,
    evaluate_predictions,
    image_class_arrays,
    mean_ap50_images,
    paired_image_compare,
    paired_store_compare,
    predict_dataset,
)
from .exp import PROFILES, build_experiment, model_ema
from .pretrained import load_pretrained
from .pretrained_registry import pinned_sha


def seed_all(seed):
    random.seed(seed)
    np.random.seed(seed % (2 ** 32))
    torch.manual_seed(seed)
    if torch.cuda.is_available():
        torch.cuda.manual_seed_all(seed)


def seed_worker(worker):
    # The DataLoader generator is reset from seed+epoch at each epoch boundary.
    seed = torch.initial_seed() % (2 ** 32)
    random.seed(seed)
    np.random.seed(seed)


@contextlib.contextmanager
def quiet_libraries():
    """External YOLOX/native output may contain paths or tensors; suppress both FDs."""
    with open(os.devnull, 'w') as sink:
        copies = [os.dup(fd) for fd in (1, 2)]
        try:
            for fd in (1, 2):
                os.dup2(sink.fileno(), fd)
            with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                yield
        finally:
            for fd, copied in zip((1, 2), copies):
                os.dup2(copied, fd)
                os.close(copied)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def safe_name(name):
    if not isinstance(name, str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,119}', name):
        raise ValueError('InvalidRunName')
    return name


def source_commit():
    value = os.environ.get('RENODA_TRAIN_GIT_COMMIT')
    if value is None:
        result = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=Path(__file__).parent,
                                capture_output=True, text=True, timeout=5)
        value = result.stdout.strip() if result.returncode == 0 else ''
    if not re.fullmatch('[0-9a-f]{40}', value):
        raise ValueError('SourceRevisionRequired')
    return value


def _check_fold(private, root, manifest, row, fold):
    """Fold exports are tainted by design; accept them only when manifest and ledger agree."""
    taint = manifest.get('tainted')
    if (not isinstance(taint, dict) or taint.get('reason') != 'fold-cv'
            or set(taint) - {'val_same_site', 'test_same_site', 'reason'}
            or any(type(value) is not bool for key, value in taint.items() if key != 'reason')
            or not isinstance(fold, dict)
            or not re.fullmatch('[0-9a-f]{64}', str(fold.get('manifest_sha256')))
            or not isinstance(fold.get('fold_id'), str)):
        raise ValueError('InvalidValidationTaint')
    codes = manifest.get('codes')
    if (not isinstance(codes, dict) or not {'train', 'val', 'test'} <= set(codes)
            or not all(private.path(root / f'{split}.json').is_file() for split in ('train', 'val', 'test'))):
        raise ValueError('InvalidValidationTaint')
    if (row.get('fold_id') != fold['fold_id'] or row.get('codes') != codes
            or row.get('fold_manifest_sha256') != fold['manifest_sha256']):
        raise ValueError('FoldLedgerMismatch')


def exported(private, name, *, allow_tainted_val=False):
    """Read only a train export and its provenance. Never accept eval/ as input."""
    name = safe_name(name)
    root = private.path('exports', name)
    manifest = private.read_json(private.path(root / 'export.json'))
    if not manifest:
        raise ValueError('ExportUnavailable')
    rows = [row for row in private.rows('runs.jsonl') if row['run_id'] == 'export:' + name]
    if not rows or rows[-1].get('tainted'):
        raise ValueError('TaintedOrUnregisteredExport')
    validation_taint = manifest.get('tainted', False)
    fold = manifest.get('fold')
    if fold is not None:
        _check_fold(private, root, manifest, rows[-1], fold)
        validation_taint = False  # Fold taint is structural: accepted only with a matching ledger row.
    elif isinstance(validation_taint, dict):
        if (set(validation_taint) - {'val_same_site'}
                or any(type(value) is not bool for value in validation_taint.values())):
            raise ValueError('InvalidValidationTaint')
        validation_taint = any(validation_taint.values())
    elif validation_taint is not False:
        raise ValueError('InvalidValidationTaint')
    if validation_taint and not allow_tainted_val:
        raise ValueError('TaintedValidation')
    row = rows[-1]
    if fold is None and 'fold_id' in row:
        raise ValueError('FoldLedgerMismatch')
    if row['codes'] != manifest['codes']:
        raise ValueError('ExportLedgerMismatch')
    codes = lifecycle.codes_in_run(row)
    for forgotten in private.rows('forgotten.jsonl'):
        if forgotten['code'] in codes or set(row['video_sha256']) & set(forgotten.get('video_sha256', [])):
            raise ValueError('ForgottenExport')
    train = private.read_json(private.path(root / 'train.json'))
    val = private.read_json(private.path(root / 'val.json'))
    num_classes = len(manifest['classes'])
    categories = train['categories']
    names = [category['name'] for category in categories]
    if (not num_classes or len(categories) != num_classes or len(set(names)) != num_classes
            or categories != val['categories'] or names != manifest['classes']
            or len({c['id'] for c in categories}) != num_classes
            or manifest.get('class_list_sha256', digest(names)) not in (
                digest(names), hashlib.sha256(json.dumps(names, separators=(',', ':')).encode()).hexdigest())):
        raise ValueError('TrainingClassContractMismatch')
    return root, manifest, row, categories, lifecycle.sha256(root / 'export.json')


def pid_alive(path):
    if not path.exists():
        return False
    try:
        pid = int(path.read_text().strip())
        if pid <= 0:
            raise ValueError('InvalidPid')
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except (OSError, ValueError):
        return True  # Malformed/inaccessible markers fail closed.
    return True


class StopPolicy:
    def __init__(self, limit_seconds, *, prior_seconds=0, clock=time.monotonic):
        self.clock, self.limit = clock, limit_seconds
        self.started, self.prior = clock(), prior_seconds
        self.nonfinite, self.hot_since = 0, None

    @property
    def elapsed(self):
        return self.prior + max(0, self.clock() - self.started)

    def check(self, *, finite=None, temperature=0, free_bytes=20 * 1024 ** 3,
              export_valid=True):
        if finite is not None:
            self.nonfinite = 0 if finite else self.nonfinite + 1
        now = self.clock()
        if temperature > 85:
            if self.hot_since is None:
                self.hot_since = now
        else:
            self.hot_since = None
        if not export_valid:
            return 'export_unavailable_or_forgotten'
        if free_bytes < 20 * 1024 ** 3:
            return 'disk_space'
        if self.nonfinite >= 3:
            return 'nonfinite_loss'
        if self.hot_since is not None and now - self.hot_since >= 300:
            return 'gpu_temperature'
        if self.elapsed >= self.limit:
            return 'wall_clock'
        return None

    def projected_overrun(self, completed_epochs, total_epochs):
        return bool(completed_epochs == 1 and self.elapsed * total_epochs > self.limit)


class Temperature:
    def __init__(self):
        import pynvml
        self.nvml = pynvml
        pynvml.nvmlInit()
        self.handle = pynvml.nvmlDeviceGetHandleByIndex(0)

    def __call__(self):
        return float(self.nvml.nvmlDeviceGetTemperature(self.handle, self.nvml.NVML_TEMPERATURE_GPU))

    def close(self):
        self.nvml.nvmlShutdown()


def rng_state():
    return dict(python=random.getstate(), numpy=np.random.get_state(), torch=torch.get_rng_state(),
                cuda=torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [])


def restore_rng(value):
    random.setstate(value['python'])
    np.random.set_state(value['numpy'])
    torch.set_rng_state(value['torch'].cpu())
    if torch.cuda.is_available() and value['cuda']:
        torch.cuda.set_rng_state_all([v.cpu() for v in value['cuda']])


def save_checkpoint(private, root, model, ema, optimizer, scaler, *, epoch, step,
                    wall_clock, contract, name='checkpoint.pt'):
    state = dict(model=model.state_dict(), ema=ema.ema.state_dict(),
                 ema_updates=getattr(ema, 'updates', 0), optimizer=optimizer.state_dict(),
                 scaler=scaler.state_dict(), rng=rng_state(), epoch=epoch, step=step,
                 wall_clock_seconds=wall_clock, contract=contract)
    with private.atomic_file(root / name, binary=True) as stream:
        torch.save(state, stream)


class TrainingStop(Exception):
    """An evaluator progress check hit a bounded-run stop condition."""


def write_event(private, root, event):
    # No paths, per-box labels or tensors enter logs. Nonfinite scalars become null.
    event = {key: value if not isinstance(value, float) or math.isfinite(value) else None
             for key, value in event.items()}
    fd = os.open(private.path(root / 'events.jsonl'), os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'a') as file:
        file.write(json.dumps(event, allow_nan=False, separators=(',', ':')) + '\n')
    print(json.dumps(event, allow_nan=False, separators=(',', ':')), flush=True)


@contextlib.contextmanager
def retry_pipeline_lock(private, *, timeout=600, clock=None, sleep=None):
    """Retry only contention; yield False at the bounded deadline, never a lock."""
    clock, sleep = clock or time.monotonic, sleep or time.sleep
    started, delay = clock(), 1
    with contextlib.ExitStack() as stack:
        while True:
            try:
                stack.enter_context(pipeline_lock(private))
            except ValueError as error:
                if error.args != ('PipelineBusy',):
                    raise
                remaining = timeout - (clock() - started)
                if remaining <= 0:
                    yield False
                    return
                sleep(min(delay, remaining))
                delay = min(delay * 2, 30)
            else:
                yield True
                return


def check_epoch_export(private, name, sha, run_id, *, allow_tainted_val=False):
    try:
        with retry_pipeline_lock(private) as acquired:
            if not acquired:
                return None  # Deferred: .active still prevents forgetting inputs.
            _, _, _, _, current = exported(private, name, allow_tainted_val=allow_tainted_val)
            rows = [r for r in private.rows('runs.jsonl') if r['run_id'] == run_id]
            return current == sha and len(rows) == 1 and not rows[0].get('tainted')
    except (OSError, ValueError, KeyError, TypeError):
        return False


def projected_runtime(training_seconds, subset_seconds, epochs, eval_interval,
                      total_images, subset_images, overhead=0):
    """Estimate the schedule, with one calibration evaluation after epoch one."""
    intermediate = set(range(eval_interval, epochs, eval_interval))
    if epochs > 1:
        intermediate.add(1)
    full_seconds = subset_seconds * total_images / max(subset_images, 1)
    return overhead + training_seconds * epochs + subset_seconds * len(intermediate) + full_seconds


def _to_device(batch, device):
    return {key: value.to(device, non_blocking=True) if torch.is_tensor(value) else value
            for key, value in batch.items()}


def fit(private, export_name, profile='pilot', resume=False, *, allow_tainted_val=False,
        run_suffix=None, settings=None, device=None, init=None, pretrained_loader=load_pretrained,
        experiment_factory=build_experiment, ema_factory=model_ema,
        evaluator=evaluate_dataset, temperature=None, clock=time.monotonic):
    """CLI uses fixed profiles/CUDA; settings/device injection is for synthetic smoke tests.

    Resume deliberately restarts an interrupted epoch; it is not bitwise resume.
    """
    private.startup()
    with offline():
        return _fit(private, export_name, profile, resume, settings=settings, device=device,
                    experiment_factory=experiment_factory, ema_factory=ema_factory,
                    evaluator=evaluator, temperature=temperature, clock=clock,
                    allow_tainted_val=allow_tainted_val, run_suffix=run_suffix,
                    init=init, pretrained_loader=pretrained_loader)


def _fit(private, export_name, profile, resume, *, settings, device, experiment_factory,
         ema_factory, evaluator, temperature, clock, allow_tainted_val, run_suffix=None,
         init=None, pretrained_loader=load_pretrained):
    if profile not in PROFILES:
        raise ValueError('UnknownProfile')
    if init is not None and not run_suffix:
        raise ValueError('InitRequiresRunSuffix')
    init_pin = dict(name=init, sha256=pinned_sha(init)) if init is not None else None  # Before any write.
    options = dict(PROFILES[profile], input_size=(640, 640), seed=20261017)
    options.update(settings or {})
    options['allow_tainted_val'] = bool(allow_tainted_val)
    if init_pin:  # Scratch runs get no 'init' key, so their config digest is unchanged.
        options['init'] = init_pin
    run_id = safe_name(f'yolox-{safe_name(export_name)}-{profile}' + (f'-{safe_name(run_suffix)}' if run_suffix else ''))
    root = private.path('runs', run_id)
    contract = None
    with pipeline_lock(private):
        source, manifest, source_row, categories, export_sha = exported(
            private, export_name, allow_tainted_val=allow_tainted_val)
        num_classes = len(manifest['classes'])
        options.setdefault('bg_cls_weight', 1 / num_classes)
        contract = dict(export_sha256=export_sha, classes_sha256=manifest['classes_sha256'],
                        categories=categories, settings=options)
        config_sha = digest(contract)
        if root.exists() and not resume:
            raise ValueError('RunExists')
        if resume and not root.exists():
            raise ValueError('ResumeUnavailable')
        if pid_alive(private.path(root / '.active')):
            raise ValueError('ActiveRun')
        rows = [row for row in private.rows('runs.jsonl') if row['run_id'] == run_id]
        if rows and (len(rows) != 1 or rows[0].get('tainted') or rows[0]['config_sha256'] != config_sha):
            raise ValueError('RunProvenanceMismatch')
        if resume and not rows:
            raise ValueError('RunLedgerRequired')
        if resume and not private.path(root / 'checkpoint.pt').is_file():
            raise ValueError('ResumeCheckpointRequired')
        private.mkdir(root)
        revision = source_commit() if not rows else rows[0]['git_commit']
        active = private.path(root / '.active')
        active.unlink(missing_ok=True)  # Stale marker only, checked under the lock.
        with private.create_file(active) as file:
            file.write(str(os.getpid()))
        try:
            if not rows:
                private.append_row('runs.jsonl', dict(run_id=run_id, export=export_name,
                    codes=source_row['codes'], site_ids=source_row['site_ids'],
                    video_sha256=source_row['video_sha256'], config_sha256=config_sha,
                    classes_sha256=manifest['classes_sha256'], git_commit=revision,
                    seed=options['seed'], allow_tainted_val=bool(allow_tainted_val),
                    **(dict(init=init_pin) if init_pin else {}),
                    **(dict(fold_id=manifest['fold']['fold_id'],
                            fold_manifest_sha256=manifest['fold']['manifest_sha256'])
                       if manifest.get('fold') else {}),
                    created_at=lifecycle.now()))
        except BaseException:
            active.unlink(missing_ok=True)
            raise
    completed_epoch, global_step, reason = 0, 0, None
    model = ema = optimizer = scaler = monitor = None
    checkpoint_ready = False
    init_report = None
    policy = StopPolicy(options['wall_clock_hours'] * 3600, clock=clock)
    status = dict(state='starting', epoch=0, step=0, wall_clock_seconds=0, resume=resume,
                  allow_tainted_val=bool(allow_tainted_val), evaluation_failures=0,
                  cleanup_pending=False, export_checks_deferred=0)
    try:
        previous_status = private.read_json(root / 'status.json', default={}) if resume else {}
        policy.prior = previous_status.get('wall_clock_seconds', 0)
        status['evaluation_failures'] = previous_status.get('evaluation_failures', 0)
        status['wall_clock_seconds'] = policy.elapsed
        private.write_json(root / 'status.json', status)
        seed_all(options['seed'])
        if device is None:
            if not torch.cuda.is_available():
                raise RuntimeError('CUDARequired')
            device = 'cuda'
        device = torch.device(device)
        if temperature is None:
            monitor = Temperature() if device.type == 'cuda' else None
            temperature = monitor if monitor else lambda: 0
        # cuDNN autotuning re-runs for every new input shape; with multiscale it costs ~10x throughput (measured).
        torch.backends.cudnn.benchmark = device.type == 'cuda' and options['multiscale_range'] == 0
        dataset = ExportDataset(private, source / 'train.json', training=True, mosaic=True,
                                input_size=options['input_size'], seed=options['seed'])
        if not len(dataset):
            raise ValueError('EmptyTrainingSplit')
        sampler = RepeatFactorSampler(dataset, seed=options['seed'])
        loader = DataLoader(dataset, batch_size=options['batch_size'], sampler=sampler,
                            num_workers=options['workers'], pin_memory=True, collate_fn=collate,
                            worker_init_fn=seed_worker, drop_last=False,
                            generator=torch.Generator().manual_seed(options['seed']))
        with quiet_libraries():
            experiment = experiment_factory(len(categories), profile=profile,
                input_size=options['input_size'], bg_cls_weight=options['bg_cls_weight'])
            experiment.max_epoch = options['epochs']
            experiment.warmup_epochs = options['warmup_epochs']
            experiment.no_aug_epochs = options['no_aug_epochs']
            experiment.basic_lr_per_img = options['basic_lr_per_img']
            experiment.output_dir = str(root)
            model = experiment.get_model().to(device)
            if init_pin and not resume:
                # Fresh runs only: a resume restores everything from the private checkpoint below.
                init_report = pretrained_loader(model, init)
            model.train()
            optimizer = experiment.get_optimizer(options['batch_size'])
            scheduler = experiment.get_lr_scheduler(options['basic_lr_per_img'] * options['batch_size'], len(loader))
            ema = ema_factory(model)
        scaler = torch.amp.GradScaler('cuda', enabled=device.type == 'cuda')
        if resume:
            # Trusted private checkpoint only. Includes Python/NumPy RNG state.
            state = torch.load(private.path(root / 'checkpoint.pt'), map_location=device, weights_only=False)
            if digest(state['contract']) != config_sha:
                raise ValueError('CheckpointContractMismatch')
            model.load_state_dict(state['model'])
            ema.ema.load_state_dict(state['ema'])
            ema.updates = state.get('ema_updates', 0)
            optimizer.load_state_dict(state['optimizer'])
            scaler.load_state_dict(state['scaler'])
            restore_rng(state['rng'])
            completed_epoch, global_step = state['epoch'], state['step']
            policy.prior = max(state['wall_clock_seconds'], previous_status.get('wall_clock_seconds', 0))
        class_names = [c['name'] for c in categories]
        model_path = root / 'model.json'
        model_contract = private.read_json(model_path, default={}) if resume else {}
        model_contract.update(input_color='BGR', input_range=[0, 255], normalization='none',
            letterbox=dict(padding_value=114, padding='bottom-right'),
            input_size=list(options['input_size']), classes=class_names,
            class_order_sha256=hashlib.sha256(json.dumps(class_names, separators=(',', ':')).encode()).hexdigest(),
            num_classes=num_classes, outputs=num_classes,
            chosen_score=model_contract.get('chosen_score', 'obj_cls'),
            output_contract=f'decoded cx,cy,w,h,objectness,{num_classes} class probabilities')
        if init_report is not None:
            model_contract['init_report'] = init_report
        if model_contract.get('init_report') is not None:
            status['init_report'] = model_contract['init_report']
        private.write_json(model_path, model_contract)
        if 'init_report' in status:
            private.write_json(root / 'status.json', status)
        checkpoint_ready = True
        if not resume:
            save_checkpoint(private, root, model, ema, optimizer, scaler, epoch=0,
                            step=0, wall_clock=policy.elapsed, contract=contract)

        def evaluation_progress():
            stop = policy.check(temperature=temperature(),
                                free_bytes=shutil.disk_usage(private.root).free)
            if stop:
                raise TrainingStop(stop)
        size = tuple(options['input_size'])
        total_val_images = len(private.read_json(source / 'val.json')['images'])
        for epoch in range(completed_epoch, options['epochs']):
            epoch_started = policy.elapsed
            valid = check_epoch_export(private, export_name, export_sha, run_id,
                                       allow_tainted_val=allow_tainted_val)
            if valid is None:
                status['export_checks_deferred'] += 1
            reason = policy.check(export_valid=valid is not False, temperature=temperature(),
                                  free_bytes=shutil.disk_usage(private.root).free)
            if reason:
                break
            dataset.set_epoch(epoch)
            sampler.set_epoch(epoch)
            loader.generator.manual_seed(options['seed'] + epoch)
            dataset.mosaic = epoch < options['epochs'] - options['no_aug_epochs']
            model.head.use_l1 = not dataset.mosaic
            totals, steps = {}, 0
            maxima = dict(targets=0, zones=0, ignores=0)
            for batch in loader:
                batch = _to_device(batch, device)
                if global_step % 10 == 0:
                    shift = random.randint(-options['multiscale_range'], options['multiscale_range']) * 32
                    size = tuple(max(32, int(v) + shift) for v in options['input_size'])
                batch = dynamic_rescale_batch(batch, size)
                for key, count in (('targets', 'target_counts'), ('zones', 'zone_counts'), ('ignores', 'ignore_counts')):
                    maxima[key] = max(maxima[key], int(batch[count].max().item()))
                model.head.set_mask_metadata(batch)
                optimizer.zero_grad(set_to_none=True)
                with torch.autocast(device_type=device.type, enabled=device.type == 'cuda', dtype=torch.float16):
                    losses = model(batch['images'], batch['targets'])
                    loss = losses['total_loss']
                finite = bool(torch.isfinite(loss).all().item())
                reason = policy.check(finite=finite, temperature=temperature(),
                                      free_bytes=shutil.disk_usage(private.root).free)
                if finite and not reason:
                    scaler.scale(loss).backward()
                    scaler.step(optimizer)
                    scaler.update()
                    ema.update(model)
                global_step += 1
                learning_rate = scheduler.update_lr(global_step)
                for group in optimizer.param_groups:
                    group['lr'] = learning_rate
                stats = dict(loss=float(loss.detach()), learning_rate=float(learning_rate))
                stats.update({key: float(value) for key, value in model.head.last_loss_stats.items()})
                for key, name in (('conf_loss', 'loss_obj'), ('cls_loss', 'loss_cls'), ('iou_loss', 'loss_iou')):
                    if key in losses:
                        stats[name] = float(losses[key].detach())
                write_event(private, root, dict(kind='step', epoch=epoch+1, step=global_step, **stats))
                for key, value in stats.items():
                    if math.isfinite(value):
                        totals[key] = totals.get(key, 0.) + value
                steps += 1
                if reason:
                    break
            if reason:
                break
            completed_epoch = epoch + 1
            epoch_stats = dict(kind='epoch', epoch=completed_epoch, step=global_step,
                              wall_clock_seconds=policy.elapsed, **{k: v / max(steps, 1) for k, v in totals.items()},
                              max_targets=maxima['targets'], max_zones=maxima['zones'], max_ignores=maxima['ignores'],
                              **sampler.stats)
            write_event(private, root, epoch_stats)
            training_seconds = policy.elapsed - epoch_started
            if (completed_epoch == 1 or completed_epoch % options['eval_interval'] == 0
                    or completed_epoch == options['epochs']):
                evaluation_started, evaluation_ok = policy.elapsed, False
                try:
                    with quiet_libraries():
                        report = evaluator(private, ema.ema, source / 'val.json', root,
                            device=device, input_size=options['input_size'], seed=options['seed'],
                            progress=evaluation_progress,
                            subset_size=None if completed_epoch == options['epochs'] else 1000)
                    evaluation_ok = True
                    if report.get('chosen_score'):
                        model_contract['chosen_score'] = report['chosen_score']
                        private.write_json(model_path, model_contract)
                except TrainingStop:
                    raise
                except Exception as error:
                    status['evaluation_failures'] += 1
                    status['evaluation_error_type'] = type(error).__name__
                if completed_epoch == 1:
                    status['evaluation_cost_estimated'] = evaluation_ok
                    evaluation_seconds = policy.elapsed - evaluation_started
                    status['projected_wall_clock_seconds'] = projected_runtime(
                        training_seconds, evaluation_seconds, options['epochs'],
                        options['eval_interval'], total_val_images,
                        total_val_images if options['epochs'] == 1 else min(1000, total_val_images),
                        overhead=epoch_started)
            status.update(state='running', epoch=completed_epoch, step=global_step,
                          wall_clock_seconds=policy.elapsed, **maxima)
            private.write_json(root / 'status.json', status)
            save_checkpoint(private, root, model, ema, optimizer, scaler, epoch=completed_epoch,
                            step=global_step, wall_clock=policy.elapsed, contract=contract)
            if completed_epoch == 1 and status['projected_wall_clock_seconds'] > policy.limit:
                reason = 'projected_overrun'
                break
        reason = reason or 'completed'
    except KeyboardInterrupt:
        reason = 'interrupted'
    except TrainingStop as stopped:
        reason = stopped.args[0]
    except Exception as error:
        reason = 'error'
        status['error_type'] = type(error).__name__
    finally:
        if checkpoint_ready:
            try:
                save_checkpoint(private, root, model, ema, optimizer, scaler, epoch=completed_epoch,
                                step=global_step, wall_clock=policy.elapsed, contract=contract,
                                name='checkpoint.pt' if reason == 'completed' else 'stop-checkpoint.pt')
            except Exception as error:
                reason = 'checkpoint_error'
                status['error_type'] = type(error).__name__
        status.update(state='completed' if reason == 'completed' else 'stopped', reason=reason,
                      epoch=completed_epoch, step=global_step, wall_clock_seconds=policy.elapsed)
        try:
            private.write_json(root / 'status.json', status)
        finally:
            if monitor:
                with contextlib.suppress(Exception):
                    monitor.close()
            try:
                with retry_pipeline_lock(private) as acquired:
                    status['cleanup_pending'] = not acquired
                    if acquired:
                        active = private.path(root / '.active')
                        if active.exists() and active.read_text().strip() == str(os.getpid()):
                            active.unlink()
            except (Exception, KeyboardInterrupt) as error:
                status['cleanup_pending'] = True
                status['cleanup_error_type'] = type(error).__name__
            if status['cleanup_pending']:
                with contextlib.suppress(Exception):
                    private.write_json(root / 'status.json', status)
    return dict(completed=int(reason == 'completed'), stopped=int(reason != 'completed'),
                epochs=completed_epoch, steps=global_step, wall_clock_seconds=policy.elapsed)


def _test_marker(private, root, rows, checkpoint_sha):
    """Crash-safe once-only guard: .evaluating before inference, .evaluated once metrics.json is durable.

    The whole check-and-create runs under the pipeline lock and creates files exclusively.
    """
    with pipeline_lock(private):
        folder = private.mkdir(root / 'test')
        evaluating, evaluated = private.path(folder / '.evaluating'), private.path(folder / '.evaluated')
        metrics = [private.path(folder / name) for name in ('metrics.json', 'metrics.md')]
        if evaluated.exists():
            raise ValueError('TestAlreadyEvaluated')
        retries = 0
        if evaluating.exists():
            try:
                previous = json.loads(evaluating.read_text())
                recorded, retries = previous['checkpoint_sha256'], previous['retries'] + 1
            except (OSError, ValueError, KeyError, TypeError):
                raise ValueError('TestEvaluationInconsistent') from None
            if any(path.exists() for path in metrics) or recorded != checkpoint_sha:
                raise ValueError('TestEvaluationInconsistent')
            private.append_row('test_retries.jsonl', dict(run_id=rows[0]['run_id'], retries=retries,
                                                          checkpoint_sha256=checkpoint_sha, at=lifecycle.now()))
            evaluating.unlink()
        elif any(path.exists() for path in metrics):
            raise ValueError('TestEvaluationInconsistent')
        with private.create_file(evaluating) as file:
            json.dump(dict(checkpoint_sha256=checkpoint_sha, started_at=lifecycle.now(), retries=retries), file)
    return evaluating, evaluated


def _finish_test_marker(private, evaluating, evaluated):
    with private.create_file(evaluated) as file:
        json.dump(dict(finished_at=lifecycle.now()), file)
    evaluating.unlink()


def evaluate_run(private, run_id, split='val', *, device=None, experiment_factory=build_experiment,
                 evaluator=evaluate_dataset, classes_subset=None):
    private.startup()
    with offline():
        run_id = safe_name(run_id)
        root = private.path('runs', run_id)
        if pid_alive(private.path(root / '.active')):
            raise ValueError('ActiveRun')
        rows = [row for row in private.rows('runs.jsonl') if row['run_id'] == run_id]
        if len(rows) != 1:
            raise ValueError('RunLedgerRequired')
        contract = private.read_json(root / 'model.json')
        state = torch.load(private.path(root / 'checkpoint.pt'), map_location='cpu', weights_only=False)
        training_categories = state['contract']['categories']
        if (digest(state['contract']) != rows[0]['config_sha256']
                or contract['classes'] != [c['name'] for c in training_categories]):
            raise ValueError('CheckpointContractMismatch')
        sweep, marker = False, None
        if split == 'val':
            annotation = private.path('exports', safe_name(rows[0]['export']), 'val.json')
            output, allow_eval = root, False
            sweep = bool(rows[0].get('fold_id'))
        elif split == 'test':
            if (not rows[0].get('fold_id') or private.path(root / '.active').exists()
                    or private.read_json(root / 'status.json', default={}).get('state') != 'completed'):
                raise ValueError('TestEvaluationNotAllowed')
            # The export must still be exactly what this run trained on, before any marker is consumed.
            _, export_manifest, _, _, export_sha = exported(private, rows[0]['export'])
            fold = export_manifest.get('fold') or {}
            if (fold.get('fold_id') != rows[0]['fold_id']
                    or fold.get('manifest_sha256') != rows[0].get('fold_manifest_sha256')
                    or export_sha != state['contract'].get('export_sha256')):
                raise ValueError('FoldLedgerMismatch')
            annotation = private.path('exports', safe_name(rows[0]['export']), 'test.json')
            output, allow_eval, sweep = private.path(root / 'test'), False, True
        elif split.startswith('eval/') and len(split.split('/')) == 2:
            name = safe_name(split.split('/')[1])
            annotation = private.path('eval', name, 'val.json')
            output, allow_eval = private.path(root / ('eval-' + name)), True
        else:
            raise ValueError('InvalidEvaluationSplit')
        if private.read_json(annotation)['categories'] != training_categories:
            raise ValueError('EvaluationClassContractMismatch')
        device = device or 'cuda'
        if device == 'cuda' and not torch.cuda.is_available():
            raise RuntimeError('CUDARequired')
        if split == 'test':
            marker = _test_marker(private, root, rows, lifecycle.sha256(root / 'checkpoint.pt'))
        with quiet_libraries():
            experiment = experiment_factory(len(contract['classes']), input_size=contract['input_size'])
            model = experiment.get_model().to(device)
            model.load_state_dict(state['ema'])
            options = dict(iou_sweep=True) if sweep else {}
            if classes_subset is not None:
                options['classes_subset'] = classes_subset
            if marker:
                options['after_metrics'] = lambda: _finish_test_marker(private, *marker)
            report = evaluator(private, model, annotation, output, device=device,
                input_size=tuple(contract['input_size']), seed=rows[0]['seed'],
                allow_eval=allow_eval, chosen_score=contract['chosen_score'], **options)
        return dict(score_definitions=len(report['scores']), splits=sum(
            len(score['splits']) for score in report['scores'].values()))


def _load_side(private, run_id):
    """The checks `evaluate_run` makes, before any model is built: not active, one ledger row,
    contract digest, class names, and the run's own val.json carrying the checkpoint's categories."""
    root = private.path('runs', safe_name(run_id))
    if pid_alive(private.path(root / '.active')):
        raise ValueError('ActiveRun')
    rows = [row for row in private.rows('runs.jsonl') if row['run_id'] == run_id]
    if len(rows) != 1:
        raise ValueError('RunLedgerRequired')
    contract = private.read_json(root / 'model.json')
    state = torch.load(private.path(root / 'checkpoint.pt'), map_location='cpu', weights_only=False)
    categories = state['contract']['categories']
    if (digest(state['contract']) != rows[0]['config_sha256']
            or contract['classes'] != [c['name'] for c in categories]):
        raise ValueError('CheckpointContractMismatch')
    annotation = private.path('exports', safe_name(rows[0]['export']), 'val.json')
    if private.read_json(annotation)['categories'] != categories:
        raise ValueError('EvaluationClassContractMismatch')
    return dict(row=rows[0], contract=contract, state=state, annotation=annotation, categories=categories,
                export_sha=state['contract']['export_sha256'], root=root)


def _side_model(side, experiment_factory, device):
    contract = side['contract']
    model = experiment_factory(len(contract['classes']), input_size=contract['input_size']).get_model().to(device)
    model.load_state_dict(side['state']['ema'])
    return model


def _ab_side(private, run_id, experiment_factory, predictor, device):
    """EMA predictions on the run's val split, after the same checks `evaluate_run` makes."""
    side = _load_side(private, run_id)
    contract = side['contract']
    with quiet_libraries():
        model = _side_model(side, experiment_factory, device)
        coco, prepared, _, _, _ = predictor(private, model, side['annotation'], device=device,
            input_size=tuple(contract['input_size']), seed=side['row']['seed'])
    return dict(row=side['row'], contract=contract, coco=coco, prepared=prepared[contract['chosen_score']],
                export_sha=side['export_sha'], categories=side['categories'])


MAX_UNDEFINED_DRAW_FRACTION = .05


def ab_verdict(store, drop):
    """Spec 9.8: adopt / keep-scratch / inconclusive from the paired store delta and the public shared drop."""
    interval = store['delta_ci95']
    if (interval is None or drop is None or store['delta'] is None
            or store['undefined_draws'] > MAX_UNDEFINED_DRAW_FRACTION * store['draws']):
        return 'inconclusive'
    if store['delta'] >= .05 and interval[0] > 0 and drop <= .02:
        return 'adopt'
    return 'keep-scratch'


def ab_compare(private, run_id, baseline_id, split='val', *, classes_subset=61, device=None,
               experiment_factory=build_experiment, predictor=predict_dataset, draws=1000):
    """Read-only paired A/B on val: run vs baseline, same images, same video resamples. Counts only."""
    private.startup()
    if split != 'val':
        raise ValueError('InvalidEvaluationSplit')  # Never test: test is not used to choose.
    with offline():
        device = device or 'cuda'
        if device == 'cuda' and not torch.cuda.is_available():
            raise RuntimeError('CUDARequired')
        sides = [_ab_side(private, name, experiment_factory, predictor, device)
                 for name in (run_id, baseline_id)]
        run, base = sides
        if (run['export_sha'] != base['export_sha'] or run['categories'] != base['categories']
                or run['row']['export'] != base['row']['export']):
            raise ValueError('PairedExportMismatch')
        store = paired_store_compare(run['coco'], run['prepared'], base['prepared'],
                                     seed=run['row']['seed'], draws=draws)
        shared = min(classes_subset, len(run['categories']))
        public = {}
        for label, side in (('run', run), ('baseline', base)):
            value = evaluate_predictions(side['coco'], [], bootstrap=0, split='val', classes_subset=shared,
                _prepared=side['prepared'], score_definition=side['contract']['chosen_score']
                )['splits'].get('public-val')
            public[label] = None if value is None else dict(
                classes=len(value['classes']), mean_ap50=value['mean_ap50'],
                shared_classes=shared, shared_mean_ap50=value['subset']['mean_ap50'])
        result = dict(split=split, run_init=run['row'].get('init', {}).get('name'),
                      baseline_init=base['row'].get('init', {}).get('name'), store_val=store, public_val=public)
        drop = None
        if public['run'] and public['baseline'] and None not in (
                public['run']['shared_mean_ap50'], public['baseline']['shared_mean_ap50']):
            drop = public['baseline']['shared_mean_ap50'] - public['run']['shared_mean_ap50']
        result['public_shared_drop'] = drop
        result['verdict'] = ab_verdict(store, drop)  # Advisory (spec 9.8); the owner decides.
        return result


def _train_dhashes(private, root, export):
    """dHash of every train image of an export, cached under the run folder.

    The cache holds {file_name: dhash} and is valid only for the train.json sha256 it was built from.
    """
    from renoda_data.public_meta import dhash
    train_path = private.path('exports', safe_name(export), 'train.json')
    sha = lifecycle.sha256(train_path)
    cache = private.path(root / f'shared-dhash-{safe_name(export)}.json')
    cached = private.read_json(cache, default=None)
    hashes = {}
    if (isinstance(cached, dict) and cached.get('train_sha256') == sha and isinstance(cached.get('hashes'), dict)
            and all(type(v) is int and 0 <= v < 1 << 64 for v in cached['hashes'].values())):
        hashes = cached['hashes']
    # train.json is resolved exactly like training (this is what lets a Commons-train row through its declared folder)
    dataset = ExportDataset(private, train_path, training=True)
    changed = False
    for image in dataset.images:
        if image['file_name'] not in hashes:
            hashes[image['file_name']] = dhash(dataset._image_path(image))
            changed = True
    if changed:
        private.write_json(cache, dict(train_sha256=sha, hashes=hashes))
    return [hashes[image['file_name']] for image in dataset.images]


def _val_dhashes(private, annotation, images):
    """Stored and EXIF-transposed dHash of each val image (both are compared against train)."""
    from renoda_data.public_meta import dhash
    dataset = ExportDataset(private, annotation, training=False)
    paths = [dataset._image_path(image) for image in images]
    return [dhash(path) for path in paths], [dhash(path, transpose=True) for path in paths]


def shared_compare(private, run_id, baseline_id, classes=None, *, device=None, experiment_factory=build_experiment,
                   predictor=predict_dataset, draws=1000, min_images=None,
                   min_fraction=sh.MIN_SHARED_FRACTION, near_dup_limit=None, val_from=None, val_from_classes=None,
                   class_floor=False):
    """Read-only like-for-like comparison of two runs on the val images both exports share (counts only).

    The class contract is relaxed only to "the first N classes agree"; both models are scored on N classes
    (wider outputs are sliced to 5+N before decoding). Images are excluded and counted when their projected
    ground truth differs or they sit within dHash distance 10 of the other export's train images; a shared
    image present in either train.json, too many mismatches, too small a shared set or too many near
    duplicates stop the run. Writes only runs/<run>/shared-<baseline>.json (plus the train dHash cache).

    `near_dup_limit` (fraction of the scored set, default `sh.MAX_NEAR_DUP_FRACTION`) is validated.
    `val_from=<export>` (era9 C3) scores both models on that export's val.json instead of the vals'
    intersection: eligible = public images carrying one of `val_from_classes` (names within the first N
    classes, required; box or exhaustive id) plus every owner frame, scored on that export's own ground truth; a key in either run's train.json refuses the
    run and dHash near duplicates of EACH run's train are dropped and counted. Output goes to
    shared-<baseline>-valfrom.json. `class_floor=True` adds the per-class AP50 floor (`sh.class_floor`).
    """
    if val_from is not None and (not val_from_classes or isinstance(val_from_classes, str)):
        raise ValueError('InvalidEvaluationConfig')  # --val-from needs an explicit target class list
    if val_from is None and val_from_classes:
        raise ValueError('InvalidEvaluationConfig')
    if min_images is None:  # the 1000-image floor is for the vals' intersection; val-from relies on `insufficient`
        min_images = sh.MIN_SHARED_IMAGES if val_from is None else 1
    limit = sh.MAX_NEAR_DUP_FRACTION if near_dup_limit is None else sh.check_near_dup_limit(near_dup_limit)
    private.startup()
    with offline():
        device = device or 'cuda'
        if device == 'cuda' and not torch.cuda.is_available():
            raise RuntimeError('CUDARequired')
        run, base = (_load_side(private, name) for name in (run_id, baseline_id))
        coco_a, coco_b = private.read_json(run['annotation']), private.read_json(base['annotation'])
        classes = classes if classes is not None else min(len(run['categories']), len(base['categories']))
        if val_from is None:
            first = sh.check_class_prefix(run['categories'], base['categories'], coco_a['categories'],
                                          coco_b['categories'], classes)
        else:
            annotation_v = private.path('exports', safe_name(val_from), 'val.json')
            coco_v = private.read_json(annotation_v)
            first = sh.check_class_prefix(run['categories'], base['categories'], coco_v['categories'],
                                          coco_v['categories'], classes)
        ids = {c['id'] for c in first}
        if val_from is None:
            by_a, by_b, shared, matching, mismatching = sh.select_shared(coco_a, coco_b, ids)
            smaller = min(len(coco_a['images']), len(coco_b['images']))
        else:
            by_name = {c['name']: c['id'] for c in first}
            if any(name not in by_name for name in val_from_classes):
                raise ValueError('UnknownTargetClass')
            eligible = sh.select_val_from(coco_v, {by_name[name] for name in val_from_classes})
            shared = matching = [sh.image_key(image) for image in eligible]
            mismatching, smaller = [], len(eligible)
            by_v = dict(zip(shared, eligible))
        if not shared or sh.too_small(len(shared), smaller, min_images=min_images, min_fraction=min_fraction):
            raise ValueError('SharedSetTooSmall')
        leak = set(shared)
        for side in (run, base):  # cheap key check before any hashing
            train_json = private.read_json('exports', safe_name(side['row']['export']), 'train.json')
            if {sh.image_key(i) for i in train_json['images']} & leak:
                raise ValueError('SharedValLeak')
        if len(mismatching) > sh.MAX_MISMATCH_FRACTION * len(shared):
            raise ValueError('SharedGroundTruthMismatch')
        # Cross-export near duplicates: this export's val against the OTHER export's train images.
        duplicate = np.zeros(len(matching), dtype=bool)
        per_train = {}
        if val_from is None:
            for side, by_side, other in ((run, by_a, base), (base, by_b, run)):
                other_train = _train_dhashes(private, run['root'], other['row']['export'])
                for values in _val_dhashes(private, side['annotation'], [by_side[key] for key in matching]):
                    duplicate |= sh.near_duplicate_mask(values, other_train)
        else:  # one val for both: compare it with EACH run's own train and count both sides
            hashed = _val_dhashes(private, annotation_v, [by_v[key] for key in matching])
            for label, side in (('run_train', run), ('baseline_train', base)):
                train_hashes = _train_dhashes(private, run['root'], side['row']['export'])
                mask = np.zeros(len(matching), dtype=bool)
                for values in hashed:
                    mask |= sh.near_duplicate_mask(values, train_hashes)
                per_train[label] = int(mask.sum())
                duplicate |= mask
        kept = [key for key, drop in zip(matching, duplicate) if not drop]
        if val_from is None:
            images = dict(run_val=len(coco_a['images']), baseline_val=len(coco_b['images']), shared=len(shared),
                          gt_mismatch=len(mismatching), near_dup_dropped=int(duplicate.sum()), scored=len(kept))
            report = private.path(run['root'] / f'shared-{safe_name(baseline_id)}.json')
        else:
            images = dict(val_from=len(coco_v['images']), eligible=len(eligible),
                          owner=sum(image['source'] == 'owner' for image in eligible),
                          near_dup_dropped=int(duplicate.sum()),
                          near_dup_run_train=per_train['run_train'], near_dup_baseline_train=per_train['baseline_train'],
                          scored=len(kept))
            report = private.path(run['root'] / f'shared-{safe_name(baseline_id)}-valfrom.json')
        result = dict(run=run_id, baseline=baseline_id, classes=classes, images=images, status='stopped',
                      stop_reason=None)
        if images['near_dup_dropped'] > limit * len(shared):
            result['stop_reason'] = 'near_duplicates_over_limit'
        elif sh.too_small(len(kept), smaller, min_images=min_images, min_fraction=min_fraction):
            raise ValueError('SharedSetTooSmall')
        else:
            if val_from is None:
                payload = sh.build_payload([by_a[key] for key in kept], sh.group_annotations(coco_a), first)
                annotations = [run['annotation'], base['annotation']]
            else:
                payload = sh.build_payload([by_v[key] for key in kept], sh.group_annotations(coco_v), first)
                annotations = [annotation_v, annotation_v]  # both models read the val-from export's images
            images['no_eligible_class'] = sum(not im['exhaustive_category_ids'] for im in payload['images'])
            predicted = []
            for side, annotation in zip((run, base), annotations):
                with quiet_libraries():
                    model = _side_model(side, experiment_factory, device)
                    predicted.append(predictor(private, model, annotation, device=device,
                        input_size=tuple(side['contract']['input_size']), seed=side['row']['seed'],
                        payload=payload, restrict_classes=classes)[1])
                    del model
            chosen = [side['contract']['chosen_score'] for side in (run, base)]
            arrays = [{score: image_class_arrays(payload, predicted[i][score]) for score in SCORE_DEFINITIONS}
                      for i in (0, 1)]
            ticks = []

            def progress():
                ticks.append(1)
                print(f'shared-compare bootstrap draws {min(len(ticks) * 10, draws)}/{draws}',
                      file=sys.stderr, flush=True)
            paired = paired_image_compare(payload, None, None, seed=run['row']['seed'], draws=draws,
                                          max_undefined_fraction=MAX_UNDEFINED_DRAW_FRACTION, progress=progress,
                                          arrays=(arrays[0][chosen[0]], arrays[1][chosen[1]]))
            per_class = paired.pop('per_class')
            result.update(status='scored', stop_reason=None, score_definition=dict(run=chosen[0], baseline=chosen[1]),
                          mean_ap50_by_score={score: dict(
                              run=mean_ap50_images(payload, None, arrays[0][score]),
                              baseline=mean_ap50_images(payload, None, arrays[1][score])) for score in SCORE_DEFINITIONS},
                          per_class=per_class, paired=paired)
            if val_from is not None or class_floor:
                sh.add_deltas(per_class)
            if class_floor:
                result['class_floor'] = sh.class_floor(per_class)
            if val_from is not None:  # owner domain: the same images/GT, owner frames only, per-class AP50
                owner_ids = {im['id'] for im in payload['images'] if im['source'] == 'owner'}
                owner = dict(payload, images=[im for im in payload['images'] if im['id'] in owner_ids],
                             annotations=[a for a in payload['annotations'] if a['image_id'] in owner_ids])
                owner_paired = paired_image_compare(owner, None, None, seed=run['row']['seed'], draws=1,
                    arrays=tuple(image_class_arrays(owner, predicted[i][chosen[i]]) for i in (0, 1)))
                owner_class = owner_paired.pop('per_class')
                sh.add_deltas(owner_class)
                result['owner'] = dict(images=owner_paired['images'], classes_with_gt=owner_paired['classes_with_gt'],
                                       ap50_run=owner_paired['ap50_run'], ap50_baseline=owner_paired['ap50_baseline'],
                                       delta=owner_paired['delta'], per_class=owner_class)
        private.write_json(report, result)
        return result


def status(private):
    private.startup()
    counts = dict(runs=0, active=0, completed=0, stopped=0, tainted=0)
    with offline():
        for row in private.rows('runs.jsonl'):
            if 'export' not in row:
                continue
            counts['runs'] += 1
            counts['tainted'] += int(bool(row.get('tainted')))
            root = private.path('runs', safe_name(row['run_id']))
            counts['active'] += int(pid_alive(private.path(root / '.active')))
            value = private.read_json(root / 'status.json', default={})
            if value.get('state') in ('completed', 'stopped'):
                counts[value['state']] += 1
    return counts
