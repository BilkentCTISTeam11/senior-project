"""LV-0b: the level-geometry probe (RoomProbeSetup, ProbeConsumer, snapshotMesh, depth hook) compiles only in Debug.

Source-level guard like MultiRoomProbeReleaseGuardTests.py: RoomFrameProbe.swift and LevelProbeMath.swift are wrapped
whole in `#if DEBUG`, and every reference in the other module sources (the RoomFrameTap depth hook, the host's
snapshot and start calls) sits inside an active `#if DEBUG` branch. The Release symbol scan in
docs/tasks/mobile/LV-0b-verification.md proves the same on a built binary.
"""
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from MultiRoomProbeReleaseGuardTests import unguarded_probe_lines  # noqa: E402  (shares the #if DEBUG stack walker)
import MultiRoomProbeReleaseGuardTests as base  # noqa: E402

IOS = Path(__file__).resolve().parents[1] / 'ios'
PROBE_FILES = ['RoomFrameProbe.swift', 'LevelProbeMath.swift']
SYMBOLS = re.compile(
    r'snapshotMesh|depthProbe|DepthHistogram|customSessionMesh|ProbeConsumer|RoomProbeSetup|copyDepth|probeAsync|'
    r'MeshAccumulator|DepthAccumulator|DepthFrameCopy|MeshAnchorCopy|LevelHistogram|levelCopyPaddedRows|capturePhysFootprint|injectsSession|recordAnchors|rerunIfReady|WeakSession')


def unguarded(text):
    saved = base.PROBE_REFERENCE
    base.PROBE_REFERENCE = SYMBOLS
    try:
        return unguarded_probe_lines(text)
    finally:
        base.PROBE_REFERENCE = saved


class RoomProbeReleaseGuardTests(unittest.TestCase):
    def test_probe_files_are_wrapped_whole_in_debug(self):
        for name in PROBE_FILES:
            content = [line.strip() for line in (IOS / name).read_text(encoding='utf-8').splitlines() if line.strip()]
            self.assertEqual(content[0], '#if DEBUG', name)
            self.assertEqual(content[-1], '#endif', name)
            depth = 0
            for index, line in enumerate(content):
                if line.startswith('#if '):
                    depth += 1
                elif line.startswith('#endif'):
                    depth -= 1
                    if depth == 0:
                        self.assertEqual(index, len(content) - 1, f'{name}: DEBUG block closes early')

    def test_every_level_probe_reference_is_debug_only(self):
        for path in sorted(IOS.glob('*.swift')):
            if path.name in PROBE_FILES or path.name == 'CapabilitiesModule.swift':
                continue
            self.assertEqual(unguarded(path.read_text(encoding='utf-8')), [], path.name)

    def test_capabilities_module_references_are_debug_only(self):
        # The bridge picks the setup from the JS option; it must stay inside its DEBUG branches.
        text = (IOS / 'CapabilitiesModule.swift').read_text(encoding='utf-8')
        self.assertEqual(unguarded(text), [], 'CapabilitiesModule.swift')

    def test_tap_hook_is_inside_debug(self):
        text = (IOS / 'RoomFrameTap.swift').read_text(encoding='utf-8')
        self.assertIn('observer?.copyDepth(frame)', text)
        self.assertEqual(unguarded(text), [])

    def test_host_snapshot_is_inside_debug(self):
        text = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(len(re.findall(r'snapshotMesh', text)), 2)
        self.assertEqual(unguarded(text), [])

    def test_guard_detects_unguarded_references(self):
        self.assertEqual(unguarded('#if DEBUG\nprobe?.snapshotMesh(session: s)\n#endif'), [])
        self.assertEqual(len(unguarded('probe?.snapshotMesh(session: s)')), 1)
        self.assertEqual(len(unguarded('#if DEBUG\n#else\nobserver?.copyDepth(frame)\n#endif')), 1)
        self.assertEqual(len(unguarded('let s: RoomProbeSetup = .customSessionMesh')), 1)


if __name__ == '__main__':
    unittest.main()
