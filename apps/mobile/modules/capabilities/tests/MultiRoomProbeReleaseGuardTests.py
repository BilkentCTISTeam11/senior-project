"""P3-1: the multi-room probe compiles only in Debug.

Source-level guard: the new probe files are wrapped whole in `#if DEBUG`, and every probe reference in the
other module sources sits inside an active `#if DEBUG` branch. The Release symbol scan in
docs/tasks/mobile/P3-1-verification.md proves the same on a built binary; DetectorReleaseGuard.sh cannot,
because it checks bundle files only.
"""
from pathlib import Path
import re
import unittest

IOS = Path(__file__).resolve().parents[1] / 'ios'
PROBE_FILES = ['MultiRoomProbeHost.swift', 'MultiRoomProbeMath.swift', 'MultiRoomProbeStore.swift']
PROBE_REFERENCE = re.compile(
    r'MultiRoomProbe|multiRoomProbe|MultiRoomRun|MultiRoomSession|startMultiRoomProbe|listMultiRoomProbes|'
    r'deleteMultiRoomProbes|serializeStructure|roomPlanCaptureErrorCode|matchProbeDoors|probeLoopClosure|'
    r'probeMergeMovement|probeShapeFit|probeFrameVerdict|'
    # P3-1c exterior segments (docs/tasks/mobile/P3-1c-exterior-probe.md §2); the code lives in the probe files above.
    r'probeExterior|ProbeExterior|ExteriorProbe|exteriorSegment')


def unguarded_probe_lines(text):
    """Lines that mention the probe without an enclosing positive `#if DEBUG` branch."""
    stack = []  # one bool per open #if: True while inside a positive DEBUG branch
    bad = []
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if line.startswith('#if '):
            condition = line[4:].split('//')[0]
            stack.append(bool(re.search(r'(?<![!\w])DEBUG\b', condition)) and '||' not in condition)
            continue
        if line.startswith('#elseif') or line.startswith('#else'):
            if stack:
                stack[-1] = False
            continue
        if line.startswith('#endif'):
            if stack:
                stack.pop()
            continue
        if PROBE_REFERENCE.search(line) and not any(stack):
            bad.append((number, line))
    return bad


class MultiRoomProbeReleaseGuardTests(unittest.TestCase):
    def test_new_files_are_wrapped_whole_in_debug(self):
        for name in PROBE_FILES:
            lines = [line.strip() for line in (IOS / name).read_text(encoding='utf-8').splitlines()]
            content = [line for line in lines if line]
            self.assertEqual(content[0], '#if DEBUG', name)
            self.assertEqual(content[-1], '#endif', name)
            # The opening #if must close only at the final line.
            depth = 0
            for index, line in enumerate(content):
                if line.startswith('#if '):
                    depth += 1
                elif line.startswith('#endif'):
                    depth -= 1
                    if depth == 0:
                        self.assertEqual(index, len(content) - 1, f'{name}: DEBUG block closes early')

    def test_every_probe_reference_is_debug_only(self):
        for path in sorted(IOS.glob('*.swift')):
            self.assertEqual(unguarded_probe_lines(path.read_text(encoding='utf-8')), [], path.name)

    def test_bridge_registrations_are_debug_only(self):
        module = (IOS / 'CapabilitiesModule.swift').read_text(encoding='utf-8')
        for name in ['startMultiRoomProbe', 'listMultiRoomProbes', 'deleteMultiRoomProbes']:
            self.assertIn(f'AsyncFunction("{name}")', module)

    def test_guard_detects_unguarded_references(self):
        self.assertEqual(unguarded_probe_lines('#if DEBUG\nMultiRoomProbeHost()\n#endif'), [])
        self.assertEqual(len(unguarded_probe_lines('MultiRoomProbeHost()')), 1)
        self.assertEqual(len(unguarded_probe_lines('#if DEBUG\n#else\nstartMultiRoomProbe\n#endif')), 1)
        self.assertEqual(len(unguarded_probe_lines('#if !DEBUG\nmultiRoomProbe\n#endif')), 1)
        self.assertEqual(unguarded_probe_lines('#if DEBUG && canImport(RoomPlan)\nroomPlanCaptureErrorCode\n#endif'), [])
        self.assertEqual(len(unguarded_probe_lines('probeExteriorPreconditions(alignment: nil)')), 1)
        self.assertEqual(len(unguarded_probe_lines('let s = ProbeExteriorSegment(index: 0)')), 1)
        self.assertEqual(len(unguarded_probe_lines('exteriorSegments = []')), 1)


if __name__ == '__main__':
    unittest.main()
