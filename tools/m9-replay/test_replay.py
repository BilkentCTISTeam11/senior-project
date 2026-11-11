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
import c4  # noqa: E402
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
        return [{'id': '6F1C2D3E-0000-4000-8000-000000000101', 'x': 0, 'y': 1.25, 'z': -2, 'yaw': 0, 'width': 4, 'height': 2.5}, {'id': '6F1C2D3E-0000-4000-8000-000000000102', 'x': 0, 'y': 1.25, 'z': 2, 'yaw': math.pi, 'width': 4, 'height': 2.5},
                {'id': '6F1C2D3E-0000-4000-8000-000000000103', 'x': 2, 'y': 1.25, 'z': 0, 'yaw': math.pi / 2, 'width': 4, 'height': 2.5}, {'id': '6F1C2D3E-0000-4000-8000-000000000104', 'x': -2, 'y': 1.25, 'z': 0, 'yaw': -math.pi / 2, 'width': 4, 'height': 2.5}]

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


EXPECTED_FIXTURES = 41


class C4Port(unittest.TestCase):
    """M9-1d C4: the Python port of the false-mark rules. The golden fixtures are the same files RoomC4Tests.swift runs."""

    def test_golden_fixtures_shared_with_swift(self):
        fixtures = c4.load_fixtures()
        # The exact count, the same number `RoomC4Tests.swift` asserts (`expectedFixtureCount`): a fixture added to one side only fails both.
        self.assertEqual(len(fixtures), EXPECTED_FIXTURES)
        self.assertEqual([p for fx in fixtures for p in c4.check_fixture(fx)], [])
        names = {fx['file'] for fx in fixtures}
        for needed in ('m1-behind-image', 'm1-through-glass', 'm1-invalid-only', 'm2-cabinet', 'm2-mirrored-wardrobe', 'm3-tv', 'l1-ac-top', 'l1-curtain-top',
                       'l2-two-chandeliers', 'flush-crystal-chandelier', 'spot-relabel', 'ac-a2', 'ac-a3-a4', 'boundary-chandelier-n', 'boundary-ac-n',
                       'boundary-gap-flush', 'boundary-m1-share', 'm2-undecidable-overlap'):
            self.assertIn(needed, names)

    def test_informational_reasons_never_demote(self):
        """Rev 2.3: relabel and L4 stay logged; `loneSpot`, `unlocated` and `flushReading` are recorded but do not make a tier-low mark."""
        fx = {f['file']: f for f in c4.load_fixtures()}
        lone = c4.run_fixture(fx['spot-lone'])['verdicts']['S1']
        self.assertEqual((lone.relabel, lone.l4, lone.tier_reasons, lone.tier_low), ('lighting.spotlight', 'low', ['loneSpot'], False))
        self.assertEqual(c4.INFORMATIONAL, {'flushReading', 'loneSpot', 'unlocated'})
        self.assertIn('lighting.track', c4.C4_KEYS)      # rev 2.5: L6 only, never L1-L4 / the L2 merge gate
        self.assertNotIn('lighting.track', c4.LIGHT_KEYS)
        self.assertNotIn('climate.ceiling_fan', c4.LIGHT_KEYS)

    def test_rev25_conflict_groups_reject_nothing(self):
        """Rev 2.5: L5 / L7b never reject; a scan-mode candidate that the old rules made a duplicate, or that C4 rejected, is no group member."""
        fx = {f['file']: f for f in c4.load_fixtures()}['l5-conflict-groups']
        ctx = c4.fixture_context(fx)
        clusters = c4.fixture_clusters(fx, ctx)
        ids = [c.id for c in clusters]
        out = c4.plan(clusters, ctx)
        self.assertTrue(all(v.reject is None for v in out.values()))
        self.assertEqual(len(out.conflicts), 6)
        dup = c4.plan(clusters, ctx, old_reasons={i: ('duplicate' if i == 'AF' else 'eligible') for i in ids})
        self.assertNotIn('AC', dup.conflicts)
        self.assertNotIn('AF', dup.conflicts)
        self.assertEqual(len(dup.conflicts), 4)

    def test_l4_counts_only_eligible_spots_like_swift(self):
        """Swift: `verdicts[i].relabel == spotlight && reasons[i] == "eligible"`. A relabelled spot whose old reason is `duplicate` or `keyLimit` is not a spot."""
        fx = {f['file']: f for f in c4.load_fixtures()}['spot-relabel']
        ctx = c4.fixture_context(fx)
        clusters = c4.fixture_clusters(fx, ctx)
        ids = [c.id for c in clusters]
        everyone = c4.plan(clusters, ctx, old_reasons={i: 'eligible' for i in ids})
        self.assertEqual([everyone[i].l4 for i in ids], ['high'] * 3)
        two_lost = c4.plan(clusters, ctx, old_reasons={ids[0]: 'eligible', ids[1]: 'duplicate', ids[2]: 'keyLimit'})
        self.assertEqual([two_lost[i].l4 for i in ids], ['low', None, None])    # one eligible spot left: a lone one
        self.assertIn('loneSpot', two_lost[ids[0]].tier_reasons)
        self.assertFalse(two_lost[ids[0]].tier_low)
        two = c4.plan(clusters, ctx, old_reasons={ids[0]: 'eligible', ids[1]: 'eligible', ids[2]: 'duplicate'})
        self.assertEqual([two[i].l4 for i in ids], [None, None, None])         # two are left as they are

    def test_summary_serialisation_matches_the_swift_keys(self):
        raw = {'obs': 5, 'depthOk': 4, 'roiSamples': 100, 'roiBehind': 60, 'roiImage': 50, 'tops': [2.0, 2.2], 'sizes': [0.5], 'depths': [2.5],
               'points': [[0, 1, 2], [0, 1, 2.2]], 'views': [{'cam': [0, 0, 0], 'ray': [0, 0, -1]}, {'cam': [1, 0, 0], 'ray': [0.5, 0, -0.8660254]}]}
        s = c4.summarize(raw)
        self.assertEqual((s['obs'], s['views'], s['topY'], s['size'], s['depthM']), (5, 2, 2.1, 0.5, 2.5))
        self.assertAlmostEqual(s['spreadDeg'], 30, places=3)
        self.assertAlmostEqual(s['residual'], 0.1, places=6)
        self.assertEqual(s['point'], (0, 1, 2.1))
        back = c4.summary_from_json({'obs': 5, 'roiBehind': 60, 'views': 2, 'spreadDeg': 30.0, 'topY': 2.1, 'point': [0, 1, 2.1]})
        self.assertEqual((back['obs'], back['roiBehind'], back['views'], back['roiSamples'], back['topY'], back['point']), (5, 60, 2, 0, 2.1, (0, 1, 2.1)))

    def test_rules_do_not_trust_missing_counters(self):
        fx = {f['file']: f for f in c4.load_fixtures()}['m1-invalid-only']
        v = c4.run_fixture(fx)['verdicts']['A']
        self.assertEqual((v.gates['M1'], v.reject, v.tier_reasons), ('undecidable', None, []))

    @staticmethod
    def scan(with_counters=False):
        wall = {'id': '6F1C2D3E-0000-4000-8000-00000000000A', 'x': 0, 'y': 1.35, 'z': 0, 'yaw': 0, 'width': 6, 'height': 2.7}

        def r(cls, key, surface, pos, size, n, reason='eligible', cid=None, **extra):
            return dict(row(cls, key, surface, pos, size, n, 0.95, reason=reason, cid=cid), surfaceId='6F1C2D3E-0000-4000-8000-00000000000A' if surface == 'wall' else None, **extra)
        mirror_ev = {'ev': {'obs': 5, 'depthOk': 5, 'roiSamples': 100, 'roiBehind': 60, 'roiImage': 50, 'views': 3, 'spreadDeg': 40}} if with_counters else {}
        rows = [r('mirror', 'decor.mirror', 'wall', (-1.5, 1.4, 0), (1.0, 1.5), 91, cid='aaaa-real-mirror', **({'c4': mirror_ev} if with_counters else {})),
                r('mirror', 'decor.mirror', 'wall', (1.0, 1.0, 0), (1.1, 1.8), 43, reason='keyLimit', cid='bbbb-tv'),
                r('air_conditioner', 'climate.air_conditioner', 'wall', (1.0, 2.4, 0), (0.9, 0.3), 7, cid='cccc-ac'),
                r('chandelier', 'lighting.chandelier', 'ceiling', (0.0, 2.7, 0.3), (0.5, 0.5), 9, cid='dddd-wall-fixture'),
                r('chandelier', 'lighting.chandelier', 'ceiling', (-1.0, 2.7, 2.5), (0.5, 0.5), 9, cid='eeee-real-chandelier'),
                r('curtain', 'textiles.curtain', 'wall', (0.4, 2.2, 0), (1.2, 1.0), 20, cid='ffff-curtain')]
        tv = {'id': 'tv', 'category': 'television', 'dimensions': [1.2, 0.7, 0.08], 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1.0, 1.0, 0.05, 1]}
        det = {'settings': {'markScore': 0.7, 'keyLimits': {}, 'keyLimitDefault': 6}, 'clusters': rows, 'liveWalls': [wall], 'stats': {},
               'liveObjects': [{'t': 1, 'objects': []}, {'final': True, 'objects': [tv]}],
               'observations': [{'t': 1, 'cls': 'mirror', 'cam': [-1.5, 1.5, 3.0], 'position': [-1.5, 1.4, -2.0], 'reason': 'ok', 'd': 5.0, 'q50': 5.0, 'nearShare': 1.0, 'validShare': 1.0}]}
        return {'detector': det}

    TRUTH = {'counts': {'decor.mirror': 1, 'climate.air_conditioner': 1, 'lighting.chandelier': 1},
             'clusters': {'decor.mirror': ['aaaa'], 'climate.air_conditioner': ['cccc'], 'lighting.chandelier': ['eeee']}}

    def test_scan_evaluation_in_the_live_frame(self):
        out = c4.evaluate_scan(self.scan(), self.TRUTH)
        self.assertTrue(out['available'] and not out['counters'])
        rows = {r['id'][:4]: r for r in out['rows']}
        self.assertEqual(rows['bbbb']['would']['reason'], 'screen')                         # the TV read as a mirror
        self.assertEqual((rows['dddd']['would']['reason'], rows['dddd']['would']['tierReasons']), ('eligible', ['wallFixture']))  # 0.3 m from the wall, next to the AC: tier low only (rev 2.2)
        self.assertEqual(rows['eeee']['would']['reason'], 'eligible')
        self.assertEqual(rows['aaaa']['would']['gates']['M1'], 'undecidable')               # no device counters in this file
        self.assertEqual(rows['cccc']['would']['reason'], 'eligible')                       # rev 2.2 A3: the TV-mirror (rejected `screen`, n=43) is no conflict
        by_key = out['byKey']
        self.assertEqual((by_key['decor.mirror']['before'], by_key['decor.mirror']['after'], by_key['decor.mirror']['lostReal']), (1, 1, []))
        self.assertEqual((by_key['lighting.chandelier']['before'], by_key['lighting.chandelier']['after'], by_key['lighting.chandelier']['afterTierLow']), (2, 2, 1))
        self.assertEqual((by_key['climate.air_conditioner']['after'], by_key['climate.air_conditioner']['lostReal']), (1, []))
        # The observation row is a sample of the mirror cluster: it lies behind the wall (5 m range, wall at 3 m) -> informational estimate only.
        self.assertEqual(rows['aaaa']['obsEstimate']['rows'], 1)
        self.assertEqual(rows['aaaa']['obsEstimate']['behind'], 1)

    @staticmethod
    def salon5_hood_scan(with_alt=True):
        """The salon5 L8 case from the cluster facts: hood cluster [3.76, 0.7, 6.16] 0.98 x 0.52 m, RoomPlan stove [-1.58, -0.39, 3.37] and oven [-1.58, -1.04, 3.37], floor -1.652."""
        wall = {'id': '6F1C2D3E-0000-4000-8000-00000000000A', 'x': 0, 'y': -0.302, 'z': 6.0, 'yaw': 0, 'width': 12, 'height': 2.7}
        extra = {'meanScore': 0.8, 'alternatives': [{'cls': 'air_conditioner', 'key': 'climate.air_conditioner', 'meanScore': 0.56, 'n': 12}]} if with_alt else {}
        hood = dict(row('range_hood', 'appliances.range_hood', 'wall', (3.76, 0.7, 6.16), (0.98, 0.52), 20, 0.98, cid='5a1a0000-hood'), surfaceId=wall['id'], **extra)
        objs = [{'id': 'stove', 'category': 'stove', 'dimensions': [0.6, 0.8, 0.6], 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1.58, -0.39, 3.37, 1]},
                {'id': 'oven', 'category': 'oven', 'dimensions': [0.6, 0.8, 0.6], 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -1.58, -1.04, 3.37, 1]}]
        return {'detector': {'settings': {'markScore': 0.7, 'keyLimits': {}, 'keyLimitDefault': 6}, 'clusters': [hood], 'liveWalls': [wall], 'stats': {},
                             'liveObjects': [{'final': True, 'objects': objs}]}}

    def test_salon5_hood_is_an_air_conditioner_without_a_cooking_appliance_near(self):
        out = c4.evaluate_scan(self.salon5_hood_scan())
        self.assertEqual(len(out['conflictGroups']), 1)
        group = out['conflictGroups'][0]
        self.assertEqual(group['rule'], 'confusablePair')
        row = out['rows'][0]
        self.assertEqual((row['conflict']['default'], row['conflict']['defaultCls'], row['conflict']['decidedBy'], row['conflict']['source']), (False, 'air_conditioner', 'hoodNoCooktop', 'alt'))
        self.assertEqual(row['would']['gates']['L8'], 'conflict')
        # Stove 6 m away: no cooking appliance within 1.2 m. Put one next to the hood and the plain ratio rule (0.56 / 0.8 = 0.7 < 0.85) keeps the hood.
        scan = self.salon5_hood_scan()
        scan['detector']['liveObjects'][0]['objects'].append({'id': 'hob', 'category': 'stove', 'dimensions': [0.6, 0.8, 0.6], 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 3.5, -0.4, 5.8, 1]})
        near = c4.evaluate_scan(scan)['rows'][0]['conflict']
        self.assertEqual((near['default'], near['defaultCls'], near['decidedBy']), (True, 'range_hood', 'ratio'))

    def test_old_scans_without_alternatives_are_undecidable_and_change_nothing(self):
        out = c4.evaluate_scan(self.salon5_hood_scan(with_alt=False))
        self.assertEqual((out['conflictGroups'], [r for r in out['rows'] if 'conflict' in r]), ([], []))
        self.assertNotIn('L8', out['gates'])
        plain = c4.evaluate_scan(self.scan())
        self.assertEqual(plain['conflictGroups'], [])

    def test_device_counters_decide_the_gates(self):
        out = c4.evaluate_scan(self.scan(with_counters=True), self.TRUTH)
        self.assertTrue(out['counters'])
        rows = {r['id'][:4]: r for r in out['rows']}
        self.assertEqual(rows['aaaa']['would']['gates']['M1'], 'pass')
        self.assertEqual(rows['aaaa']['evidence'], 'c4')
        # With counters in the file a ceiling light without a measured gap is `unlocated`.
        self.assertIn('unlocated', rows['eeee']['would']['tierReasons'])

    def test_openings_are_reseated_on_the_live_wall_by_parent(self):
        scan = {'walls': [{'identifier': 'P', 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 1.35, 5, 1], 'dimensions': {'x': 6, 'y': 2.7, 'z': 0}}],
                'doors': [{'identifier': 'D', 'parentIdentifier': 'P', 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 11, 1.05, 5, 1], 'dimensions': {'x': 1, 'y': 2.1, 'z': 0}},
                          {'identifier': 'X', 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 'dimensions': {'x': 1, 'y': 2, 'z': 0}}],
                'windows': [], 'openings': []}
        live = [c4.Wall('P', 0, 1.35, 0, 0, 6, 2.7)]
        openings, unparented = c4.live_openings(scan, live)
        self.assertEqual(unparented, 1)
        self.assertAlmostEqual(openings[0].centre[0], 1.0, places=6)   # local x +1 on the processed wall is +1 on the live one
        self.assertTrue(c4.in_opening(live[0].local((1.0, 1.0, 0)), live[0], openings))
        self.assertFalse(c4.in_opening(live[0].local((2.5, 1.0, 0)), live[0], openings))

    def test_cli_report_truth_and_whatif(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'room.json'
            path.write_text(json.dumps(self.scan()))
            truth = Path(tmp) / 'truth.json'
            truth.write_text(json.dumps(self.TRUTH))
            out = Path(tmp) / 'out'
            done = subprocess.run([sys.executable, '-I', str(HERE / 'replay.py'), str(path), '--out', str(out), '--truth', str(truth)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            text = (out / 'report.md').read_text()
            self.assertIn('## C4 false marks', text)
            self.assertIn('| lighting.chandelier | 2 | 2 | 1 |', text)
            # what-if: with a 0.1 m wall margin the fixture is no longer near the wall: no tier demotion at all.
            again = subprocess.run([sys.executable, '-I', str(HERE / 'replay.py'), str(path), '--out', str(out), '--truth', str(truth), '--c4-set', 'NEAR_WALL=0.1'],
                                   capture_output=True, text=True)
            self.assertEqual(again.returncode, 0, again.stderr)
            self.assertEqual(json.loads((out / 'report.json').read_text())['c4']['byKey']['lighting.chandelier']['afterTierLow'], 0)
            c4.NEAR_WALL = 0.5   # the CLI ran in a subprocess; this guards against a leaked override in-process


class ParityWithTypeScript(unittest.TestCase):
    def test_vote_matrix_matches_detectorClasses_ts(self):
        text = (ROOT / 'apps/mobile/src/capture/detectorClasses.ts').read_text()
        block = re.search(r'ROOM_PLAN_CATEGORIES[^=]*=\s*\{(.*?)\n\};', text, re.S).group(1)
        parsed = {m.group(1): re.findall(r"'([a-z_]+)'", m.group(2)) for m in re.finditer(r'([a-z_]+): \[([^\]]*)\]', block)}
        self.assertEqual(parsed, replay.ROOM_PLAN_CATEGORIES)

    def test_label_only_keys_are_never_eligible_in_replay(self):
        for cls, key in (('skirting_board', 'structure.skirting'), ('glass_door', 'openings.glass_door')):
            self.assertEqual(clusters([row(cls, key, 'wall', (0, 1, 0), (1, 1), 20, 0.95)])[0].base_reason(), 'labelOnly')
        self.assertEqual(clusters([row('sink', 'bathroom.basin', 'wall', (0, 1, 0), (1, 1), 20, 0.95)])[0].base_reason(), 'eligible')

    def test_label_only_keys_match_detectorClasses_ts_and_swift(self):
        ts = (ROOT / 'apps/mobile/src/capture/detectorClasses.ts').read_text()
        listed = re.search(r'DETECTOR_LABEL_ONLY_KEYS[^=]*=\s*\[(.*?)\]', ts, re.S).group(1)
        self.assertEqual(set(re.findall(r"'([a-z_.]+)'", listed)), replay.LABEL_ONLY_KEYS)
        swift = (ROOT / 'apps/mobile/modules/capabilities/ios/RoomDetectorMath.swift').read_text()
        swift_set = re.search(r'detectorLabelOnlyKeys: Set<String> = \[(.*?)\]', swift).group(1)
        self.assertEqual(set(re.findall(r'"([a-z_.]+)"', swift_set)), replay.LABEL_ONLY_KEYS)


class SurfaceLane(unittest.TestCase):
    """M9-1f B2: the lane is logged beside the marks and never changes them; the port recomputes the phone's rows from its logged clusters."""

    @staticmethod
    def lane_cluster(cid, cls, pos, n, score):
        return {'id': cid, 'cls': cls, 'n': n, 'maxScore': score, 'position': list(pos), 'size': [0.4, 0.4], 'reason': 'eligible'}

    def lane(self):
        # Two cushions 0.25 m apart (the best leads and keeps its id), a far third, a lamp, a microwave below its 0.85 threshold, a hob with 2 observations.
        clusters = [
            self.lane_cluster('a0000000-0000-4000-8000-000000000001', 'cushion', (0, 0.8, -2), 6, 0.8),
            self.lane_cluster('b0000000-0000-4000-8000-000000000002', 'cushion', (0.25, 0.8, -2), 9, 0.9),
            self.lane_cluster('c0000000-0000-4000-8000-000000000003', 'cushion', (2, 0.8, -2), 4, 0.75),
            self.lane_cluster('d0000000-0000-4000-8000-000000000004', 'table_lamp', (0.1, 0.8, -2), 5, 0.9),
            self.lane_cluster('e0000000-0000-4000-8000-000000000005', 'microwave', (3, 0.9, -2), 8, 0.8),
            self.lane_cluster('f0000000-0000-4000-8000-000000000006', 'hob', (4, 0.9, -2), 2, 0.9),
        ]
        peaks = {'cushion': {'count': 3, 'frames': 9, 'score': 0.9}, 'decoration': {'count': 4, 'frames': 6, 'score': 0.8},
                 'smoke_detector': {'count': 1, 'frames': 3, 'score': 0.8}}
        saved = [
            {'cls': 'cushion', 'key': 'textiles.cushion', 'count': 2, 'approx': False, 'score': 0.9, 'items': [
                {'id': 'b0000000-0000-4000-8000-000000000002', 'score': 0.9, 'observations': 15, 'size': [0.4, 0.4]},
                {'id': 'c0000000-0000-4000-8000-000000000003', 'score': 0.75, 'observations': 4, 'size': [0.4, 0.4]}]},
            {'cls': 'table_lamp', 'key': 'lighting.table_lamp', 'count': 1, 'approx': False, 'score': 0.9, 'items': [
                {'id': 'd0000000-0000-4000-8000-000000000004', 'score': 0.9, 'observations': 5, 'size': [0.4, 0.4]}]},
            {'cls': 'decoration', 'key': 'decor', 'count': 0, 'approx': True, 'score': 0.8, 'items': []},
        ]
        return clusters, peaks, saved

    def scan(self, lane: bool):
        base = TrimmedScan().scan()
        base['detector'] = dict(base['detector'], settings={'markScore': 0.7, 'markThresholds': {'microwave': 0.85}, 'keyLimits': {}, 'keyLimitDefault': 6})
        if lane:
            clusters, peaks, saved = self.lane()
            base['detector'] = dict(base['detector'], surfaceClusters=clusters, stats={'surfaceLane': {'peaks': peaks}})
            base['surfaceSuggestions'] = saved
        return base

    # "Marks and clusters byte-identical with the lane on and off" is proven where the lane runs: `marksUnchanged` and `byteBudgetUnchanged` in
    # apps/mobile/modules/capabilities/tests/RoomSurfaceLaneTests.swift. The replay never reads the lane fields for marks or clusters, so a Python
    # comparison here would only compare the replay with itself.

    def test_recomputed_rows_match_the_phone(self):
        lane = replay.replay(self.scan(True))['surfaceLane']
        self.assertTrue(lane['matchesPhone'], lane['mismatches'])
        self.assertEqual([(r['cls'], r['count'], r['approx'], len(r['ids'])) for r in lane['rows']],
                         [('cushion', 2, False, 2), ('table_lamp', 1, False, 1), ('decoration', 0, True, 0)])
        self.assertEqual(lane['rows'][0]['ids'][0], 'b0000000-0000-4000-8000-000000000002')   # the merge keeps the best member's id

    def test_a_different_phone_row_is_reported(self):
        scan = self.scan(True)
        scan['surfaceSuggestions'][1]['items'][0]['id'] = 'ffffffff-0000-4000-8000-000000000009'
        lane = replay.replay(scan)['surfaceLane']
        self.assertFalse(lane['matchesPhone'])
        self.assertEqual(lane['mismatches'][0]['index'], 1)

    def test_class_limit_row_limit_and_the_peak_rule(self):
        many = [self.lane_cluster(f'a0000000-0000-4000-8000-{i:012d}', 'microwave', (i * 2, 0.9, 0), 5 + i, 0.95) for i in range(3)]
        scan = {'detector': {'surfaceClusters': many, 'stats': {'surfaceLane': {'peaks': {'hob': {'count': 2, 'frames': 4, 'score': 0.9}}}}, 'settings': {}}, 'surfaceSuggestions': []}
        lane = replay.surface_lane(scan)
        self.assertEqual([(r['cls'], r['count']) for r in lane['rows']], [('microwave', 1)])   # microwave limit 1; the hob peak is only 4 frames
        scan['detector']['stats']['surfaceLane']['peaks']['hob']['frames'] = 5
        self.assertEqual([(r['cls'], r['count'], r['approx']) for r in replay.surface_lane(scan)['rows']], [('microwave', 1, False), ('hob', 2, True)])
        self.assertEqual(replay.SURFACE_ROW_LIMIT, 12)

    def test_cli_report_has_the_section(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'scan.json'
            path.write_text(json.dumps(self.scan(True)))
            done = subprocess.run([sys.executable, '-I', str(HERE / 'replay.py'), str(path), '--out', str(Path(tmp) / 'out')], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('Surface lane', (Path(tmp) / 'out' / 'report.md').read_text())
            self.assertTrue(json.loads((Path(tmp) / 'out' / 'report.json').read_text())['surfaceLane']['matchesPhone'])

    def test_allowlist_matches_typescript_and_swift(self):
        ts = (ROOT / 'apps/mobile/src/capture/detectorClasses.ts').read_text()
        block = re.search(r'DETECTOR_SURFACE_LANE_CLASSES[^=]*=\s*\{(.*?)\};', ts, re.S).group(1)
        self.assertEqual({m[0]: int(m[1]) for m in re.findall(r'([a-z_]+): (\d+)', block)}, replay.SURFACE_LANE_CLASSES)
        swift = (ROOT / 'apps/mobile/modules/capabilities/ios/RoomSurfaceLane.swift').read_text()
        table = re.search(r'let detectorSurfaceLaneClasses: \[String: Int\] = \[(.*?)\n\]', swift, re.S).group(1)
        self.assertEqual({m[0]: int(m[1]) for m in re.findall(r'"([a-z_]+)": (\d+)', table)}, replay.SURFACE_LANE_CLASSES)
        self.assertIn(f'let detectorSurfaceRowLimit = {replay.SURFACE_ROW_LIMIT}', swift)
        self.assertIn(f'let detectorSurfaceMergeRadius: Float = {replay.SURFACE_MERGE_RADIUS:.2f}', swift)
        self.assertIn(f'let detectorSurfaceMinObservations = {replay.SURFACE_MIN_OBSERVATIONS}', swift)
        self.assertIn(f'let detectorSurfacePeakFrames = {replay.SURFACE_PEAK_FRAMES}', swift)
        self.assertEqual(set(re.findall(r'"([a-z_]+)"', re.search(r'detectorSurfaceNoCountClasses: Set<String> = \[(.*?)\]', swift).group(1))), replay.SURFACE_NO_COUNT_CLASSES)


if __name__ == '__main__':
    unittest.main()
