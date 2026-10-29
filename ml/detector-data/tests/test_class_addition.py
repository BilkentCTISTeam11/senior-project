"""Synthetic preservation tests adapted from the spike; no image inputs."""

import copy
import unittest

from support import queue, synthetic_root

from renoda_data.add_new_classes import add_pending


class ClassAdditionTests(unittest.TestCase):
    def test_additions_preserve_owner_boxes_inventory_and_frozen_classes(self):
        with synthetic_root() as private:
            store = queue(private)
            old = copy.deepcopy(store.labels)
            frame = old['frames']['f0']
            frame['reviewed'] = True
            frame['boxes'][0]['accepted'] = True
            frame['boxes'][0]['ignore'] = True
            frame['exhaustive'] = True
            frame['exhaustive_classes'] = ['mirror']
            fused = {'f0': [{'class': 'radiator', 'box': [1, 2, 20, 30], 'votes': 3}]}
            migrated = add_pending(old, fused, ['radiator'], 'test-addition')
            self.assertEqual(migrated['frames']['f0']['boxes'], frame['boxes'])
            self.assertEqual(migrated['objects'], old['objects'])
            self.assertEqual(migrated['timing'], old['timing'])
            self.assertTrue(migrated['frames']['f0']['reviewed'])
            self.assertEqual(migrated['frames']['f0']['exhaustive_classes'], ['mirror'])
            self.assertEqual(migrated, add_pending(migrated, fused, ['radiator'], 'test-addition'))
            store.classes.append('radiator')
            store.validate(migrated)
            store.write(migrated, 1)
            legacy = copy.deepcopy(old)
            legacy['frames']['f0']['boxes'][0]['box'][0] = 7
            saved = store.compute(legacy)
            self.assertEqual(len(saved['frames']['f0']['pending_boxes']), 1)
            self.assertEqual(saved['frames']['f0']['boxes'][0]['box'][0], 7)
            self.assertFalse(saved['frames']['f0']['exhaustive'])
            legacy['frames']['f0']['boxes'] = []
            legacy['frames']['f0']['reviewed'] = False
            self.assertEqual(store.compute(legacy)['frames']['f0']['boxes'], [])
