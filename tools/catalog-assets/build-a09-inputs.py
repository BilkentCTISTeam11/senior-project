"""Root-authored A-09 input pack assembler (keyif.a09-build-inputs/1). Read-only over public catalogue trees;
writes exactly one new file: ~/catalog-assets/a09-20261026/control-v1/build-inputs.json (refuses to overwrite)."""
import hashlib, json, struct, sys
from pathlib import Path

H = Path.home()
ROOTS = {'catalog': H / 'catalog-assets', 'abo': H / 'seed-abo', 'fixtures': H / 'seed-fixtures', 'sam': H / 'seed-sam3d'}
CTRL = 'a09-20261026/control-v1'
OUT = ROOTS['catalog'] / CTRL / 'build-inputs.json'


def ref(root, path):
    p = ROOTS[root] / path
    if p.is_symlink() or not p.is_file():
        raise SystemExit(f'MISSING {root}:{path}')
    return dict(root=root, path=path, sha256=hashlib.sha256(p.read_bytes()).hexdigest())


def rel(abspath):
    p = Path(abspath).resolve()
    for name, r in ROOTS.items():
        if p.is_relative_to(r):
            return name, str(p.relative_to(r))
    raise SystemExit(f'OUTSIDE_ROOTS {abspath}')


def png_size(p):
    b = Path(p).read_bytes()
    if not (b.startswith(b'\x89PNG\r\n\x1a\n') and b[12:16] == b'IHDR'):
        raise SystemExit(f'NOT_PNG {p}')
    w, h = struct.unpack('>II', b[16:24])
    return w, h, len(b), hashlib.sha256(b).hexdigest()


def render_image(abspath, role):
    w, h, n, s = png_size(abspath)
    return dict(path=str(abspath), sha256=s, bytes=n, width=w, height=h, role=role,
                licence=dict(id='CC0-1.0', termsUrl='https://creativecommons.org/publicdomain/zero/1.0/', author='Renoda',
                             sourceUrl='https://creativecommons.org/publicdomain/zero/1.0/',
                             changes='Renoda generated render', attribution='Renoda — CC0-1.0'))


def jl(p):
    return [json.loads(l) for l in Path(p).read_text().splitlines() if l.strip()]


def main():
    if OUT.exists():
        raise SystemExit('PACK_EXISTS')
    c = ROOTS['catalog']
    recon = json.loads((c / CTRL / 'A-08a-evidence-reconciliation.json').read_text())
    universe = {r['source_id']: r for r in recon['rows']}

    # Fixture images: effective manifest precedence fix2 > fix > base (B converter rule).
    fx = ROOTS['fixtures']
    eff = {}
    for name, sub in (('manifest.jsonl', 'out'), ('manifest-fix.jsonl', 'out'), ('manifest-fix2.jsonl', 'out-fix2')):
        for row in jl(fx / name):
            eff[row['name']] = sub
    images = {}
    for name, sub in eff.items():
        sid = 'fixture-' + name
        if sid not in universe:
            continue
        images[sid] = [render_image(fx / sub / f'{name}-studio.png', 'studio_render'),
                       render_image(fx / sub / f'{name}-room.png', 'room_render')]
    # SAM: studio render only; room render comes from authenticated A-09c receipts.
    sam_ids = [s for s, r in universe.items() if r.get('source_kind') == 'sam' and not r.get('owner_drop')]
    for sid in sam_ids:
        p = ROOTS['sam'] / 'out' / f'{sid}-studio.png'
        if p.is_file():
            images[sid] = [render_image(p, 'studio_render')]
    a09c = {}
    for sid in sam_ids:
        rp = c / 'a09-20261026/sam-room-v1' / sid / 'receipt.json'
        if rp.is_file():
            a09c[sid] = ref('catalog', str(rp.relative_to(c)))

    # Root review coverage: A-03 root review (2026-10-24) over the A-03 render receipts; A-05 and A-05b reviews.
    a03_dirs = ['render-cohort-v1', 'render-e2-cohort-v1', 'render-e2-pilot-v1', 'render-pilot-v1',
                'render-fix3-v1', 'render-fix3b-v1', 'render-e3-v1']
    a03_renders = []
    for d in a03_dirs:
        for rp in sorted((c / 'a03-20261023' / d).glob('*/receipt.json')):
            q = json.loads(rp.read_text())
            if q.get('source_id') in universe and q.get('status') == 'evidence_only' and q.get('terminal') is True:
                a03_renders.append(ref('catalog', str(rp.relative_to(c))))
    coverage = [
        dict(review=ref('catalog', f'{CTRL}/A-03-root-visual-review-2026-10-24.md'), renders=a03_renders,
             holdSourceIds=['fridge-combi', 'abo-B07Y2C57KD', 'abo-B082MY2MX3',
                            'toaster-2-slot', 'fan-pedestal', 'sink-kitchen-steel']),
        dict(review=ref('catalog', f'{CTRL}/A-05-verification-report.md'),
             renders=[ref('catalog', f'a05-20261024/render-v1/{s}/receipt.json') for s in ('abo-B07Y2C57KD', 'abo-B082MY2MX3')],
             holdSourceIds=[]),
        dict(review=ref('catalog', f'{CTRL}/A-05b-fridge-magnet-task.md'),
             renders=[ref('catalog', 'a05b-20261024/render-v1/fridge-combi/receipt.json')], holdSourceIds=[]),
        # A-08d root decision: vanity glass pass at the experimental hash only (flush mount was dropped).
        dict(review=ref('catalog', f'{CTRL}/A-08d-root-visual-decision.md'),
             renders=[ref('catalog', 'a08d-20261026/render-v1/abo-B07B4SC2KW/receipt.json')], holdSourceIds=[]),
    ]
    render_receipts = {s: [ref('catalog', f'a03-20261023/render-pilot-v1/{s}/receipt.json')]
                       for s in ('abo-B00BBDF500', 'washer-front-white')}
    modifications = {
        'abo-B07Y2C57KD': [dict(kind='a05', receipt=ref('catalog', 'a05-20261024/edit-v1/abo-B07Y2C57KD/receipt.json'),
                                note='brand mark removed from texture (owner-approved A-05)')],
        'abo-B082MY2MX3': [dict(kind='a05', receipt=ref('catalog', 'a05-20261024/edit-v1/abo-B082MY2MX3/receipt.json'),
                                note='brand mark removed from texture (owner-approved A-05)')],
        'fridge-combi': [dict(kind='a05b', receipt=ref('catalog', 'a05b-20261024/edit-v1/fridge-combi/receipt.json'),
                              note='fridge-magnet remnant removed from texture (A-05b)')],
    }
    a08d = 'a08d-20261026'
    overrides = {
        'abo-B07B4SC2KW': dict(a01=ref('catalog', f'{a08d}/a01-results-v1/run-01/abo-B07B4SC2KW/receipt.json'),
                               render=ref('catalog', f'{a08d}/render-v1/abo-B07B4SC2KW/receipt.json'),
                               modification=ref('catalog', f'{a08d}/experiment-v1/abo-B07B4SC2KW/receipt.json'),
                               marker=ref('catalog', f'{a08d}/experiment-v1/COMPLETED.json')),
    }
    pack = dict(
        schema='keyif.a09-build-inputs/1',
        inputs=dict(
            reconciliation=ref('catalog', f'{CTRL}/A-08a-evidence-reconciliation.json'),
            final_a01=ref('catalog', 'a06-20261025/results-v1/run-01/results.jsonl'),
            supplemental_a01=ref('catalog', 'a08b-20261025/final-a01-v1/results/run-01/results.jsonl'),
            category_roles=ref('catalog', f'{CTRL}/category-roles.json'),
            abo_mapped=ref('catalog', f'{CTRL}/abo-mapped.json'),
            abo_families=ref('catalog', f'{CTRL}/abo-families.json'),
            abo_manifest=ref('abo', 'out/manifest.jsonl'),
            sam_sources=ref('catalog', f'{CTRL}/sam3d-sources.json'),
            a02=ref('catalog', 'a02-20261023/batch33-results-e1/results.jsonl'),
            fixtures_base=ref('fixtures', 'manifest.jsonl'),
            fixtures_fix=ref('fixtures', 'manifest-fix.jsonl'),
            fixtures_fix2=ref('fixtures', 'manifest-fix2.jsonl'),
            b_selection=ref('catalog', f'{CTRL}/b-selection-projection.json'),
            b_photo_failures=ref('catalog', f'{CTRL}/b-photo-failures-projection.json')),
        visualLedgers=[ref('catalog', f'{CTRL}/A-07-root-visual-review-2026-10-25.json'),
                       ref('catalog', f'{CTRL}/A-03-final-visual-audit.json')],
        rootReviewCoverage=coverage,
        renderReceipts=render_receipts,
        images=images,
        a09cReceipts=a09c,
        modifications=modifications,
        overrides=overrides,
        samModelLicence=dict(id='LicenseRef-Meta-SAM',
                             termsUrl='https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
                             author='Renoda (generated via fal-ai/sam-3/3d-objects)',
                             sourceUrl='https://fal.ai/models/fal-ai/sam-3/3d-objects',
                             changes='generated from a licensed source photo (brand logos painted out of the input); '
                                     'scale fitted; origin normalised; mobile derivative',
                             attribution='Model generated with Meta SAM 3D Objects via fal.ai; source photo credited in photoProvenance'),
        samTermsEvidence=ref('catalog', f'{CTRL}/A-SAM-provenance-sources-2026-10-26.md'),
        metaLicenceUrl='https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
        falTermsUrl='https://fal.ai/legal/terms-of-service')
    raw = (json.dumps(pack, indent=1, sort_keys=True) + '\n').encode()
    with OUT.open('xb') as f:
        f.write(raw)
    print(json.dumps(dict(pack_sha256=hashlib.sha256(raw).hexdigest(), fixtures_images=sum(1 for s in images if s.startswith('fixture-')),
                          sam_studio=sum(1 for s in images if s in sam_ids), a09c=len(a09c), a03_renders=len(a03_renders))))


if __name__ == '__main__':
    sys.exit(main())
