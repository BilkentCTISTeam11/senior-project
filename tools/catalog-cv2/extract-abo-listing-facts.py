#!/usr/bin/env python3
"""CV2-05v-5: read-only extraction of the ABO listing facts the variant-label rules use.

    python3 -I -B tools/catalog-cv2/extract-abo-listing-facts.py \
        --listings <abo-listings.tar> --mapped <abo-mapped.json> --out <abo-listing-facts-r1.json>

Reads the ABO listings archive (same CC BY 4.0 dataset as the models; `listings/metadata/listings_*.json.gz`, JSON lines) and the mapped
model list, and writes one JSON file that holds ONLY eight listing fields per model id: color, color_code, material, fabric_type,
finish_type, pattern, style, item_shape. Each value is the English-tagged value (language tag `en*`), else the first value; list fields
without language tags (`color_code`) give their first entry. `item_keywords`, bullet points and every other field are NOT read into the
output (seller search text shared across a listing's variants). The output holds source text and is a private input: do not commit or
publish it. Writes only --out (refuses to overwrite), no network, no subprocess, no other file.
"""
import argparse
import gzip
import hashlib
import json
import sys
import tarfile
from pathlib import Path

FIELDS = ('color', 'color_code', 'material', 'fabric_type', 'finish_type', 'pattern', 'style', 'item_shape')
MEMBER_PREFIX = 'listings/metadata/listings_'
VALUE_CAP = 120


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b''):
            digest.update(chunk)
    return digest.hexdigest()


def english_value(raw):
    """English-tagged value, else the first value. `raw` is a list of {language_tag, value} dicts or plain strings."""
    if raw is None:
        return None
    if not isinstance(raw, list):
        raw = [raw]
    entries = [entry if isinstance(entry, dict) else {'value': entry} for entry in raw]
    english = [e for e in entries if str(e.get('language_tag', '')).lower().startswith('en')]
    for entry in english or entries:
        value = entry.get('value')
        if value is None:
            continue
        text = ' '.join(str(value).split())
        if text:
            return text[:VALUE_CAP]
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--listings', required=True, type=Path)
    parser.add_argument('--mapped', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args()
    if args.out.exists():
        sys.exit('refusing to overwrite --out')
    mapped = json.loads(args.mapped.read_text(encoding='utf-8'))
    item_of = {row['id']: row['item_id'] for row in mapped}
    wanted = set(item_of.values())
    found = {}
    with tarfile.open(args.listings) as archive:
        for member in archive:
            if not member.isfile() or not member.name.startswith(MEMBER_PREFIX) or not member.name.endswith('.json.gz'):
                continue
            with gzip.open(archive.extractfile(member)) as lines:
                for line in lines:
                    row = json.loads(line)
                    item = row.get('item_id')
                    if item not in wanted:
                        continue
                    # the same item can be listed in several marketplaces: prefer US, then the first seen
                    if item in found and not (row.get('country') == 'US' and found[item][0] != 'US'):
                        continue
                    found[item] = (row.get('country'), {field: english_value(row.get(field)) for field in FIELDS})
    models = {}
    for model_id in sorted(item_of):
        entry = found.get(item_of[model_id])
        models[model_id] = entry[1] if entry else {field: None for field in FIELDS}
    out = {
        'schemaVersion': 1,
        'source': {'listingsTarSha256': sha256_file(args.listings), 'mappedSha256': sha256_file(args.mapped)},
        'fields': list(FIELDS),
        'models': models,
    }
    with open(args.out, 'x', encoding='utf-8') as handle:
        json.dump(out, handle, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
        handle.write('\n')
    counts = {field: sum(1 for m in models.values() if m[field]) for field in FIELDS}
    print(json.dumps({'models': len(models), 'withListing': len(found), 'nonEmpty': counts}))


if __name__ == '__main__':
    main()
