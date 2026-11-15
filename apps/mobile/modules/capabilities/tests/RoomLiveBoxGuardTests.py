"""M9-6: the live 3D box overlay reads the camera pose only and stores nothing (CON-12 and the consent texts are unaffected).

Source-level guard like RoomCropGuardTests.py. RoomLiveBoxMath.swift (pure maths) and RoomLiveBoxOverlay.swift (the view) must not touch pixels, depth,
screenshots, files, JSON serialisation or the network, must not use layer shadows (offscreen passes at 30 Hz, review H4), and may log only inside `#if DEBUG`.
The maths file stays host-compilable: no UIKit, ARKit or RoomPlan. The DEBUG-only 2D `RoomDetectorOverlay` stays wrapped in `#if DEBUG`.
"""
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import MultiRoomProbeReleaseGuardTests as base  # noqa: E402  (shares the #if DEBUG stack walker)

IOS = Path(__file__).resolve().parents[1] / 'ios'
LIVE_FILES = ['RoomLiveBoxMath.swift', 'RoomLiveBoxOverlay.swift']
FORBIDDEN = re.compile(
    r'capturedImage|CVPixelBuffer|sceneDepth|smoothedSceneDepth|UIGraphicsImageRenderer|drawHierarchy|snapshotView|layer\.render|'
    r'JSONSerialization|FileManager|URLSession|shadowOpacity|shadowRadius|shadowOffset|shadowPath|'
    r'UserDefaults|write\(to:|NSKeyedArchiver|UIPasteboard|CIImage|segmentationBuffer|estimatedDepthData|\.snapshot\(')


def code_lines(text):
    """Source lines without `//` comments (a forbidden word may appear in a comment explaining the rule)."""
    return [(number, re.sub(r'//.*$', '', line)) for number, line in enumerate(text.splitlines(), 1)]


def forbidden_lines(text):
    return [(number, line.strip()) for number, line in code_lines(text) if FORBIDDEN.search(line)]


def unguarded_logs(text):
    saved = base.PROBE_REFERENCE
    base.PROBE_REFERENCE = re.compile(r'\bNSLog\b|\bprint\(|\bos_log\b|\bLogger\b')
    try:
        return base.unguarded_probe_lines('\n'.join(line for _, line in code_lines(text)))
    finally:
        base.PROBE_REFERENCE = saved


def unguarded_class(text, name):
    """Declarations of `name` outside an active positive `#if DEBUG` branch (an `#else` branch does not count)."""
    saved = base.PROBE_REFERENCE
    base.PROBE_REFERENCE = re.compile(r'\bclass ' + name + r'\b')
    try:
        return base.unguarded_probe_lines(text)
    finally:
        base.PROBE_REFERENCE = saved


class RoomLiveBoxGuardTests(unittest.TestCase):
    def test_live_files_never_touch_pixels_depth_files_or_the_network(self):
        for name in LIVE_FILES:
            self.assertEqual(forbidden_lines((IOS / name).read_text(encoding='utf-8')), [], name)

    def test_logging_only_inside_debug(self):
        for name in LIVE_FILES:
            self.assertEqual(unguarded_logs((IOS / name).read_text(encoding='utf-8')), [], name)

    def test_maths_file_has_no_platform_imports(self):
        text = '\n'.join(line for _, line in code_lines((IOS / 'RoomLiveBoxMath.swift').read_text(encoding='utf-8')))
        self.assertEqual(re.findall(r'^import\s+(\w+)', text, re.M), ['Foundation', 'CoreGraphics', 'simd'])
        self.assertIsNone(re.search(r'\b(UIKit|ARKit|ProcessInfo|UIAccessibility|CADisplayLink|CACurrentMediaTime)\b', text))

    def test_overlay_reads_only_camera_pose(self):
        text = (IOS / 'RoomLiveBoxOverlay.swift').read_text(encoding='utf-8')
        self.assertIn('RoomFrameTap.metadata(frame:', text)
        self.assertIn('autoreleasepool', text)
        self.assertIn('isUserInteractionEnabled = false', text)
        self.assertIn('accessibilityElementsHidden = true', text)
        self.assertNotIn('captureSession.arSession.delegate', text)

    def test_2d_debug_overlay_stays_debug_only(self):
        text = (IOS / 'RoomDetector.swift').read_text(encoding='utf-8')
        self.assertEqual(len(re.findall(r'^final class RoomDetectorOverlay', text, re.M)), 1)
        self.assertEqual(unguarded_class(text, 'RoomDetectorOverlay'), [])

    def test_guard_detects_violations(self):
        self.assertEqual(len(forbidden_lines('let b = frame.capturedImage')), 1)
        for token in ('UserDefaults.standard.set(1, forKey: "k")', 'try data.write(to: url)', 'NSKeyedArchiver.archivedData(withRootObject: x)',
                      'UIPasteboard.general.string = "x"', 'let i = CIImage(cvPixelBuffer: b)', 'frame.segmentationBuffer', 'frame.estimatedDepthData',
                      'view.snapshot(of: nil)'):
            self.assertEqual(len(forbidden_lines(token)), 1, token)
        self.assertEqual(len(unguarded_class('#if DEBUG\n#else\nfinal class RoomDetectorOverlay: UIView {\n#endif', 'RoomDetectorOverlay')), 1)
        self.assertEqual(len(unguarded_class('final class RoomDetectorOverlay: UIView {', 'RoomDetectorOverlay')), 1)
        self.assertEqual(unguarded_class('#if DEBUG\nfinal class RoomDetectorOverlay: UIView {\n#endif', 'RoomDetectorOverlay'), [])

    def test_host_feeds_the_live_plan_the_snapshots_manual_points(self):
        text = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(len(re.findall(r'DetectorManualPoint\(', text)), 1, 'one mapping from marks to manual points')
        self.assertIn('detector?.manualMailbox.offer(manualPoints())', text)
        self.assertIn('detectorManualPoints = manualPoints()', text)
        # updateMarkCount runs after every mark and every undo, the only places `marks` changes while scanning.
        self.assertEqual(len(re.findall(r'marks\.(append|popLast)', text.split('private func reseatMarks')[0])), 2)
        self.assertEqual(len(re.findall(r'(?<!func )updateMarkCount\(\)', text)), 2)

    def test_review_two_details(self):
        overlay = (IOS / 'RoomLiveBoxOverlay.swift').read_text(encoding='utf-8')
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertIn('guard let target else { link.invalidate(); return }', overlay)
        self.assertIn('insertSublayer(layers.container, at: 0)', overlay)
        self.assertNotIn('masksToBounds', overlay)
        self.assertIn('hasGeneration', overlay)
        self.assertRegex(host, r'if !coordinator\.animate\(alongsideTransition: nil, completion:.*\) \{ liveOverlay\?\.setTransitioning\(false\) \}')
        # The DEBUG crosshair is DEBUG-only.
        self.assertEqual(unguarded_class('', 'x'), [])
        lines = overlay.splitlines()
        depth, bad = 0, []
        for number, line in enumerate(lines, 1):
            stripped = line.strip()
            if stripped.startswith('#if DEBUG'):
                depth += 1
            elif stripped.startswith('#endif') and depth:
                depth -= 1
            elif 'debugCross' in stripped and not depth:
                bad.append(number)
        self.assertEqual(bad, [])

    def test_overlay_resets_the_tracker_for_each_detector(self):
        text = (IOS / 'RoomLiveBoxOverlay.swift').read_text(encoding='utf-8')
        body = text[text.index('func setDetectorSource'):text.index('/// The host')]
        self.assertIn('tracker.reset()', body)


if __name__ == '__main__':
    unittest.main()
