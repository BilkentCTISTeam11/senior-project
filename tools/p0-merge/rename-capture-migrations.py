"""Renames the capture branch's migrations (and their rollback files) to sort after main's newest one, keeping their order,
and rewrites every mention of the full old names in tracked text files. Usage: python3 tools/p0-merge/rename-capture-migrations.py <repo root> <YYYYMMDDHHMM>
(the new names are <base>00, <base+1 min>00, ...). Prints the map. Uses plain renames; run `git add -A` afterwards."""
import os, subprocess, sys
repo, base = sys.argv[1], sys.argv[2]
NAMES = ['capture_judgements', 'capture_prechecks', 'capture_evidence_purpose', 'photo_model_runs', 'asset_tier_photo_model',
         'photo_model_accepts', 'asset_capture_facts', 'capture_review_gate', 'capture_refine', 'capture_refine_worker_lease',
         # OC-17 A1 and OC-24 (added at the final P0 merge, 2026-12-14).
         'photo_model_engine', 'photo_model_material_hint']
mig = f'{repo}/apps/api/prisma/migrations'
rb = f'{repo}/apps/api/prisma/rollbacks'
current = {}
for d in sorted(os.listdir(mig)):
    stamp, _, name = d.partition('_')
    if name in NAMES:
        assert name not in current, name
        current[name] = d
assert sorted(current) == sorted(NAMES), sorted(set(NAMES) - set(current))
assert [n for n, _ in sorted(current.items(), key=lambda kv: kv[1])] == NAMES, 'order changed'
hh, mm = int(base[8:10]), int(base[10:12])
mapping = {}
for i, name in enumerate(NAMES):
    total = hh * 60 + mm + i
    mapping[current[name]] = f'{base[:8]}{total // 60:02d}{total % 60:02d}00_{name}'
others = sorted(d for d in os.listdir(mig) if d not in mapping and d[0].isdigit())
assert min(mapping.values()) > others[-1], (min(mapping.values()), others[-1])
for old, new in mapping.items():
    if old == new:
        continue
    os.rename(f'{mig}/{old}', f'{mig}/{new}')
    if os.path.exists(f'{rb}/{old}.sql'):
        os.rename(f'{rb}/{old}.sql', f'{rb}/{new}.sql')
files = subprocess.run(['git', '-C', repo, 'ls-files', '-co', '--exclude-standard'], capture_output=True, text=True, check=True).stdout.split('\n')
touched = 0
for f in files:
    p = f'{repo}/{f}'
    if not f or not os.path.isfile(p) or os.path.islink(p):
        continue
    # Migration files stay byte-identical (Prisma stores their checksum); a comment in them may name an old file.
    if f.startswith('apps/api/prisma/migrations/'):
        continue
    # The merge plan records the old and new names as history; it is updated by hand.
    if f == 'docs/tasks/capture/OC-17-P0-merge-plan.md':
        continue
    try:
        s = open(p, encoding='utf8').read()
    except (UnicodeDecodeError, OSError):
        continue
    t = s
    for old, new in mapping.items():
        t = t.replace(old, new)
    # A bare timestamp (no name) is rewritten only when no other migration carries it (main reuses some of the old ones).
    for old, new in mapping.items():
        if old != new and not any(d.startswith(old[:14]) for d in others):
            t = t.replace(old[:14], new[:14])
    if t != s:
        open(p, 'w', encoding='utf8').write(t)
        touched += 1
for old, new in mapping.items():
    print(f'{old} -> {new}')
print('text files rewritten:', touched)
