import unittest
import coverage as c


class T(unittest.TestCase):
    def test_buckets(self):
        self.assertEqual(c.bucket_of({'tier': 'AUTO', 'kind': 'replace'}, None), 'auto')
        self.assertEqual(c.bucket_of({'tier': 'CHOOSE', 'kind': 'replace'}, None), 'tap')
        self.assertEqual(c.bucket_of({'tier': 'CHOOSE', 'kind': 'replace', 'approximate': True}, None), 'yaklasik')
        self.assertEqual(c.bucket_of({'tier': 'GENERIC', 'kind': 'replace'}, None), 'generic')
        self.assertEqual(c.bucket_of({'tier': 'KEEP', 'kind': 'replace'}, None), 'box')
        self.assertEqual(c.bucket_of({'tier': 'KEEP', 'kind': 'kitchen-config'}, None), 'kept')
        self.assertEqual(c.bucket_of({'tier': 'CHOOSE', 'kind': 'replace'}, {'state': 'rejected'}), 'kept')

    def test_size_mask(self):
        self.assertEqual(c.size_cm({'width': 1, 'depth': .5, 'height': 2}, [True, True, False]), [100, None, 200])

    def test_select_only(self):
        with self.assertRaises(SystemExit):
            c.run_select('delete from rooms', 'x', 'y', 'z')

    def test_analyse(self):
        room = {'id': 'r', 'name': 'n', 'created_at': '2026-11-16T00', 'objects': [{'id': 'a', 'category': 'seating.sofa', 'width': 2, 'depth': 1, 'height': .8}, {'id': 'b', 'category': 'structure.stairs'}]}
        run = {'pass': 'SIZE', 'matcher_version': 'x', 'created_at': '2026-11-16T00:00', 'proposal': {'entries': [
            {'capturedId': 'a', 'kind': 'replace', 'tier': 'KEEP', 'candidates': [], 'reasonCode': 'NO_PRODUCT'}]}}
        r = c.analyse_room(room, run, None, {})
        self.assertEqual(r['rows']['seating.sofa']['box'], 1)
        self.assertEqual(r['gaps'][0]['why'], 'no product')
        self.assertEqual(r['noEntry']['structure.stairs'], 1)


if __name__ == '__main__':
    unittest.main()
