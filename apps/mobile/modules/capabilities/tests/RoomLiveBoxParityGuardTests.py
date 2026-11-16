"""M9-6: the live outside-room rule mirrors normalizeCapture.ts / packages/scene-schema/src/detectedSizes.ts (moved out of markDefaults.ts); the mirrored constants must not drift.

`roomLiveJSOutsideXZ` (RoomLiveBoxMath.swift) rebuilds the pose JS tests for `DETECTED_OUTSIDE_MAX` after the floor-item wall snap, which needs the depth
`detectedMarkSize` gives each key. This test parses the TypeScript tables and the Swift mirrors and compares them (host Swift tests cannot read TypeScript).
"""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[5]
SWIFT = (ROOT / 'apps/mobile/modules/capabilities/ios/RoomLiveBoxMath.swift').read_text(encoding='utf-8')
DETECTOR_MATH = (ROOT / 'apps/mobile/modules/capabilities/ios/RoomDetectorMath.swift').read_text(encoding='utf-8')
DEFAULTS = (ROOT / 'packages/scene-schema/src/detectedSizes.ts').read_text(encoding='utf-8')
NORMALIZE = (ROOT / 'apps/mobile/src/capture/normalizeCapture.ts').read_text(encoding='utf-8')


def block(text, start, end='};'):
    begin = text.index(start)
    return text[begin:text.index(end, begin + len(start))]


def ts_detected_depths():
    body = block(DEFAULTS, 'const DETECTED_SIZES')
    depths, key = {}, None
    for match in re.finditer(r"'([a-z_.]+)': \{|\b(ANY|WALL|FLOOR|CEILING|SURFACE): \{\s*size: \[([\d.]+), ([\d.]+), ([\d.]+)\]", body):
        if match.group(1):
            key = match.group(1)
        else:
            depths.setdefault(key, {})[match.group(2)] = float(match.group(4))
    return depths


def ts_mark_depths():
    body = block(DEFAULTS, 'const sizes: Record')
    return {k: float(b) for k, _, b, _ in re.findall(r"'([a-z_.]+)': \[([\d.]+), ([\d.]+), ([\d.]+)\]", body)}


def ts_generic_depths():
    body = block(DEFAULTS, 'const generic: Record')
    return {k: float(b) for k, _, b, _ in re.findall(r"(\w+): \[([\d.]+), ([\d.]+), ([\d.]+)\]", body)}


def swift_dict(name):
    return block(SWIFT, 'let ' + name, ']\n') if name != 'roomLiveJSGenericDepth' else block(SWIFT, 'let ' + name, '\n')


def swift_detected_depths():
    body = block(SWIFT, 'let roomLiveJSDetectedDepth', ']]\n') + ']]'
    return {key: {anchor: float(v) for anchor, v in re.findall(r'"(\w+)": ([\d.]+)', rows)}
            for key, rows in re.findall(r'"([a-z_.]+)": \[([^\]]*)\]', body)}


def swift_mark_depths():
    body = block(SWIFT, 'let roomLiveJSMarkDepth', ']\n')
    return {k: float(v) for k, v in re.findall(r'"([a-z_.]+)": ([\d.]+)', body)}


def swift_generic_depths():
    body = block(SWIFT, 'let roomLiveJSGenericDepth', '\n')
    return {k: float(v) for k, v in re.findall(r'"(\w+)": ([\d.]+)', body)}


class RoomLiveBoxParityGuardTests(unittest.TestCase):
    def test_detected_size_depths_match(self):
        self.assertEqual(swift_detected_depths(), ts_detected_depths())

    def test_mark_size_depths_match(self):
        self.assertEqual(swift_mark_depths(), ts_mark_depths())

    def test_generic_depths_match(self):
        self.assertEqual(swift_generic_depths(), ts_generic_depths())

    def test_flat_keys_match(self):
        ts = set(re.findall(r"'([a-z_.]+)'", block(DEFAULTS, 'FLAT_DETECTED_KEYS: readonly string[] =', ']')))
        swift = set(re.findall(r'"([a-z_.]+)"', block(DETECTOR_MATH, 'let detectorFlatKeys', ']')))
        self.assertEqual(swift, ts)

    def test_outside_max_and_wall_snap_constants(self):
        self.assertIn('DETECTED_OUTSIDE_MAX = 0.5', NORMALIZE)
        self.assertIn('let detectorLiveOutsideMax: Float = 0.5', SWIFT)
        # The floor-item snap `distance <= 0.3 + size.depth / 2 + 1e-6` and the ceiling one `nearest.distance <= 0.3 + 1e-6`.
        self.assertIn('distance <= 0.3 + size.depth / 2 + 1e-6', NORMALIZE)
        self.assertIn('nearest.distance <= 0.3 + 1e-6', NORMALIZE)
        self.assertIn('distance <= 0.3 + depth / 2 + 1e-6', SWIFT)
        self.assertIn('distance <= 0.3 + 1e-6', SWIFT)

    def test_parsers_see_the_tables(self):
        # A parser that silently found nothing would make the comparisons above vacuous.
        self.assertGreaterEqual(len(ts_detected_depths()), 8)
        self.assertGreaterEqual(len(ts_mark_depths()), 6)
        self.assertEqual(set(ts_generic_depths()), {'FLOOR', 'WALL', 'CEILING', 'SURFACE'})
        self.assertGreaterEqual(len(swift_detected_depths()), 8)


if __name__ == '__main__':
    unittest.main()
