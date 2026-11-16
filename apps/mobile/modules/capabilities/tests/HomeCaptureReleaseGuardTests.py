"""P3-2b: the home scanner ships in Release and keeps CON-12 (docs/tasks/mobile/P3-2-multi-room-capture.md §3.3, §8.1).

Source-level guard over the new production files:
- they are not DEBUG-only and never reference the DEBUG-only probe or structure serializer;
- no ARWorldMap, no CapturedRoomData export/encode/archive, no USDZ/mesh/texture export, no camera image or depth,
  and no Codable encoding of CapturedRoom or CapturedStructure (comments are ignored);
- the P3-2k preview box model (HomeCaptureMath.swift) is memory only: no file, RoomPlan or UIKit;
- the bridge registers the eight functions and both events outside `#if DEBUG`, with the input validation calls.

M9-2 (home detector pipeline): the host names only `HomeRoomPipeline`, `HomeRoomPipelineOptions`, `HomeRoomLiveRouter` and `homeRoomPipeline(` of the M9 pipeline, uses
the pipeline only as `pipeline?.` and the router only as `liveRouter?.`, ends the room before it stops the session, joins before it saves (the build task ends inside
the join closure), and writes the `marks` field in the one room-file write after the commit.
"""
from pathlib import Path
import re
import unittest

IOS = Path(__file__).resolve().parents[1] / 'ios'
HOME_FILES = sorted(path.name for path in IOS.glob('Home*.swift'))
FORBIDDEN = re.compile(
    r'ARWorldMap|getCurrentWorldMap|worldMap|NSKeyedArchiver|JSONEncoder|PropertyListEncoder|\.encode\(|'
    r'\bexport\(|USDZ|usdz|\.mesh\b|ARMeshAnchor|MeshResource|capturedImage|sceneDepth|smoothedSceneDepth|'
    r'CVPixelBuffer|CIImage|UIImage|jpegData|pngData|AVAssetWriter|ARFrame\b|texture|serializeStructure|'
    r'MultiRoomProbe|probe[A-Z]\w*\(')
BRIDGE_FUNCTIONS = ['startHomeCapture', 'listHomeCaptures', 'readHomeCaptureFile', 'writeHomeCaptureLedger',
                    'markHomeCaptureUploaded', 'deleteHomeCapture', 'deleteAllHomeCaptures', 'stripHomeCaptureDetector']


def code_lines(text):
    """(line number, code) with // comments and string contents removed."""
    for number, raw in enumerate(text.splitlines(), 1):
        line = re.sub(r'"(?:\\.|[^"\\])*"', '""', raw)
        line = line.split('//', 1)[0]
        if line.strip():
            yield number, line


def forbidden_lines(text):
    return [(number, line.strip()) for number, line in code_lines(text) if FORBIDDEN.search(line)]


# M9-2: what a Home* file may know of the M9 detector pipeline. The store keeps its pre-existing owner validation through RoomScanStore.
PIPELINE_TOKENS = re.compile(r'RoomDetector|RoomFrameTap|RoomLiveBox|RoomScanStore|RoomMark|LiveRoomMailbox|DetectorManualPoint')
ALLOWED_PIPELINE_NAMES = {'HomeRoomPipeline', 'HomeRoomPipelineOptions', 'HomeRoomLiveRouter', 'homeRoomPipeline'}


def pipeline_token_lines(text, allow_scan_store=False):
    pattern = re.compile(PIPELINE_TOKENS.pattern.replace('|RoomScanStore', '')) if allow_scan_store else PIPELINE_TOKENS
    return [(number, line.strip()) for number, line in code_lines(text) if pattern.search(line)]


def pipeline_names(text):
    return sorted({name for _, line in code_lines(text) for name in re.findall(r'\b[Hh]omeRoom\w*', line)})


def unchained_uses(text, name):
    """Uses of `name` that are neither `name?.` nor its declaration or its one assignment in init."""
    bad = []
    for number, line in code_lines(text):
        if not re.search(r'(?<![\w.])' + name + r'\b(?!\?\.)', line):
            continue
        if re.search(r'^\s*(private )?(nonisolated )?(var|let) ' + name + r'\b', line) or re.search(r'^\s*' + name + r' = made', line):
            continue
        bad.append((number, line.strip()))
    return bad


def block_after(text, start):
    """The balanced `{...}` block that follows `start`."""
    open_at = text.index('{', text.index(start))
    depth = 0
    for index in range(open_at, len(text)):
        depth += {'{': 1, '}': -1}.get(text[index], 0)
        if depth == 0:
            return text[open_at:index + 1]
    raise AssertionError('unbalanced ' + start)


def case_body(text, case):
    """The statements of one `case ...:` of the action switch, up to the next `case .`."""
    start = text.index(case)
    end = text.index('\n      case .', start + len(case))
    return text[start:end]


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
        # M9-2: the strip validates its inputs, never interrupts the host, and always runs both strips.
        strip = module.split('AsyncFunction("stripHomeCaptureDetector")', 1)[1].split('\n    }\n', 1)[0]
        for check in ['homeCaptureValidateOwner(ownerKey)', 'beforeEpochMs.isFinite', 'store.stripDetections(ownerKey, beforeEpochMs: beforeEpochMs)',
                      'RoomScanStore.stripHomeSessions(ownerKey, beforeEpochMs: beforeEpochMs)', 'HomeCaptureStoreError.storage']:
            self.assertIn(check, strip)
        self.assertNotIn('interrupt', strip)
        self.assertNotIn('runOnQueue', module.split('AsyncFunction("stripHomeCaptureDetector")', 1)[1].split('AsyncFunction("ensureDetectorModel")', 1)[0])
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

    def test_host_names_only_the_pipeline_surface(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(pipeline_token_lines(host), [])
        self.assertEqual(pipeline_names(host), sorted(ALLOWED_PIPELINE_NAMES))
        for name in HOME_FILES:
            if name != 'HomeCaptureHost.swift':
                text = (IOS / name).read_text(encoding='utf-8')
                self.assertEqual(pipeline_token_lines(text, allow_scan_store=True), [], name)
                self.assertEqual(pipeline_names(text), [], name)

    def test_pipeline_and_router_are_used_through_optional_chaining_only(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(unchained_uses(host, 'pipeline'), [])
        self.assertEqual(unchained_uses(host, 'liveRouter'), [])
        self.assertIn('private nonisolated let liveRouter: HomeRoomLiveRouter?', host)
        # The @MainActor existential is never stored nonisolated.
        self.assertNotRegex(host, r'nonisolated[^\n]*HomeRoomPipeline\b')
        self.assertIn('nonisolated func captureSession(_ session: RoomCaptureSession, didUpdate room: CapturedRoom)', host)
        self.assertIn('liveRouter?.offer(room)', host)

    def test_session_stops_after_the_room_ends_and_starts_the_run_at_did_start(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        stop = case_body(host, 'case .stopSession:')
        self.assertLess(stop.index('pipeline?.endRoom(generation: machine.roomGeneration)'), stop.index('stop(pauseARSession: false)'))
        started = host.split('nonisolated func captureSession(_ session: RoomCaptureSession, didStartWith', 1)[1].split('\n  }\n', 1)[0]
        self.assertLess(started.index('.handle(.didStart)'), started.index('if self.machine.phase == .scanning {'))
        self.assertLess(started.index('if self.machine.phase == .scanning {'), started.index('pipeline?.roomStarted('))

    def test_join_precedes_the_save_and_the_build_task_ends_inside_it(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        built = host.split('private func roomBuilt(', 1)[1].split('\n  private func completeBuilt', 1)[0]
        join = block_after(built, 'pipeline?.joinRoom(')
        statements = [line.strip() for line in join.splitlines()[1:] if line.strip()]
        self.assertTrue(statements[0].startswith('defer {') and 'task.end()' in statements[0], statements[0])
        self.assertEqual(statements[1], 'guard let self, self.machine.phase == .building else { return }')
        self.assertIn('self.completeBuilt(room, duration: duration)', join)
        # The detached build closure hands the task to roomBuilt and does not end it after the call (only when the host is gone).
        build = host.split('Task.detached(priority: .userInitiated) { [weak self] in\n      let result: HomeCaptureBuild<CapturedRoom>', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('self.roomBuilt(result, duration: duration, task: task)', build)
        self.assertEqual([line.strip() for line in build.splitlines() if 'task.end()' in line], ['guard let self else { task.end(); return }'])
        # Without a pipeline the save is immediate, as before, and the task still ends.
        self.assertIn('guard hasPipeline else {', built)
        self.assertIn('self?.buildTask = nil', join)

    def test_save_room_commits_after_its_refusals_and_writes_marks_once(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        save = host.split('private func saveRoom(', 1)[1].split('\n  }\n', 1)[0]
        self.assertEqual(save.count('store.writeRoom('), 1)
        order = [save.index(step) for step in ['TOO_MANY_ROOMS', 'JSONSerialization.isValidJSONObject(scan)', 'pipeline?.commitRoom(', 'file["marks"] = marks', 'store.writeRoom(']]
        self.assertEqual(order, sorted(order))
        self.assertIn('pipeline?.commitFailed(index: index)', save.split('store.writeRoom(', 1)[1])
        # The capture key is created once, before the commit, and the session id is only read.
        self.assertEqual(save.count('UUID()'), 1)
        self.assertLess(save.index('UUID()'), save.index('pipeline?.commitRoom('))

    def test_discard_remove_and_teardown_hooks(self):
        host = (IOS / 'HomeCaptureHost.swift').read_text(encoding='utf-8')
        self.assertIn('pipeline?.discardRoom(', case_body(host, 'case .roomLost(let code):'))
        built = host.split('private func roomBuilt(', 1)[1].split('\n  private func completeBuilt', 1)[0]
        self.assertIn('pipeline?.discardRoom(', built.split('case .success', 1)[0])
        perform_end = host.split('private func performEnd(', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('pipeline?.discardRoom(', perform_end)
        interrupt = host.split('func interrupt() {', 1)[1].split('\n  }\n', 1)[0]
        self.assertIn('pipeline?.discardRoom(', interrupt)
        remove = host.split('private func removeLastRoom()', 1)[1].split('\n  }\n', 1)[0]
        self.assertLess(remove.index('try store.markRemoved('), remove.index('pipeline?.roomRemoved(index: index)'))
        teardown = host.split('func tearDown() {', 1)[1].split('\n  }\n', 1)[0]
        self.assertLess(teardown.index('pipeline?.tearDown()'), teardown.index('captureView.captureSession.stop()'))
        self.assertIn('buildTask?.end(); buildTask = nil', teardown)

    def test_pipeline_guard_helpers_detect_violations(self):
        self.assertEqual(len(pipeline_token_lines('let d = RoomDetector(mode: m)')), 1)
        self.assertEqual(len(pipeline_token_lines('let k: [RoomMarkKey] = []')), 1)
        self.assertEqual(len(pipeline_token_lines('try RoomScanStore.validateOwner(x)')), 1)
        self.assertEqual(pipeline_token_lines('try RoomScanStore.validateOwner(x)', allow_scan_store=True), [])
        self.assertEqual(pipeline_token_lines('// RoomDetector is not named here'), [])
        self.assertEqual(pipeline_names('let p: HomeRoomPipeline? = homeRoomPipeline(options: o)\nlet q: HomeRoomCoordinator'), ['HomeRoomCoordinator', 'HomeRoomPipeline', 'homeRoomPipeline'])
        self.assertEqual(len(unchained_uses('if let pipeline { pipeline.joinRoom() }', 'pipeline')), 1)
        self.assertEqual(unchained_uses('pipeline?.endRoom(generation: 1)\nprivate var pipeline: HomeRoomPipeline?\n    pipeline = made', 'pipeline'), [])
        self.assertEqual(len(unchained_uses('let x = pipeline', 'pipeline')), 1)
        self.assertEqual(unchained_uses('hasPipeline = made != nil\npipelineOptions: o', 'pipeline'), [])
        text = 'case .stopSession:\n  a()\n      case .next:\n  b()'
        self.assertEqual(case_body(text, 'case .stopSession:'), 'case .stopSession:\n  a()')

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
