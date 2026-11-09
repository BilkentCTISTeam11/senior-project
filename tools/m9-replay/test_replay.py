"""Tests for replay.py: the ground-merge / size-gate / overlap ports carry the same vectors as the Swift host tests
(`RoomDetectorTests.swift`, `RoomObjectVoteTests.swift`), plus a trimmed synthetic scan and a parity check of the vote matrix
with `apps/mobile/src/capture/detectorClasses.ts`. Run: python3 -I tools/m9-replay/test_replay.py."""
import json
import math
import re
import subprocess
import sys
import tempfile
import unittest
import xml.dom.minidom
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import replay  # noqa: E402

ROOT = HERE.parents[1]
IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]


def row(cls, key, surface, pos, size, n, score=0.9, reason='eligible', cid=None):
    return {'cls': cls, 'key': key, 'surface': surface, 'position': list(pos), 'size': list(size), 'n': n, 'maxScore': score,
            'reason': reason, 'clusterId': cid or f'{cls}-{pos[0]}-{pos[2]}-{n}'}


def clusters(rows):
    return [replay.Cluster(r, i, {}, 0.7) for i, r in enumerate(rows)]


class GroundMergeVectors(unittest.TestCase):
    """The same numbers as the Swift test: plants of the owner's scan, a 0.4 m chandelier chain, levels, tiny."""

    def test_split_plant_merges_and_keeps_the_lead(self):
        big = row('potted_plant', 'decor.plant', 'floor', (5.54, 0, -4.85), (0.71, 0.89), 20, 0.94)
        small = row('potted_plant', 'decor.plant', 'floor', (6.23, 0, -4.85), (0.39, 1.01), 5, 0.8)
        merged, absorbed = replay.merge_ground(clusters([small, big]))
        self.assertEqual(absorbed, {0})
        lead = merged[1]
        self.assertTrue(lead.merged)
        self.assertEqual((lead.n, lead.merged_from, lead.cluster_id), (25, 2, big['clusterId']))
        self.assertAlmostEqual(lead.size[0], 1.24, places=4)
        self.assertAlmostEqual(lead.position[0], 5.805, places=4)  # centred on the union extent, as the Swift test
        self.assertAlmostEqual(lead.position[2], -4.85, places=4)
        self.assertAlmostEqual(lead.position[1], 0.0, places=4)
        self.assertAlmostEqual(lead.size[1], 1.01, places=4)

    def test_two_weak_plants_just_past_the_radius(self):
        a = row('potted_plant', 'decor.plant', 'floor', (1.56, 0, -5.89), (0.7, 1.0), 3, 0.8)
        b = row('potted_plant', 'decor.plant', 'floor', (1.86, 0, -5.36), (0.66, 1.0), 3, 0.79)
        merged, absorbed = replay.merge_ground(clusters([a, b]))
        self.assertEqual(absorbed, {1})
        self.assertEqual(merged[0].n, 6)

    def test_apart_and_levels_apart_stay_two(self):
        apart = [row('potted_plant', 'decor.plant', 'floor', (0, 0, 0), (0.4, 1), 5), row('potted_plant', 'decor.plant', 'floor', (1.0, 0, 0), (0.4, 1), 5)]
        self.assertEqual(replay.merge_ground(clusters(apart))[1], set())
        stairs = [row('potted_plant', 'decor.plant', 'floor', (0, -1.8, 0), (0.5, 1), 5), row('potted_plant', 'decor.plant', 'floor', (0.1, -1.0, 0), (0.5, 1), 5)]
        self.assertEqual(replay.merge_ground(clusters(stairs))[1], set())

    def test_chandelier_chain_over_the_cap_splits_greedily(self):
        chain = [row('chandelier', 'lighting.chandelier', 'ceiling', (i * 0.4, 2.7, 0), (0.6, 0.7), 4, 0.95) for i in range(5)]
        merged, absorbed = replay.merge_ground(clusters(chain))
        self.assertEqual(absorbed, {1, 3})
        self.assertTrue(all(m.size[0] <= 1.5 + 1e-4 for m in merged))
        reasons = replay.plan_ground(merged, absorbed, {'lighting.chandelier': 10}, 6, {})
        self.assertEqual([reasons[i] for i in range(5)], ['eligible', 'merged', 'eligible', 'merged', 'eligible'])

    def test_weak_fragments_merge_when_the_sum_qualifies(self):
        frags = [row('potted_plant', 'decor.plant', 'floor', (i * 0.1, 0, 0), (0.5, 0.9), 1, 0.9, reason='observations') for i in range(3)]
        merged, absorbed = replay.merge_ground(clusters(frags))
        self.assertEqual(len(absorbed), 2)
        self.assertEqual(sum(1 for m in merged if m.merged), 1)

    def test_room_plan_classes_are_never_merged(self):
        sofas = [row('sofa', 'seating.sofa', 'floor', (0, 0, 0), (1, 1), 9, reason='roomPlanDuplicate'), row('sofa', 'seating.sofa', 'floor', (0.1, 0, 0), (1, 1), 9, reason='roomPlanDuplicate')]
        self.assertEqual(replay.merge_ground(clusters(sofas))[1], set())

    def test_size_gate(self):
        needle = replay.Cluster(row('curtain', 'textiles.curtain', 'wall', (0, 1.5, 0), (0.02, 0.06), 14), 0, {}, 0.7)
        self.assertTrue(replay.is_tiny(needle))
        self.assertTrue(replay.is_tiny(clusters([row('potted_plant', 'decor.plant', 'floor', (0, 0, 0), (0.1, 0.5), 3)])[0]))
        self.assertFalse(replay.is_tiny(clusters([row('potted_plant', 'decor.plant', 'floor', (0, 0, 0), (0.2, 0.5), 3)])[0]))
        self.assertFalse(replay.is_tiny(clusters([row('spotlight', 'lighting.spotlight', 'ceiling', (0, 2.7, 0), (0.12, 0.08), 3)])[0]))


def box(identifier, category, pos, size, yaw=0.0):
    import math
    c, s = math.cos(yaw), math.sin(yaw)
    # Column-major 4x4 (RoomPlan): x axis (c, 0, -s), y up, z axis (s, 0, c).
    t = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, pos[0], pos[1], pos[2], 1]
    return {'identifier': identifier, 'category': category, 'transform': t, 'dimensions': {'x': size[0], 'y': size[1], 'z': size[2]}}


class OverlapVectors(unittest.TestCase):
    """The same numbers as RoomObjectVoteTests.swift (A1c)."""

    def setUp(self):
        self.cabinet = replay.Box(box('cab', 'storage', (2, 0.9, 1), (1.95, 1.8, 0.6)))

    def test_inside_edge_clear(self):
        o = lambda p: replay.roomplan_overlap(p, [self.cabinet])
        self.assertEqual(o((2, 0, 1))[0], 'inside')
        self.assertEqual(o((2, -0.04, 1))[0], 'inside')
        self.assertEqual(o((2, 0.9, 1.34))[0], 'inside')
        self.assertEqual(o((2, 0.9, 1.4))[0], 'edge')
        self.assertIsNone(o((2, 0.9, 1.6)))
        self.assertIsNone(o((0.4, 0, 1)))

    def test_rotated_box_uses_its_own_frame(self):
        turned = replay.Box(box('t', 'storage', (0, 0.9, 0), (2, 1.8, 0.4), yaw=3.141592653589793 / 4))
        self.assertEqual(replay.roomplan_overlap((0.7, 0, -0.7), [turned])[0], 'inside')
        self.assertIsNone(replay.roomplan_overlap((0.7, 0, 0.7), [turned]))

    def test_wall_and_flat_marks_are_exempt(self):
        boxes = [self.cabinet]
        self.assertIsNone(replay.mark_overlap({'key': 'textiles.curtain', 'surface': 'wall', 'origin': 'detected', 'position': [2, 0.9, 1]}, boxes))
        self.assertIsNone(replay.mark_overlap({'key': 'textiles.rug', 'surface': 'floor', 'origin': 'detected', 'position': [2, 0, 1]}, boxes))
        self.assertEqual(replay.mark_overlap({'key': 'decor.plant', 'surface': 'floor', 'origin': 'detected', 'position': [2, 0, 1]}, boxes)[0], 'inside')


class TrimmedScan(unittest.TestCase):
    def scan(self):
        rows = [
            row('sofa', 'seating.sofa', 'floor', (2, 0, 3), (1, 1), 30, 0.95, reason='roomPlanDuplicate'),
            row('wardrobe', 'storage.wardrobe', 'floor', (0.2, 0, 1), (1, 1), 20, 0.9, reason='roomPlanDuplicate'),
            row('wardrobe', 'storage.wardrobe', 'floor', (0.25, 0, 1.1), (1, 1), 10, 0.85, reason='roomPlanDuplicate'),
            row('bed', 'beds.bed', 'floor', (0.2, 0, 1), (1, 1), 4, 0.8, reason='roomPlanDuplicate'),
            row('potted_plant', 'decor.plant', 'floor', (2, 0, 3), (0.5, 0.9), 5, 0.8),       # inside the sofa
            row('potted_plant', 'decor.plant', 'floor', (4.0, 0, 0.5), (0.5, 0.9), 20, 0.94),
            row('potted_plant', 'decor.plant', 'floor', (4.55, 0, 0.5), (0.4, 1.0), 5, 0.8),  # split from the one above
            row('curtain', 'textiles.curtain', 'wall', (1, 1.5, 0), (0.02, 0.06), 14, 0.83),  # tiny
        ]
        det = {'settings': {'markScore': 0.7, 'markThresholds': {}, 'keyLimits': {}, 'keyLimitDefault': 6},
               'frames': [{}] * 10, 'detections': [{'cls': 'sofa', 'score': 0.9, 'box': [0, 0, 1, 1], 't': 1}, {'cls': 'plant', 'score': 0.9, 'box': [0, 0, 1, 1], 't': 1}],
               'clusters': rows, 'stats': {}}
        marks = [{'key': r['key'], 'surface': r['surface'], 'origin': 'detected', 'position': r['position'], 'n': r['n'], 'clusterId': r['clusterId']}
                 for r in rows if r['reason'] == 'eligible']
        return {'detector': det, 'marks': marks, 'walls': [{'transform': IDENTITY + [0, 0, 0, 1], 'dimensions': {'x': 5, 'y': 2.7, 'z': 0}, 'identifier': 'w'}],
                'objects': [box('sofa-1', 'sofa', (2, 0.45, 3), (2, 0.9, 0.8)), box('wardrobe-1', 'storage', (0.2, 0.9, 1), (1, 1.8, 0.5))]}

    def test_counts(self):
        result = replay.replay(self.scan())
        self.assertEqual(result['clusters'], {'before': 8, 'roomPlanClasses': 4, 'after': 4, 'roomPlanShare': 0.5})
        self.assertEqual((result['marks']['before'], result['marks']['after']), (4, 2))  # sofa plant stays, two split plants merge, curtain tiny
        self.assertEqual(result['tiny']['count'], 1)
        self.assertEqual(result['groundMerge']['groups'], 1)
        self.assertEqual(result['overlap']['flaggedBefore'], 1)
        self.assertEqual(result['overlap']['inside'], 1)
        self.assertLess(result['bytes']['roomPlanClusterRows'], result['bytes']['detectorBlockBefore'])

    def test_approximate_vote(self):
        votes = {v['id']: v for v in replay.replay(self.scan())['votesApproximate']}
        self.assertEqual(votes['wardrobe-1']['winnerClass'], 'wardrobe')
        self.assertEqual(votes['wardrobe-1']['winner'], 'wardrobe')  # share (20 x 0.9 + 10 x 0.85) / (+ bed 4 x 0.8 incompatible) >= 0.6
        self.assertGreater(votes['wardrobe-1']['share'], 0.6)
        self.assertEqual(votes['sofa-1']['winner'], 'sofa')

    def test_cli_writes_report_and_a_wellformed_svg(self):
        with tempfile.TemporaryDirectory() as tmp:
            scan_path = Path(tmp) / 'scan.json'
            scan_path.write_text(json.dumps(self.scan()))
            out = Path(tmp) / 'out'
            done = subprocess.run([sys.executable, '-I', str(HERE / 'replay.py'), str(scan_path), '--out', str(out)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertTrue((out / 'report.md').read_text().startswith('# M9-1d replay'))
            self.assertIn('clusters', json.loads((out / 'report.json').read_text()))
            xml.dom.minidom.parseString((out / 'plan.svg').read_text())


class DepthShadow(unittest.TestCase):
    """B-shadow members: the summary of what the phone logged and the offline re-run of the tracks and the footprint."""

    @staticmethod
    def walls():
        return [{'id': 'N', 'x': 0, 'y': 1.25, 'z': -2, 'yaw': 0, 'width': 4, 'height': 2.5}, {'id': 'S', 'x': 0, 'y': 1.25, 'z': 2, 'yaw': math.pi, 'width': 4, 'height': 2.5},
                {'id': 'E', 'x': 2, 'y': 1.25, 'z': 0, 'yaw': math.pi / 2, 'width': 4, 'height': 2.5}, {'id': 'W', 'x': -2, 'y': 1.25, 'z': 0, 'yaw': -math.pi / 2, 'width': 4, 'height': 2.5}]

    @staticmethod
    def obs(cam_x, point, cls='potted_plant', **extra):
        return dict({'t': 1, 'cls': cls, 'score': 0.9, 'cam': [cam_x, 1.4, 1.8], 'reason': 'ok', 'd': 2.8, 'q50': 5.0, 'nearShare': 0.8, 'validShare': 0.9,
                     'position': point, 'alt': {'src': 'smoothed', 'd': 2.85, 'nearShare': 0.8}}, **extra)

    def scan(self):
        wide = [self.obs(x, [0.0, 0.6, -1.0]) for x in (-1.2, -0.4, 0.4, 1.2)]
        det = {'observations': wide + [self.obs(0, [0.0, 0.6, -1.0], veto='mirror'), self.obs(0, [3.0, 0.6, -1.0]), {'t': 2, 'cls': 'potted_plant', 'score': 0.8, 'cam': [0, 1, 1], 'reason': 'sparse'}],
               'depthTracks': [{'cls': 'potted_plant', 'key': 'decor.plant', 'n': 4, 'reason': 'eligible', 'tier': 'high', 'placement': 'depth', 'position': [0.0, 0.6, -1.0],
                                'old': {'clusterId': 'c1', 'reason': 'duplicate', 'distanceM': 0.2, 'n': 6}},
                               {'cls': 'chandelier', 'key': 'lighting.chandelier', 'n': 3, 'reason': 'tooLow', 'placement': 'depth', 'position': [1.0, 0.8, 0.0],
                                'old': {'clusterId': 'c2', 'reason': 'eligible', 'distanceM': 0.4, 'n': 5}}],
               'clusters': [{'cls': 'chandelier', 'reason': 'eligible', 'position': [1.2, 2.2, 0.1]}, {'cls': 'chandelier', 'reason': 'eligible', 'position': [-1.5, 2.2, 1.5]}],
               'liveWalls': self.walls(), 'stats': {'depth': {'frames': 10, 'framesWithSceneDepth': 10, 'framesWithSmoothed': 10, 'width': 256, 'height': 192}, 'tracks': {'total': 2}},
               'settings': {}}
        return {'detector': det}

    def test_summary(self):
        d = replay.depth_shadow(self.scan())
        self.assertEqual(d['observations']['reasons'], {'ok': 6, 'sparse': 1})
        self.assertEqual(d['observations']['vetoes'], {'mirror': 1})
        self.assertAlmostEqual(d['observations']['rawVsSmoothedM']['p50'], 0.05, places=3)
        self.assertEqual(d['tracks']['reasons'], {'eligible': 1, 'tooLow': 1})
        self.assertEqual(d['oldVsShadow'], {'matched': 2, 'agree': 0, 'shadowEligibleWithoutOld': 0, 'oldEligibleWithoutTrack': 1,
                                            'disagreements': [{'cls': 'potted_plant', 'old': 'duplicate', 'shadow': 'eligible', 'distanceM': 0.2, 'position': [0.0, 0.6, -1.0]},
                                                              {'cls': 'chandelier', 'old': 'eligible', 'shadow': 'tooLow', 'distanceM': 0.4, 'position': [1.0, 0.8, 0.0]}]})
        self.assertEqual(d['bytes']['observationRows'], 7)
        self.assertIsNone(replay.depth_shadow({'detector': {'clusters': []}}))

    def test_offline_rerun_with_other_thresholds(self):
        default = replay.depth_shadow(self.scan())['offline']
        # four wide views of the point (0, 0.6, -1) form one track (the vetoed row is excluded); (3, 0.6, -1) is a second one, outside the walls.
        self.assertEqual((default['tracks'], default['enough'], default['outsideWalls']), (2, 1, 1))
        self.assertEqual(default['highCandidates'], 1)
        # A huge view threshold collapses the four views into one view: no longer a high candidate.
        strict = replay.depth_shadow(self.scan(), move_m=9, angle_deg=179)['offline']
        self.assertEqual(strict['highCandidates'], 0)
        tracks = replay.retrack(self.scan()['detector']['observations'])
        main = max(tracks, key=lambda t: t['n'])
        self.assertEqual((main['n'], main['views']), (4, 4))
        self.assertGreater(main['spreadDeg'], 25)
        self.assertEqual(main['residualM'], 0.0)

    def test_merge_extent_cap_and_floating(self):
        # Plants 0.4 m apart: three link into one (0.8 m <= 0.9 m); five over 1.6 m do not become one object (the Swift cap).
        def track(x, n):
            return {'cls': 'potted_plant', 'points': [[x, 0.5, -1.0]], 'views': [], 'n': n, 'maxScore': 0.9, 'ref': [x, 0.5, -1.0], 'depths': [2.8], 'bottoms': []}
        self.assertEqual(len(replay.merge_tracks([track(0, 5), track(0.4, 4), track(0.8, 3)])), 1)
        chain = replay.merge_tracks([track(0.4 * i, 5 - i) for i in range(5)])
        self.assertGreaterEqual(len(chain), 2)
        self.assertEqual(sum(t['n'] for t in chain), 15)
        for t in chain:
            xs = [p[0] for p in t['points']]
            self.assertLessEqual(max(xs) - min(xs), 0.9 + 1e-3)
        self.assertEqual(len(replay.merge_tracks([track(0, 3), track(0.9, 3)])), 2)
        # Floating: the median full-box bottom of a FLOOR item is 0.9 m above the floor; a lamp that reaches it is not.
        high = [self.obs(x, [0.0, 1.2, -1.0], bottomY=0.9) for x in (-1.2, -0.4, 0.4, 1.2)]
        low = [self.obs(x, [0.0, 0.6, -1.0], bottomY=0.1) for x in (-1.2, -0.4, 0.4, 1.2)]
        self.assertTrue(replay.retrack(high, floor=0.0)[0]['floating'])
        self.assertFalse(replay.retrack(low, floor=0.0)[0]['floating'])

    def test_wall_polygon(self):
        self.assertTrue(replay.wall_polygon_contains((0.0, 0.0), self.walls()))
        self.assertTrue(replay.wall_polygon_contains((1.9, -1.9), self.walls()))
        self.assertFalse(replay.wall_polygon_contains((2.3, 0.0), self.walls()))
        self.assertFalse(replay.wall_polygon_contains((0.0, -2.3), self.walls()))

    def test_cli_reports_the_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = TrimmedScan().scan()
            base['detector'].update(self.scan()['detector'] | {'settings': base['detector']['settings'], 'clusters': base['detector']['clusters']})
            path = Path(tmp) / 'scan.json'
            path.write_text(json.dumps(base))
            out = Path(tmp) / 'out'
            done = subprocess.run([sys.executable, '-I', str(HERE / 'replay.py'), str(path), '--out', str(out), '--depth-radius', '0.5', '--depth-view-move', '0.3'], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            text = (out / 'report.md').read_text()
            self.assertIn('## Depth shadow', text)
            self.assertIn('radius 0.5, view move 0.3 m', text)
            self.assertIn('depthShadow', json.loads((out / 'report.json').read_text()))


class ParityWithTypeScript(unittest.TestCase):
    def test_vote_matrix_matches_detectorClasses_ts(self):
        text = (ROOT / 'apps/mobile/src/capture/detectorClasses.ts').read_text()
        block = re.search(r'ROOM_PLAN_CATEGORIES[^=]*=\s*\{(.*?)\n\};', text, re.S).group(1)
        parsed = {m.group(1): re.findall(r"'([a-z_]+)'", m.group(2)) for m in re.finditer(r'([a-z_]+): \[([^\]]*)\]', block)}
        self.assertEqual(parsed, replay.ROOM_PLAN_CATEGORIES)


if __name__ == '__main__':
    unittest.main()
