"""Local contact sheet of all 16 hash-verified SAM room renders; no visual approval."""
import argparse
import importlib.util
import json
from pathlib import Path


def helpers():
    spec = importlib.util.spec_from_file_location('a09c', Path(__file__).with_name('run-a09c.py'))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def build(root, output):
    from PIL import Image, ImageDraw
    m = helpers()
    root = root.resolve(strict=True)
    package = json.loads(m.checked(Path(__file__).with_name('a09c-room-inputs.json'), m.INPUTS_SHA))
    summary_path = m.safe(root / 'SUMMARY.json', root)
    summary = json.loads(summary_path.read_bytes())
    ids = [r['source_id'] for r in package['rows']]
    m.need(summary['success'] is True and summary['complete'] is True
           and summary['all_originals_unchanged'] is True and summary['actual_results'] == 16
           and summary['requested_ids'] == ids and summary['tool_hashes'] == m.TOOL_HASHES, 'INCOMPLETE_SUMMARY')
    summary_rows = {r['source_id']: r for r in summary['receipts']}
    m.need(len(summary['receipts']) == len(summary_rows) == 16 and set(summary_rows) == set(ids), 'RECEIPT_SET')
    sheet = Image.new('RGB', (1600, 1480), '#eeeeee')
    draw = ImageDraw.Draw(sheet)
    draw.text((15, 12), 'A-09c / Renoda / CC0-1.0 / 16 rooms / visual review PENDING', fill='black')
    evidence = []
    for index, row in enumerate(package['rows']):
        sid = row['source_id']
        rp = m.safe(root / sid / 'receipt.json', root)
        r = json.loads(m.checked(rp, summary_rows[sid]['receipt_sha256']))
        m.need(summary_rows[sid] == dict(r, receipt_sha256=m.sha(rp)), 'SUMMARY_RECEIPT')
        image = m.safe(root / sid / 'room.png', root)
        expected = m.receipt(row, image, m.TOOL_HASHES['render-sam-room.py'])
        expected['image_path'] = r['image_path']  # Copies retain the original server path.
        expected['scene_sha256'] = m.sha(m.safe(root / sid / 'scene.json', root))
        m.need(r == expected, 'RECEIPT_SHAPE_OR_HASH')
        with Image.open(image) as im:
            m.need(im.size == (1600, 1200), 'DECODED_PNG_SIZE')
            im.load()
            thumbnail = im.convert('RGB')
        thumbnail.thumbnail((390, 293))
        x, y = (index % 4) * 400 + 5, (index // 4) * 355 + 45
        sheet.paste(thumbnail, (x, y))
        draw.text((x, y + 297), sid, fill='black')
        draw.text((x, y + 312), row['scene_kind'] + ' / ' + row['anchor'], fill='black')
        draw.text((x, y + 327), r['image_sha256'][:24], fill='black')
        evidence.append(dict(source_id=sid, receipt_sha256=m.sha(rp), image_sha256=r['image_sha256']))
    m.need(not output.exists() and not output.with_suffix('.json').exists(), 'EXCLUSIVE_QA_OUTPUT')
    with output.open('xb') as f:
        sheet.save(f, format='PNG')
    m.new_json(output.with_suffix('.json'), dict(path=str(output), sha256=m.sha(output),
               summary_sha256=m.sha(summary_path), items=evidence, visual_pass=False, import_ready=False))
    return output


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    a = p.parse_args()
    print(build(a.root, a.output))
