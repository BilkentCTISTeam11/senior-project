#!/usr/bin/env python3
"""CV2-05f owner sample (section 5): reproducible draw and the pre-stated decision rules. Pure, stdlib only, no network.

Part A (random, the only part used for rates and bounds) is a plain proportional draw: no per-category minimum. Part B
(coverage supplement) and Part C (edge panel) are never used for rates. The draw is a pure function of the bundle manifest
sha256, so the owner can reproduce it; there is no hand-picking.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import sys


class SampleError(ValueError):
    pass


def need(ok, reason):
    if not ok:
        raise SampleError(reason)


def seed_for(manifest_sha256, version='cv2-05f-sample-v1'):
    need(isinstance(manifest_sha256, str) and len(manifest_sha256) == 64 and set(manifest_sha256) <= set('0123456789abcdef'), 'manifest_sha_shape')
    return hashlib.sha256((manifest_sha256 + version).encode()).hexdigest()


def rank(seed, label, item_id):
    """Documented PRNG: order by sha256(seed | label | id); ids are unique, so the order is total and reproducible."""
    return hashlib.sha256(f'{seed}|{label}|{item_id}'.encode()).hexdigest()


def ordered(rows, seed, label):
    return sorted(rows, key=lambda r: rank(seed, label, r['id']))


def part_a(rows, policy, seed):
    n = policy['sampling']['partA']
    need(len({r['id'] for r in rows}) == len(rows) and len(rows) >= n, 'part_a_population')
    return [r['id'] for r in ordered(rows, seed, 'A')[:n]]


def part_b(rows, taken_ids, policy, seed):
    """Coverage supplement counted over A + B: >= 3 per category, >= 10 wall-default, >= 5 ceiling-default, >= 30 tablo, >= 20 hali."""
    cfg = policy['sampling']
    by_id = {r['id']: r for r in rows}
    chosen = list(taken_ids)
    have = set(chosen)

    def count(pred):
        return sum(1 for i in chosen if pred(by_id[i]))

    constraints = [(f'category:{c}', lambda r, c=c: r['category'] == c, cfg['minPerCategory']) for c in sorted({r['category'] for r in rows})]
    constraints += [('wall', lambda r: r['mount'] == 'wall', cfg['minWallDefault']), ('ceiling', lambda r: r['mount'] == 'ceiling', cfg['minCeilingDefault']),
                    ('tablo', lambda r: r['category'] == 'tablo', cfg['minTablo']), ('hali', lambda r: r['category'] == 'hali', cfg['minHali'])]
    added, shortfalls = [], {}
    for name, pred, minimum in constraints:
        pool = [r for r in ordered(rows, seed, 'B') if r['id'] not in have and pred(r)]
        while count(pred) < minimum and pool:
            pick = pool.pop(0)
            chosen.append(pick['id'])
            have.add(pick['id'])
            added.append(pick['id'])
        if count(pred) < minimum:
            shortfalls[name] = dict(required=minimum, available=count(pred))
    return added, shortfalls


def part_c(rows, taken_ids, policy, seed):
    """Edge panel: partCPerBucket cards from each of four buckets; never mixed into rates. Margins are fractions of a limit (smaller = closer)."""
    per = policy['sampling']['partCPerBucket']
    have = set(taken_ids)
    result = {}
    for name, key, limit in (('front', 'front', None), ('scale', 'scale', .10), ('geometry', 'geometry', .10)):
        pool = [r for r in rows if r['id'] not in have and r.get('margins', {}).get(key) is not None and (limit is None or r['margins'][key] <= limit)]
        picked = sorted(pool, key=lambda r: (r['margins'][key], rank(seed, 'C-' + name, r['id'])))[:per]
        result[name] = [r['id'] for r in picked]
        have.update(result[name])
    pool = sorted((r for r in rows if r['id'] not in have), key=lambda r: (r.get('refCount', 0), rank(seed, 'C-refs', r['id'])))[:per]
    result['fewReferences'] = [r['id'] for r in pool]
    return result


def second_draw(rows, excluded_ids, policy, seed):
    """Fresh anchors for the exact-3 case: excluded from every card already on a sheet (stricter than 'excluded from Part A')."""
    n = policy['sampling']['secondDraw']
    skip = set(excluded_ids)
    pool = [r for r in ordered(rows, seed, 'second') if r['id'] not in skip]
    need(len(pool) >= n, 'second_draw_population')
    return [r['id'] for r in pool[:n]]


def sibling_smoke(sibling_rows, policy, seed):
    return [r['id'] for r in ordered(sibling_rows, seed, 'siblings')[:policy['sampling']['siblingSmoke']]]


def flag_sheet(flagged_ids, policy):
    need(len(flagged_ids) <= policy['sampling']['flagSheetCap'], 'flag_sheet_over_cap')
    return sorted(flagged_ids)


def draw(rows, flagged_ids, sibling_rows, policy, manifest_sha256):
    seed = seed_for(manifest_sha256, policy['sampling']['version'])
    a = part_a(rows, policy, seed)
    b, shortfalls = part_b(rows, a, policy, seed)
    c = part_c(rows, [*a, *b], policy, seed)
    return dict(seed=seed, partA=a, partB=b, shortfalls=shortfalls, partC=c, flagSheet=flag_sheet(flagged_ids, policy), siblingSmoke=sibling_smoke(sibling_rows, policy, seed))


# ----------------------------------------------------------------------------- exact binomial

def binom_tail(k, n, p):
    """P(X >= k) for X ~ Binomial(n, p)."""
    if k <= 0:
        return 1.0
    return sum(math.comb(n, i) * p**i * (1 - p) ** (n - i) for i in range(k, n + 1))


def upper_bound(k, n, confidence=.95):
    """One-sided exact (Clopper-Pearson) upper confidence bound of the true rate after k defects in n cards."""
    need(0 <= k <= n and n > 0, 'bound_input')
    if k == n:
        return 1.0
    low, high = 0.0, 1.0
    for _ in range(80):
        mid = (low + high) / 2
        if 1 - binom_tail(k + 1, n, mid) > 1 - confidence:  # P(X <= k | mid) still above alpha
            low = mid
        else:
            high = mid
    return high


def hold_probability(rate, n, threshold):
    return binom_tail(threshold, n, rate)


def two_stage_probabilities(rate, policy, n=160, second=100):
    """P(second draw needed), P(direct hold) and P(final hold) of one blocking class at a true defect rate.

    The figures of section 5 (4.7 / 21.6 / 62.3 / 86.1 % at 0.5 / 1 / 2 / 3 %) are P(X >= 3), the chance of a hold OR a second draw.
    """
    cfg = policy['sampling']
    at, hold_at, combined = cfg['blockingSecondDrawAt'], cfg['blockingHoldAt'], cfg['blockingSecondDrawCombinedHold']
    direct = binom_tail(hold_at, n, rate)
    exact3 = binom_tail(at, n, rate) - direct
    need_more = combined - at
    after = binom_tail(need_more, second, rate)
    return dict(hold_or_second_draw=binom_tail(at, n, rate), direct_hold=direct, second_draw=exact3, final_hold=direct + exact3 * after)


def decide(results, policy, second_results=None):
    """Applies the rules of section 5. results: [{id, part, category, defects:[class...]}] over Parts A and B (and C for the report)."""
    cfg = policy['sampling']
    blocking, soft = set(cfg['blockingClasses']), set(cfg['softClasses'])
    known = blocking | soft
    for r in [*results, *(second_results or [])]:
        need(set(r.get('defects', [])) <= known, 'defect_class_unknown')
    a = [r for r in results if r['part'] == 'A']
    need(len(a) == cfg['partA'], 'part_a_incomplete')
    count = lambda rows, cls: sum(1 for r in rows if cls in r.get('defects', []))
    decision = dict(hold=[], second_draw_required=[], held_categories=[], publish=True)
    for cls in sorted(blocking):
        k = count(a, cls)
        if k >= cfg['blockingHoldAt']:
            decision['hold'].append(dict(cls=cls, count=k, of=len(a), rule=f'>= {cfg["blockingHoldAt"]} of Part A'))
        elif k == cfg['blockingSecondDrawAt']:
            if second_results is None:
                decision['second_draw_required'].append(cls)
            else:
                total = k + count(second_results, cls)
                of = len(a) + len(second_results)
                if total >= cfg['blockingSecondDrawCombinedHold']:
                    decision['hold'].append(dict(cls=cls, count=total, of=of, rule=f'combined >= {cfg["blockingSecondDrawCombinedHold"]} of {of}'))
    soft_cards = sum(1 for r in a if any(c in soft for c in r.get('defects', [])))
    if soft_cards >= cfg['softHold']:
        decision['hold'].append(dict(cls='soft', count=soft_cards, of=len(a), rule=f'>= {cfg["softHold"]} of Part A'))
    by_category = {}
    for r in results:
        if r['part'] in ('A', 'B'):
            by_category.setdefault(r['category'], []).append(r)
    for category, cards in sorted(by_category.items()):
        flagged = sum(1 for r in cards if any(c in soft for c in r.get('defects', [])))
        if len(cards) >= cfg['softCategoryMinCards'] and flagged >= cfg['softCategoryHold']:
            decision['held_categories'].append(dict(category=category, soft=flagged, cards=len(cards)))
    decision['publish'] = not decision['hold'] and not decision['second_draw_required']
    decision['softRateEstimate'] = dict(count=soft_cards, of=len(a), upperBound95=upper_bound(soft_cards, len(a)))
    return decision


def sample_rows(margins, anchor_ids, sibling_ids):
    """Joins the builder's per-record margins (`<bundle>.margins.jsonl`) with the frozen r4 anchors/siblings (05f2d).

    margins rows: {id (sourceId), category, mount, family, siblingOfSeeded, refCount, margins{front, scale, geometry}}.
    Returns (anchor rows for `draw --rows`, sibling rows for `draw --siblings`); unknown ids stop.
    """
    by_id = {r['id']: r for r in margins}
    need(len(by_id) == len(margins), 'margins_duplicate_id')
    for ids, label in ((anchor_ids, 'anchor'), (sibling_ids, 'sibling')):
        need(len(set(ids)) == len(ids) and set(ids) <= set(by_id), f'{label}_ids_unknown')
    need(not set(anchor_ids) & set(sibling_ids), 'anchor_sibling_overlap')
    return [by_id[i] for i in sorted(anchor_ids)], [dict(id=i) for i in sorted(sibling_ids)]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['draw', 'decide', 'rows'])
    parser.add_argument('--policy', type=Path, required=True)
    parser.add_argument('--rows', type=Path)
    parser.add_argument('--siblings', type=Path)
    parser.add_argument('--flagged', type=Path)
    parser.add_argument('--bundle-manifest-sha256')
    parser.add_argument('--margins', type=Path)
    parser.add_argument('--anchors', type=Path)
    parser.add_argument('--sibling-ids', type=Path)
    parser.add_argument('--out-dir', type=Path)
    parser.add_argument('--results', type=Path)
    parser.add_argument('--second-results', type=Path)
    args = parser.parse_args(argv)
    try:
        policy = json.loads(args.policy.read_text())
        lines = lambda p: [l.strip() for l in p.read_text().splitlines() if l.strip()]
        load = lambda p: [json.loads(l) for l in p.read_text().splitlines() if l.strip()] if p else []
        if args.command == 'rows':
            anchors, siblings = sample_rows([json.loads(l) for l in lines(args.margins)], lines(args.anchors), lines(args.sibling_ids))
            args.out_dir.mkdir(parents=True)
            for name, rows in (('rows.jsonl', anchors), ('siblings.jsonl', siblings)):
                with (args.out_dir / name).open('x') as stream:
                    stream.write(''.join(json.dumps(r, sort_keys=True) + '\n' for r in rows))
            value = dict(anchors=len(anchors), siblings=len(siblings), files={n: hashlib.sha256((args.out_dir / n).read_bytes()).hexdigest() for n in ('rows.jsonl', 'siblings.jsonl')})
        elif args.command == 'draw':
            value = draw(load(args.rows), lines(args.flagged) if args.flagged else [], load(args.siblings), policy, args.bundle_manifest_sha256)
        else:
            value = decide(load(args.results), policy, load(args.second_results) if args.second_results else None)
        print(json.dumps(value, sort_keys=True, allow_nan=False))
        return 0
    except (SampleError, OSError, ValueError, KeyError) as error:
        print(json.dumps(dict(success=False, reason=str(error))), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
