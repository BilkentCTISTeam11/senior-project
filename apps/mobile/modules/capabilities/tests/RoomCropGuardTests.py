"""M9-1b1 source guards for the object-crop sidecar (CON-12 test exception, single-room capture only)."""
from pathlib import Path
import re
import unittest

CAPABILITIES = Path(__file__).resolve().parents[1]
MOBILE = CAPABILITIES.parents[1]
IOS = CAPABILITIES / 'ios'
TOKENS = ('RoomCropRecorder', 'RoomCropStore', 'object-crops', 'RoomGen', 'RoomCropGen', 'DetectorClusterMailbox')
SKIP = {'node_modules', 'Pods', 'build', '.expo', 'DerivedData'}


def sources():
    for path in MOBILE.rglob('*'):
        if path.is_file() and not SKIP.intersection(path.parts) and path.suffix in {'.swift', '.ts', '.tsx', '.m', '.mm', '.h'}:
            yield path


def function_body(text, name):
    start = text.index('func ' + name)
    brace = text.index('{', start)
    depth = 0
    for index in range(brace, len(text)):
        depth += {'{': 1, '}': -1}.get(text[index], 0)
        if depth == 0:
            return text[brace:index + 1]
    raise AssertionError('unbalanced ' + name)


class RoomCropGuardTests(unittest.TestCase):
    def test_home_and_multi_room_files_never_reference_crops(self):
        # Guarantee 3: the home-capture ledger (Home*, MultiRoomProbe*) never picks up the recorder or its store.
        for path in sources():
            if path.name.startswith(('Home', 'MultiRoomProbe')):
                text = path.read_text(encoding='utf-8')
                for token in TOKENS:
                    self.assertNotIn(token, text, f'{token} in {path}')

    def test_recorder_is_only_constructed_by_the_single_room_host(self):
        users = sorted(p.name for p in sources() if 'RoomCropRecorder(' in p.read_text(encoding='utf-8'))
        self.assertEqual(users, ['RoomCaptureHost.swift'])
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(host.count('RoomCropRecorder('), 1)

    def test_flag_off_never_constructs_the_recorder(self):
        # Guarantee 4: construction sits after installDetector's `.off` guard; init and tap path create no directory.
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        body = function_body(host, 'installDetector(')
        self.assertLess(body.index('guard mode != .off else { return }'), body.index('RoomCropRecorder('))
        recorder = (IOS / 'RoomCropRecorder.swift').read_text(encoding='utf-8')
        self.assertNotIn('createDirectory', recorder)
        self.assertNotIn('writeTmp', function_body(recorder, 'commit('))
        init = recorder[recorder.index('  init(room:'):recorder.index('  deinit')]
        self.assertNotIn('RoomCropStore.write', init)
        store = (IOS / 'RoomCropStore.swift').read_text(encoding='utf-8')
        for name in ('stats(', 'removeScan(', 'removeOwner(', 'discard(', 'sweep(', 'register(session'):
            self.assertNotIn('makeDirectory', function_body(store, name), name)

    def test_teardown_discards_the_recorder(self):
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        body = function_body(host, 'tearDown(')
        self.assertIn('cropRecorder?.discard(); cropRecorder = nil', body)
        recorder = (IOS / 'RoomCropRecorder.swift').read_text(encoding='utf-8')
        self.assertIn('RoomCropStore.discard', function_body(recorder, 'discard('))

    def test_raw_scan_share_and_json_exclude_crops(self):
        # Guarantee 1: the share URL is only `<id>.json` under room-scans/; the raw-scan JSON gets no crop key.
        store = (IOS / 'RoomScanStore.swift').read_text(encoding='utf-8')
        self.assertIn('return try file(ownerKey, id: id).absoluteString', function_body(store, 'fileURL('))
        self.assertIn('folder.appendingPathComponent(id + ".json")', function_body(store, 'file('))
        self.assertIn('appendingPathComponent("room-scans"', store)
        self.assertNotIn('object-crops', store)
        crop_store = (IOS / 'RoomCropStore.swift').read_text(encoding='utf-8')
        self.assertIn('static let rootName = "object-crops"', crop_store)
        self.assertIn('static let tmpName = "object-crops-tmp"', crop_store)
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        complete = function_body(host, 'completeScan(')
        for line in complete.splitlines():
            if re.search(r'result\[', line):
                self.assertNotRegex(line.lower(), 'crop', line)
        # The commit runs after the JSON is written and is passed nothing but ids.
        self.assertLess(complete.index('RoomScanStore.save('), complete.index('cropRecorder?.commit('))

    def test_sidecar_follows_raw_scan_deletion(self):
        store = (IOS / 'RoomScanStore.swift').read_text(encoding='utf-8')
        self.assertIn('RoomCropStore.removeScan', function_body(store, 'delete('))
        delete_all = function_body(store, 'deleteAll(')
        self.assertIn('RoomCropStore.removeScan', delete_all)
        self.assertIn('RoomCropStore.removeOwner', delete_all)
        self.assertIn('RoomCropStore.sweep', function_body(store, 'pruneLocked('))
        # validateOwner(_:) keeps its signature and throwing behaviour (HomeCaptureStore calls it on p3-0).
        self.assertIn('static func validateOwner(_ ownerKey: String) throws {\n'
                      '    guard matches(ownerKey, "^[A-Za-z0-9_-]{1,64}$") else { throw RoomScanStoreError.invalidOwner }\n  }', store)

    def test_gen_views_stay_in_the_sidecar(self):
        # M9-1c2-a: GEN files are written only by the recorder through the crop store, never by raw-scan, share or serializer code.
        gen_tokens = ('writeTmpGen', 'RoomGenLedger', 'RoomGenView', 'gen-', 'g-\\(')
        allowed = {'RoomCropRecorder.swift', 'RoomCropStore.swift', 'RoomCropGen.swift', 'RoomCropReader.swift', 'RoomCropSelection.swift'}
        for path in IOS.glob('*.swift'):
            if path.name in allowed:
                continue
            text = path.read_text(encoding='utf-8')
            for token in gen_tokens:
                self.assertNotIn(token, text, f'{token} in {path.name}')
        recorder = (IOS / 'RoomCropRecorder.swift').read_text(encoding='utf-8')
        self.assertEqual(recorder.count('RoomCropStore.writeTmpGen'), 1)
        self.assertNotIn('createDirectory', (IOS / 'RoomCropGen.swift').read_text(encoding='utf-8'))
        store = (IOS / 'RoomCropStore.swift').read_text(encoding='utf-8')
        self.assertNotIn('makeDirectory', function_body(store, 'writeTmpGen(').replace('try makeDirectory(root, excludeFromBackup: true)', '').replace('try makeDirectory(folder)', ''))
        # Single-room only: the cluster mailbox is read by the recorder, which only the single-room host constructs.
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(host.count('clusters: consumer.clusterMailbox'), 1)
        # The raw-scan JSON gets no GEN key; only the mark's cluster id (a UUID) travels with the marks.
        complete = function_body(host, 'completeScan(')
        for line in complete.splitlines():
            if re.search(r'result\[', line):
                self.assertNotRegex(line, r'(?i)gen|cluster')

    def test_vote_board_and_replay_log_hold_no_depth_or_pixels(self):
        # M9-1d A4 / CON-12: the vote maths, its adapter and the detector's new raw-scan members hold numbers only.
        for name in ('RoomObjectVoteMath.swift', 'RoomObjectVote.swift'):
            text = (IOS / name).read_text(encoding='utf-8')
            for token in ('CVPixelBuffer', 'capturedImage', 'sceneDepth', 'smoothedSceneDepth', 'ARFrame', 'CIImage', 'UIImage', 'Data('):
                self.assertNotIn(token, text, f'{token} in {name}')
        detector = (IOS / 'RoomDetector.swift').read_text(encoding='utf-8')
        snapshot = function_body(detector, 'snapshot(')
        for token in ('capturedImage', 'depth' + 'Map', 'CVPixelBuffer', 'pixel'):
            self.assertNotIn(token, snapshot)
        # The vote board belongs to the single-room detector; the home-capture files never reference it.
        for path in sources():
            if path.name.startswith(('Home', 'MultiRoomProbe')):
                text = path.read_text(encoding='utf-8')
                for token in ('RoomObjectVote', 'RoomVoteScene', 'roomPlanVotes'):
                    self.assertNotIn(token, text, f'{token} in {path}')

    def test_depth_shadow_holds_numbers_only_and_stays_in_the_single_room_detector(self):
        # M9-1d B-shadow / CON-12: a depth map is copied to plain arrays by RoomDepthCopy.swift inside the frame sample and lives for one
        # consumer call; the shadow maths, the detector and the raw-scan block never see a buffer, and nothing is written to disk from it.
        math = (IOS / 'RoomDepthShadowMath.swift').read_text(encoding='utf-8')
        for token in ('CVPixelBuffer', 'capturedImage', 'sceneDepth', 'smoothedSceneDepth', 'ARFrame', 'CIImage', 'UIImage', 'Data(', 'FileManager', 'write('):
            self.assertNotIn(token, math, token)
        detector = (IOS / 'RoomDetector.swift').read_text(encoding='utf-8')
        for token in ('depth' + 'Map', 'confidence' + 'Map', 'sceneDepth', 'CVPixelBufferGetBaseAddress'):
            self.assertNotIn(token, detector, token)
        copy = (IOS / 'RoomDepthCopy.swift').read_text(encoding='utf-8')
        for token in ('FileManager', 'write(', 'Data(', 'JSONSerialization', 'CIImage', 'UIImage', 'NSLog', 'print('):
            self.assertNotIn(token, copy, token)
        users = sorted(p.name for p in IOS.glob('*.swift') if 'sceneDepth' in p.read_text(encoding='utf-8') or 'smoothedSceneDepth' in p.read_text(encoding='utf-8'))
        # The DEBUG probe only reads availability booleans. Merge with P3/LV: LevelProbeMath.swift (the LV level probe, owner-approved
        # depth channel B) names sceneDepth too; it must stay DEBUG-only as a whole file.
        # OC-12 S4 (plan rule 39 d, owner-approved 2026-11-26): the test-stack product depth capture stores raw depth maps for the
        # server fit. It is the one writer: its files go only through ProductDepthCaptureStore, which only the capture and the bridge use.
        self.assertEqual(users, ['LevelProbeMath.swift', 'ProductDepthCapture.swift', 'RoomFrameProbe.swift', 'RoomFrameTap.swift'])
        product = (IOS / 'ProductDepthCapture.swift').read_text(encoding='utf-8')
        for token in ('FileManager', 'NSLog', 'print(', 'os_log', 'Logger'):
            self.assertNotIn(token, product, token)
        store_users = sorted(p.name for p in IOS.glob('*.swift') if 'ProductDepthCaptureStore' in p.read_text(encoding='utf-8'))
        self.assertEqual(store_users, ['CapabilitiesModule.swift', 'ProductDepthCapture.swift', 'ProductDepthCaptureStore.swift'])
        # OC-12 S4R-2: the guided capture's maths stays pure (host-tested, no camera, file or UI framework); Vision's
        # foreground mask and the high-resolution still are used by the guided capture alone, one still at a time.
        maths = (IOS / 'ProductCaptureMath.swift').read_text(encoding='utf-8')
        for token in ('import ARKit', 'import UIKit', 'import Vision', 'FileManager', 'sceneDepth', 'print(', 'NSLog', 'Logger'):
            self.assertNotIn(token, maths, token)
        swift = {p.name: p.read_text(encoding='utf-8') for p in IOS.glob('*.swift')}
        # OC-12 §19: the test build's diagnostics file holds whitelisted numbers and words only (no image, depth, owner or
        # free text), and only the guided capture writes it.
        diagnostics = swift['ProductDepthDiagnostics.swift']
        for token in ('import ARKit', 'import UIKit', 'import Vision', 'CVPixelBuffer', 'sceneDepth', 'ownerKey', 'userId', 'print(', 'NSLog', 'os_log', 'Logger'):
            self.assertNotIn(token, diagnostics, token)
        self.assertEqual(sorted(n for n, t in swift.items() if 'ProductDepthDiagnostics(' in t or 'ProductDepthDiagnostics.standard' in t),
                         ['ProductDepthCapture.swift', 'ProductDepthDiagnostics.swift'])
        self.assertEqual(sorted(n for n, t in swift.items() if 'VNGenerateForegroundInstanceMaskRequest' in t), ['ProductDepthCapture.swift'])
        self.assertEqual(sorted(n for n, t in swift.items() if 'captureHighResolutionFrame' in t), ['ProductDepthCapture.swift'])
        self.assertEqual(product.count('session.captureHighResolutionFrame'), 1)
        self.assertIn('guard !capturing else', product)
        level = (IOS / 'LevelProbeMath.swift').read_text(encoding='utf-8').strip()
        self.assertTrue(level.startswith('#if DEBUG') and level.endswith('#endif'), 'LevelProbeMath.swift must be wrapped in #if DEBUG')
        tap = (IOS / 'RoomFrameTap.swift').read_text(encoding='utf-8')
        self.assertIn('if captureDepth, case .normal = frame.camera.trackingState {', tap)
        self.assertIn('var captureDepth: (() -> Bool)?', tap)
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(host.count('frameTap.captureDepth = {'), 1)
        self.assertLess(host.index('guard mode != .off else { return }'), host.index('frameTap.captureDepth = {'))
        complete = function_body(host, 'completeScan(')
        for line in complete.splitlines():
            if re.search(r'result\[', line):
                self.assertNotRegex(line.lower(), 'depth')
        for path in sources():
            if path.name.startswith(('Home', 'MultiRoomProbe')):
                text = path.read_text(encoding='utf-8')
                for token in ('RoomDepth', 'captureDepth', 'depthTracks'):
                    self.assertNotIn(token, text, f'{token} in {path}')
        snapshot = function_body(detector, 'snapshot(')
        for token in ('sceneDepth', 'RoomDepthMap'):
            self.assertNotIn(token, snapshot)


if __name__ == '__main__':
    unittest.main()
