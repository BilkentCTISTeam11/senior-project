"""P3-2b: the home scanner ships in Release and keeps CON-12 (docs/tasks/mobile/P3-2-multi-room-capture.md §3.3, §8.1).

Source-level guard over the new production files:
- they are not DEBUG-only and never reference the DEBUG-only probe or structure serializer;
- no ARWorldMap, no CapturedRoomData export/encode/archive, no USDZ/mesh/texture export, no camera image or depth,
  and no Codable encoding of CapturedRoom or CapturedStructure (comments are ignored);
- the P3-2k preview box model (HomeCaptureMath.swift) is memory only: no file, RoomPlan or UIKit;
- the bridge registers the seven functions and both events outside `#if DEBUG`, with the input validation calls.
"""
from pathlib import Path
import re
import unittest

IOS = Path(__file__).resolve().parents[1] / 'ios'
HOME_FILES = ['HomeCaptureHost.swift', 'HomeCaptureMath.swift', 'HomeCaptureStore.swift']
FORBIDDEN = re.compile(
    r'ARWorldMap|getCurrentWorldMap|worldMap|NSKeyedArchiver|JSONEncoder|PropertyListEncoder|\.encode\(|'
    r'\bexport\(|USDZ|usdz|\.mesh\b|ARMeshAnchor|MeshResource|capturedImage|sceneDepth|smoothedSceneDepth|'
    r'CVPixelBuffer|CIImage|UIImage|jpegData|pngData|AVAssetWriter|ARFrame\b|texture|serializeStructure|'
    r'MultiRoomProbe|probe[A-Z]\w*\(')
BRIDGE_FUNCTIONS = ['startHomeCapture', 'listHomeCaptures', 'readHomeCaptureFile', 'writeHomeCaptureLedger',
                    'markHomeCaptureUploaded', 'deleteHomeCapture', 'deleteAllHomeCaptures']


def code_lines(text):
    """(line number, code) with // comments and string contents removed."""
    for number, raw in enumerate(text.splitlines(), 1):
        line = re.sub(r'"(?:\\.|[^"\\])*"', '""', raw)
        line = line.split('//', 1)[0]
        if line.strip():
            yield number, line


def forbidden_lines(text):
    return [(number, line.strip()) for number, line in code_lines(text) if FORBIDDEN.search(line)]


def debug_only_lines(text, names):
    """Lines naming any of `names` that sit inside a positive `#if DEBUG` branch."""
    stack, bad = [], []
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if line.startswith('#if '):
            condition = line[4:].split('//')[0]
            stack.append(bool(re.search(r'(?<![!\w])DEBUG\b', condition)))
            continue
        if line.startswith('#else') or line.startswith('#elseif'):
            if stack:
                stack[-1] = False
            continue
        if line.startswith('#endif'):
            if stack:
                stack.pop()
            continue
        if any(stack) and any(name in line for name in names):
            bad.append((number, line))
    return bad


class HomeCaptureReleaseGuardTests(unittest.TestCase):
    def test_new_files_are_production_code(self):
        for name in HOME_FILES:
            text = (IOS / name).read_text(encoding='utf-8')
            self.assertNotIn('#if DEBUG', text, name)
            self.assertEqual(debug_only_lines(text, ['HomeCapture', 'homeCapture']), [], name)

    def test_con12_nothing_but_geometry_json(self):
        for name in HOME_FILES:
            self.assertEqual(forbidden_lines((IOS / name).read_text(encoding='utf-8')), [], name)

    def test_captured_room_data_only_feeds_room_builder(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        uses = [line for _, line in code_lines(host) if 'CapturedRoomData' in line]
        self.assertTrue(uses)
        for line in uses:
            self.assertRegex(line, r'didEndWith data: CapturedRoomData|shouldPresent roomDataForProcessing: CapturedRoomData|'
                                   r'_ data: CapturedRoomData', line)
        self.assertIn('RoomBuilder(options: [.beautifyObjects]).capturedRoom(from: data)', host)
        # Geometry goes to disk only through the whitelisting serializer.
        self.assertIn('RoomCaptureSerializer.serialize(room', host)
        self.assertNotIn('.write(to:', host)

    def test_store_writes_are_protected_and_atomic(self):
        store = (IOS / 'HomeCaptureStore.swift').read_text(encoding='utf-8')
        writes = [line for _, line in code_lines(store) if '.write(to:' in line]
        self.assertEqual(len(writes), 1)
        # Privacy review P2 / spec §3.3: completeUntilFirstUserAuthentication on files and folders.
        self.assertIn('[.atomic, .completeFileProtectionUntilFirstUserAuthentication]', writes[0])
        self.assertIn('isExcludedFromBackup = true', store)
        self.assertEqual(store.count('FileProtectionType.completeUntilFirstUserAuthentication'), 2)
        self.assertNotRegex(store, r'FileProtectionType\.complete\]|\.completeFileProtection\]')
        # Retention runs in list and OnCreate only, never on a read (iOS review 7).
        read = store.split('func read(', 1)[1].split('\n  }\n', 1)[0]
        self.assertNotIn('prune', read)
        self.assertIn('applicationSupportDirectory', store)
        self.assertIn('14 * 24 * 60 * 60 * 1000', store)

    def test_bridge_is_registered_outside_debug_and_validates(self):
        module = (IOS / 'CapabilitiesModule.swift').read_text(encoding='utf-8')
        for name in BRIDGE_FUNCTIONS:
            self.assertIn(f'AsyncFunction("{name}")', module)
        self.assertEqual(debug_only_lines(module, BRIDGE_FUNCTIONS + ['HomeCapture', 'homeCapture']), [])
        self.assertIn('"onHomeCaptureRoom", "onHomeCaptureLayout"', module)
        for check in ['homeCaptureValidateOwner', 'homeCaptureSessionId', 'homeCaptureHomeName', 'homeCaptureIndex',
                      'permitsCapabilityEntry(activeOperation)', 'activeOperation = .homeCapture',
                      'self.homeCapture?.interrupt()', 'interruptForPurge(ownerKey: ownerKey', 'deleteAll(ownerKey, beforeEpochMs: beforeEpochMs)']:
            self.assertIn(check, module)
        utilities = (IOS / 'CaptureUtilities.swift').read_text(encoding='utf-8')
        self.assertEqual(debug_only_lines(utilities, ['homeCapture']), [])
        self.assertRegex(utilities, r'case room, ar, objectCapture, reconstruction, homeCapture')

    def test_preview_model_is_memory_only(self):
        # P3-2k K6/R10: the merged-preview box model lives in HomeCaptureMath.swift (Foundation + simd only, so the
        # standalone test compiles it); it never touches files, RoomPlan or UIKit.
        math = (IOS / 'HomeCaptureMath.swift').read_text(encoding='utf-8')
        code = '\n'.join(line for _, line in code_lines(math))
        self.assertIn('func homeCapturePreviewModel(', code)
        imports = sorted(set(re.findall(r'^import (\w+)', math, re.M)))
        self.assertEqual(imports, ['Foundation', 'simd'])
        for banned in ['FileManager', 'write(to:', '.write(', 'Data(', 'URL(', 'SceneKit', 'SCNScene', 'UserDefaults',
                       'Codable', 'Encodable', 'JSONEncoder']:
            self.assertNotIn(banned, code, banned)
        # The host only feeds it numbers and keeps the model in memory; it is released at teardown.
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        teardown = host.split('func tearDown()', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('previewModel = .empty', teardown)
        # R5: the durable end work comes before the preview phase is entered.
        finish = host.split('private func finishEnd()', 1)[1].split('\n  }\n', 1)[0]
        order = [finish.index(step) for step in ['store.endSession(', 'store.setActive(', '"onHomeCaptureLayout"',
                                                 '.endWorkDone(']]
        self.assertEqual(order, sorted(order))
        # The machine (endWorkDone -> complete/showPreview) closes; finishEnd itself must not.
        self.assertNotIn('machine.close()', finish)

    def test_preview_view_draws_numbers_only(self):
        # P3-2k K3/K4/R7: the SceneKit preview lives in the host (SceneKit only there), draws flat colours from the
        # in-memory model, never renders to an image or a file, and follows the accessibility and GPU rules.
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        self.assertIn('import SceneKit', host)
        self.assertNotIn('import SceneKit', (IOS / 'HomeCaptureMath.swift').read_text(encoding='utf-8'))
        panel = host.split('private final class HomeCapturePreviewPanel', 1)[1].split('\n}\n', 1)[0]
        code = '\n'.join(line for _, line in code_lines(panel))
        for banned in ['snapshot', 'UIImage', 'UIGraphics', 'CGImage', 'FileManager', 'write(', 'URL(', 'Data(',
                       'SCNScene(named', 'SCNScene(url', 'SCNSceneSource', 'write(to', 'MDLAsset', 'SCNTechnique',
                       'SCNProgram', 'shaderModifiers', 'UserDefaults']:
            self.assertNotIn(banned, code, banned)
        # Material contents are colours only.
        for line in code.splitlines():
            if '.contents' in line:
                self.assertRegex(line, r'diffuse\.contents = color$', line)
        for required in ['accessibilityElementsHidden = true', 'rendersContinuously = false', 'isPlaying = false',
                         'flattenedClone()', 'preferredFramesPerSecond', 'allowsCameraControl = true',
                         'isReduceMotionEnabled']:
            self.assertIn(required, code, required)
        self.assertIn('private static let previewEnabled = true', host)
        # Nothing in the host renders the screen or the scene to pixels.
        host_code = '\n'.join(line for _, line in code_lines(host))
        for banned in ['drawHierarchy', 'render(in:', 'SCNRenderer', '.snapshot', 'snapshotView']:
            self.assertNotIn(banned, host_code, banned)
        # The preview opens only in an active foreground scene, checked when the end work is done and again on show.
        self.assertIn('activationState == .foregroundActive', host_code)
        finish = host.split('private func finishEnd()', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('previewSceneActive', finish)
        show = host.split('private func showPreview()', 1)[1].split('\n  }\n', 1)[0]
        for required in ['UIScene.willDeactivateNotification', 'UIScene.didActivateNotification', '.screenChanged',
                         'argument: panel.continueButton', 'captureView.isHidden = true', '#selector(closePreview)',
                         'accessibilityViewIsModal = true']:
            self.assertIn(required, show, required)
        self.assertIn('guard previewSceneActive else', show.split('previewShown = true', 1)[0])
        self.assertIn('stopInertia()', code)
        # Background removes the SCNView before the machine completes; teardown releases it.
        background = host.split('private func backgrounded()', 1)[1].split('\n  }\n', 1)[0]
        self.assertLess(background.index('removePreviewPanel()'), background.index('perform(machine.handle('))
        teardown = host.split('func tearDown()', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('removePreviewPanel()', teardown)

    def test_guard_detects_violations(self):
        self.assertEqual(len(forbidden_lines('let map = try await session.getCurrentWorldMap()')), 1)
        self.assertEqual(len(forbidden_lines('let data = try JSONEncoder().encode(room)')), 1)
        self.assertEqual(len(forbidden_lines('try room.export(to: url)')), 1)
        self.assertEqual(len(forbidden_lines('let image = frame.capturedImage')), 1)
        self.assertEqual(forbidden_lines('// No ARWorldMap or USDZ is stored.'), [])
        self.assertEqual(forbidden_lines('status("USDZ")'), [])
        self.assertEqual(len(debug_only_lines('#if DEBUG\nstartHomeCapture\n#endif', ['startHomeCapture'])), 1)
        self.assertEqual(debug_only_lines('#if DEBUG\n#else\nstartHomeCapture\n#endif', ['startHomeCapture']), [])


if __name__ == '__main__':
    unittest.main()
