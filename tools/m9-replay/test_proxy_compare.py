"""Tests for proxy_compare.py on SYNTHETIC numbers only (a hand-made scan block and tape table; never point this at a real scan in a test).
Run: python3 -I tools/m9-replay/test_proxy_compare.py."""
import json
import math
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import proxy_compare as pc  # noqa: E402


def row(cid, key, surface, pos, size, centre, axes=('measured', 'measured', 'measured'), src='depth', **extra):
    proxy = {'src': src, 'axes': list(axes), 'frames': 8, 'flags': [], 'box': {'center': centre, 'size': size, 'yaw': 0.0}}
    proxy.update(extra)
    return {'clusterId': cid, 'key': key, 'surface': surface, 'position': pos, 'proxy': proxy}


SCAN = {'detector': {'liveWalls': [{'y': 1.25, 'height': 2.5}], 'clusters': [
    row('aaaa1111', 'climate.radiator', 'wall', [0.2, 0.6, -2], [0.6, 0.62, 0.31], [0.2, 0.6, -1.85]),
    row('aaaa2222', 'climate.radiator', 'wall', [2.2, 0.6, -2], [0.9, 0.62, 0.31], [2.2, 0.6, -1.85]),
    row('bbbb1111', 'decor.plant', 'floor', [0, 0, 0], [0.45, 1.0, 0.45], [0, 0.5, -0.2], axes=('measured', 'measured', 'default'), baseAboveFloor=0.0),
    row('cccc1111', 'decor.wall_art', 'wall', [1, 1.4, -2], [0.5, 0.5, 0.05], [1, 1.4, -1.97], src='ray'),
    {'clusterId': 'dddd', 'key': 'decor.plant', 'surface': 'floor', 'position': [3, 0, 3], 'size': [0.4, 1]},
]}}
TRUTH = {'items': [
    {'id': 'rad-1', 'key': 'climate.radiator', 'near': [0.25, 0.6, -2.0], 'size': [0.6, 0.6, 0.3], 'bottom': 0.3},
    {'id': 'rad-2', 'key': 'climate.radiator', 'clusterId': 'aaaa2', 'size': [0.6, 0.6, 0.3]},
    {'id': 'plant-1', 'key': 'decor.plant', 'near': [0, 0, 0], 'size': [0.5, 1.0, 0.5], 'bottom': 0.0, 'center': [0, 0.5, -0.25]},
    {'id': 'art-1', 'key': 'decor.wall_art', 'near': [1, 1.4, -2], 'size': [0.5, 0.5, 0.03]},
    {'id': 'ghost', 'key': 'decor.plant', 'near': [9, 0, 9], 'size': [0.4, 1.0, 0.4]},
]}


class ProxyCompare(unittest.TestCase):
    def setUp(self):
        self.rep = pc.report(SCAN, TRUTH)
        self.by = {i['id']: i for i in self.rep['items']}

    def test_matching_by_cluster_prefix_and_by_nearest_row(self):
        self.assertEqual(self.by['rad-1']['clusterId'], 'aaaa1111')
        self.assertEqual(self.by['rad-2']['clusterId'], 'aaaa2222')
        self.assertEqual(self.rep['unmatched'], ['ghost'])
        self.assertEqual(self.rep['proxyRows'], 4)

    def test_errors_and_verdicts_against_the_targets(self):
        r1 = self.by['rad-1']
        self.assertEqual(r1['errors']['w']['errCm'], 0.0)
        self.assertAlmostEqual(r1['errors']['h']['errPct'], 3.3, 1)
        self.assertAlmostEqual(r1['errors']['d']['errCm'], 1.0, 1)           # standoff 31 vs 30 cm, target 4 cm
        self.assertAlmostEqual(r1['errors']['base']['errCm'], -0.0 + (0.6 - 0.62 / 2 - 0.0 - 0.3) * 100, 1)
        self.assertEqual(r1['verdict'], 'pass')
        r2 = self.by['rad-2']
        self.assertEqual(r2['verdict'], 'fail')
        self.assertIn('w', r2['fails'])                                      # 0.9 against 0.6 is 50 %, target 10 %

    def test_a_default_axis_is_not_an_error_and_never_on_groups_have_no_verdict(self):
        p = self.by['plant-1']
        self.assertEqual(p['status']['d'], 'default')
        self.assertNotIn('d', p.get('fails', []))                            # d 0.45 vs 0.5 is 10 % but it is `default`
        self.assertAlmostEqual(p['errors']['centre']['errCm'], 5.0, 1)
        self.assertEqual(p['verdict'], 'pass')
        self.assertEqual(self.by['art-1']['verdict'], 'ray-only')

    def test_per_class_measured_rate_and_the_switch_on_rule(self):
        classes = self.rep['classes']
        self.assertEqual(classes['climate.radiator']['measured'], {'w': 2, 'h': 2, 'd': 2})
        self.assertFalse(classes['climate.radiator']['switchOn'])            # one failing item
        self.assertFalse(classes['decor.plant']['switchOn'])                 # one item only: the rule needs two
        self.assertFalse(classes['decor.wall_art']['switchOn'])              # never switched on

    def test_cli_prints_a_table_and_writes_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            scan, truth, out = Path(tmp) / 'scan.json', Path(tmp) / 'truth.json', Path(tmp) / 'out.json'
            scan.write_text(json.dumps(SCAN)); truth.write_text(json.dumps(TRUTH))
            done = subprocess.run([sys.executable, '-I', str(HERE / 'proxy_compare.py'), str(scan), str(truth), '--json', str(out)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('per class', done.stdout)
            self.assertIn('no proxy row for: ghost', done.stdout)
            self.assertEqual(json.loads(out.read_text())['floorY'], 0.0)

    def test_yaw_and_group_mapping(self):
        self.assertEqual(pc.group_of('decor.plant', 'floor'), 'floorUpright')
        self.assertEqual(pc.group_of('lighting.chandelier', 'ceiling'), 'ceilingHanging')
        self.assertEqual(pc.group_of('textiles.curtain', 'wall'), 'curtain')
        item = {'id': 'y', 'key': 'decor.plant', 'size': [0.45, 1.0, None], 'yawDeg': 30}
        r = row('x', 'decor.plant', 'floor', [0, 0, 0], [0.45, 1.0, 0.45], [0, 0.5, 0])
        r['proxy']['box']['yaw'] = math.radians(45)
        out = pc.compare_item(item, r, 0.0)
        self.assertEqual(out['errors']['yaw']['errDeg'], 15.0)
        self.assertIn('yaw', out['fails'])


if __name__ == '__main__':
    unittest.main()
