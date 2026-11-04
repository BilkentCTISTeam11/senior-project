"""CV2-05f screens, contracts and sampling: synthetic data only. Run with python3 -I -B (KEYIF_A_TOOLS = A's read-only tools)."""
import copy
import hashlib
import json
import os
from pathlib import Path
import random
import re
import sys
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
import fixture_cv2_05f as kit  # noqa: E402

screens, sampler = kit.runner.screens, kit.sampler
contracts = kit.runner.contracts
A_TOOLS = kit.A_TOOLS
POLICY = json.loads((HERE / 'cv2-05f-policy.json').read_text())


def policy(**front):
    value = copy.deepcopy(POLICY)
    value['frontScreen'].update(front)
    return value


class Scale(unittest.TestCase):
    def test_scale_basis_five_percent_or_five_mm(self):
        self.assertFalse(screens.scale_basis_mismatch([1.0, .5, .4], dict(width=1.04, height=.5, depth=.4)))
        self.assertTrue(screens.scale_basis_mismatch([1.0, .5, .4], dict(width=1.06, height=.5, depth=.4)))
        self.assertFalse(screens.scale_basis_mismatch([.05, .5, .4], dict(width=.054, height=.5, depth=.4)))  # 5 mm floor beats 5%
        self.assertTrue(screens.scale_basis_mismatch([.05, .5, .4], dict(width=.056, height=.5, depth=.4)))

    def test_axes_mapping_and_invalid_ext(self):
        self.assertEqual(screens.axes_from_ext([1, 2, 3]), dict(width=1, height=2, depth=3))
        for bad in (None, [1, 2], [1, 0, 3], [1, 2, float('nan')]):
            with self.assertRaises(screens.ScreenError):
                screens.axes_from_ext(bad)

    def test_scale_outlier_uses_largest_dimension_only(self):
        pool = [1.0, 1.1, .9, 1.2, 1.0]
        p = copy.deepcopy(POLICY)
        self.assertFalse(screens.scale_outlier(1.3, pool, p))
        self.assertTrue(screens.scale_outlier(5.0, pool, p))          # > 4.5 m absolute
        self.assertTrue(screens.scale_outlier(.02, pool, p))          # < 3 cm absolute
        self.assertTrue(screens.scale_outlier(4.2, pool, p))          # > 4 x median
        self.assertFalse(screens.scale_outlier(.3, [.3, .3, .3, .3, .3], p))
        # a thin-by-design item (rug): the smallest dimension is never screened
        self.assertFalse(screens.scale_outlier(screens.largest_dimension([2.0, .01, 3.0]), [3.0] * 6, p))
        self.assertFalse(screens.scale_outlier(100, [1], dict(p, scale=dict(p['scale'], absoluteMaxM=1000))))  # too few samples: no category test

    def test_margins_for_the_edge_panel(self):
        p = copy.deepcopy(POLICY)
        pool = [1.0] * 10
        self.assertAlmostEqual(screens.scale_margin(4.4, pool, p), min(abs(4.4 - 4.5) / 4.5, abs(4.4 - 4.0) / 4.0))
        self.assertGreater(screens.scale_margin(1.0, pool, p), screens.scale_margin(3.9, pool, p))
        self.assertIsNone(screens.geometry_margin(dict(height=.5, depth=.4), [.5] * 3, [.4] * 3, p))
        heights, depths = [.5 + i / 1000 for i in range(100)], [.4 + i / 1000 for i in range(100)]
        self.assertGreater(screens.geometry_margin(dict(height=.55, depth=.45), heights, depths, p), screens.geometry_margin(dict(height=1.2, depth=.45), heights, depths, p))

    def test_geometry_and_caps(self):
        p = copy.deepcopy(POLICY)
        heights, depths = [.5 + i / 1000 for i in range(100)], [.4 + i / 1000 for i in range(100)]
        self.assertFalse(screens.geometry_suspect(dict(height=.55, depth=.45), heights, depths, p))
        self.assertTrue(screens.geometry_suspect(dict(height=2.5, depth=.45), heights, depths, p))
        self.assertTrue(screens.geometry_suspect(dict(height=.55, depth=.05), heights, depths, p))
        self.assertFalse(screens.geometry_suspect(dict(height=9, depth=9), heights[:3], depths[:3], p))  # pool below minSamples
        self.assertTrue(screens.category_cap_exceeded(dict(height=1.2, depth=.4, width=.5), 'sehpa', p))
        self.assertFalse(screens.category_cap_exceeded(dict(height=1.0, depth=.4, width=.5), 'sehpa', p))
        self.assertTrue(screens.category_cap_exceeded(dict(height=.1, depth=.4, width=.5), 'kirlent', p))
        self.assertFalse(screens.category_cap_exceeded(dict(height=9, depth=9, width=9), 'dolap', p))

    def test_policy_v3_kirlent_caps_take_the_patio_cushions_but_not_kirlent_filed_furniture(self):
        v3 = json.loads((HERE.parents[1] / 'docs/tasks/catalog/cv2-05f-run-20261029/cv2-05f-policy-v3.json').read_text())
        v2 = json.loads((HERE.parents[1] / 'docs/tasks/catalog/cv2-05f-run-20261029/cv2-05f-policy-v2.json').read_text())
        dims = lambda w, h, d: dict(width=w, height=h, depth=d)
        patio = [dims(.468, .133, .49), dims(1.194, .174, .511), dims(.519, .605, .571), dims(.799, .725, .74), dims(.526, .863, 1.016), dims(.582, .622, 1.663)]
        furniture = [dims(2.39, 1.091, .907), dims(2.334, .996, .878), dims(.727, 1.099, .745), dims(1.015, .965, .939)]      # the Red Hook bench (1.259 m) is not held by the cap: an item override in category-rules moves it to puf
        throw_pillow = dims(.6, .6, .2)
        patio_plus_noise = [dims(w * 1.06, h * 1.06, d * 1.06) for w, h, d in ((1.194, .174, .511), (.582, .622, 1.663), (.526, .863, 1.016))]      # measured size can differ from the abo ext by up to 6%
        for size in patio:
            self.assertTrue(screens.category_cap_exceeded(size, 'kirlent', v2))
            self.assertFalse(screens.category_cap_exceeded(size, 'kirlent', v3))
        for size in patio_plus_noise:
            self.assertFalse(screens.category_cap_exceeded(size, 'kirlent', v3))
        for size in furniture:
            self.assertTrue(screens.category_cap_exceeded(size, 'kirlent', v3))
        self.assertFalse(screens.category_cap_exceeded(throw_pillow, 'kirlent', v3))
        self.assertEqual({k: v for k, v in v2['categoryCaps'].items() if k != 'kirlent'}, {k: v for k, v in v3['categoryCaps'].items() if k != 'kirlent'})
        self.assertEqual({k: v for k, v in v2.items() if k not in ('categoryCaps', 'status')}, {k: v for k, v in v3.items() if k not in ('categoryCaps', 'status')})


def population(category, n, positive, magnitude=.2, family_prefix='f'):
    return [dict(id=f'{category}-{i}', category=category, family=f'{family_prefix}-{category}-{i}', c=magnitude if i < positive else -magnitude) for i in range(n)]


class Front(unittest.TestCase):
    def setUp(self):
        self.policy = policy(minInformative=10)

    def test_consensus_needs_enough_agreement_and_references(self):
        rows = population('a', 20, 19)                      # 95% agree
        refs = population('ref-a', 3, 3)
        for r in refs:
            r['category'] = 'a'
        table = screens.consensus_table(rows, refs, self.policy)
        self.assertTrue(table['a']['consensus'] and table['a']['sign'] == 1)
        split = screens.consensus_table(population('b', 20, 12), [], self.policy)       # 60% agree
        self.assertFalse(split['b']['consensus'])
        opposing = [dict(id='r', category='a', family=None, c=-.2) for _ in range(3)]
        self.assertFalse(screens.consensus_table(rows, opposing, self.policy)['a']['consensus'])
        tiny = screens.consensus_table(population('c', 4, 4), [], self.policy)
        self.assertFalse(tiny['c']['consensus'])            # fewer informative models than minInformative

    def test_verdicts(self):
        rows = population('a', 20, 19)
        result = screens.front_screen(rows, [], self.policy)
        self.assertEqual(result['flagged'], ['a-19'])
        self.assertEqual(result['verdicts']['a-0'], 'front_screened')
        self.assertEqual(result['coverage']['a'], dict(front_screened=19, front_unscreened=0, front_suspect_flipped=1))
        # a family sharing the minority sign is a different design, not a flip
        sibling = rows + [dict(id='a-sib', category='a', family=rows[19]['family'], c=-.3)]
        again = screens.front_screen(sibling, [], self.policy)
        self.assertEqual(again['flagged'], [])
        # symmetric models are never flagged; no-consensus categories are admitted unscreened
        symmetric = [dict(r, c=.0) if r['id'] == 'a-19' else r for r in rows]
        self.assertEqual(screens.front_screen(symmetric, [], self.policy)['flagged'], [])
        mixed = rows + population('z', 3, 3)
        self.assertEqual(screens.front_screen(mixed, [], self.policy)['verdicts']['z-0'], 'front_unscreened')
        self.assertAlmostEqual(screens.front_screen(mixed, [], self.policy)['decidable_share'], 20 / 23)

    def test_review_list_cap_stops_the_run(self):
        rows = population('a', 400, 340)                    # 15% minority, 60 flagged: below the cap
        self.assertEqual(len(screens.front_screen(rows, [], self.policy)['flagged']), 60)
        tight = copy.deepcopy(self.policy)
        tight['frontScreen']['reviewListCap'] = 10
        with self.assertRaises(screens.FrontReviewListTooLarge):
            screens.front_screen(rows, [], tight)

    def test_shuffled_sign_control_and_reference_rate(self):
        rows = population('a', 100, 100) + population('b', 100, 100, magnitude=.3)
        control = screens.shuffled_sign_control(rows, [], self.policy, 'seed')
        self.assertEqual(control['models'], 20)
        self.assertGreaterEqual(control['recall'], .9)
        self.assertTrue(control['passed'])
        self.assertEqual(control, screens.shuffled_sign_control(rows, [], self.policy, 'seed'))   # deterministic
        refs = population('a', 40, 39)
        table = screens.consensus_table([], refs, self.policy)
        rate = screens.reference_flag_rate(refs, table, self.policy)
        self.assertEqual((rate['flagged'], rate['models']), (1, 40))
        self.assertTrue(rate['passed'])
        self.assertLess(rate['wilson95'][0], rate['rate'] < rate['wilson95'][1] and rate['rate'] or 1)
        noisy = population('a', 40, 36)     # consensus holds (90%) but 10% of the references would be flagged
        bad = screens.reference_flag_rate(noisy, screens.consensus_table([], noisy, self.policy), self.policy)
        self.assertFalse(bad['passed'])

    def test_real_reference_distribution_needs_the_separate_calibration_minimum(self):
        # shape of the 212 seeded references: 46 categories, at most 9 per category (9, 9, 9, 8, 8, 8, 6, 6, then 3 or 4 each)
        sizes = [9, 9, 9, 8, 8, 8, 6, 6] + [4] * 35 + [3] * 3
        self.assertEqual((len(sizes), sum(sizes)), (46, 212))
        refs = []
        for n, size in enumerate(sizes):
            for i in range(size):
                minority = size == 9 and i == 0                      # one dissenting model in each 9-model category (89% agree)
                refs.append(dict(id=f'r{n}-{i}', category=f'c{n}', family=f'fam{n}-{i}', c=-.2 if minority else .2))
        p = policy()
        self.assertEqual(p['frontScreen']['minInformative'], 10)
        self.assertEqual(sum(t['consensus'] for t in screens.consensus_table([], refs, p).values()), 0)      # the S5 value: nothing to calibrate on
        cal = p['frontScreen']['calibrationMinInformative']
        table = screens.consensus_table([], refs, p, cal)
        self.assertEqual(sum(t['consensus'] for t in table.values()), 43)           # every category with at least 4 references
        self.assertFalse(table['c45']['consensus'])                               # 3 references: below the calibration minimum
        control = screens.shuffled_sign_control(refs, [], p, 'seed', table=table)
        self.assertGreater(control['models'], 10)
        self.assertTrue(control['passed'])
        rate = screens.reference_flag_rate(refs, table, p)
        self.assertEqual((rate['flagged'], rate['models']), (3, 212))              # the three dissenters of the 9-model categories
        self.assertTrue(rate['passed'])

    def test_wilson_known_value(self):
        low, high = screens.wilson(0, 160)
        self.assertEqual(low, 0.0)
        self.assertAlmostEqual(high, 0.0235, places=3)


class Images(unittest.TestCase):
    def test_distinctness_and_near_duplicates(self):
        p = copy.deepcopy(POLICY)
        a = dict(sha256='a', dhash='0' * 16, width=1200, height=1200)
        b = dict(sha256='b', dhash='0' * 15 + '3', width=1200, height=1200)       # 2 bits apart
        c = dict(sha256='c', dhash='f' * 16, width=1200, height=1200)
        small = dict(sha256='d', dhash='5' * 16, width=700, height=1200)
        self.assertEqual(screens.image_distinctness([a, b], p), (2, 1))
        self.assertTrue(screens.images_near_duplicate([a, b], p))
        self.assertFalse(screens.images_near_duplicate([a, c], p))
        self.assertEqual(screens.image_distinctness([a, a], p), (1, 1))           # same sha is one image
        self.assertEqual(screens.image_distinctness([a, small], p)[0], 1)         # short edge < 800
        self.assertFalse(screens.images_near_duplicate([a], p))                   # the sha-level gate handles that

    def test_threshold_chooser_keeps_every_reference_pair_distinct(self):
        self.assertEqual(screens.max_safe_dhash_threshold([[20, 25], [18]], 10), 10)
        self.assertEqual(screens.max_safe_dhash_threshold([[20, 3], [18]], 10), 2)
        self.assertEqual(screens.max_safe_dhash_threshold([], 10), 10)
        self.assertEqual(screens.hamming('0' * 16, 'f' * 16), 64)

    def test_record_level_threshold_steps_down_and_dropped_duplicates_are_listed(self):
        p = copy.deepcopy(POLICY)
        a = dict(sha256='a', dhash='0' * 16, width=1200, height=1200)
        a2 = dict(sha256='a2', dhash='0' * 16, width=1200, height=1200)             # the same photo re-encoded (distance 0)
        b = dict(sha256='b', dhash='f' * 16, width=1200, height=1200)
        c3 = dict(sha256='c', dhash='0' * 15 + '7', width=1200, height=1200)       # 3 bits from a
        cap = p['images']['dhashHammingCap']
        # a record with a re-encode but one more distinct image never blocks, whatever the threshold; the PAIR rule would refuse every threshold >= 0
        self.assertEqual(screens.record_level_safe_threshold([[a, a2, b]], p, cap), cap)
        self.assertEqual(screens.max_safe_dhash_threshold([[0, 64, 64]], cap), -1)
        # a record whose only two images are 3 bits apart blocks from threshold 3 on
        self.assertEqual(screens.record_level_safe_threshold([[a, c3]], p, cap), 2)
        # the minimum over records decides
        self.assertEqual(screens.record_level_safe_threshold([[a, a2, b], [a, c3]], p, cap), 2)
        # a record with fewer than minDistinct sha-distinct images is not this screen's business
        self.assertEqual(screens.record_level_safe_threshold([[a]], p, cap), cap)
        p['images']['dhashHammingThreshold'] = 4
        dropped = screens.dropped_duplicates({'R1': [a, a2, b], 'R2': [a, c3]}, p)
        self.assertEqual([(d['record'], d['distance']) for d in dropped], [('R1', 0), ('R2', 3)])
        p['images']['dhashHammingThreshold'] = 2
        self.assertEqual([(d['record'], d['distance']) for d in screens.dropped_duplicates({'R1': [a, a2, b], 'R2': [a, c3]}, p)], [('R1', 0)])
        p['images']['dhashHammingThreshold'] = -1
        self.assertEqual(screens.dropped_duplicates({'R1': [a, a2, b]}, p), [])


class Contracts(unittest.TestCase):
    defaults = json.loads((HERE / 'bulk-mount-defaults.json').read_text())

    def receipt(self, sid='abo-B1'):
        stats = dict(bounds=dict(min=[-.3, 0, -.2], max=[.3, .5, .2]), size=dict(width=.6, depth=.4, height=.5))
        return dict(status='numeric_pass', source_id=sid, input_sha256='1' * 64, primary=dict(path='/x/primary.glb', sha256='1' * 64, stats=stats))

    def test_reviewer_pattern_and_no_human_reviewer(self):
        reviewer = contracts.reviewer_for('a' * 64, 'b' * 64)
        self.assertRegex(reviewer, r'^numeric-gate:cv2-05f-front-features-[0-9a-f]{12}$')
        row, mount = contracts.build_contract('abo-B1', 'sehpa', self.receipt(), dict(path='/x/receipt.json', sha256='2' * 64), dict(path='/x/f.json', sha256='3' * 64), reviewer, self.defaults)
        self.assertFalse(contracts.human_looking(row))
        self.assertEqual((row['anchor'], mount, row['origin_policy'], row['import_ready']), ('FLOOR', 'floor', 'editor_bbox_bottom_center', False))
        self.assertEqual(row['front_evidence']['view_receipt_sha256'], '3' * 64)
        for human in ('owner (Ulaş)', 'root', 'numeric-gate:cv2-05f-policy-abcdef012345', 'numeric-gate:cv2-05f-front-features-XYZ'):
            with self.assertRaises(ValueError):
                contracts.build_contract('abo-B1', 'sehpa', self.receipt(), dict(path='/x', sha256='2' * 64), dict(path='/x', sha256='3' * 64), human, self.defaults)
        row['front_evidence']['reviewer'] = 'owner (Ulaş)'
        self.assertTrue(contracts.human_looking(row))
        # the policy is deliberately not in the reviewer: a policy change must not rewrite S2 rows
        self.assertNotEqual(reviewer, contracts.reviewer_for('a' * 64, 'c' * 64))

    def test_anchor_table(self):
        for category, anchor, mount in (('tablo', 'WALL', 'wall'), ('avize-sarkit', 'CEILING', 'ceiling'), ('masa-lambasi', 'FLOOR', 'surface'), ('kirlent', 'FLOOR', 'surface'), ('yatak-basligi', 'FLOOR', 'floor')):
            self.assertEqual(contracts.anchor_for(self.defaults, 'abo-X', category)[:2], (anchor, mount))
        self.assertTrue(contracts.anchor_for(self.defaults, 'abo-X', 'masa-lambasi')[2])
        self.assertEqual(contracts.anchor_for(self.defaults, 'abo-B07K7NYB8K', 'dolap')[:2], ('WALL', 'wall'))
        with self.assertRaises(ValueError):
            contracts.anchor_for(self.defaults, 'abo-X', 'no-such-category')

    def test_rows_pass_the_pinned_contract_reason_bytes(self):
        reviewer = contracts.reviewer_for('a' * 64, 'b' * 64)
        rows = [contracts.build_contract(f'abo-B{n}', cat, self.receipt(f'abo-B{n}'), dict(path='/x/r.json', sha256='2' * 64), dict(path='/x/f.json', sha256='3' * 64), reviewer, self.defaults)[0]
                for n, cat in enumerate(('sehpa', 'tablo', 'avize-sarkit', 'masa-lambasi', 'kirlent'))]
        path = Path(kit.tempfile.mkdtemp(dir='/private/tmp')) / 'rows.jsonl'
        path.write_text('\n'.join(json.dumps(r) for r in rows) + '\n')
        self.addCleanup(lambda: kit.shutil.rmtree(path.parent))
        self.assertEqual(contracts.contract_reasons('node', A_TOOLS / 'normalize-origin.mjs', path), [None] * 5)
        broken = dict(rows[0], anchor='SURFACE')   # SURFACE needs a support parent: the pinned bytes refuse it
        path.write_text(json.dumps(broken) + '\n')
        self.assertEqual(contracts.contract_reasons('node', A_TOOLS / 'normalize-origin.mjs', path), ['UNRESOLVED_ANCHOR_OR_FRONT'])
        # a modified copy of A's tool is refused by its pin
        fake = path.parent / 'normalize-origin.mjs'
        fake.write_bytes((A_TOOLS / 'normalize-origin.mjs').read_bytes() + b'\n')
        with self.assertRaises(ValueError):
            contracts.contract_reasons('node', fake, path)


def anchors(n=600):
    rng = random.Random(7)
    cats = ['sehpa', 'kanepe', 'tablo', 'hali', 'ayna', 'avize-sarkit', 'dolap']
    weights = [30, 20, 15, 12, 8, 5, 10]
    rows = []
    for i in range(n):
        category = rng.choices(cats, weights)[0]
        mount = 'wall' if category in ('tablo', 'ayna') else 'ceiling' if category == 'avize-sarkit' else 'floor'
        rows.append(dict(id=f'abo-{i:05d}', category=category, mount=mount, margins=dict(front=rng.random(), scale=rng.random(), geometry=rng.random()), refCount=rng.randint(0, 10)))
    return rows


class Sampling(unittest.TestCase):
    sha = hashlib.sha256(b'bundle').hexdigest()

    def test_binomial_numbers_of_the_spec(self):
        self.assertEqual([round(sampler.upper_bound(k, 160) * 100, 1) for k in range(4)], [1.9, 2.9, 3.9, 4.8])
        self.assertEqual(round(sampler.upper_bound(4, 260) * 100, 1), 3.5)
        self.assertEqual([round(sampler.hold_probability(r, 160, 3) * 100, 1) for r in (.005, .01, .02, .03)], [4.7, 21.6, 62.3, 86.1])
        self.assertEqual([round(sampler.hold_probability(r, 160, 35) * 100, 1) for r in (.15, .20, .25)], [1.3, 30.5, 84.2])

    def test_draw_is_deterministic_and_reproducible_from_the_bundle_sha(self):
        rows = anchors()
        flagged, siblings = ['abo-00001', 'abo-00002'], [dict(id=f'sib-{i}') for i in range(40)]
        one = sampler.draw(rows, flagged, siblings, POLICY, self.sha)
        self.assertEqual(one, sampler.draw(list(reversed(rows)), flagged, siblings, POLICY, self.sha))   # order-free
        self.assertNotEqual(one['partA'], sampler.draw(rows, flagged, siblings, POLICY, hashlib.sha256(b'other').hexdigest())['partA'])
        self.assertEqual(one['seed'], hashlib.sha256((self.sha + 'cv2-05f-sample-v1').encode()).hexdigest())
        self.assertEqual(len(one['partA']), 160)
        self.assertEqual(len(one['siblingSmoke']), 30)
        self.assertEqual(one['flagSheet'], sorted(flagged))
        with self.assertRaises(sampler.SampleError):
            sampler.seed_for('xyz')

    def test_part_a_is_plain_random_without_category_minimum(self):
        rows = [dict(id=f'abo-{i}', category='sehpa' if i < 590 else 'rare', mount='floor') for i in range(600)]
        drawn = sampler.draw(rows, [], [], POLICY, self.sha)
        cats = [next(r['category'] for r in rows if r['id'] == i) for i in drawn['partA']]
        self.assertLess(cats.count('rare'), 3 + 1)   # proportional: about 160 * 10/600 = 2.7 expected, never topped up
        # the minimum-per-category supplement lives in Part B only
        chosen = set(drawn['partA']) | set(drawn['partB'])
        self.assertGreaterEqual(sum(1 for r in rows if r['id'] in chosen and r['category'] == 'rare'), 3)

    def test_part_b_coverage_counts(self):
        rows = anchors(1500)
        drawn = sampler.draw(rows, [], [], POLICY, self.sha)
        chosen = set(drawn['partA']) | set(drawn['partB'])
        by_id = {r['id']: r for r in rows}
        count = lambda f: sum(1 for i in chosen if f(by_id[i]))
        self.assertGreaterEqual(count(lambda r: r['mount'] == 'wall'), 10)
        self.assertGreaterEqual(count(lambda r: r['mount'] == 'ceiling'), 5)
        self.assertGreaterEqual(count(lambda r: r['category'] == 'tablo'), 30)
        self.assertGreaterEqual(count(lambda r: r['category'] == 'hali'), 20)
        for category in {r['category'] for r in rows}:
            self.assertGreaterEqual(count(lambda r, c=category: r['category'] == c), 3)
        self.assertFalse(set(drawn['partA']) & set(drawn['partB']))

    def test_shortfalls_rows_and_two_stage_probabilities(self):
        rows = [dict(id=f'abo-{i}', category='sehpa', mount='floor') for i in range(200)] + [dict(id=f'abo-t{i}', category='tablo', mount='wall') for i in range(12)]
        drawn = sampler.draw(rows, [], [], POLICY, self.sha)
        self.assertEqual(drawn['shortfalls']['tablo'], dict(required=30, available=12))
        self.assertEqual(drawn['shortfalls']['ceiling'], dict(required=5, available=0))
        self.assertNotIn('wall', drawn['shortfalls'])                                   # 12 wall cards >= 10
        margins = [dict(id=f'abo-{i}', category='sehpa', mount='floor', family=f'f{i}', siblingOfSeeded=i % 2 == 1, refCount=3, margins=dict(front=.2, scale=.5, geometry=None)) for i in range(6)]
        anchors, siblings = sampler.sample_rows(margins, ['abo-0', 'abo-2'], ['abo-1'])
        self.assertEqual(([r['id'] for r in anchors], siblings), (['abo-0', 'abo-2'], [dict(id='abo-1')]))
        for bad in ((['abo-0', 'abo-0'], []), (['abo-99'], []), (['abo-0'], ['abo-0'])):
            with self.assertRaises(sampler.SampleError):
                sampler.sample_rows(margins, *bad)
        p = {k: sampler.two_stage_probabilities(r, POLICY) for k, r in (('a', .005), ('b', .01), ('c', .02), ('d', .03))}
        self.assertEqual([round(p[k]['hold_or_second_draw'] * 100, 1) for k in 'abcd'], [4.7, 21.6, 62.3, 86.1])
        self.assertEqual([round(p[k]['final_hold'] * 100, 1) for k in 'abcd'], [1.2, 11.4, 53.2, 83.2])
        self.assertEqual(POLICY['sampling']['blockingSecondDrawAt'], 3)
        self.assertEqual(POLICY['sampling']['blockingHoldAt'], 4)

    def test_part_c_buckets_and_second_draw(self):
        rows = anchors()
        drawn = sampler.draw(rows, [], [], POLICY, self.sha)
        taken = set(drawn['partA']) | set(drawn['partB'])
        c = drawn['partC']
        self.assertEqual(set(c), {'front', 'scale', 'geometry', 'fewReferences'})
        for name, ids in c.items():
            self.assertLessEqual(len(ids), 10)
            self.assertFalse(set(ids) & taken)
        by_id = {r['id']: r for r in rows}
        self.assertTrue(all(by_id[i]['margins']['scale'] <= .10 for i in c['scale']))
        fronts = [by_id[i]['margins']['front'] for i in c['front']]
        self.assertEqual(fronts, sorted(fronts))
        seen = taken | {i for ids in c.values() for i in ids}
        second = sampler.second_draw(rows, seen, POLICY, self.sha)
        self.assertEqual(len(second), 100)
        self.assertFalse(set(second) & seen)
        with self.assertRaises(sampler.SampleError):
            sampler.second_draw(rows[:90], set(), POLICY, self.sha)
        with self.assertRaises(sampler.SampleError):
            sampler.flag_sheet([f'x{i}' for i in range(151)], POLICY)

    def results(self, defects_by_index, part='A', n=160):
        return [dict(id=f'abo-{i}', part=part, category='sehpa' if i % 2 else 'kanepe', defects=defects_by_index.get(i, [])) for i in range(n)]

    def test_decision_rules(self):
        accept = sampler.decide(self.results({0: ['front'], 1: ['front']}), POLICY)
        self.assertTrue(accept['publish'])
        hold = sampler.decide(self.results({i: ['scale'] for i in range(4)}), POLICY)
        self.assertEqual([h['cls'] for h in hold['hold']], ['scale'])
        self.assertFalse(hold['publish'])
        three = sampler.decide(self.results({i: ['brand'] for i in range(3)}), POLICY)
        self.assertEqual(three['second_draw_required'], ['brand'])
        self.assertFalse(three['publish'])
        quiet = [dict(id=f's{i}', part='second', category='sehpa', defects=[]) for i in range(100)]
        self.assertTrue(sampler.decide(self.results({i: ['brand'] for i in range(3)}), POLICY, quiet)['publish'])
        noisy = [dict(id=f's{i}', part='second', category='sehpa', defects=['brand'] if i < 2 else []) for i in range(100)]
        held = sampler.decide(self.results({i: ['brand'] for i in range(3)}), POLICY, noisy)
        self.assertEqual(held['hold'][0]['count'], 5)
        soft = sampler.decide(self.results({i: ['category'] for i in range(35)}), POLICY)
        self.assertEqual(soft['hold'][0]['cls'], 'soft')
        self.assertTrue(sampler.decide(self.results({i: ['category'] for i in range(34)}), POLICY)['publish'])
        # a single category with >= 3 soft defects among >= 4 cards is held on its own (returned as held_categories), the rest may publish
        review = sampler.decide(self.results({i: ['photo'] for i in (1, 3, 5)}), POLICY)
        self.assertTrue(review['publish'])
        self.assertEqual(review['held_categories'][0]['category'], 'sehpa')
        with self.assertRaises(sampler.SampleError):
            sampler.decide(self.results({0: ['mystery']}), POLICY)
        with self.assertRaises(sampler.SampleError):
            sampler.decide(self.results({}, n=100), POLICY)


if __name__ == '__main__':
    unittest.main()
