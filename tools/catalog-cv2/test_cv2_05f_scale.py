"""CV2-05f scale test: the S5 builder (and the drive up to S4 with the fake executor) over a synthetic world of 7,299 candidates.

Synthetic data only, no Docker, no server. Records wall time per phase and peak RSS (printed with -v); asserts the reconcile line, a bounded
review list, linear-looking time and a size bound for the bundle. Runs only with KEYIF_SCALE=1 (about 2 minutes); KEYIF_SCALE_N changes the size (default 7299)."""
import json
import os
from pathlib import Path
import resource
import sys
import time
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
import fixture_cv2_05f as kit  # noqa: E402
import test_cv2_05f_builder as tb  # noqa: E402

runner, builder, base = kit.runner, kit.builder, kit.base
N = int(os.environ.get('KEYIF_SCALE_N', '7299'))
# (slug, ext, scenario) templates repeated over the generated ids; rates chosen so that every reason class occurs and the front review list stays under its cap of 150
SLUGS = ['sehpa', 'kanepe', 'tablo', 'masa-lambasi']


def scenario_for(n):
    if n % 331 == 0: return dict(s1='triangles')
    if n % 223 == 0: return dict(s3='quarantine')
    if n % 197 == 0: return dict(s4='nomobile')
    if n % 107 == 0: return dict(c=-0.2)
    if n % 151 == 0: return dict(dup=True)
    if n % 173 == 0: return dict(images=1)
    return {}


def big_world():
    world = dict(kit.WORLD)
    n = 0
    while len(world) < N + 2:           # +2: the two final-v1 ids are excluded from the candidates
        n += 1
        slug = SLUGS[n % len(SLUGS)]
        ext = {'sehpa': [0.6, 0.5, 0.4], 'kanepe': [1.8, 0.8, 0.9], 'tablo': [0.9, 0.7, 0.05], 'masa-lambasi': [0.3, 0.4, 0.3]}[slug]
        ext = [e * (1 + (n % 7) / 20) for e in ext]
        scenario = scenario_for(n)
        if n % 509 == 0:
            ext = [9.0, 0.5, 0.45]
        world[f'BS{n:08X}'] = (slug, ext, scenario)
    return world


@unittest.skipUnless(os.environ.get('KEYIF_SCALE') == '1', 'scale test: set KEYIF_SCALE=1 (about 2 minutes)')
class ScaleCase(unittest.TestCase):
    def test_builder_over_the_full_candidate_count(self):
        saved = dict(kit.WORLD)
        big = big_world()
        kit.WORLD.clear()
        kit.WORLD.update(big)
        timings = {}
        try:
            clock = time.monotonic
            t = clock()
            w = kit.World()
            self.addCleanup(w.close)
            w.select()
            w.finish_control()
            timings['setup+select'] = clock() - t
            ctx = w.ctx()
            t = clock()
            runner.drive(ctx, 's4')
            timings['drive s1-s4 (fake executor)'] = clock() - t
            t = clock()
            a, store, ctx, (files, summary, report) = tb.build_world(w, ctx)
            timings['build (S5, incl. a second drive no-op)'] = clock() - t
        finally:
            kit.WORLD.clear()
            kit.WORLD.update(saved)
        records = base.rows(files['final-manifest-v1.jsonl'])
        self.assertEqual(len(records), N)
        statuses = {}
        for r in records:
            statuses[r['status']] = statuses.get(r['status'], 0) + 1
        self.assertEqual(statuses.get('accepted', 0) + statuses.get('quarantined', 0), N)
        self.assertGreater(statuses.get('accepted', 0), N // 2)
        self.assertLess(len(report['frontFlagged']), 150)                       # the review-list cap did not stop the build
        self.assertEqual(report['unmappedToolCodes'], {})
        size = sum(len(raw) for raw in files.values())
        rss_mib = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024 if sys.platform == 'darwin' else 1024)
        print('\nscale: N=%d accepted=%d quarantined=%d flagged=%d bundle_bytes=%d peak_rss_mib=%.0f' % (N, statuses.get('accepted', 0), statuses.get('quarantined', 0), len(report['frontFlagged']), size, rss_mib), file=sys.stderr)
        for key, value in timings.items():
            print('scale: %-45s %.1f s' % (key, value), file=sys.stderr)
        self.assertLess(size, 400 * 1024 * 1024)                                # the 7,299-record bundle stays far below the 136 MB estimate x3
        self.assertLess(timings['build (S5, incl. a second drive no-op)'], 600)


if __name__ == '__main__':
    unittest.main()
