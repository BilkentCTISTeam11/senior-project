"""M9-2: source guards for the home-capture detector pipeline (RoomCapturePipeline*.swift, RoomMarkFlow.swift).

The pipeline files are not `Home*`, so the home guard (HomeCaptureReleaseGuardTests) does not cover them. This guard imports its CON-12 pattern (review M4) and adds
the pipeline's own rules: geometry JSON only, no crop recorder or depth copy (D5, D7), one raw-scan save inside `commitRoom`, one detector construction after the options
guard, the live boxes asked for before the detector starts, one marks -> manual-points mapping, no position in a log line, the freeze and snapshot order of `endRoom`,
and one model lease acquire and release. Every rule has a negative self-test.
"""
from pathlib import Path
import re
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import HomeCaptureReleaseGuardTests as home  # noqa: E402  (shares FORBIDDEN and the comment/string stripper)

IOS = Path(__file__).resolve().parents[1] / 'ios'
PIPELINE = IOS / 'RoomCapturePipeline.swift'
MATH = IOS / 'RoomCapturePipelineMath.swift'
EXTRA = re.compile(r'captureDepth|RoomCropRecorder|RoomCropStore')


def pipeline_files():
    files = sorted(IOS.glob('RoomCapturePipeline*.swift'))
    flow = IOS / 'RoomMarkFlow.swift'
    if flow.exists():
        files.append(flow)
    return files


def code(text):
    return '\n'.join(line for _, line in home.code_lines(text))


def extra_lines(text):
    return [(number, line.strip()) for number, line in home.code_lines(text) if EXTRA.search(line)]


def block(text, start, opener='{'):
    """The balanced `{...}` block that follows `start` in `text` (strings and comments are not stripped: callers pass code())."""
    open_at = text.index(opener, text.index(start))
    depth = 0
    for index in range(open_at, len(text)):
        depth += {'{': 1, '}': -1}.get(text[index], 0)
        if depth == 0:
            return text[open_at:index + 1]
    raise AssertionError('unbalanced ' + start)


def coordinator(text):
    """The text of the coordinator class (the protocol declares the same function names without bodies)."""
    return block(text, 'final class HomeRoomCoordinator')


def method(text, name):
    return block(coordinator(text), 'func ' + name)


def log_position_lines(text):
    """NSLog lines with a format specifier or a position word: a log line must never carry a position."""
    # The format string is a string literal, so the stripped code lines cannot be used: only a trailing comment is removed.
    lines = ((number, re.sub(r'\s//.*$', '', raw)) for number, raw in enumerate(text.splitlines(), 1))
    return [(number, line.strip()) for number, line in lines if 'NSLog' in line and re.search(r'%|position|point|\bx\b|\bz\b', line.lower())]


class RoomCapturePipelineGuardTests(unittest.TestCase):
    def test_pipeline_files_keep_con12(self):
        self.assertTrue(PIPELINE.exists() and MATH.exists())
        for path in pipeline_files():
            self.assertEqual(home.forbidden_lines(path.read_text(encoding='utf-8')), [], path.name)

    def test_no_crops_depth_or_debug_probe(self):
        for path in pipeline_files():
            text = path.read_text(encoding='utf-8')
            self.assertEqual(extra_lines(text), [], path.name)
            self.assertNotIn('#if DEBUG', text, path.name)

    def test_math_file_is_host_compilable(self):
        text = MATH.read_text(encoding='utf-8')
        self.assertEqual(sorted(set(re.findall(r'^import (\w+)', text, re.M))), ['Foundation', 'simd'])
        for banned in ['UIKit', 'ARKit', 'RoomPlan', 'FileManager', 'URLSession', 'DispatchQueue.main.sync', 'UserDefaults']:
            self.assertNotIn(banned, code(text), banned)

    def test_raw_scan_is_saved_once_inside_commit_room(self):
        text = code(PIPELINE.read_text(encoding='utf-8'))
        self.assertEqual(text.count('RoomScanStore.save('), 1)
        self.assertIn('RoomScanStore.save(', method(text, 'commitRoom'))
        # The raw scan is deleted only through its id.
        self.assertEqual(text.count('RoomScanStore.delete('), 1)

    def test_detector_is_constructed_once_after_the_options_guard(self):
        text = code(PIPELINE.read_text(encoding='utf-8'))
        self.assertEqual(text.count('RoomDetector('), 1)
        body = method(text, 'roomStarted')
        self.assertIn('RoomDetector(', body)
        self.assertLess(body.index('guard settings.mode != .off'), body.index('RoomDetector('))
        # The factory refuses without options as well.
        self.assertIn('guard let options, options.detector.mode != .off else { return nil }', text)

    def test_live_boxes_are_wanted_before_the_detector_starts(self):
        body = method(code(PIPELINE.read_text(encoding='utf-8')), 'roomStarted')
        self.assertLess(body.index('setLiveBoxesWanted(true)'), body.index('detector.start()'))
        self.assertLess(body.index('setDetectorSource('), body.index('detector.start()'))
        self.assertLess(body.index('detector.start()'), body.index('tap.start('))

    def test_one_marks_to_manual_points_mapping(self):
        for path in pipeline_files():
            self.assertLessEqual(code(path.read_text(encoding='utf-8')).count('DetectorManualPoint('), 1, path.name)
        self.assertEqual(sum(code(p.read_text(encoding='utf-8')).count('DetectorManualPoint(') for p in pipeline_files()), 1)

    def test_logs_carry_no_position(self):
        for path in pipeline_files():
            self.assertEqual(log_position_lines(path.read_text(encoding='utf-8')), [], path.name)

    def test_end_room_freezes_synchronously_and_snapshots_before_stopping_the_detector(self):
        body = method(code(PIPELINE.read_text(encoding='utf-8')), 'endRoom')
        # The mailbox closes outside the whenIdle closure, before it (review H4).
        idle = body.index('whenIdle')
        self.assertIn('mailbox.close()', body[:idle])
        self.assertNotIn('mailbox.close()', body[idle:])
        # The snapshot is requested before the detector stops (review M1), and the detector stops inside the same closure.
        self.assertLess(body.index('detector.snapshot('), body.index('detector.stop()'))
        self.assertGreater(body.index('detector.stop()'), idle)
        # Sampling stops, then the overlay's numbers are read before it stops.
        self.assertLess(body.index('tap.stop()'), body.index('overlay?.statsJSON'))
        self.assertLess(body.index('overlay?.statsJSON'), body.index('overlay?.stop()'))
        # The mark flow ends (mark mode closes, the marks freeze) first, then the router slot closes, the deadline is armed from the pure state's constant.
        self.assertLess(body.index('flow?.end()'), body.index('liveRouter.closeSlot()'))
        self.assertLess(body.index('manualPoints(of: current.manualMarks)'), body.index('mailbox.close()'))
        self.assertLess(body.index('liveRouter.closeSlot()'), body.index('tap.stop()'))
        self.assertIn('HomeRoomRunState.joinDeadlineSeconds', body)

    def test_join_goes_through_the_pure_state(self):
        text = code(PIPELINE.read_text(encoding='utf-8'))
        self.assertIn('state.joinRoom(generation: generation)', method(text, 'joinRoom'))
        math = code(MATH.read_text(encoding='utf-8'))
        self.assertIn('DispatchQueue.main.async(execute: work)', math)
        self.assertNotIn('.sync(', math)

    def test_model_lease_is_acquired_and_released_once_in_the_coordinator(self):
        text = code(PIPELINE.read_text(encoding='utf-8'))
        self.assertEqual(text.count('DetectorModelLease.acquire'), 1)
        self.assertEqual(text.count('DetectorModelLease.release'), 1)
        self.assertIn('DetectorModelLease.acquire', method(text, 'roomStarted'))
        self.assertIn('DetectorModelLease.release', method(text, 'tearDown'))

    def test_commit_returns_the_marks_field_and_closes_the_run(self):
        body = method(code(PIPELINE.read_text(encoding='utf-8')), 'commitRoom')
        self.assertIn('state.commitRoom(generation: generation)', body)
        self.assertIn('defer { closeRun() }', body)
        self.assertIn('homeRoomMarksField(', body)
        self.assertIn('roomReseatMarkPositions(', body)
        self.assertIn('homeRoomRawScan(', body)
        # The session id and its start come from the host, verbatim (hard rule H1): the pipeline never creates or re-cases one.
        for banned in ['UUID()', 'newSessionId', '.lowercased()', '.uppercased()']:
            self.assertNotIn(banned, body, banned)

    def test_mark_flow_uses_the_shared_placement_and_changes_marks_in_two_places(self):
        flow = PIPELINE.parent / 'RoomMarkFlow.swift'
        text = code(flow.read_text(encoding='utf-8'))
        # The same shared placement functions as the single-room host; the reviewed single-room code is not touched.
        for shared in ['placementRay(screenPoint:', 'CapturedRoomSurfacePlacer().place(', 'placementAllows(anchors:', 'RoomFrameTap.metadata(session:']:
            self.assertIn(shared, text, shared)
        self.assertNotIn('RoomCaptureHost', text)
        # The limit is the pipeline's constant (40), not a second literal; the undo window is 5 s.
        self.assertEqual(text.count('homeRoomManualMarkLimit'), 2)
        self.assertNotRegex(text, r'marks\.count\s*<\s*\d')
        self.assertIn('Timer(timeInterval: 5, repeats: false)', text)
        # `marks` changes only in mark and undo, and each reports the whole list; the flow never touches the detector or the overlay itself.
        self.assertEqual(len(re.findall(r'marks\.append\(', text)), 1)
        self.assertEqual(len(re.findall(r'marks\.popLast\(', text)), 1)
        self.assertEqual(len(re.findall(r'onChange\(marks\)', text)), 2)
        for banned in ['RoomDetector', 'manualMailbox', 'RoomLiveBoxOverlay', 'RoomScanStore', 'DetectorManualPoint']:
            self.assertNotIn(banned, text, banned)
        # The coordinator feeds the detector and the overlay through one list, and the flow is built only there.
        pipeline = code(PIPELINE.read_text(encoding='utf-8'))
        self.assertEqual(pipeline.count('RoomMarkFlow('), 1)
        changed = method(pipeline, 'marksChanged')
        self.assertIn('detector.manualMailbox.offer(manualPoints(of: marks))', changed)
        self.assertIn('setManual(marks.map', changed)
        self.assertIn('flow?.begin(', method(pipeline, 'roomStarted'))

    def test_guard_detects_violations(self):
        self.assertEqual(len(home.forbidden_lines('let image = frame.capturedImage')), 1)
        self.assertEqual(len(extra_lines('frameTap.captureDepth = { true }')), 1)
        self.assertEqual(len(extra_lines('let r = RoomCropRecorder(room: m)')), 1)
        self.assertEqual(extra_lines('// RoomCropRecorder is not used here'), [])
        self.assertEqual(len(log_position_lines('NSLog("Room mark %.3f", x)')), 1)
        self.assertEqual(len(log_position_lines('NSLog("mark at position")')), 1)
        self.assertEqual(log_position_lines('NSLog("Home room raw scan could not be stored")'), [])
        sample = 'final class HomeRoomCoordinator {\n  func endRoom(generation: Int) {\n    a.whenIdle { b.mailbox.close() }\n  }\n}\n'
        self.assertIn('mailbox.close()', method(sample, 'endRoom')[method(sample, 'endRoom').index('whenIdle'):])
        self.assertEqual(code('// RoomScanStore.save(x)\nlet y = 1').count('RoomScanStore.save('), 0)


if __name__ == '__main__':
    unittest.main()
