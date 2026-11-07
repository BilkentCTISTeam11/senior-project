"""CV2-05f S5 numeric policy screens: pure functions over S1/S1f facts, stdlib only.

Every screen here is policy dependent and therefore runs at S5 (builder), never earlier (F5): a policy
change re-runs S5/S6/S7 and never touches the pinned S1..S4 shards.
"""
import hashlib
import math

FRONT_BASIS = 'numeric_front_screen_v1'
Z_95 = 1.959963984540054


class ScreenError(ValueError):
    pass


def need(ok, code):
    if not ok:
        raise ScreenError(code)


def rank_key(seed, label, item):
    """Reproducible, language independent ordering: sha256(seed | label | item)."""
    return hashlib.sha256(f'{seed}|{label}|{item}'.encode()).hexdigest()


def quantile(values, q):
    """Linear interpolation (type 7) on a copy; q in [0, 1]."""
    need(values and 0 <= q <= 1, 'quantile_input')
    data = sorted(values)
    pos = (len(data) - 1) * q
    low, high = math.floor(pos), math.ceil(pos)
    return data[low] + (data[high] - data[low]) * (pos - low)


def median(values):
    return quantile(values, .5)


def wilson(successes, total, z=Z_95):
    need(total > 0 and 0 <= successes <= total, 'wilson_input')
    p = successes / total
    denom = 1 + z * z / total
    centre = (p + z * z / (2 * total)) / denom
    half = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / denom
    return [max(0.0, centre - half), min(1.0, centre + half)]


# ---------------------------------------------------------------- scale and geometry

def axes_from_ext(ext):
    """glTF Y-up extent [x, y, z] metres: width x, height y, depth z."""
    need(isinstance(ext, (list, tuple)) and len(ext) == 3 and all(type(v) in (int, float) and math.isfinite(v) and v > 0 for v in ext), 'ext_invalid')
    return dict(width=ext[0], height=ext[1], depth=ext[2])


def scale_basis_mismatch(ext, size, tolerance=.05, floor=.005):
    """Per axis within 5% or 5 mm of the final primary bounds (SCALE_TOLERANCE, SCALE_ABS_FLOOR_M)."""
    expected = axes_from_ext(ext)
    return any(abs(size[axis] - value) > max(tolerance * value, floor) for axis, value in expected.items())


def largest_dimension(ext):
    return max(axes_from_ext(ext).values())


def scale_outlier(largest, category_largest, policy):
    """The largest dimension, for every category, must lie in [median/f, median*f] of the pool and in [min, max] m.

    The smallest dimension is never screened (legitimately near zero for hali, tablo, kirlent).
    """
    scale = policy['scale']
    if not scale['absoluteMinM'] <= largest <= scale['absoluteMaxM']:
        return True
    if len(category_largest) < scale['minSamples']:
        return False
    centre = median(category_largest)
    return not centre / scale['categoryFactor'] <= largest <= centre * scale['categoryFactor']


def scale_margin(largest, category_largest, policy):
    """Relative distance of the largest dimension to the nearest scale_outlier limit (smaller = closer; used for the sample edge panel)."""
    scale = policy['scale']
    limits = [scale['absoluteMinM'], scale['absoluteMaxM']]
    if len(category_largest) >= scale['minSamples']:
        centre = median(category_largest)
        limits += [centre / scale['categoryFactor'], centre * scale['categoryFactor']]
    return min(abs(largest - limit) / limit for limit in limits)


def geometry_margin(size, category_heights, category_depths, policy):
    """Relative distance of height / depth to the nearest geometry limit; None when the pools are below minSamples."""
    geometry = policy['geometry']
    margins = []
    for value, pool in ((size['height'], category_heights), (size['depth'], category_depths)):
        if len(pool) < geometry['minSamples']:
            continue
        low = quantile(pool, geometry['percentileLow'] / 100) / geometry['factor']
        high = quantile(pool, geometry['percentileHigh'] / 100) * geometry['factor']
        margins += [abs(value - low) / low if low else 1.0, abs(value - high) / high]
    return min(margins) if margins else None


def geometry_suspect(size, category_heights, category_depths, policy):
    """Height and depth each outside [P1/2, P99*2] of the category's candidate distribution."""
    geometry = policy['geometry']
    for value, pool in ((size['height'], category_heights), (size['depth'], category_depths)):
        if len(pool) < geometry['minSamples']:
            continue
        low = quantile(pool, geometry['percentileLow'] / 100) / geometry['factor']
        high = quantile(pool, geometry['percentileHigh'] / 100) * geometry['factor']
        if not low <= value <= high:
            return True
    return False


def category_cap_exceeded(size, category, policy):
    caps = policy['categoryCaps'].get(category)
    if not caps:
        return False
    return any(size[axis] > caps[key] for axis, key in (('height', 'maxHeightM'), ('depth', 'maxDepthM'), ('width', 'maxWidthM')) if key in caps)


# ---------------------------------------------------------------- front screen (numeric_front_screen_v1)

class FrontReviewListTooLarge(ScreenError):
    pass


def sign(value):
    return 1 if value > 0 else -1 if value < 0 else 0


def consensus_table(rows, references, policy, min_informative=None):
    """Per category consensus sign from the candidate pool plus the references (F3).

    rows/references: dicts with `category` and `c`. A category has a consensus sign when at least the
    configured share of its informative models (|c| >= minAbsC) agree and, when at least `minReferences`
    references exist, the informative references agree with it by the same share. `min_informative` defaults to
    the S5 value; step C (`calibrate`) passes `calibrationMinInformative` because the reference set has at most 9
    models in any category.
    """
    cfg = policy['frontScreen']
    minimum = cfg['minInformative'] if min_informative is None else min_informative
    table = {}
    for category in sorted({r['category'] for r in [*rows, *references]}):
        pool = [r['c'] for r in [*rows, *references] if r['category'] == category]
        refs = [r['c'] for r in references if r['category'] == category]
        informative = [c for c in pool if abs(c) >= cfg['minAbsC']]
        positive = sum(c > 0 for c in informative)
        negative = len(informative) - positive
        agree = max(positive, negative)
        majority = 1 if positive >= negative else -1
        share = agree / len(informative) if informative else 0.0
        refs_informative = [c for c in refs if abs(c) >= cfg['minAbsC']]
        refs_agree = not refs_informative or len(refs) < cfg['minReferences'] or sum(sign(c) == majority for c in refs_informative) / len(refs_informative) >= cfg['consensusFraction']
        consensus = len(informative) >= minimum and share >= cfg['consensusFraction'] and refs_agree
        table[category] = dict(models=len(pool), informative=len(informative), references=len(refs), agree_share=round(share, 6), sign=majority if consensus else 0, consensus=consensus)
    return table


def front_verdicts(rows, references, table, policy):  # the table decides which categories are screened
    """front_screened | front_unscreened | front_suspect_flipped per row id.

    A flip needs: consensus category, opposite sign, |c| >= minAbsC and no family sibling (candidate or
    reference) that shares the minority sign. Models with |c| < minAbsC are never flagged (the spec's 0.03 symmetric band has no
    separate effect on verdicts).
    """
    cfg = policy['frontScreen']
    family_signs = {}
    for r in [*rows, *references]:
        if r.get('family') is not None and abs(r['c']) >= cfg['minAbsC']:
            family_signs.setdefault(r['family'], []).append((r['id'], sign(r['c'])))
    result = {}
    for row in rows:
        entry = table.get(row['category'], {})
        if not entry.get('consensus'):
            result[row['id']] = 'front_unscreened'
            continue
        c = row['c']
        flipped = abs(c) >= cfg['minAbsC'] and sign(c) == -entry['sign']
        if flipped and row.get('family') is not None:
            flipped = not any(other != row['id'] and s == sign(c) for other, s in family_signs.get(row['family'], []))
        result[row['id']] = 'front_suspect_flipped' if flipped else 'front_screened'
    return result


def front_screen(rows, references, policy):
    """Applies the policy; a review list over the cap means the rule is mis-specified: STOP (F3.4)."""
    table = consensus_table(rows, references, policy)
    verdicts = front_verdicts(rows, references, table, policy)
    flagged = sorted(i for i, v in verdicts.items() if v == 'front_suspect_flipped')
    cap = policy['frontScreen']['reviewListCap']
    if len(flagged) > cap:
        raise FrontReviewListTooLarge(f'front_review_list_exceeds_cap {len(flagged)}>{cap}')
    coverage = {}
    for row in rows:
        entry = coverage.setdefault(row['category'], dict(front_screened=0, front_unscreened=0, front_suspect_flipped=0))
        entry[verdicts[row['id']]] += 1
    decidable = sum(1 for v in verdicts.values() if v != 'front_unscreened')
    return dict(table=table, verdicts=verdicts, flagged=flagged, coverage=coverage, decidable_share=(decidable / len(rows)) if rows else 0.0)


def shuffled_sign_control(rows, references, policy, seed, table=None):
    """Rule test on known positives: flip c for a random share of the informative models of consensus
    categories and report the share the rule flags. Not evidence of real flips (F3.3b)."""
    cfg = policy['frontScreen']
    table = table or consensus_table(rows, references, policy)
    eligible = sorted((r for r in rows if table[r['category']]['consensus'] and abs(r['c']) >= cfg['minAbsC']), key=lambda r: rank_key(seed, 'control', r['id']))
    need(eligible, 'control_no_eligible_models')
    chosen = eligible[:max(1, round(len(eligible) * cfg['controlFraction']))]
    chosen_ids = {r['id'] for r in chosen}
    flipped_rows = [dict(r, c=-r['c']) if r['id'] in chosen_ids else r for r in rows]
    verdicts = front_verdicts(flipped_rows, references, table, policy)
    hit = sum(verdicts[i] == 'front_suspect_flipped' for i in chosen_ids)
    return dict(models=len(chosen), flagged=hit, recall=hit / len(chosen), passed=hit / len(chosen) >= cfg['controlMinRecall'])


def reference_flag_rate(references, table, policy):  # references only
    """Share of the references the rule would flag, with a Wilson interval (F3.5c)."""
    need(references, 'reference_set_empty')
    verdicts = front_verdicts(references, [], table, policy)
    flagged = sum(v == 'front_suspect_flipped' for v in verdicts.values())
    rate = flagged / len(references)
    return dict(models=len(references), flagged=flagged, rate=rate, wilson95=wilson(flagged, len(references)), passed=rate <= policy['frontScreen']['referenceFlagRateMax'])


# ---------------------------------------------------------------- images (dHash)

def hamming(a, b):
    need(len(a) == 16 and len(b) == 16, 'dhash_shape')
    return bin(int(a, 16) ^ int(b, 16)).count('1')


def image_distinctness(images, policy):
    """(sha256 distinct, perceptually distinct) among images whose short edge reaches the gate minimum.

    images: dicts with sha256, dhash, width, height. A near duplicate is within `threshold` bits of a kept image.
    """
    cfg = policy['images']
    eligible, seen = [], set()
    for image in sorted(images, key=lambda i: (i['sha256'], i['dhash'])):
        if min(image['width'], image['height']) < cfg['minShortEdge'] or image['sha256'] in seen:
            continue
        seen.add(image['sha256'])
        eligible.append(image)
    kept = []
    for image in eligible:
        if all(hamming(image['dhash'], other['dhash']) > cfg['dhashHammingThreshold'] for other in kept):
            kept.append(image)
    return len(eligible), len(kept)


def images_near_duplicate(images, policy):
    """True when the sha-distinct count passes but the perceptual count falls below the minimum."""
    sha_distinct, perceptual = image_distinctness(images, policy)
    minimum = policy['images']['minDistinct']
    return sha_distinct >= minimum and perceptual < minimum


def with_threshold(policy, threshold):
    return dict(policy, images=dict(policy['images'], dhashHammingThreshold=threshold))


def record_level_safe_threshold(record_images, policy, cap):
    """Largest threshold <= cap under which NO reference record is blocked by `images_near_duplicate` (the S5 semantics: a record with at least
    minDistinct sha-distinct images must keep at least minDistinct perceptually distinct ones). -1 never merges anything, so the loop always ends.

    record_images: one list of images (sha256, dhash, width, height) per reviewed record."""
    for threshold in range(cap, -2, -1):
        cfg = with_threshold(policy, threshold)
        if not any(images_near_duplicate(images, cfg) for images in record_images):
            return threshold
    raise ValueError('unreachable')


def dropped_duplicates(records, policy):
    """The images the greedy S5 rule drops at the policy threshold (re-encodes of a kept image), for the calibration receipt.

    records: {record id: images}. Each entry names the dropped image, the kept image it duplicates and their Hamming distance."""
    threshold = policy['images']['dhashHammingThreshold']
    min_edge = policy['images']['minShortEdge']
    dropped = []
    for rid in sorted(records):
        seen, kept = set(), []
        for image in sorted(records[rid], key=lambda i: (i['sha256'], i['dhash'])):
            if min(image['width'], image['height']) < min_edge or image['sha256'] in seen:
                continue
            seen.add(image['sha256'])
            near = [(hamming(image['dhash'], other['dhash']), other['sha256']) for other in kept if hamming(image['dhash'], other['dhash']) <= threshold]
            if near:
                distance, other = min(near)
                dropped.append(dict(record=rid, sha256=image['sha256'], keptSha256=other, distance=distance))
            else:
                kept.append(image)
    return dropped


def eligible_distinct_images(images, min_short_edge):
    """sha256-distinct images whose short edge reaches the gate minimum (the filter image_distinctness applies first)."""
    seen, result = set(), []
    for image in sorted(images, key=lambda i: i['sha256']):
        if min(image['width'], image['height']) >= min_short_edge and image['sha256'] not in seen:
            seen.add(image['sha256'])
            result.append(image)
    return result


def max_safe_dhash_threshold(distance_sets, cap):
    """Largest threshold (<= cap) under which every pair of every reviewed record stays distinct.

    distance_sets: one list of pairwise Hamming distances per reviewed record.
    """
    distances = [d for pairs in distance_sets for d in pairs]
    return cap if not distances else min(cap, min(distances) - 1)
