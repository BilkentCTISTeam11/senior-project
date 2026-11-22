"""Cycles on the host's NVIDIA GPU, else the CPU: the one device helper every Blender render of this repository uses.

Used two ways:

* by the worker (`gpu.ts`): its source is put in front of a render script (repair previews, OC-01 photo-model) together
  with one `enable_gpu(...)` call carrying the settings, because the sandboxed runner starts Blender with an environment
  built from scratch (no BLENDER_GPU reaches it);
* by the offline catalogue tools: they load this file (`load_gpu_helper` in each tool) and call `enable_gpu()`, which
  then reads BLENDER_GPU / BLENDER_GPU_DEVICES / BLENDER_GPU_MIN_FREE_MB from the environment.

`enable_gpu` picks the first device kind of `devices` (OPTIX, then CUDA) that Cycles can see, when the GPU has at least
`min_free_mb` of free memory (NVML, else `nvidia-smi`; the GPU is shared with the LLM server, so a busy GPU means CPU).
When free memory cannot be read (no NVML library, no nvidia-smi), it still tries the GPU: a render that then fails on the
GPU is repeated once on the CPU (`with_cpu_fallback` here, or the worker's own retry). It never fails a job: anything
unexpected leaves Cycles on the CPU. The choice is printed as one `KEYIF_BLENDER_DEVICE {json}` line.

`_cycles.set_device_override` is process wide, survives `bpy.ops.wm.read_factory_settings()` and wins over a script's
`scene.cycles.device = 'CPU'` and over the preferences, so the render scripts need no other change. `use_cpu()` sets
it back to the CPU (bakes that must stay bit-identical, the fallback).

Pure Python apart from `_cycles` / `bpy`, which are imported only inside the functions (the tests use fakes).
"""

import json
import os
import subprocess

KINDS = ('OPTIX', 'CUDA')
DEFAULT_MIN_FREE_MB = 2048
_state = {'device': 'CPU'}


def settings_from_env(env=None):
    """(mode, devices, min_free_mb) from BLENDER_GPU (auto | off), BLENDER_GPU_DEVICES, BLENDER_GPU_MIN_FREE_MB."""
    env = os.environ if env is None else env
    mode = (env.get('BLENDER_GPU') or 'auto').strip().lower()
    if mode not in ('auto', 'off'):
        mode = 'off'  # an unknown value never turns the GPU on
    devices = tuple(d for d in (v.strip().upper() for v in (env.get('BLENDER_GPU_DEVICES') or ','.join(KINDS)).split(',')) if d in KINDS)
    try:
        min_free_mb = max(0, int(env.get('BLENDER_GPU_MIN_FREE_MB') or DEFAULT_MIN_FREE_MB))
    except ValueError:
        min_free_mb = DEFAULT_MIN_FREE_MB
    return mode, devices or KINDS, min_free_mb


def _nvml_free_mb():
    import ctypes

    nvml = ctypes.CDLL('libnvidia-ml.so.1')

    class Mem(ctypes.Structure):
        _fields_ = [('total', ctypes.c_ulonglong), ('free', ctypes.c_ulonglong), ('used', ctypes.c_ulonglong)]

    if nvml.nvmlInit_v2() != 0:
        raise OSError('nvmlInit failed')
    try:
        count = ctypes.c_uint()
        if nvml.nvmlDeviceGetCount_v2(ctypes.byref(count)) != 0 or count.value == 0:
            raise OSError('no NVML device')
        free = []
        for index in range(count.value):
            handle, mem = ctypes.c_void_p(), Mem()
            if nvml.nvmlDeviceGetHandleByIndex_v2(index, ctypes.byref(handle)) != 0 or nvml.nvmlDeviceGetMemoryInfo(handle, ctypes.byref(mem)) != 0:
                raise OSError('nvml memory query failed')
            free.append(mem.free // (1024 * 1024))
        return min(free)  # Cycles uses every device of the kind: the fullest one decides
    finally:
        nvml.nvmlShutdown()


def _smi_free_mb():
    out = subprocess.run(['nvidia-smi', '--query-gpu=memory.free', '--format=csv,noheader,nounits'],
                         capture_output=True, text=True, timeout=10, check=True).stdout
    values = [int(line) for line in out.split() if line.strip().isdigit()]
    if not values:
        raise OSError('nvidia-smi printed no memory.free')
    return min(values)


def free_vram_mb():
    """Free memory of the fullest NVIDIA GPU in MiB, or None when it cannot be read here."""
    for query in (_nvml_free_mb, _smi_free_mb):
        try:
            return query()
        except Exception:
            continue
    return None


def _report(info, log):
    log('KEYIF_BLENDER_DEVICE ' + json.dumps(info, sort_keys=True))
    return info


def _log(line):
    print(line, flush=True)


def use_cpu(reason='cpu', log=_log):
    """Cycles back on the CPU for the rest of this process (or until the next `enable_gpu`)."""
    info = {'device': 'CPU', 'reason': reason, 'freeMb': None}
    if _state['device'] != 'CPU':
        try:
            import _cycles

            if _cycles.set_device_override('CPU') is False:
                raise RuntimeError('override refused')
            _state['device'] = 'CPU'
        except Exception as error:  # Cycles keeps the GPU override and says so: `current_device()` stays the GPU
            info['device'] = _state['device']
            info['reason'] = reason + '; override failed: ' + type(error).__name__
    return _report(info, log)


def enable_gpu(mode=None, devices=None, min_free_mb=None, log=_log):
    """Puts Cycles on the GPU when allowed and possible; returns {device, reason, freeMb}. Never raises."""
    env_mode, env_devices, env_min = settings_from_env()
    mode = env_mode if mode is None else mode
    devices = tuple(d for d in (env_devices if devices is None else devices) if d in KINDS) or KINDS
    min_free_mb = env_min if min_free_mb is None else min_free_mb
    info = {'device': 'CPU', 'reason': None, 'freeMb': None}
    if mode != 'auto':
        info['reason'] = 'off'
        return _report(info, log)
    try:
        info['freeMb'] = free_vram_mb()
        if info['freeMb'] is not None and info['freeMb'] < min_free_mb:
            info['reason'] = 'low-vram'
        else:
            import _cycles

            for kind in devices:
                if any(len(d) > 1 and d[1] == kind for d in _cycles.available_devices(kind)) and _cycles.set_device_override(kind) is not False:
                    info['device'] = kind
                    if info['freeMb'] is None:
                        info['reason'] = 'vram-unknown'  # tried anyway; a GPU failure is retried on the CPU
                    break
            else:
                info['reason'] = 'no-gpu-device'
    except Exception as error:
        info['device'] = 'CPU'
        info['reason'] = 'no-gpu: ' + type(error).__name__
    if info['device'] == 'CPU' and _state['device'] != 'CPU':
        try:
            import _cycles

            if _cycles.set_device_override('CPU') is False:
                raise RuntimeError('override refused')
        except Exception as error:  # still on the earlier GPU override: report that, not the CPU
            info['device'] = _state['device']
            info['reason'] = (info['reason'] or 'cpu') + '; override failed: ' + type(error).__name__
    _state['device'] = info['device']
    return _report(info, log)


def current_device():
    return _state['device']


def is_gpu_failure(error):
    """True for the errors a GPU render can end with (out of GPU memory, CUDA / OptiX errors)."""
    text = str(error).lower()
    return any(word in text for word in ('gpu', 'cuda', 'optix', 'out of memory'))


def with_cpu_fallback(render, log=_log):
    """Runs `render()`; if it fails on the GPU, switches Cycles to the CPU and runs it once more."""
    try:
        return render()
    except Exception as error:
        if _state['device'] == 'CPU' or not is_gpu_failure(error):
            raise
        use_cpu('gpu-failed: ' + str(error).splitlines()[0][:160] if str(error) else 'gpu-failed', log)
        return render()
