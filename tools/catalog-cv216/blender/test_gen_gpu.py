"""gen_common's Cycles device handling with a fake bpy and a fake helper (no Blender): renders may take the GPU, bakes never.

    python3 tools/catalog-cv216/blender/test_gen_gpu.py
"""
import os
import sys
import types
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import gen_common as C  # noqa: E402


class FakeHelper:
    def __init__(self):
        self.device, self.calls = 'CPU', []

    def current_device(self):
        return self.device

    def enable_gpu(self):
        self.calls.append('enable_gpu')
        self.device = 'OPTIX'

    def use_cpu(self, reason='cpu'):
        self.calls.append('use_cpu:' + reason)
        self.device = 'CPU'

    def with_cpu_fallback(self, render):
        self.calls.append('with_cpu_fallback')
        return render()


def fake_bpy(renders):
    ns = types.SimpleNamespace
    scene = ns(render=ns(engine=None, threads_mode=None, threads=None, filepath=None), cycles=ns(device=None))
    return ns(context=ns(scene=scene), ops=ns(render=ns(render=lambda write_still: renders.append(write_still))))


class DeviceSwitching(unittest.TestCase):
    def setUp(self):
        self.helper, self.renders = FakeHelper(), []
        self.saved = (C.bpy, list(C._GPU))
        C.bpy = fake_bpy(self.renders)
        C._GPU[:] = [self.helper]

    def tearDown(self):
        C.bpy, C._GPU[:] = self.saved[0], self.saved[1]

    def test_bake_set_up_stays_on_the_cpu_and_switches_back_after_a_gpu_render(self):
        render = {"samples": 64, "threads": 4}
        C.configure_cycles(render, 7, 1)  # asset 1: bakes
        self.assertEqual(self.helper.calls, [])
        C.configure_cycles(render, 7, 64, gpu=True)  # asset 1: renders
        C.render_to('/tmp/studio.webp')
        self.assertEqual(self.helper.device, 'OPTIX')
        C.configure_cycles(render, 8, 1)  # asset 2: bakes again on the CPU
        self.assertEqual(self.helper.calls, ['enable_gpu', 'with_cpu_fallback', 'use_cpu:bake'])
        self.assertEqual((self.helper.device, C.bpy.context.scene.cycles.device, self.renders), ('CPU', 'CPU', [True]))

    def test_without_the_helper_everything_is_the_cpu_as_before(self):
        C._GPU[:] = [None]
        C.configure_cycles({"samples": 4, "threads": 2}, 1, 4, gpu=True)
        C.render_to('/tmp/x.webp')
        self.assertEqual((C.bpy.context.scene.cycles.device, self.renders), ('CPU', [True]))

    def test_the_repo_helper_is_found(self):
        C._GPU[:] = []
        helper = C.gpu_helper()
        self.assertIsNotNone(helper)
        self.assertTrue(hasattr(helper, 'enable_gpu') and hasattr(helper, 'with_cpu_fallback'))


if __name__ == '__main__':
    unittest.main()
