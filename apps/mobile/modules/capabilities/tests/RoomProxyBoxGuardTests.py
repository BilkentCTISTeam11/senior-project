"""M9-7b P1: the 3D proxy box reads the raw depth map for one consumer call and keeps only a bounded voxel summary in detector-queue memory (CON-12 and the consent texts are unaffected).

Source-level guard like RoomLiveBoxGuardTests.py. RoomProxyBoxMath.swift (pure maths) must not touch pixels, images, files, the network or defaults, must not serialise
(`JSONSerialization` stays in the detector's bounded-JSON step), and may log only inside `#if DEBUG`. Its rows are numbers, statuses and counters. The shadow switch is off
by default, the stores die with `stop()`, and the Done snapshot adds the members only behind the switch.
"""
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import MultiRoomProbeReleaseGuardTests as base  # noqa: E402  (shares the #if DEBUG stack walker)

IOS = Path(__file__).resolve().parents[1] / 'ios'
FORBIDDEN = re.compile(
    r'capturedImage|CVPixelBuffer|sceneDepth|smoothedSceneDepth|UIGraphicsImageRenderer|drawHierarchy|snapshotView|layer\.render|'
    r'JSONSerialization|FileManager|URLSession|UserDefaults|write\(to:|NSKeyedArchiver|UIPasteboard|CIImage|UIImage|segmentationBuffer|estimatedDepthData|'
    r'\bData\(|\.write\(|CACurrentMediaTime|ProcessInfo\.processInfo\.(thermalState|environment)')


def code_lines(text):
    """Source lines without `//` comments (a forbidden word may appear in a comment explaining the rule)."""
    return [(number, re.sub(r'//.*$', '', line)) for number, line in enumerate(text.splitlines(), 1)]


def function_body(text, signature):
    start = text.index(signature)
    brace = text.index('{', start)
    depth = 0
    for index in range(brace, len(text)):
        depth += {'{': 1, '}': -1}.get(text[index], 0)
        if depth == 0:
            return text[brace:index + 1]
    raise AssertionError('unbalanced ' + signature)


class RoomProxyBoxGuardTests(unittest.TestCase):
    def setUp(self):
        self.math = (IOS / 'RoomProxyBoxMath.swift').read_text(encoding='utf-8')
        self.detector = (IOS / 'RoomDetector.swift').read_text(encoding='utf-8')

    def test_maths_never_touches_pixels_files_the_network_or_serialisation(self):
        hits = [(n, line.strip()) for n, line in code_lines(self.math) if FORBIDDEN.search(line)]
        self.assertEqual(hits, [])

    def test_logging_only_inside_debug(self):
        saved = base.PROBE_REFERENCE
        base.PROBE_REFERENCE = re.compile(r'\bNSLog\b|\bprint\(|\bos_log\b|\bLogger\b')
        try:
            self.assertEqual(base.unguarded_probe_lines('\n'.join(line for _, line in code_lines(self.math))), [])
        finally:
            base.PROBE_REFERENCE = saved

    def test_maths_file_has_no_platform_imports(self):
        text = '\n'.join(line for _, line in code_lines(self.math))
        self.assertEqual(re.findall(r'^import\s+(\w+)', text, re.M), ['CoreGraphics', 'Foundation', 'simd'])
        self.assertIsNone(re.search(r'\b(UIKit|ARKit|RoomPlan|CoreVideo|QuartzCore)\b', text))

    def test_only_the_raw_map_is_read_and_never_stored(self):
        # The map is a field of the per-frame input struct and a parameter of one call; no stored property of a store, or of the stores container, holds a map, a pixel array
        # or a sample list, and the voxel records are a fixed 12-byte layout of coordinates and counters.
        store = self.math[self.math.index('struct RoomProxyStore {'):self.math.index('// MARK: - Maths helpers')]
        container = self.math[self.math.index('struct RoomProxyStores {'):self.math.index('// MARK: - Rows')]
        for body in (store, container):
            self.assertNotIn('RoomDepthMap', '\n'.join(l for _, l in code_lines(body) if re.match(r'\s{2}(private\(set\) )?(private )?(var|let) ', l)))
        voxel = re.search(r'struct RoomProxyVoxel \{([^}]*)\}', self.math).group(1)
        self.assertEqual(set(re.findall(r':\s*(\w+)', voxel)), {'Int16', 'UInt16', 'UInt8'})
        self.assertEqual(re.findall(r'(\w+)\s*:', voxel), ['x', 'y', 'z', 'hits', 'last', 'frames', 'seed'])
        for member in re.findall(r'^\s{2}(?:private\(set\) )?(?:private )?(?:var|let)\s+(\w+)', store, re.M):
            self.assertIn(member, {'clusterId', 'key', 'anchor', 'surfaceId', 'origin', 'ref', 'voxelSize', 'voxels', 'index', 'views', 'frames', 'lastFrame', 'attempts',
                                   'capDrops', 'capTouch', 'rayWidths', 'rayWidth', 'rayWidthP90', 'fitScene', 'driftResets', 'highN', 'samplesN', 'rangeSum', 'rangeN', 'faceArea', 'outsideSince', 'dirtySince', 'yaw', 'yawSource', 'yawPending', 'latched', 'lastFit', 'coarse', 'bytes'})
        for member in re.findall(r'^\s{2}(?:private\(set\) )?(?:private )?(?:var|let)\s+(\w+)', container, re.M):
            self.assertIn(member, {'slots', 'lookup', 'stats', 'frameCounter', 'lastScene', 'lastTick', 'observeMs', 'fitMs', 'count', 'bytes'})

    def test_rows_are_a_fixed_whitelist_of_numbers_and_statuses(self):
        row = function_body(self.math, 'func proxyRow(')
        keys = set(re.findall(r'row\["(\w+)"\]|"(\w+)":', row))
        names = {a or b for a, b in keys}
        self.assertTrue(names <= {'src', 'axes', 'frames', 'voxels', 'views', 'spreadDeg', 'yawSource', 'facing', 'flags', 'on', 'defaultFrom', 'baseAboveFloor', 'standoff', 'snap',
                                  'box', 'fit', 'deltaVsRay', 'center', 'size', 'yaw', 'raw', 'bottom', 'top', 'frontN', 'restN', 'azimuthDeg', 'smearM', 'highShare', 'rangeM', 'capDrops',
                                  'coarse', 'driftResets', 'wallBacked', 'union', 'componentN', 'supportedN', 'rayWidth', 'rayWidthP90'}, names)
        for name in ('observations', 'voxel', 'samples', 'points', 'pixels', 'image'):
            self.assertNotIn(f'"{name}"', row)

    def test_shadow_is_build_scoped_on_in_debug_off_in_release_and_not_wired_to_js(self):
        # The owner's dev client (DEBUG) is the scan-day build: on there, off in Release. No other value, no other condition.
        self.assertRegex(self.math, r'#if DEBUG\s+static let shadowEnabled = true\s+#else\s+static let shadowEnabled = false\s+#endif')
        self.assertEqual(len(re.findall(r'static let shadowEnabled = ', self.math)), 2)
        self.assertRegex(self.detector, r'proxyShadow: Bool = RoomProxy\.shadowEnabled')
        module = (IOS / 'CapabilitiesModule.swift').read_text(encoding='utf-8')
        self.assertNotIn('proxyShadow', module)
        self.assertNotIn('RoomProxy', module)
        for path in IOS.glob('*.swift'):
            if path.name.startswith(('Home', 'MultiRoomProbe')):
                self.assertNotIn('RoomProxy', path.read_text(encoding='utf-8'), path.name)

    def test_stores_die_with_stop_and_the_pass_is_behind_the_switch(self):
        stop = function_body(self.detector, 'func stop()')
        self.assertIn('proxyStores = RoomProxyStores()', stop)
        self.assertIn('proxyCost.removeAll()', stop)
        for call in ('runProxyShadow(', 'proxyStores.countThermalSkip()'):
            for match in re.finditer(re.escape(call), self.detector):
                line_start = self.detector.rfind('\n', 0, match.start()) + 1
                line = self.detector[line_start:self.detector.index('\n', match.start())]
                if call.startswith('runProxyShadow(') and 'private func' in line:
                    continue
                self.assertIn('proxyShadow', line, line.strip())
        snapshot = function_body(self.detector, 'func snapshot(')
        block = snapshot[snapshot.index('if proxyShadow {'):]
        self.assertIn('proxyAttachRows(', block)
        # Nothing of the proxy reaches a mark, a mailbox or a placement.
        for name in ('publishClusterBoxes(', 'publishLiveBoxes('):
            self.assertNotIn('proxy', function_body(self.detector, 'func ' + name).lower(), name)

    def test_no_per_observation_rows_in_the_observation_log(self):
        run = function_body(self.detector, 'private func runProxyShadow(')
        self.assertNotIn('depthLog', run)
        self.assertNotIn('Log.append', run)

    def test_guard_detects_violations(self):
        self.assertTrue(FORBIDDEN.search('let b = frame.capturedImage'))
        self.assertTrue(FORBIDDEN.search('try data.write(to: url)'))
        self.assertTrue(FORBIDDEN.search('JSONSerialization.data(withJSONObject: rows)'))
        self.assertFalse(FORBIDDEN.search('let voxels = ContiguousArray<RoomProxyVoxel>()'))


if __name__ == '__main__':
    unittest.main()
