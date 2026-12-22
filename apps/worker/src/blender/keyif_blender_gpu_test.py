"""Unit tests of keyif_blender_gpu.py with a fake `_cycles` (no Blender, no GPU). Standard library only.

    python3 -I apps/worker/src/blender/keyif_blender_gpu_test.py [prelude.py]

With a prelude file (gpu.test.ts writes one from `blenderGpuPrelude`), the prelude is also executed as Blender would.
"""
import importlib.util
import io
import json
import os
import sys
import types
import unittest
from contextlib import redirect_stdout
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
PRELUDE = sys.argv.pop(1) if len(sys.argv) > 1 and not sys.argv[1].startswith('-') else None


def load():
    spec = importlib.util.spec_from_file_location('keyif_blender_gpu', os.path.join(HERE, 'keyif_blender_gpu.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeCycles(types.ModuleType):
    def __init__(self, devices=('OPTIX', 'CUDA'), override_ok=True):
        super().__init__('_cycles')
        self.devices, self.override_ok, self.overrides = devices, override_ok, []

    def available_devices(self, kind):
        # Cycles lists (name, type, id, ...) tuples; the CPU is always there.
        return [('CPU', 'CPU', 'CPU')] + ([('RTX', kind, kind + '_0')] if kind in self.devices else [])

    def set_device_override(self, kind):
        self.overrides.append(kind)
        return self.override_ok


class Helper(unittest.TestCase):
    def setUp(self):
        self.gpu = load()
        self.lines = []
        self.cycles = FakeCycles()
        patcher = mock.patch.dict(sys.modules, {'_cycles': self.cycles})
        patcher.start()
        self.addCleanup(patcher.stop)

    def enable(self, free=8000, **kw):
        with mock.patch.object(self.gpu, 'free_vram_mb', return_value=free):
            return self.gpu.enable_gpu(log=self.lines.append, **kw)

    def logged(self):
        self.assertTrue(self.lines and self.lines[-1].startswith('KEYIF_BLENDER_DEVICE '))
        return json.loads(self.lines[-1].split(' ', 1)[1])

    def test_picks_optix_first(self):
        info = self.enable(mode='auto', devices=('OPTIX', 'CUDA'), min_free_mb=2048)
        self.assertEqual(info, {'device': 'OPTIX', 'reason': None, 'freeMb': 8000})
        self.assertEqual(self.cycles.overrides, ['OPTIX'])
        self.assertEqual(self.logged(), info)

    def test_falls_through_to_cuda(self):
        self.cycles.devices = ('CUDA',)
        self.assertEqual(self.enable(mode='auto', devices=('OPTIX', 'CUDA'), min_free_mb=2048)['device'], 'CUDA')

    def test_low_vram_stays_on_cpu(self):
        info = self.enable(free=1750, mode='auto', devices=('OPTIX',), min_free_mb=2048)
        self.assertEqual((info['device'], info['reason'], info['freeMb']), ('CPU', 'low-vram', 1750))
        self.assertEqual(self.cycles.overrides, [])

    def test_threshold_is_inclusive(self):
        self.assertEqual(self.enable(free=2048, mode='auto', devices=('OPTIX',), min_free_mb=2048)['device'], 'OPTIX')

    def test_unknown_vram_still_tries_the_gpu(self):
        info = self.enable(free=None, mode='auto', devices=('OPTIX',), min_free_mb=2048)
        self.assertEqual((info['device'], info['reason']), ('OPTIX', 'vram-unknown'))

    def test_no_device(self):
        self.cycles.devices = ()
        info = self.enable(mode='auto', devices=('OPTIX', 'CUDA'), min_free_mb=0)
        self.assertEqual((info['device'], info['reason']), ('CPU', 'no-gpu-device'))

    def test_rejected_override_is_not_a_gpu(self):
        self.cycles.override_ok = False
        self.assertEqual(self.enable(mode='auto', devices=('OPTIX',), min_free_mb=0)['device'], 'CPU')

    def test_off_never_touches_cycles(self):
        info = self.enable(mode='off')
        self.assertEqual((info['device'], info['reason']), ('CPU', 'off'))
        self.assertEqual(self.cycles.overrides, [])

    def test_no_cycles_module_is_cpu(self):
        with mock.patch.dict(sys.modules, {'_cycles': None}):
            info = self.enable(mode='auto', devices=('OPTIX',), min_free_mb=0)
        self.assertEqual(info['device'], 'CPU')
        self.assertTrue(info['reason'].startswith('no-gpu: '))

    def test_back_to_cpu_after_a_gpu(self):
        self.enable(mode='auto', devices=('OPTIX',), min_free_mb=0)
        self.assertEqual(self.enable(free=10, mode='auto', devices=('OPTIX',), min_free_mb=2048)['device'], 'CPU')
        self.assertEqual(self.cycles.overrides, ['OPTIX', 'CPU'])
        self.gpu.enable_gpu(mode='auto', devices=('OPTIX',), min_free_mb=0, log=self.lines.append)
        self.gpu.use_cpu('bake', log=self.lines.append)
        self.assertEqual(self.cycles.overrides[-1], 'CPU')
        self.assertEqual(self.logged()['reason'], 'bake')
        self.assertEqual(self.gpu.current_device(), 'CPU')

    def test_failed_switch_back_is_reported_as_the_gpu(self):
        self.enable(mode='auto', devices=('OPTIX',), min_free_mb=0)
        self.cycles.override_ok = False
        info = self.gpu.use_cpu('bake', log=self.lines.append)
        self.assertEqual(info['device'], 'OPTIX')
        self.assertIn('override failed', info['reason'])
        self.assertEqual(self.gpu.current_device(), 'OPTIX')

    def test_settings_from_env(self):
        s = self.gpu.settings_from_env
        self.assertEqual(s({}), ('auto', ('OPTIX', 'CUDA'), 2048))
        self.assertEqual(s({'BLENDER_GPU': 'OFF'})[0], 'off')
        self.assertEqual(s({'BLENDER_GPU': 'yes'})[0], 'off')
        self.assertEqual(s({'BLENDER_GPU_DEVICES': 'cuda, hip'})[1], ('CUDA',))
        self.assertEqual(s({'BLENDER_GPU_DEVICES': 'hip'})[1], ('OPTIX', 'CUDA'))
        self.assertEqual(s({'BLENDER_GPU_MIN_FREE_MB': '1600'})[2], 1600)
        self.assertEqual(s({'BLENDER_GPU_MIN_FREE_MB': 'x'})[2], 2048)

    def test_env_drives_enable_gpu(self):
        with mock.patch.dict(os.environ, {'BLENDER_GPU': 'off'}):
            self.assertEqual(self.enable()['reason'], 'off')
        with mock.patch.dict(os.environ, {'BLENDER_GPU': 'auto', 'BLENDER_GPU_DEVICES': 'CUDA', 'BLENDER_GPU_MIN_FREE_MB': '9000'}):
            self.assertEqual(self.enable(free=8000)['reason'], 'low-vram')
            self.assertEqual(self.enable(free=9500)['device'], 'CUDA')

    def test_cpu_fallback_once_on_gpu_failure(self):
        self.enable(mode='auto', devices=('OPTIX',), min_free_mb=0)
        calls = []

        def render():
            calls.append(self.gpu.current_device())
            if len(calls) == 1:
                raise RuntimeError('Error: System is out of GPU memory')
            return 'ok'

        self.assertEqual(self.gpu.with_cpu_fallback(render, log=self.lines.append), 'ok')
        self.assertEqual(calls, ['OPTIX', 'CPU'])
        self.assertEqual(self.cycles.overrides, ['OPTIX', 'CPU'])
        self.assertTrue(self.logged()['reason'].startswith('gpu-failed: Error: System is out of GPU memory'))

    def test_no_fallback_for_other_errors_or_on_cpu(self):
        self.enable(mode='auto', devices=('OPTIX',), min_free_mb=0)
        with self.assertRaises(ValueError):
            self.gpu.with_cpu_fallback(lambda: (_ for _ in ()).throw(ValueError('CAMERA_FIT')))
        self.gpu.use_cpu(log=self.lines.append)
        with self.assertRaises(RuntimeError):
            self.gpu.with_cpu_fallback(lambda: (_ for _ in ()).throw(RuntimeError('CUDA error')))

    def test_free_vram_prefers_nvml_then_smi(self):
        with mock.patch.object(self.gpu, '_nvml_free_mb', side_effect=OSError), mock.patch.object(self.gpu, '_smi_free_mb', return_value=3000):
            self.assertEqual(self.gpu.free_vram_mb(), 3000)
        with mock.patch.object(self.gpu, '_nvml_free_mb', side_effect=OSError), mock.patch.object(self.gpu, '_smi_free_mb', side_effect=FileNotFoundError):
            self.assertIsNone(self.gpu.free_vram_mb())
        with mock.patch.object(self.gpu, '_nvml_free_mb', return_value=5000), mock.patch.object(self.gpu, '_smi_free_mb', side_effect=AssertionError):
            self.assertEqual(self.gpu.free_vram_mb(), 5000)

    def test_smi_parsing_takes_the_fullest_gpu(self):
        done = types.SimpleNamespace(stdout='11876\n1750\n')
        with mock.patch.object(self.gpu.subprocess, 'run', return_value=done):
            self.assertEqual(self.gpu._smi_free_mb(), 1750)


@unittest.skipUnless(PRELUDE, 'no prelude file given')
class Prelude(unittest.TestCase):
    """The prelude the worker sends, run as the top of a Blender script."""

    def run_prelude(self, cycles, smi_free):
        source = open(PRELUDE, encoding='utf8').read()
        done = types.SimpleNamespace(stdout=smi_free)
        out = io.StringIO()
        import ctypes
        import subprocess
        with mock.patch.dict(sys.modules, {'_cycles': cycles}), mock.patch.object(ctypes, 'CDLL', side_effect=OSError('no NVML')), \
                mock.patch.object(subprocess, 'run', return_value=done), redirect_stdout(out):
            scope = {}
            exec(compile(source, 'script.py', 'exec'), scope)
        self.assertNotIn('_keyif_blender_gpu', scope)  # leaves the script's namespace clean
        line = [l for l in out.getvalue().splitlines() if l.startswith('KEYIF_BLENDER_DEVICE ')]
        self.assertEqual(len(line), 1)
        return json.loads(line[0].split(' ', 1)[1])

    def test_gpu_when_free(self):
        cycles = FakeCycles(devices=('CUDA',))
        info = self.run_prelude(cycles, '9000\n')
        self.assertEqual(info, {'device': 'CUDA', 'freeMb': 9000, 'reason': None})
        self.assertEqual(cycles.overrides, ['CUDA'])

    def test_cpu_when_busy(self):
        cycles = FakeCycles()
        self.assertEqual(self.run_prelude(cycles, '1750\n')['reason'], 'low-vram')
        self.assertEqual(cycles.overrides, [])


if __name__ == '__main__':
    unittest.main()
