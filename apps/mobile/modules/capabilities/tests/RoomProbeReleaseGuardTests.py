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
PROBE_FILES = ['RoomFrameProbe.swift', 'LevelProbeMath.swift', 'LevelGridMath.swift', 'LevelExtractor.swift']
SYMBOLS = re.compile(
    r'snapshotMesh|depthProbe|DepthHistogram|customSessionMesh|ProbeConsumer|RoomProbeSetup|copyDepth|probeAsync|'
    r'MeshAccumulator|DepthAccumulator|DepthFrameCopy|MeshAnchorCopy|LevelHistogram|levelCopyPaddedRows|capturePhysFootprint|injectsSession|recordAnchors|rerunIfReady|WeakSession|'
    # LV-1 (LevelGridMath.swift and the level setups of the probe)
    r'LevelGrid|WallStore|LevelRigid2D|LevelWall|LevelWallOpening|LevelFit|LevelRegistration|levelRegister|levelFit|'
    r'levelCellKey|levelAngularSpeedDegPerSec|levelAssemble|levelWalls|LevelSurfaceInput|LevelBuildInput|'
    r'levelScanResultForStorage|levelBridgeCopy|LevelInterruptionTracker|buildLevel|releaseLevel|levelEnabled|'
    r'recordRestart|level2|level3|level4|probe\.level|levelGrid|'
    # LV-1c (mixed cells and the slope class; spec LV-1c §2.3): output keys and the new functions/types, all real names.
    r'mixedUp|mixedDown|slopeSamples|mixedCells|slopeCells|slopeSamplesRefused|gridSectionsDropped|levelModeSplit|levelClassify|'
    r'LevelSurfaceClass|LevelSlopeRecord|addSlopeSample|'
    # The constants are covered too (the symbol scan matches any identifier text): levelSplitMadMm, levelSlopeMinSamples, ...
    r'levelSplit[A-Za-z]*|levelSlope[A-Za-z]*|'
    # LV-2b (LevelExtractor.swift and its glue in LevelGridMath.swift): the floor extractor, its types and constants, and the `architecture` block.
    r'LevelFloor[A-Za-z]*|levelFloor[A-Za-z]*|levelArchitecture[A-Za-z]*|LevelAssembled|levelAssembleFull|floorCells|architectureBlock|levelPlacementRoom')
# Distinctive LV-1c strings: they must be in the DEBUG-only probe files and in no other iOS source.
LV2B_NAMES = ['levelFloorExtract', 'LevelFloorInput', 'LevelFloorK', 'levelFloorAlignmentGate', 'levelFloorChooseAlignment', 'levelArchitecture',
              'levelAssembleFull', 'floorCells', 'levelFloorObjects', 'levelArchitectureBlock', 'architectureBlock', 'levelPlacementRoom', 'levelFloorLargestPolygon']
LV1C_NAMES = ['mixedUp', 'mixedDown', 'mixedCells', 'slopeCells', 'slopeSamples', 'slopeSamplesRefused', 'gridSectionsDropped',
              'tiltDeciDeg', 'levelModeSplit', 'levelClassify', 'addSlopeSample']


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

    def test_level_grid_math_logs_nothing(self):
        # CON-12 exception: grid and wall-store values must never reach the log.
        text = (IOS / 'LevelGridMath.swift').read_text(encoding='utf-8')
        self.assertIsNone(re.search(r'\b(NSLog|print|debugPrint|dump|os_log|Logger)\s*\(', text))
        probe = (IOS / 'RoomFrameProbe.swift').read_text(encoding='utf-8')
        for line in probe.splitlines():
            if re.search(r'\bNSLog\b|\bprint\(', line):
                self.assertIsNone(re.search(r'level|grid|wall', line, re.I), line)

    def test_level_output_key_stays_in_probe(self):
        # "level" is only added to the probe dictionary inside the debug-only RoomFrameProbe.swift.
        probe = (IOS / 'RoomFrameProbe.swift').read_text(encoding='utf-8')
        self.assertIn('value["level"]', probe)
        for path in sorted(IOS.glob('*.swift')):
            if path.name not in PROBE_FILES:
                self.assertNotIn('["level"]', path.read_text(encoding='utf-8'), path.name)

    def test_lv1c_names_live_only_in_the_debug_probe_files(self):
        probe_text = (IOS / 'LevelGridMath.swift').read_text(encoding='utf-8')
        for name in LV1C_NAMES:
            self.assertIn(name, probe_text, name)
        for path in sorted(IOS.glob('*.swift')):
            if path.name in PROBE_FILES:
                continue
            text = path.read_text(encoding='utf-8')
            for name in LV1C_NAMES:
                self.assertNotIn(name, text, f'{name} in {path.name}')

    def test_lv2b_extractor_is_debug_only(self):
        # LV-2b: the floor extractor is a whole-file DEBUG file (PROBE_FILES); its names appear in no other source, except the DEBUG-only glue and the probe
        # that calls it (all inside the PROBE_FILES). The block reaches `result["architecture"]` only through DEBUG lines of RoomCaptureHost.
        extractor = (IOS / 'LevelExtractor.swift').read_text(encoding='utf-8')
        self.assertIsNone(re.search(r'\b(NSLog|print|debugPrint|dump|os_log|Logger)\s*\(', extractor), 'the extractor logs nothing')
        self.assertNotIn('import simd', extractor)      # Foundation only
        self.assertNotIn('import ARKit', extractor)
        for name in LV2B_NAMES:
            self.assertTrue(any(name in (IOS / f).read_text(encoding='utf-8') for f in PROBE_FILES), name)
        for path in sorted(IOS.glob('*.swift')):
            if path.name in PROBE_FILES or path.name == 'RoomCaptureHost.swift':
                continue
            text = path.read_text(encoding='utf-8')
            for name in LV2B_NAMES:
                self.assertNotIn(name, text, f'{name} in {path.name}')
            self.assertNotIn('["architecture"]', text, path.name)
        host = (IOS / 'RoomCaptureHost.swift').read_text(encoding='utf-8')
        self.assertEqual(len(re.findall(r'architectureBlock', host)), 1)
        self.assertEqual(len(re.findall(r'\["architecture"\]', host)), 1)
        self.assertEqual(unguarded(host), [])           # both lines sit inside the active `#if DEBUG` branch
        probe = (IOS / 'RoomFrameProbe.swift').read_text(encoding='utf-8')
        self.assertNotIn('value["architecture"]', probe)    # not under `probe`: the top-level key is set by the host
        self.assertIn('var architectureBlock', probe)
        # The top-level block is kept by the bridge copy (JS types declare it) and the stored scan: no strip of it.
        grid_math = (IOS / 'LevelGridMath.swift').read_text(encoding='utf-8')
        self.assertNotIn('removeValue(forKey: "architecture")', grid_math)

    def test_guard_detects_unguarded_references(self):
        self.assertEqual(unguarded('#if DEBUG\nprobe?.snapshotMesh(session: s)\n#endif'), [])
        self.assertEqual(len(unguarded('probe?.snapshotMesh(session: s)')), 1)
        self.assertEqual(len(unguarded('#if DEBUG\n#else\nobserver?.copyDepth(frame)\n#endif')), 1)
        self.assertEqual(len(unguarded('let s: RoomProbeSetup = .customSessionMesh')), 1)
        self.assertEqual(len(unguarded('var grid = LevelGrid()')), 1)
        self.assertEqual(len(unguarded('let w = WallStore()')), 1)
        for line in ['let b = levelFloorExtract(input)', 'var i = LevelFloorInput()', 'let c = LevelFloorK.cellMinCount', 'let a = levelArchitecture(grid: g)',
                     'let r = levelAssembleFull(grid: g, input: i)', 'let cells = grid.floorCells(floorY: 0)',
                     'let o = levelFloorObjects(room)']:
            self.assertEqual(len(unguarded(line)), 1, line)
            self.assertEqual(unguarded('#if DEBUG\n' + line + '\n#endif'), [], line)
        self.assertEqual(len(unguarded('let s = RoomProbeSetup(rawValue: "level2")')), 1)
        self.assertEqual(unguarded('#if DEBUG\nlevelFit(store, walls: w)\n#endif'), [])
        for line in ['let g = ["mixedUp": 1]', 'out["slopeSamples"] = 3', 'let m = levelModeSplit(heights)',
                     'grid.addSlopeSample(x: 0)', 'var r = LevelSlopeRecord()', 'level["mixedCells"] = 1',
                     'level["slopeCells"] = 2', 'let k = levelClassify(ny: n)', 'let c: LevelSurfaceClass = .slope',
                     'out["slopeSamplesRefused"] = 0', 'out["gridSectionsDropped"] = false',
                     'let g = levelSplitMadMm', 'let n = levelSlopeMinSamples']:
            self.assertEqual(len(unguarded(line)), 1, line)
            self.assertEqual(unguarded('#if DEBUG\n' + line + '\n#endif'), [], line)


if __name__ == '__main__':
    unittest.main()
