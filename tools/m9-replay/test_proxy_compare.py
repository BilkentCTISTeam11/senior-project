"""Tests for proxy_compare.py on SYNTHETIC numbers only (a hand-made 4 x 3 m room, scan block and tape table; never point this at a real scan in a test).
Run: python3 -I tools/m9-replay/test_proxy_compare.py."""
import itertools
import json
import math
import random
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import proxy_compare as pc  # noqa: E402

# Room x in [-2, 2], z in [-1.5, 1.5], floor 0, ceiling 2.5. Wall 1 (z = -1.5) has an inward normal, wall 3 (x = 2) an OUTWARD one: the compare decides the inside from the room's centre.
WALLS = [
    {'id': 'AAAA0001-0000', 'x': 0, 'y': 1.25, 'z': -1.5, 'yaw': 0.0, 'width': 4.0, 'height': 2.5},
    {'id': 'BBBB0002-0000', 'x': 0, 'y': 1.25, 'z': 1.5, 'yaw': math.pi, 'width': 4.0, 'height': 2.5},
    {'id': 'CCCC0003-0000', 'x': 2, 'y': 1.25, 'z': 0, 'yaw': math.pi / 2, 'width': 3.0, 'height': 2.5},
    {'id': 'DDDD0004-0000', 'x': -2, 'y': 1.25, 'z': 0, 'yaw': -math.pi / 2, 'width': 3.0, 'height': 2.5},
]


def proc_wall(row):
    c, s = math.cos(row['yaw']), math.sin(row['yaw'])
    t = [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, row['x'], row['y'], row['z'], 1]
    return {'identifier': row['id'], 'transform': t, 'dimensions': {'x': row['width'], 'y': row['height']}}


def proxy_row(cid, key, surface, centre, size, axes=('measured', 'measured', 'measured'), src='depth', yaw=0.0, **extra):
    box = {'center': centre, 'size': size, 'yaw': yaw}
    proxy = {'src': src, 'axes': list(axes), 'frames': 8, 'flags': [], 'facing': 'view'}
    proxy['box' if src == 'depth' else 'fit'] = box
    if src != 'depth':
        proxy['box'] = {'center': centre, 'size': [0.5, 0.5, 0.1], 'yaw': 0.0}      # the RAY box: a different, wrong one
    proxy.update(extra)
    return {'clusterId': cid, 'key': key, 'surface': surface, 'position': centre, 'proxy': proxy}


def scan(rows):
    return {'detector': {'liveWalls': WALLS, 'clusters': rows}, 'walls': [proc_wall(w) for w in WALLS],
            'windows': [{'parentIdentifier': 'AAAA0001-0000', 'transform': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.5, 1.2, -1.5, 1], 'dimensions': {'x': 1.2, 'y': 1.0}}]}


# A radiator on wall 1: its left edge 1.0 m from the left corner (looking at the wall from inside, the left corner is x = -2), so its centre is at x = -2 + 1.0 + 0.3 = -0.7.
RAD_TRUTH = {'id': 'rad', 'key': 'climate.radiator', 'wall': 1, 'fromCorner': 'left', 'alongM': 1.0, 'size': [0.6, 0.6, 0.12], 'bottom': 0.12}
PLANT_TRUTH = {'id': 'plant', 'key': 'decor.plant', 'walls': {'1': 0.5, '3': 0.8}, 'size': [0.5, 1.0, 0.5], 'bottom': 0.0, 'angleToWall': 'parallel'}


class ProxyCompare(unittest.TestCase):
    def test_wall_numbers_lengths_corners_and_openings(self):
        text = pc.list_walls(scan([]))
        self.assertIn('wall 1  id AAAA0001  length 4.00 m  left corner: wall 4  right corner: wall 3', text)
        self.assertIn('window 1.20 x 1.00 m, centre 2.50 m from the left corner', text)      # x = 0.5 is 2.5 m from the left end at x = -2
        self.assertIn('wall 3  id CCCC0003  length 3.00 m', text)

    def test_wall_item_error_from_the_tape_along_the_wall(self):
        rep = pc.report(scan([proxy_row('r1', 'climate.radiator', 'wall', [-0.7 + 0.03, 0.42, -1.44], [0.6, 0.6, 0.12])]), {'items': [RAD_TRUTH]})
        e = rep['items'][0]
        self.assertAlmostEqual(e['errors']['centre']['errCm'], 3.0, 1)
        self.assertAlmostEqual(e['errors']['base']['errCm'], 0.0, 1)
        self.assertEqual(e['verdict'], 'pass')
        self.assertTrue(rep['classes']['climate.radiator']['ok'])

    def test_floor_item_distances_from_two_walls_and_the_outward_wall(self):
        # The plant centre 0.5 m from wall 1 (z = -1.0) and 0.8 m from wall 3 (x = 1.2); wall 3's stored normal points outward, the distance is still taken into the room.
        rep = pc.report(scan([proxy_row('p1', 'decor.plant', 'floor', [1.2, 0.5, -1.0], [0.5, 1.0, 0.5], yaw=0.0)]), {'items': [PLANT_TRUTH]})
        e = rep['items'][0]
        self.assertEqual(e['errors']['centre']['errCm'], 0.0)
        self.assertEqual(e['errors']['yaw']['errDeg'], 0.0)
        self.assertEqual(e['verdict'], 'pass')

    def test_yaw_is_modulo_180_and_modulo_90_when_w_and_d_may_swap(self):
        truth = dict(PLANT_TRUTH, key='storage.heater', angleToWall='parallel')
        row = lambda yaw, axes: proxy_row('h1', 'storage.heater', 'floor', [1.2, 0.5, -1.0], [0.5, 1.0, 0.5], axes=axes, yaw=yaw)
        wall_dir = math.atan2(pc.walls_of(scan([]))[0].axis[1], pc.walls_of(scan([]))[0].axis[0])
        self.assertAlmostEqual(wall_dir, 0.0)
        # A front facing the opposite way (yaw + pi) is the same box: 0 deg error. A quarter turn is 90 deg for a measured depth and 0 for a default one.
        self.assertEqual(pc.compare_item(truth, row(math.pi, ('measured',) * 3), pc.walls_of(scan([])), 0)['errors']['yaw']['errDeg'], 0.0)
        self.assertEqual(pc.compare_item(truth, row(math.pi / 2, ('measured',) * 3), pc.walls_of(scan([])), 0)['errors']['yaw']['errDeg'], 90.0)
        self.assertEqual(pc.compare_item(truth, row(math.pi / 2, ('measured', 'measured', 'default')), pc.walls_of(scan([])), 0)['errors']['yaw']['errDeg'], 0.0)

    def test_a_ray_row_is_judged_on_its_fit_not_on_the_ray_box(self):
        row = proxy_row('p2', 'decor.plant', 'floor', [1.2, 0.5, -1.0], [0.9, 1.0, 0.9], axes=('measured', 'measured', 'default'), src='ray')
        rep = pc.report(scan([row]), {'items': [PLANT_TRUTH]})
        e = rep['items'][0]
        self.assertAlmostEqual(e['errors']['w']['errPct'], 80.0, 1)         # the 0.9 fit against the 0.5 tape, not the 0.5 ray box that would show 0
        self.assertEqual(e['rayBox']['size'], [0.5, 0.5, 0.1])
        self.assertEqual(e['verdict'], 'fail')

    def test_default_depth_shift_for_the_centre(self):
        # A frontal plant: the fit's guessed d 0.3 puts the centre 0.1 m in front of the true 0.5 deep pot centre; with the true depth known that is not a centre error.
        row = proxy_row('p3', 'decor.plant', 'floor', [1.2, 0.5, -1.0 + 0.1], [0.5, 1.0, 0.3], axes=('measured', 'measured', 'default'), yaw=0.0)
        e = pc.compare_item(PLANT_TRUTH, row, pc.walls_of(scan([])), 0)
        self.assertAlmostEqual(e['errors']['centre']['errCm'], 0.0, 1)

    def test_switch_on_needs_depth_boxes_a_measured_axis_and_a_tape_position(self):
        ray_rows = [proxy_row(f'x{i}', 'decor.plant', 'floor', [1.2, 0.5, -1.0], [0.5, 1.0, 0.5], axes=('default',) * 3, src='ray') for i in range(2)]
        t = [dict(PLANT_TRUTH, id=f'p{i}', clusterId=f'x{i}') for i in range(2)]
        self.assertFalse(pc.report(scan(ray_rows), {'items': t})['classes']['decor.plant']['switchOn'])        # two ray rows with every axis default must not switch a class on
        depth_rows = [proxy_row(f'y{i}', 'decor.plant', 'floor', [1.2, 0.5, -1.0], [0.5, 1.0, 0.5]) for i in range(2)]
        t = [dict(PLANT_TRUTH, id=f'p{i}', clusterId=f'y{i}') for i in range(2)]
        self.assertTrue(pc.report(scan(depth_rows), {'items': t})['classes']['decor.plant']['switchOn'])
        no_position = [{k: v for k, v in i.items() if k != 'walls'} for i in t]
        self.assertFalse(pc.report(scan(depth_rows), {'items': no_position})['classes']['decor.plant']['switchOn'])   # no tape position: no switch-on
        self.assertFalse(pc.report(scan(depth_rows[:1]), {'items': t[:1]})['classes']['decor.plant']['switchOn'])     # one item only

    def test_merged_rows_are_skipped_and_noseed_rows_are_listed_apart(self):
        merged = proxy_row('m1', 'climate.radiator', 'wall', [-0.7, 0.42, -1.44], [0.6, 0.6, 0.12])
        merged['reason'] = 'merged'
        noseed = proxy_row('n1', 'decor.plant', 'floor', [1.2, 0.5, -1.0], [0.5, 1.0, 0.5], flags=['noSeed'])
        rep = pc.report(scan([merged, noseed]), {'items': [RAD_TRUTH, PLANT_TRUTH]})
        self.assertEqual(rep['unmatched'], ['rad'])
        self.assertEqual(rep['items'][0]['verdict'], 'noSeed')
        self.assertEqual(rep['noSeedRows'], ['n1'])
        self.assertFalse(rep['classes']['decor.plant']['switchOn'])

    def test_the_assignment_is_optimal(self):
        rng = random.Random(3)
        walls = pc.walls_of(scan([]))
        for _ in range(30):
            alongs = [rng.uniform(1.0, 2.0) for _ in range(5)]
            items = [{'id': i, 'key': 'climate.radiator', 'wall': 1, 'fromCorner': 'left', 'alongM': a, 'size': [0.4, 0.4, 0.1]} for i, a in enumerate(alongs)]
            rows = [proxy_row(f'r{j}', 'climate.radiator', 'wall', [-2 + rng.uniform(1.0, 2.4), 0.4, -1.4], [0.4, 0.4, 0.1]) for j in range(5)]
            picked = pc.assign(items, rows, walls)
            total = sum(pc.cost(items[i], rows[j], walls) for i, j in picked.items())
            best = min(sum(pc.cost(items[i], rows[p[i]], walls) for i in range(5)) for p in itertools.permutations(range(5)))
            self.assertEqual(len(picked), 5)
            self.assertAlmostEqual(total, best, places=6)

    def test_cluster_id_prefix_forces_the_row(self):
        near = proxy_row('aaaa', 'climate.radiator', 'wall', [-0.7, 0.42, -1.44], [0.6, 0.6, 0.12])
        far = proxy_row('bbbb', 'climate.radiator', 'wall', [1.5, 0.42, -1.44], [0.6, 0.6, 0.12])
        rep = pc.report(scan([near, far]), {'items': [dict(RAD_TRUTH, clusterId='bbbb')]})
        self.assertEqual(rep['items'][0]['clusterId'], 'bbbb')

    def test_concave_l_shaped_room_decides_the_inside_per_wall(self):
        # L-shaped room (6 walls). The notch walls have their inside AWAY from the centroid of the wall centres; a centroid test would flip them.
        pts = [(0, 0), (4, 0), (4, 2), (2, 2), (2, 4), (0, 4)]
        rows = []
        for i, (a, b) in enumerate(zip(pts, pts[1:] + pts[:1])):
            dx, dz = b[0] - a[0], b[1] - a[1]
            length = math.hypot(dx, dz)
            yaw = math.atan2(-dz, dx)          # axis (cos, -sin) = (dx, dz) / length
            rows.append({'id': f'LLLL000{i}', 'x': (a[0] + b[0]) / 2, 'y': 1.25, 'z': (a[1] + b[1]) / 2, 'yaw': yaw, 'width': length, 'height': 2.5})
        walls = pc.walls_of({'detector': {'liveWalls': rows}})
        for w in walls:
            probe = (w.cx + w.inward[0] * 0.05, w.cz + w.inward[1] * 0.05)
            self.assertTrue(pc.point_in_segments(probe, [((r['x'] - math.cos(r['yaw']) * r['width'] / 2, r['z'] + math.sin(r['yaw']) * r['width'] / 2),
                                                          (r['x'] + math.cos(r['yaw']) * r['width'] / 2, r['z'] - math.sin(r['yaw']) * r['width'] / 2)) for r in rows]), f'wall {w.index}')
        notch = walls[3]      # the wall from (2, 2) to (2, 4): the room is on its LEFT (x < 2), so a point at x = 1.5 is 0.5 m in
        self.assertAlmostEqual(notch.dist_in((1.5, 3.0)), 0.5, 6)
        self.assertAlmostEqual(walls[0].dist_in((1.0, 0.8)), 0.8, 6)

    def test_zero_unmatched_items_per_key_for_switch_on(self):
        rows = [proxy_row(f'y{i}', 'decor.plant', 'floor', [1.2, 0.5, -1.0], [0.5, 1.0, 0.5]) for i in range(2)]
        t = [dict(PLANT_TRUTH, id=f'p{i}', clusterId=f'y{i}') for i in range(2)] + [dict(PLANT_TRUTH, id='lost', clusterId='nomatch')]
        rep = pc.report(scan(rows), {'items': t})
        self.assertEqual(rep['classes']['decor.plant']['unmatched'], 1)
        self.assertFalse(rep['classes']['decor.plant']['switchOn'])

    def test_a_twin_on_the_opposite_wall_cannot_match(self):
        near = proxy_row('n', 'climate.radiator', 'wall', [-0.7, 0.42, -1.44], [0.6, 0.6, 0.12])           # wall 1 (z = -1.5)
        twin = proxy_row('t', 'climate.radiator', 'wall', [-0.7, 0.42, 1.44], [0.6, 0.6, 0.12])            # wall 2 (z = +1.5), the same x
        rep = pc.report(scan([twin]), {'items': [RAD_TRUTH]})
        self.assertEqual(rep['unmatched'], ['rad'])                                                         # only the twin exists: the named wall has no row
        self.assertEqual(pc.report(scan([twin, near]), {'items': [RAD_TRUTH]})['items'][0]['clusterId'], 'n')

    def test_a_wall_item_without_a_width_is_reported(self):
        rep = pc.report(scan([proxy_row('n', 'climate.radiator', 'wall', [-0.7, 0.42, -1.44], [0.6, 0.6, 0.12])]), {'items': [dict(RAD_TRUTH, size=[None, 0.6, 0.12])]})
        self.assertTrue(any('size[0]' in w for w in rep['warnings']))

    def test_cli_walls_and_report(self):
        with tempfile.TemporaryDirectory() as tmp:
            s, t, out = Path(tmp) / 'scan.json', Path(tmp) / 'truth.json', Path(tmp) / 'out.json'
            s.write_text(json.dumps(scan([proxy_row('r1', 'climate.radiator', 'wall', [-0.7, 0.42, -1.44], [0.6, 0.6, 0.12])])))
            t.write_text(json.dumps({'items': [RAD_TRUTH, PLANT_TRUTH]}))
            walls = subprocess.run([sys.executable, '-I', str(HERE / 'proxy_compare.py'), str(s), '--walls'], capture_output=True, text=True)
            self.assertEqual(walls.returncode, 0, walls.stderr)
            self.assertIn('wall 2', walls.stdout)
            done = subprocess.run([sys.executable, '-I', str(HERE / 'proxy_compare.py'), str(s), str(t), '--json', str(out)], capture_output=True, text=True)
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertIn('per class', done.stdout)
            self.assertIn('no proxy row for: plant', done.stdout)
            self.assertEqual(json.loads(out.read_text())['floorY'], 0.0)

    def test_docstring_has_the_turkish_how_to(self):
        self.assertIn('TURKCE KULLANIM', pc.__doc__)
        self.assertEqual(len([l for l in pc.__doc__.split('TURKCE KULLANIM')[1].split('TRUTH.json')[0].splitlines() if l[:2].rstrip('.').isdigit()]), 10)


if __name__ == '__main__':
    unittest.main()
