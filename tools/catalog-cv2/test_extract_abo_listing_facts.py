"""Synthetic fixture tests for extract-abo-listing-facts.py. No network and no real data."""
import gzip
import importlib.util
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).absolute().parent
SPEC = importlib.util.spec_from_file_location('extract_facts', HERE / 'extract-abo-listing-facts.py')
x = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(x)


def tag(value, language='en_US'):
    return {'language_tag': language, 'value': value}


def make_tar(path, rows):
    lines = '\n'.join(json.dumps(row) for row in rows).encode()
    compressed = gzip.compress(lines)
    with tarfile.open(path, 'w') as archive:
        info = tarfile.TarInfo('listings/metadata/listings_0.json.gz')
        info.size = len(compressed)
        archive.addfile(info, io.BytesIO(compressed))
        other = tarfile.TarInfo('listings/README.md')
        other.size = 2
        archive.addfile(other, io.BytesIO(b'hi'))


class EnglishValue(unittest.TestCase):
    def test_prefers_english_then_first(self):
        self.assertEqual(x.english_value([tag('Rot', 'de_DE'), tag('Red', 'en_GB')]), 'Red')
        self.assertEqual(x.english_value([tag('Rot', 'de_DE'), tag('Bleu', 'fr_FR')]), 'Rot')
        self.assertEqual(x.english_value(['#AABBCC']), '#AABBCC')
        self.assertIsNone(x.english_value(None))
        self.assertIsNone(x.english_value([]))
        self.assertIsNone(x.english_value([tag('   ')]))

    def test_collapses_whitespace_and_caps_length(self):
        self.assertEqual(x.english_value([tag('  Dark \n  Grey ')]), 'Dark Grey')
        self.assertEqual(len(x.english_value([tag('a' * 500)])), x.VALUE_CAP)


class Extract(unittest.TestCase):
    def run_tool(self, rows, mapped):
        with tempfile.TemporaryDirectory() as tmp:
            tmp = Path(tmp)
            make_tar(tmp / 'l.tar', rows)
            (tmp / 'm.json').write_text(json.dumps(mapped))
            out = tmp / 'facts.json'
            argv = ['x', '--listings', str(tmp / 'l.tar'), '--mapped', str(tmp / 'm.json'), '--out', str(out)]
            with patch.object(sys, 'argv', argv), patch('builtins.print'):
                x.main()
                result = json.loads(out.read_text())
                with self.assertRaises(SystemExit):
                    x.main()  # refuses to overwrite
            return result

    def test_keeps_only_the_eight_fields(self):
        rows = [
            {'item_id': 'A1', 'country': 'US', 'color': [tag('Grey')], 'color_code': ['#AABBCC'], 'material': [tag('Wood')],
             'item_keywords': [tag('secret seller words')], 'bullet_point': [tag('text')], 'style': [tag('Modern')]},
            {'item_id': 'Z9', 'country': 'US', 'color': [tag('Not mapped')]},
        ]
        result = self.run_tool(rows, [{'id': 'A1', 'item_id': 'A1'}])
        self.assertEqual(sorted(result['models']), ['A1'])
        self.assertEqual(result['fields'], list(x.FIELDS))
        facts = result['models']['A1']
        self.assertEqual(sorted(facts), sorted(x.FIELDS))
        self.assertEqual(facts['color'], 'Grey')
        self.assertEqual(facts['color_code'], '#AABBCC')
        self.assertEqual(facts['material'], 'Wood')
        self.assertIsNone(facts['fabric_type'])
        self.assertNotIn('secret', json.dumps(result))
        self.assertEqual(len(result['source']['listingsTarSha256']), 64)

    def test_prefers_the_us_listing_and_fills_missing_models_with_nulls(self):
        rows = [
            {'item_id': 'A1', 'country': 'IN', 'color': [tag('Indian grey')]},
            {'item_id': 'A1', 'country': 'US', 'color': [tag('US grey')]},
        ]
        result = self.run_tool(rows, [{'id': 'M1', 'item_id': 'A1'}, {'id': 'M2', 'item_id': 'B2'}])
        self.assertEqual(result['models']['M1']['color'], 'US grey')
        self.assertEqual(set(result['models']['M2'].values()), {None})


if __name__ == '__main__':
    unittest.main()
