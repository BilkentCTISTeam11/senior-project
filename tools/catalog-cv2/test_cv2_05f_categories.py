"""CV2-05f category corrections (owner decisions 2026-10-29): the rules on the real owner-reviewed names, the recategorise / rebind / supersede flow on a synthetic world,
and the builder output (corrected category, mount defaults, report). Synthetic data except the ABO names of the review cases."""
import copy
import json
import os
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).absolute().parent
sys.path.insert(0, str(HERE))
import fixture_cv2_05f as kit  # noqa: E402
import test_cv2_05f_builder as tb  # noqa: E402

runner, builder, base = kit.runner, kit.builder, kit.base
rules_mod = runner.category_rules
ROLES = json.loads((HERE.parent.parent / 'packages/catalog-manifest/data/category-roles.json').read_text())
WIDENED = rules_mod.widen_roles(ROLES, (HERE / 'category-mount-widening.json').read_bytes())
DEFAULTS = {k: v['mount'] for k, v in json.loads((HERE / 'bulk-mount-defaults.json').read_text())['categories'].items()}
RULES = rules_mod.compile_rules((HERE / 'category-rules.json').read_bytes())
CARDS = json.loads((HERE / 'owner-review-cards.json').read_text())   # the 337 reviewed sample cards (Parts A, B, C, the flag sheet and the sibling smoke): decision, problems, note, category and mount as shown

# Decisions the owner (or the coordinator for him) recorded AFTER or ABOUT the card notes. Each entry: category (final), mount (final default or per-item), source.
LATER = {
    'B082VLJR5V': dict(category='berjer', source="owner 2026-10-29 after the cards: 'berjer kategorisinde kalsin' (overrides the card note 'koltuk, berjer degil')"),
    'B0746H7RL8': dict(category='berjer', source='same decision: wingback chairs stay berjer'),
    'B075X467QG': dict(category='berjer', source='same decision: wingback chairs stay berjer'),
    'B07QB8L1TK': dict(category='bitki', source="owner leaves planters to us: 'Planters stay in bitki'"),
    'B07B78G1BW': dict(category='konsol-dresuar', source='owner: the buffet / bar cabinet stays konsol-dresuar'),
    'B07QFB1L2P': dict(category='dolap', mount='floor', source='coordinator: filing cabinet stays dolap, unchanged'),
    'B07HSMVFJX': dict(category='bar-arabasi', mount='floor', source='unsure card, nothing to change'),
    'B07B8NY189': dict(category='ayakkabilik-portmanto', mount='wall', source='coordinator Part B/review: wall hook stays, WALL mount'),
    'B088HBRF7Y': dict(category='duvar-rafi', mount='wall', source='coordinator Part C: corner shelves are wall shelves, WALL'),
    'B07RMJPJMX': dict(category='lavabo-dolabi', mount='wall', source='coordinator: same treatment as B07RMJPJM6 (WALL default, FLOOR allowed)'),
    'B07RMJPJM6': dict(category='lavabo-dolabi', mount='wall', source='card B07RMJPJM6: wall-mounted bathroom cabinet'),
    'B075HWX46K': dict(category='vazo-obje', mount='surface', allowed=('surface', 'floor'), source='card note: vases may stand on a surface or on the floor'),
    'B07QC8CB15': dict(category='vazo-obje', mount='surface', allowed=('surface', 'floor'), source='card note: vases may stand on a surface or on the floor'),
    'B07HSK7RLZ': dict(category='vazo-obje', mount='wall', allowed=('wall', 'surface'), source='card note: decorative sign hangs on the wall or stands on a surface'),
    'B07B8FHTJ4': dict(category='dolap', mount='wall', allowed=('floor', 'wall'), source='card note: wall-mounted storage cabinet with doors, WALL allowed'),
    'B07B4W24JT': dict(category='duvar-aplik', mount='wall', source='card note asks ceiling or wall: coordinator decided vanity fixtures are wall lights'),
    'B07B4YVX5Q': dict(category='duvar-aplik', mount='wall', source='same decision as B07B4W24JT'),
    'B07B4SCB53': dict(category='yatak-basligi', mount='floor', source="card flagged 'mount' but its note names the category (yatak basligi grubu); the headboard default FLOOR stays (A's table)"),
    'B07QJX1JYR': dict(category='sandalye', source="card note 'bence bu sandalye sinifina girer'; coordinator: item override like B07DW16RH2"),
    'B07DW16RH2': dict(category='sandalye', source="card note 'sandalye bence'"),
    'B07B7DKRW4': dict(category='calisma-masasi', mount='floor', source="flag-sheet card: the owner would also accept 'table'; coordinator: a Desk stays calisma-masasi (accepted)"),
    'B07B8P1JCT': dict(category='duvar-rafi', mount='wall', source="sibling-smoke card: 'bence duvara asiliyodur'; rule wall-shelf-board (a free item moves; as a sibling of a seeded anchor it is frozen and listed for the live seed correction)"),
    'B08DW4FPM7': dict(category='calisma-masasi', mount='floor', source='sibling-smoke card, unsure: the rolling cart / desk extender stays (coordinator)'),
    'B07MBFDJWL': dict(category='sehpa', mount='floor', source="sibling-smoke card 'table diyelim': End Table stays sehpa (yan sehpa = side or end table; coordinator)"),
}
# Cards the owner accepted but which a LATER rule of the owner / coordinator moves on purpose (the rule wins; reported in the review doc so the owner can object).
ACCEPTED_BUT_MOVED = {
    'B07HZ7HP3W': dict(category='koltuk', source="card accepted as sandalye, but the owner's list says living-room chair and recliner are koltuk (card B07HZ72LZ9 Dalton Living-Room Chair)"),
    'B07TJWWPJS': dict(category='koltuk', source="card accepted as cocuk-mobilyasi, but the owner decided on B07DYV7WN2 that kids recliners are single armchairs (koltuk)"),
    'B07JPGPBL2': dict(category='kirlent', source='coordinator: patio seat, bench and lounger cushions go to kirlent (kept)'),
    'B075X4PT4Q': dict(category='puf', source='the owner accepted this Lawson ottoman as sandalye in two samples and REVISED it on 2026-10-30: ottomans filed under sandalye go to puf (rule ottoman-in-chair)'),
}
# Targets the notes name explicitly (category problems); the test also checks that the category really moved away from the one shown.
TARGETS = {
    'B071ZLXZQ7': 'koltuk', 'B072FVHSZQ': 'sandalye', 'B075YMY27C': 'sandalye', 'B075Z93N8N': 'sifonyer', 'B07DYV7WNN': 'tv-unitesi', 'B07GFRWJS7': 'yatak', 'B07HZ72LZ9': 'koltuk',
    'B07JL5PLPK': 'kirlent', 'B07P5LM3KH': 'koltuk', 'B07RG6ZCZ5': 'koltuk', 'B082JHXMHL': 'avize-sarkit', 'B082QD9P8H': 'koltuk', 'B08568W12Z': 'sandalye', 'B07B4SCB53': 'yatak-basligi',
    'B07B4YC7MT': 'yatak-basligi', 'B07B4YXRGY': 'yatak-basligi', 'B07DYV7WN2': 'koltuk', 'B07HSKB7M9': 'koltuk', 'B078JLC1L8': 'bitki', 'B07B4Z2WDQ': 'sifonyer', 'B07BWMSLWY': 'moduler-kanepe',
    'B073P2MNHW': 'lambader', 'B075X2XZDD': 'lambader', 'B07B4Z9PL9': 'lambader', 'B07K54LSM8': 'lambader', 'B075Z8THYY': 'sifonyer', 'B07B4SC7DG': 'sifonyer', 'B077HZ23BG': 'ayakkabilik-portmanto',
    'B07K7K4CRV': 'dolap', 'B07QTKCH2J': 'gardirop', 'B07QZ77FGN': 'gardirop', 'B07Y33F9KX': 'cocuk-mobilyasi',
}
MOUNT_TARGETS = {'B074VLRN76': 'surface', 'B07BMQ657W': 'surface', 'B07BMTXJ6B': 'surface', 'B07JKJSM2S': 'surface', 'B07JL5PLPK': 'surface', 'B07N6RT9SM': 'floor', 'B07YPV3KTC': 'floor', 'B07YPXCY4Q': 'floor',
                 'B07N6PKKWJ': 'floor', 'B07N6Q9JB1': 'floor', 'B07N6RTLP7': 'floor', 'B07YPV3KSY': 'floor', 'B07YPV7SN6': 'floor', 'B07XGQ9QJF': 'surface', 'B07XJB28C7': 'surface', 'B07XMV34PX': 'surface',
                 'B073P2MNHW': 'floor', 'B075X2XZDD': 'floor', 'B07B4Z9PL9': 'floor', 'B07K54LSM8': 'floor', 'B07K7K4CRV': 'floor', 'B07JLZJFVL': 'surface'}


def outcome(card):
    entry = rules_mod.apply_to_candidate(RULES, dict(id=card['id'], slug=card['mappedSlug'], pt=card['pt'], name=card['name'], ext=card['ext']), WIDENED, DEFAULTS)
    return entry['slug'], entry['mountOverride'] or DEFAULTS[entry['slug']], entry


class Rules(unittest.TestCase):
    def test_every_reviewed_card_gets_the_owner_decision_derived_from_the_decision_files(self):
        self.assertEqual(len(CARDS), 337)
        ids = {c['id'] for c in CARDS}
        self.assertTrue(set(LATER) <= ids and set(TARGETS) <= ids and set(MOUNT_TARGETS) <= ids and set(ACCEPTED_BUT_MOVED) <= ids)
        for card in CARDS:
            cid, slug, mount, entry = card['id'], *outcome(card)
            later = LATER.get(cid)
            label = f"{cid} {card['name'][:60]} ({card['decision']} {card['problems']}) -> {slug}/{mount}"
            if later:
                self.assertEqual(slug, later['category'], label)
                if 'mount' in later:
                    self.assertEqual(mount, later['mount'], label)
                for allowed in later.get('allowed', ()):
                    self.assertIn(allowed, WIDENED[slug]['mounts'], label)
            elif cid in ACCEPTED_BUT_MOVED:
                self.assertEqual(slug, ACCEPTED_BUT_MOVED[cid]['category'], label)
            elif card['decision'] == 'ok':
                self.assertEqual((slug, mount), (card['shownCategory'], card['shownMount']), 'an accepted card must not change: ' + label)
            if card['decision'] == 'problem' and 'category' in card['problems'] and cid not in LATER:
                self.assertNotEqual(slug, card['shownCategory'], 'a category problem must move: ' + label)
            if card['decision'] == 'problem' and 'mount' in card['problems'] and cid not in LATER and cid not in MOUNT_TARGETS:
                self.assertNotEqual(mount, card['shownMount'], 'a mount problem must move: ' + label)
            if cid in TARGETS and cid not in LATER:
                self.assertEqual(slug, TARGETS[cid], label)
            if cid in MOUNT_TARGETS:
                self.assertEqual(mount, MOUNT_TARGETS[cid], label)
            self.assertIn(mount, WIDENED[slug]['mounts'], label)

    def test_a_card_that_is_neither_ok_nor_covered_by_a_recorded_decision_is_a_test_gap(self):
        for card in CARDS:
            if card['decision'] != 'ok':
                covered = card['id'] in LATER or card['id'] in TARGETS or card['id'] in MOUNT_TARGETS
                self.assertTrue(covered, f"{card['id']} {card['decision']} {card['problems']} {card['note']}")

    def test_seeded_siblings_are_frozen_and_follow_the_seeded_anchor_mount(self):
        rule_cases = (dict(id='B000000001', slug='puf', pt='HOME_FURNITURE_AND_DECOR', name='Stone & Beam Hoffman Down-Filled Oversized Arm Chair'),
                      dict(id='B000000002', slug='bahce-mobilyasi', pt='PILLOW', name='Casual Outdoor Throw Pillow'), dict(id='B000000003', slug='kirlent', pt='PILLOW', name='Modern Striped Throw Pillow'))
        for case in rule_cases:
            free = rules_mod.apply_to_candidate(RULES, dict(case), WIDENED, DEFAULTS)
            frozen = rules_mod.apply_to_candidate(RULES, dict(case, siblingOfSeeded=True), WIDENED, DEFAULTS)
            self.assertEqual((frozen['slug'], frozen['categoryRule']), (case['slug'], None))
            self.assertEqual(free['slug'] != case['slug'] or case['slug'] == 'kirlent', True)
        kirlent = rules_mod.apply_to_candidate(RULES, dict(rule_cases[2], siblingOfSeeded=True), WIDENED, DEFAULTS)
        self.assertEqual((kirlent['mountOverride'], kirlent['mountRule']), ('floor', 'seeded-family-follows-anchor'))   # the seeded kirlent anchors are live with FLOOR
        other = rules_mod.apply_to_candidate(RULES, dict(rule_cases[0], siblingOfSeeded=True), WIDENED, DEFAULTS)
        self.assertEqual((other['mountOverride'], other['mountRule']), (None, None))
        # derive_rows refuses a seeded sibling that would move, and splits of a family
        rows = [dict(rule_cases[0], family='f', siblingOfSeeded=False), dict(rule_cases[1], family='f', siblingOfSeeded=False)]
        with self.assertRaisesRegex(ValueError, 'recategorise_family_split_1'):
            rules_mod.derive_rows(RULES, [dict(r) for r in rows], WIDENED, DEFAULTS)

    def test_the_widening_adds_only_the_approved_mounts_with_origins_and_keeps_defaults(self):
        added = {c: [m for m in WIDENED[c]['mounts'] if m not in ROLES[c]['mounts']] for c in ROLES if WIDENED[c] != ROLES[c]}
        self.assertEqual(added, dict(klima=['floor'], dolap=['wall'], vantilator=['surface'], **{'vazo-obje': ['floor', 'wall']}))
        for c in added:
            self.assertEqual(WIDENED[c]['defaultMount'], ROLES[c]['defaultMount'], c)
            for mount in added[c]:
                self.assertEqual(set(WIDENED[c]['originRules'][mount]), {'abo', 'renoda-fixture', 'renoda-sam3d'})
        self.assertEqual(WIDENED['dolap']['originRules']['wall']['abo'], 'back-centre')
        self.assertEqual(ROLES['klima']['mounts'], ['wall'])                      # the repository table is untouched
        widening = json.loads((HERE / 'category-mount-widening.json').read_text())
        for bad in (dict(widening, schema='x'), dict(widening, categories={'nope': dict(add=['floor'])}), dict(widening, categories={'klima': dict(add=['wall'])}), dict(widening, categories={'klima': dict(add=['ceiling'])})):
            with self.assertRaises(ValueError):
                rules_mod.widen_roles(ROLES, json.dumps(bad).encode())

    def test_the_committed_bulk_role_table_is_the_widened_table_byte_for_byte(self):
        """CV2-05f3a: `category-roles-bulk-r1.json` is committed and pinned by the API/importer; no TypeScript port derives it, so this is the guard that it still equals
        `widen_roles(category-roles.json, category-mount-widening.json)` under the 05a7 `encode`, i.e. the file of the bulk run (`control-v1/category-roles-widened.json`)."""
        committed = (HERE.parent.parent / 'packages/catalog-manifest/data/category-roles-bulk-r1.json').read_bytes()
        derived = base.encode(rules_mod.widen_roles(ROLES, (HERE / 'category-mount-widening.json').read_bytes()))
        self.assertEqual(derived, committed)
        self.assertEqual(kit.sha(committed), '4adf8758c9bf4598471f80da20c5c4302bb80523ccaacd55f13a14964149bb54')
        self.assertEqual(json.loads(committed), WIDENED)
        # the repository table it was derived from is still the frozen one the seed importer pins
        self.assertEqual(kit.sha((HERE.parent.parent / 'packages/catalog-manifest/data/category-roles.json').read_bytes()), '2eb2704c4fe0034d3fdfdc045b5fbd83af5c1a390a3560d6dd557d0b2dff6fd9')

    def test_a_mount_rule_never_picks_a_mount_the_widened_table_does_not_allow_or_the_default(self):
        name = 'Portable Air Conditioner'
        self.assertEqual(rules_mod.classify_mount(RULES, 'klima', name, {'wall', 'floor'}, 'wall'), ('floor', 'portable-air-conditioner'))
        self.assertEqual(rules_mod.classify_mount(RULES, 'klima', name, {'wall'}, 'wall'), (None, None))            # not allowed without the widening
        self.assertEqual(rules_mod.classify_mount(RULES, 'klima', name, {'wall', 'floor'}, 'floor'), (None, None))   # equals the default
        self.assertEqual(rules_mod.classify_mount(RULES, 'sehpa', name, {'floor'}, 'floor'), (None, None))           # wrong category
        # the generic name rules apply to every category but only inside the allowed set
        self.assertEqual(rules_mod.classify_mount(RULES, 'dolap', 'Floating Wall Storage Cabinet', {'floor', 'wall'}, 'floor'), ('wall', 'wall-mounted-storage'))
        self.assertEqual(rules_mod.classify_mount(RULES, 'bitki', 'Wall Hanging Planter', {'floor', 'surface'}, 'floor'), (None, None))

    def test_stricter_cases_that_look_like_triggers_do_not_move(self):
        no_move = dict(
            bed_chair=('CHAIR', 'sandalye', 'AmazonBasics Bed Chair'), nightstand=('TABLE', 'komodin', 'Rivet Eastport Industrial Bed Side Wood Nightstand'),
            tv_coffee_table=('TABLE', 'konsol-dresuar', 'Rivet Media TV Console Coffee Table'), wall_mount=('FLAT_SCREEN_DISPLAY_MOUNT', 'tv-unitesi', 'Wall Mount Monitor and TV Stand'),
            bean_bag=('BEAN_BAG_CHAIR', 'puf', 'Memory Foam Bean Bag Chair'), ottoman_sofa_bed=('OTTOMAN', 'puf', 'Rivet Fold Modern Ottoman Sofa Bed'),
            real_ottoman=('OTTOMAN', 'puf', 'Rivet Ottoman, 30"W, Grey'), bench=('BENCH', 'puf', 'Storage Bench, Grey'), armless_living_room=('CHAIR', 'sandalye', 'Round-Backed, Armless Living Room Chair'),
            hanging_planter_in_bitki=('PLANTER', 'bitki', 'Indoor Hanging Planter Flower Pot'), mirror_with_pendant_word=('HOME_MIRROR', 'ayna', 'Pendant style wall mirror'),
            seeded_style_dresser=('DRESSER', 'sifonyer', 'Bedroom Dresser'), wingback_berjer=('CHAIR', 'berjer', 'Button-Tufted Wingback Accent Chair'), plain_bed=('BED', 'yatak', 'Queen Bed Frame'))
        for label, (pt, slug, name) in no_move.items():
            self.assertEqual(rules_mod.classify(RULES, dict(id='B000000000', slug=slug, pt=pt, name=name)), (slug, None), label)

    def test_the_moves_the_owner_listed(self):
        moves = dict(
            tv=('TABLE', 'sehpa', 'ROCKPOINT TV Stand, 42x16', 'tv-unitesi'), pillow=('PILLOW', 'bahce-mobilyasi', 'Casual Outdoor Throw Pillow', 'kirlent'),
            pendant=('LIGHT_FIXTURE', 'bahce-mobilyasi', 'Outdoor Pendant Light', 'avize-sarkit'), dresser=('BED', 'yatak', 'Brecken Bedroom Dresser', 'sifonyer'),
            bed=('DESK', 'calisma-masasi', 'Cadre de lit double avec coffre', 'yatak'), side_chair=('CHAIR', 'koltuk', 'Dining Accent Chair', 'sandalye'),
            armchair=('HOME_FURNITURE_AND_DECOR', 'puf', 'Oversized Arm Chair', 'koltuk'), one_seater=('SOFA', 'kanepe', '1 Seater Sofa (Black)', 'koltuk'),
            wingback=('CHAIR', 'sandalye', 'Wingback Accent Chair', 'berjer'), loveseat_in_puf=('OTTOMAN', 'puf', 'Traditional Loveseat Sofa', 'kanepe'),
            sectional=('CHAIR', 'sandalye', 'Bagley Sectional Component, Wedge', 'moduler-kanepe'), kids=('HOME_FURNITURE_AND_DECOR', 'puf', 'Plastic Stackable Kids Chairs, Pink, 2-Pack', 'cocuk-mobilyasi'))
        for label, (pt, slug, name, expected) in moves.items():
            self.assertEqual(rules_mod.classify(RULES, dict(id='B000000000', slug=slug, pt=pt, name=name))[0], expected, label)

    def test_flag_sheet_and_sibling_smoke_rules_cover_the_wording_of_all_four_languages(self):
        def move(slug, name, ext=None, pt='HOME_FURNITURE_AND_DECOR'):
            entry = rules_mod.apply_to_candidate(RULES, dict(id='B000000099', slug=slug, pt=pt, name=name, ext=ext), WIDENED, DEFAULTS)
            return entry['slug'], entry['categoryRule'], entry['mountOverride'] or DEFAULTS[entry['slug']]
        short = [0.3, 0.5, 0.3]
        for name in ('Stone & Beam Lámpara de pie moderna', 'Rivet Arc lámpara, 89" de alto', 'Umi lampada da pavimento, paralume', 'Umi Lampe sur pied, abat-jour', 'Lampadaire design', 'Moderne Stehlampe aus Metall', 'Stehleuchte LED', 'Brass Floor Lamp', 'Piantana moderna', 'Arc Lamp with marble base'):
            self.assertEqual(move('masa-lambasi', name, [0.3, 0.95, 0.3])[:2], ('lambader', 'floor-lamp-by-name'), name)      # 95 cm: below the tall-lamp rule, so the name rule is the one that fires
        # a tall table lamp is a floor lamp whatever its name says; a short one stays; a row without a size never fires a size rule
        self.assertEqual(move('masa-lambasi', 'Rivet Mid-Century Task Lamp', [0.3, 1.43, 0.3])[:2], ('lambader', 'tall-lamp'))
        self.assertEqual(move('masa-lambasi', 'Rivet Mid-Century Task Lamp', [0.3, 0.99, 0.3])[0], 'masa-lambasi')
        self.assertEqual(move('masa-lambasi', 'Rivet Mid-Century Task Lamp', None)[0], 'masa-lambasi')
        self.assertEqual(move('masa-lambasi', 'Ceramic Table Lamp, 16.75"H', [0.3, 0.871, 0.3])[0], 'masa-lambasi')
        for name in ('Movian Arga - Guardaroba, 123 x 50 x 182 cm', 'Armoire en bois massif', 'Kleiderschrank 2-türig', 'Open Wardrobe, 177 x 48 x 200cm', 'Garde-robe 3 portes'):
            self.assertEqual(move('kitaplik', name, short)[:2], ('gardirop', 'wardrobe'), name)
        self.assertEqual(move('sehpa', 'Movian Desna 3-Drawer Wardrobe, 40 x 52 x 50cm', short)[0], 'sehpa')     # a small chest sold as a wardrobe stays
        for name in ('Movian Constance - 3-Door Shoe Cabinet/Cupboard/Organizer', 'Scarpiera 3 ante', 'Armario zapatero, 90 x 25 cm', 'Schuhschrank weiss', 'Meuble à chaussures'):
            self.assertEqual(move('calisma-masasi', name, short)[0], 'ayakkabilik-portmanto', name)
        self.assertEqual(move('ayna', 'Alkove Hayes Solid Wood 2-Door 1-Drawer Storage Cabinet', short), ('dolap', 'storage-cabinet-in-ayna', 'floor'))
        self.assertEqual(move('ayna', 'Bathroom Mirror Cabinet', short)[0], 'ayna')
        self.assertEqual(move('ayna', 'Wall Mirror with Jewelry Cabinet', short)[0], 'ayna')
        # chest of drawers and dresser (the wording of the owner's cards) and a desk
        self.assertEqual(move('yatak', 'Rivet A8910 Chest of Drawers', short)[:2], ('sifonyer', 'dresser'))
        self.assertEqual(move('yatak', 'Stone & Beam Bateman Casual Rustic Wood Bedroom Dresser, 55 Inch Wide', short)[:2], ('sifonyer', 'dresser'))
        self.assertEqual(move('calisma-masasi', 'Stone & Beam Anne Farmhouse French Wood Desk, 62"W', short)[:2], ('calisma-masasi', None))
        # kids chairs and the end table of the sibling smoke
        self.assertEqual(move('puf', 'AmazonBasics Plastic Stackable Kids Chairs, Black Horse, 2-Pack', short)[:2], ('cocuk-mobilyasi', 'kids-chair'))
        self.assertEqual(move('sehpa', 'Ravenna Home Traditional Solid Pine End Table, 15.75"W', short)[:2], ('sehpa', None))
        self.assertEqual(move('calisma-masasi', 'AmazonBasics Multipurpose Rolling Cart, Desk Extender - Black', short)[:2], ('calisma-masasi', None))

    def test_a_short_table_lamp_whose_name_also_says_floor_lamp_stays_a_table_lamp(self):
        def move(name, ext):
            entry = rules_mod.apply_to_candidate(RULES, dict(id='B000000096', slug='masa-lambasi', pt='LAMP', name=name, ext=ext), WIDENED, DEFAULTS)
            return entry['slug'], entry['categoryRule']
        # B073P3WGZZ: 64 cm lamp, "lámpara de pie ... Lámpara para mesa"
        self.assertEqual(move('Rivet Harper lámpara de pie de mármol y latón de medio siglo, Lámpara para mesa, Antique Brass', [0.181, 0.639, 0.181]), ('masa-lambasi', None))
        # the notName words alone keep a tall one in the table lamps only through the name rule; the 1.0 m height rule still sends it to lambader
        self.assertEqual(move('Lámpara de pie, Lámpara de mesa', [0.2, 1.3, 0.2]), ('lambader', 'tall-lamp'))
        self.assertEqual(move('Floor lamp that is a desk lamp', [0.2, 0.95, 0.2]), ('masa-lambasi', None))
        self.assertEqual(move('Table lamp, Lámpara de pie', [0.2, 0.5, 0.2]), ('masa-lambasi', None))
        # a real floor lamp of 90 cm or more still moves by its name
        self.assertEqual(move('Stone & Beam Lámpara de pie compacta', [0.2, 0.9, 0.2]), ('lambader', 'floor-lamp-by-name'))
        self.assertEqual(move('Stone & Beam Lámpara de pie compacta', [0.2, 0.89, 0.2]), ('masa-lambasi', None))

    def test_the_alkove_andre_accent_dining_chair_stays_sandalye(self):
        entry = rules_mod.apply_to_candidate(RULES, dict(id='B07HPDLVLC', slug='kanepe', pt='SOFA', name='Amazon Brand - Alkove Andre Modern Upholstered Accent/Dining Chair, 59 x 61 x 84cm, Blue with Beech legs', ext=[0.59, 0.84, 0.61]), WIDENED, DEFAULTS)
        self.assertEqual((entry['slug'], entry['categoryRule']), ('sandalye', 'side-chair'))

    def test_spanish_armario_de_n_puertas_is_a_wardrobe_above_150_cm_and_a_cabinet_otherwise(self):
        def move(slug, name, ext):
            entry = rules_mod.apply_to_candidate(RULES, dict(id='B000000097', slug=slug, pt='HOME_FURNITURE_AND_DECOR', name=name, ext=ext), WIDENED, DEFAULTS)
            return entry['slug'], entry['categoryRule']
        self.assertEqual(move('sehpa', 'Alkove Olney - Armario de 2 puertas de madera maciza, 110 x 200 x 60 cm', [1.1, 2.0, 0.6]), ('gardirop', 'armario-tall'))      # B07JGZP16S
        self.assertEqual(move('dolap', 'Movian Saale - Armario de 2 puertas correderas con espejo', [2.0, 2.18, 0.66]), ('gardirop', 'armario-tall'))                  # B07H8VCM68
        self.assertEqual(move('dolap', 'Movian Desna - Armario de 6 puertas, 270 x 236 x 59 cm', [2.7, 2.37, 0.59]), ('gardirop', 'armario-tall'))                      # B07H8SM6Q4
        self.assertEqual(move('sehpa', 'Armario de 2 puertas, 80 x 70 x 40 cm', [0.8, 0.7, 0.4]), ('dolap', 'armario-low'))
        self.assertEqual(move('sehpa', 'Armario de 2 puertas, 80 x 150 x 40 cm', [0.8, 1.5, 0.4]), ('gardirop', 'armario-tall'))                                     # 150 cm: the boundary is included in the wardrobe
        self.assertEqual(move('dolap', 'Armario de 2 puertas, 80 x 70 x 40 cm', [0.8, 0.7, 0.4]), ('dolap', None))                                                 # already dolap
        self.assertEqual(move('sehpa', 'Armario de 2 puertas, 80 x 70 x 40 cm', None)[0], 'sehpa')                                                                   # no size, no size rule
        self.assertEqual(move('dolap', 'AmazonBasics - Armario con cesto para colada, 60 x 29.6 x 81,5 cm', [0.6, 0.81, 0.3]), ('dolap', None))                   # B07S24MY81
        self.assertEqual(move('sehpa', 'AmazonBasics - Armario zapatero, 90 x 25 x 113,5 cm', [0.9, 1.14, 0.26]), ('ayakkabilik-portmanto', 'shoe-cabinet'))       # B07RMYYSYT

    def test_the_wall_shelf_rule_needs_a_board_geometry_and_never_takes_bookcases_ladders_or_units(self):
        def move(name, ext):
            entry = rules_mod.apply_to_candidate(RULES, dict(id='B000000098', slug='kitaplik', pt='HOME_FURNITURE_AND_DECOR', name=name, ext=ext), WIDENED, DEFAULTS)
            return entry['slug'], entry['mountOverride'] or DEFAULTS[entry['slug']]
        self.assertEqual(move('Amazon Brand - Rivet Modern Metal Shelf, 24"W, Black', [0.605, 0.053, 0.102]), ('duvar-rafi', 'wall'))
        self.assertEqual(move('Rivet Modern Wood Shelf, 3.5"H, Walnut', [0.61, 0.09, 0.15]), ('duvar-rafi', 'wall'))
        self.assertEqual(move('Iris Shelf Unit', [0.35, 0.6, 0.29])[0], 'kitaplik')                             # tall: not a board
        self.assertEqual(move('Davenport Contemporary Shelf, 34"W', [0.87, 1.8, 0.39])[0], 'kitaplik')
        self.assertEqual(move('Stone & Beam 5-Shelf Bookcase', [0.5, 0.1, 0.1])[0], 'kitaplik')
        self.assertEqual(move('Ladder Shelf', [0.5, 0.1, 0.1])[0], 'kitaplik')
        self.assertEqual(move('Etagere Shelf', [0.5, 0.1, 0.1])[0], 'kitaplik')
        self.assertEqual(move('Modern Metal Shelf', [0.605, 0.053, 0.5])[0], 'kitaplik')                         # deep: not a wall board
        self.assertEqual(move('Modern Metal Shelf', None)[0], 'kitaplik')
        # a frozen sibling of a seeded anchor never moves, even when the rule would
        frozen = rules_mod.apply_to_candidate(RULES, dict(id='B07B8P1JCT', slug='kitaplik', pt='HOME_FURNITURE_AND_DECOR', name='Rivet Modern Metal Shelf, 24"W, Black', ext=[0.605, 0.053, 0.102], siblingOfSeeded=True), WIDENED, DEFAULTS)
        self.assertEqual((frozen['slug'], frozen['categoryRule']), ('kitaplik', None))

    def test_a_geometry_rule_is_strict(self):
        doc = json.loads((HERE / 'category-rules.json').read_text())
        for bad in (dict(minHeightM=0), dict(minHeightM=-1), dict(maxDepthM='0.3'), dict(maxHeightM=True), dict(heightM=1.0)):
            changed = dict(doc, rules=[dict(r) for r in doc['rules']])
            changed['rules'][-1] = dict(changed['rules'][-1], **bad)
            with self.assertRaises(ValueError):
                rules_mod.compile_rules(json.dumps(changed).encode())

    def test_rules_are_data_with_unique_ids_valid_targets_and_known_categories(self):
        roles = json.loads((HERE.parent.parent / 'packages/catalog-manifest/data/category-roles.json').read_text())
        table = json.loads((HERE / 'bulk-mount-defaults.json').read_text())['categories']
        self.assertEqual(len(RULES['ids']), len(set(RULES['ids'])))
        for rule in RULES['rules']:
            self.assertIn(rule['to'], table)
            self.assertEqual(roles[rule['to']]['role'], 'object')
            self.assertTrue(set(rule['from']) <= set(table), rule['id'])
            self.assertNotIn('perde', rule['from'])
            self.assertNotEqual(rule['to'], 'perde')
        for override in RULES['overrides'].values():
            self.assertIn(override['to'], table)

    def test_rules_file_is_strict(self):
        doc = json.loads((HERE / 'category-rules.json').read_text())
        for bad in (dict(doc, schema='x'), dict(doc, rules=[dict(doc['rules'][0], extra=1)]), dict(doc, rules=[dict(doc['rules'][0]), dict(doc['rules'][0])]),
                    dict(doc, rules=[dict(id='a', to='x', **{'from': ['y']})]), dict(doc, itemOverrides={'bad': dict(to='x', why='y')})):
            with self.assertRaises(ValueError):
                rules_mod.compile_rules(json.dumps(bad).encode())
        with self.assertRaisesRegex(ValueError, 'category_rules_duplicate_key'):
            rules_mod.compile_rules(b'{"schema": "a", "schema": "b"}')

    def test_the_kirlent_default_mount_is_surface_and_pillows_are_kirlent(self):
        table = json.loads((HERE / 'bulk-mount-defaults.json').read_text())['categories']
        roles = json.loads((HERE.parent.parent / 'packages/catalog-manifest/data/category-roles.json').read_text())
        self.assertEqual(table['kirlent'], dict(a04Anchor='FLOOR', mount='surface', surfaceHint=True))
        self.assertIn('surface', roles['kirlent']['mounts'])
        self.assertIn('floor', roles['kirlent']['mounts'])        # the allowed set stays; only the default moves
        self.assertEqual(rules_mod.classify(RULES, dict(id='B000000000', slug='bahce-mobilyasi', pt='PILLOW', name='Outdoor Throw Pillow'))[0], 'kirlent')



CARDS_V2 = json.loads((HERE / 'owner-review-cards-v2.json').read_text())   # the 160 cards of the new Part A sample (bundle-v2) with the owner's decisions of 2026-10-30
RULES_V1 = rules_mod.compile_rules((HERE.parent.parent / 'docs/tasks/catalog/cv2-05f-run-20261029/category-rules-v1.json').read_bytes())


def outcome_v2(card, rules=RULES):
    entry = rules_mod.apply_to_candidate(rules, dict(id=card['id'], slug=card['mappedSlug'], pt=card['pt'], name=card['name'], ext=card['ext'], siblingOfSeeded=card.get('siblingOfSeeded', False)), WIDENED, DEFAULTS)
    return entry['slug'], entry['mountOverride'] or DEFAULTS[entry['slug']], entry


class RulesV2(unittest.TestCase):
    """Category rules v2 (2026-10-30): appended rules only; the owner's decisions on the new Part A sample."""

    def test_v1_rules_overrides_and_mount_rules_keep_their_meaning(self):
        v1 = json.loads((HERE.parent.parent / 'docs/tasks/catalog/cv2-05f-run-20261029/category-rules-v1.json').read_text())
        v2 = json.loads((HERE / 'category-rules.json').read_text())
        self.assertEqual((v1['version'], v2['version']), ('cv2-05f-category-rules-v1', 'cv2-05f-category-rules-v2'))
        self.assertEqual(v2['rules'][:len(v1['rules'])], v1['rules'])
        self.assertEqual((v2['mountRules'], v2['seededFamilies']), (v1['mountRules'], v1['seededFamilies']))
        self.assertEqual({k: v for k, v in v2['itemOverrides'].items() if k in v1['itemOverrides']}, v1['itemOverrides'])
        self.assertEqual(sorted(set(v2['itemOverrides']) - set(v1['itemOverrides'])), ['B072C8Q9JB', 'B072FVHP11', 'B07DYJVQZZ', 'B08G1VJ34T'])      # Dalton sofa models -> kanepe, Red Hook bench -> puf, salon mat -> hali
        self.assertEqual([r['id'] for r in v2['rules'][len(v1['rules']):]], ['bed-foreign', 'bookcase-in-desk-or-table', 'accent-table-in-desk', 'footrest-in-chair', 'desk-in-office-chairs', 'wall-art-in-shelf', 'vanity-set-in-bathroom', 'wide-lounge-chair', 'ottoman-in-chair', 'stool-in-chair'])
        self.assertIn(v1['version'], rules_mod.VERSIONS)

    def test_the_149_accepted_cards_of_the_new_sample_and_the_266_accepted_older_cards_do_not_move(self):
        accepted = [c for c in CARDS_V2 if c['decision'] == 'ok']
        self.assertEqual(len(accepted), 149)
        revised = {c['id']: c['revisedCategory'] for c in CARDS_V2 + CARDS if c.get('revisedCategory')}
        self.assertEqual(revised, {'B075X4PT4Q': 'puf'})      # the one accepted card the owner revised on 2026-10-30 (Lawson ottoman: sandalye -> puf)
        for card in accepted:
            if card['id'] in revised:
                self.assertEqual(outcome_v2(card)[0], revised[card['id']])
                self.assertEqual(outcome_v2(card, RULES_V1)[:2], (card['shownCategory'], card['shownMount']))
                continue
            self.assertEqual(outcome_v2(card)[:2], (card['shownCategory'], card['shownMount']), card['id'])
            self.assertEqual(outcome_v2(card)[:2], outcome_v2(card, RULES_V1)[:2], card['id'])
        for card in (c for c in CARDS if c['decision'] == 'ok' and c['id'] not in revised):      # the older sets: v2 changes nothing against v1
            self.assertEqual(outcome(card)[:2], outcome_v2(card, RULES_V1)[:2], card['id'])

    def test_the_owner_problems_of_the_new_sample(self):
        by_id = {c['id']: c for c in CARDS_V2}
        targets = {'B07GFG2XYC': ('yatak', 'floor'), 'B07VMLFY9W': ('tabure', 'floor'), 'B075X4N4Z5': ('koltuk', 'floor'), 'B07757CQVY': ('sehpa', 'floor'), 'B088F76ZDS': ('calisma-masasi', 'floor'),
                   'B073P1HZQM': ('tablo', 'wall'), 'B07QC85X9C': ('kitaplik', 'floor'), 'B07BL5QBY6': ('konsol-dresuar', 'floor')}
        for cid, expected in targets.items():
            self.assertEqual(by_id[cid]['decision'], 'problem')
            got = outcome_v2(by_id[cid])
            self.assertEqual(got[:2], expected, cid)
            self.assertNotEqual(got[0], by_id[cid]['shownCategory'])
            self.assertEqual(DEFAULTS[by_id[cid]['shownCategory']], DEFAULTS[got[0]])      # the mount default does not change: category label only
        # owner answers 2026-10-30: the serving tray stays on a surface (no rule); the bath column stays floor and the role table already allows wall; the Dalton listing is a sofa model: kanepe (owner decision 2026-10-30, family detached)
        self.assertEqual(outcome_v2(by_id['B078JMXRGC'])[:2], ('vazo-obje', 'surface'))
        self.assertEqual(outcome_v2(by_id['B07RMYJWLS'])[:2], ('lavabo-dolabi', 'floor'))
        self.assertIn('wall', WIDENED['lavabo-dolabi']['mounts'])
        self.assertEqual(outcome_v2(by_id['B072C8Q9JB'])[:2], ('kanepe', 'floor'))      # owner: 'puf degil kanepe'; item override with a family detachment

    def test_v2_rules_do_not_catch_look_alikes(self):
        def move(slug, name, ext=None, pt='HOME', sibling=False):
            entry = rules_mod.apply_to_candidate(RULES, dict(id='B000000000', slug=slug, pt=pt, name=name, ext=ext, siblingOfSeeded=sibling), WIDENED, DEFAULTS)
            return entry['slug'], entry['categoryRule']
        # desks keep calisma-masasi; a bookcase headboard, a desk with bookshelves, a bookcase table and an entertainment centre are not bookcases
        self.assertEqual(move('calisma-masasi', 'Rivet Modern Computer Desk with Bookcase Hutch', [1.2, 1.6, .5]), ('calisma-masasi', None))
        self.assertEqual(move('calisma-masasi', 'AmazonBasics Classic L-Shaped Desk with Open Bookshelves', [1.36, .72, 1.3]), ('calisma-masasi', None))
        self.assertEqual(move('tv-unitesi', 'Eastport Modern Industrial Entertainment Center Bookcase Table', [1.15, .77, .41]), ('tv-unitesi', None))
        self.assertEqual(move('sehpa', 'Contemporary Side Table with Bookshelf', [.79, 1.04, .66]), ('sehpa', None))
        self.assertEqual(move('yatak-basligi', 'Bookcase Headboard, Queen', [1.6, 1.2, .3]), ('yatak-basligi', None))
        self.assertEqual(move('sehpa', 'Wall Mounted Bookshelf Table', [.5, .5, .2]), ('sehpa', None))
        self.assertEqual(move('calisma-masasi', 'Modern Bookcase', [.76, 1.87, .36]), ('kitaplik', 'bookcase-in-desk-or-table'))
        # wall art: shelves, mirrors, holders and the oar stay; a wall shelf and wall art in a vase category are not touched
        self.assertEqual(move('duvar-rafi', 'Rivet Rustic Mirror Wall Shelf, 24"H, White', [.81, .81, .16]), ('duvar-rafi', None))
        self.assertEqual(move('duvar-rafi', 'Iron Latticework Decorative Hanging Mirror Wall Art, 39.4 Inch', [.77, .98, .03]), ('duvar-rafi', None))
        self.assertEqual(move('duvar-rafi', 'Vintage Wooden Canoe Boat Oar Paddle for Wall Art Decor', [.15, 1.56, .04]), ('duvar-rafi', None))
        self.assertEqual(move('duvar-rafi', 'Wall Art Shelf Set', [.6, .1, .15]), ('duvar-rafi', None))
        self.assertEqual(move('vazo-obje', 'Rivet Decorative Metal Wall Art', [.6, .6, .03]), ('vazo-obje', None))      # owner Part B: decorative wall signs stay vazo-obje (WALL)
        self.assertEqual(move('duvar-rafi', 'Palm Tree Wall Art in Silver Frame, 13" x 15"', [.33, .38, .03]), ('tablo', 'wall-art-in-shelf'))
        # beds: sofa beds, bedside tables, cots and headboards are not beds
        self.assertEqual(move('sandalye', 'AmazonBasics - Divano letto, 74 x 80 x 61,5 cm', [.74, .62, .8], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Movian Scutari - Sof\u00e1 cama, 77 x 90 x 81', [.77, .81, .9], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('komodin', 'Movian - Comodino, letto accessorio', [.4, .5, .4]), ('komodin', None))
        self.assertEqual(move('calisma-masasi', 'Movian, letto singolo sollevabile, 190 x 90', [.9, .46, 1.9]), ('yatak', 'bed-foreign'))
        # desks in the office-chair category: only desk words without a seat word; a gaming chair "Escritorio" stays
        self.assertEqual(move('calisma-koltugu', 'UMI. Essentials Silla Gaming Escritorio Oficina', [.7, 1.2, .7], pt='CHAIR'), ('calisma-koltugu', None))
        self.assertEqual(move('calisma-koltugu', 'AmazonBasics Office Desk Chair, Adjustable', [.6, 1.0, .6], pt='CHAIR'), ('calisma-koltugu', None))
        self.assertEqual(move('calisma-koltugu', 'UMI Mesa Ordenador Escritorio de Oficina', [1.2, .75, .6]), ('calisma-masasi', 'desk-in-office-chairs'))
        # accent tables: a desk or console that says table stays
        self.assertEqual(move('calisma-masasi', 'Rivet Industrial Desk Table, 51.18"W', [1.3, .78, .6], pt='TABLE'), ('calisma-masasi', None))
        self.assertEqual(move('calisma-masasi', 'Hairpin Console Table - Espresso', [.99, .66, .5]), ('calisma-masasi', None))
        self.assertEqual(move('calisma-masasi', 'Ameriwood Home Owen Retro Accent Table, Espresso', [.5, .56, .5]), ('sehpa', 'accent-table-in-desk'))
        # footrest only from sandalye; footstool ottomans in puf stay
        self.assertEqual(move('puf', 'Rivet Audrey Large Ottoman/Footstool', [1.0, .46, 1.0]), ('puf', None))
        self.assertEqual(move('sandalye', 'Movian Galga - Poggiapiedi, 53 x 53 x 42 cm', [.53, .41, .53], pt='CHAIR'), ('tabure', 'footrest-in-chair'))
        # vanity: a bathroom vanity and a vanity light stay; the bedroom set moves
        self.assertEqual(move('lavabo-dolabi', 'Bathroom Vanity with Sink, 30"W', [.76, .85, .46]), ('lavabo-dolabi', None))
        self.assertEqual(move('lavabo-dolabi', 'Movian Dive - Colonna da bagno, 30 x 27 x 140 cm', [.3, 1.4, .27], pt='CABINET'), ('lavabo-dolabi', None))
        self.assertEqual(move('lavabo-dolabi', 'AmazonBasics Classic Compact Vanity Table Set with Stool and Mirror - White', [.88, 1.63, 1.21]), ('konsol-dresuar', 'vanity-set-in-bathroom'))
        # wide lounge chairs: the dining, accent, armless, mat and bed-chair cases stay; the 80 x 80 footprint decides; a seeded sibling stays frozen
        self.assertEqual(move('sandalye', 'Rivet Fir Mid-Century Velvet Dining Accent Chair', [.68, 1.08, .79], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Rivet Lawson Modern Angled Chair, 33"W', [.86, .93, .87], pt='CHAIR'), ('koltuk', 'wide-lounge-chair'))
        self.assertEqual(move('sandalye', 'Rivet Lawson Modern Angled Chair, 33"W', [.86, .93, .87], pt='CHAIR', sibling=True), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Amazon Basics Salon & Barber Shop Chair Anti-Fatigue Mat', [1.37, .02, 1.22], pt='CHAIR'), ('sandalye', None))      # by name/size the mat stays; the item override below takes it
        # owner decisions 2026-10-30: ottomans and stools in sandalye, the salon mat and the Red Hook bench by item override
        self.assertEqual(move('sandalye', 'Rivet Lawson Modern Angled Ottoman, 27"W, Smoke', [.69, .41, .51], pt='CHAIR'), ('puf', 'ottoman-in-chair'))
        self.assertEqual(move('sandalye', 'Stone & Beam Classic Tufted Counter-Height Barstool, Set of 2', [.52, .94, .63], pt='CHAIR'), ('tabure', 'stool-in-chair'))
        self.assertEqual(move('sandalye', 'Movian Arendsee - Juego de 2 taburetes de bar', [.48, .85, .55], pt='CHAIR'), ('tabure', 'stool-in-chair'))
        self.assertEqual(move('sandalye', 'Rivet Chair and Ottoman Set', [.9, .9, .9], pt='CHAIR'), ('sandalye', None))      # a chair-and-ottoman set is neither
        self.assertEqual(move('sandalye', 'Folding Step Stool Chair', [.4, .5, .4], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('kanepe', 'Sofa with Storage Ottoman', [2.0, .9, .9], pt='SOFA'), ('kanepe', None))      # only sandalye is touched
        self.assertEqual(move('tabure', 'Bar Stool', [.4, .8, .4], pt='STOOL_SEATING'), ('tabure', None))
        self.assertEqual(rules_mod.classify(RULES, dict(id='B08G1VJ34T', slug='sandalye', pt='CHAIR', name='Amazon Basics 4 ft. x 4.5 ft. Salon & Barber Shop Chair Anti-Fatigue Mat', ext=[1.37, .02, 1.22])), ('hali', 'override'))
        self.assertEqual(rules_mod.classify(RULES, dict(id='B07DYJVQZZ', slug='kirlent', pt='HOME_FURNITURE_AND_DECOR', name='Red Hook Barcelona Wooden Bench with Faux-Leather Upholstered Cushion', ext=[1.259, .491, .401])), ('puf', 'override'))
        self.assertEqual(DEFAULTS['hali'], 'floor')
        self.assertEqual(WIDENED['hali']['mounts'], ['floor'])
        self.assertEqual(move('sandalye', 'Amazon Basics Bed Chair', [.82, .58, .78], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Stone & Beam Fischer Sleeper Chair, 51"W', [1.38, .95, 1.0], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Rivet Dining Room Chair, Wide', [.85, .95, .85], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Elmore Pillow-Top Armless Chair, 24"W', [.72, 1.05, .91], pt='CHAIR'), ('sandalye', None))
        self.assertEqual(move('sandalye', 'Modern Chair', [.7, .9, .9], pt='CHAIR'), ('sandalye', None))      # footprint below 80 cm wide

    def test_size_conditions_minwidth_and_mindepth_are_strict_and_need_ext(self):
        doc = json.loads((HERE / 'category-rules.json').read_text())
        for bad in (dict(minWidthM=0), dict(minDepthM=-1), dict(minWidthM='0.8'), dict(minDepthM=True)):
            changed = dict(doc, rules=[dict(r) for r in doc['rules']])
            changed['rules'][-1] = dict(changed['rules'][-1], **bad)
            with self.assertRaises(ValueError):
                rules_mod.compile_rules(json.dumps(changed).encode())
        self.assertEqual(rules_mod.classify(RULES, dict(id='B000000000', slug='sandalye', pt='CHAIR', name='Lawson Modern Angled Chair'))[0], 'sandalye')      # no ext: never matches
        old = json.loads((HERE.parent.parent / 'docs/tasks/catalog/cv2-05f-run-20261029/category-rules-v1.json').read_text())
        self.assertTrue(rules_mod.compile_rules(json.dumps(old).encode()))      # v1 files still compile
        with self.assertRaises(ValueError):
            rules_mod.compile_rules(json.dumps(dict(old, version='cv2-05f-category-rules-v0')).encode())

    def test_a_v1_labelled_rules_file_cannot_use_the_v2_size_conditions(self):
        doc = json.loads((HERE.parent.parent / 'docs/tasks/catalog/cv2-05f-run-20261029/category-rules-v1.json').read_text())
        doc['rules'] = [dict(r) for r in doc['rules']]
        doc['rules'][-1]['minWidthM'] = 0.5
        with self.assertRaisesRegex(ValueError, 'category_rules_v1_size_condition'):
            rules_mod.compile_rules(json.dumps(doc).encode())
        doc['version'] = 'cv2-05f-category-rules-v2'
        self.assertTrue(rules_mod.compile_rules(json.dumps(doc).encode()))

    def test_the_v2_moves_change_no_mount_default(self):
        for rule in RULES['rules'][len(RULES_V1['rules']):]:
            for source in rule['from']:
                self.assertEqual(DEFAULTS[source], DEFAULTS[rule['to']], f"{rule['id']}: {source} -> {rule['to']}")


class SecondRound(unittest.TestCase):
    """A second correction round: a corrected row is re-derived from its original mapped category (`rederive`); without it the refusal of v1 stays."""

    def rows(self):
        return [dict(id=c['id'], item_id=c['id'], slug=c['mappedSlug'], pt=c['pt'], name=c['name'], ext=c['ext'], family=c['id'], siblingOfSeeded=c['siblingOfSeeded']) for c in CARDS_V2]

    def test_v3_from_v2_rows_equals_the_v2_rules_on_the_original_mapping(self):
        original = self.rows()
        round1, _ = rules_mod.derive_rows(RULES_V1, [dict(r) for r in original], WIDENED, DEFAULTS)
        direct, counts = rules_mod.derive_rows(RULES, [dict(r) for r in original], WIDENED, DEFAULTS)
        again, counts_again = rules_mod.derive_rows(RULES, round1, WIDENED, DEFAULTS, rederive=True)
        self.assertEqual(json.dumps(direct, sort_keys=True), json.dumps(again, sort_keys=True))
        self.assertEqual(counts, counts_again)
        self.assertNotEqual(json.dumps(round1, sort_keys=True), json.dumps(direct, sort_keys=True))          # round 2 really changes rows
        self.assertTrue({'bed-foreign', 'wall-art-in-shelf', 'wide-lounge-chair'} <= set(counts))
        # a round-1 category that the v2 rules no longer produce is undone: rederiving with NO rules gives back the mapped category
        none = rules_mod.compile_rules(json.dumps(dict(json.loads((HERE / 'category-rules.json').read_text()), rules=[], itemOverrides={}, mountRules=[])).encode())
        back, _ = rules_mod.derive_rows(none, round1, WIDENED, DEFAULTS, rederive=True)
        self.assertEqual([(r['slug'], r['slugMapped'], r['categoryRule']) for r in back], [(o['slug'], o['slug'], None) for o in original])

    def test_an_already_corrected_input_is_refused_without_rederive_and_v1_is_byte_identical(self):
        original = self.rows()
        round1, _ = rules_mod.derive_rows(RULES_V1, [dict(r) for r in original], WIDENED, DEFAULTS)
        with self.assertRaisesRegex(ValueError, 'candidates_already_recategorised'):
            rules_mod.derive_rows(RULES, round1, WIDENED, DEFAULTS)
        with self.assertRaisesRegex(ValueError, 'candidates_already_recategorised'):
            rules_mod.derive_rows(RULES, round1, WIDENED, DEFAULTS, rederive=False)
        # an uncorrected input gives the same bytes with and without the flag (the v1 behaviour)
        plain = rules_mod.derive_rows(RULES_V1, [dict(r) for r in original], WIDENED, DEFAULTS)
        flagged = rules_mod.derive_rows(RULES_V1, [dict(r) for r in original], WIDENED, DEFAULTS, rederive=True)
        self.assertEqual(json.dumps(plain, sort_keys=True), json.dumps(flagged, sort_keys=True))
        # the guards still fire when re-deriving: a seeded sibling cannot move and the opening category cannot be left
        sibling = dict(original[0], slug='sandalye', name='Rivet Lawson Modern Angled Chair, 33"W', ext=[.86, .93, .87], pt='CHAIR', siblingOfSeeded=True, id='B000000001', family='f1')
        corrected, _ = rules_mod.derive_rows(RULES_V1, [dict(sibling)], WIDENED, DEFAULTS)
        again, _ = rules_mod.derive_rows(RULES, corrected, WIDENED, DEFAULTS, rederive=True)
        self.assertEqual(again[0]['slug'], 'sandalye')
        # is_widened: the widened table is recognised, the repository table is not
        widening = (HERE / 'category-mount-widening.json').read_bytes()
        self.assertTrue(rules_mod.is_widened(WIDENED, widening))
        self.assertFalse(rules_mod.is_widened(ROLES, widening))
        # half widened: a mount without its origin rule, or one category of the widening missing, is not widened (rebind then widens it and the byte check fails)
        half = json.loads(json.dumps(WIDENED))
        category = sorted(json.loads(widening)['categories'])[0]
        mount = json.loads(widening)['categories'][category]['add'][0]
        del half[category]['originRules'][mount]
        self.assertFalse(rules_mod.is_widened(half, widening))
        half = json.loads(json.dumps(WIDENED))
        half[category]['mounts'] = [m for m in half[category]['mounts'] if m != mount]
        self.assertFalse(rules_mod.is_widened(half, widening))


class FamilyDetachment(unittest.TestCase):
    """Reviewed family detachment (owner 2026-10-30): the two Dalton listings whose model is a 2.19 x 0.94 x 2.18 m sofa leave the Dalton ottoman family and become kanepe."""

    KEY = 'puf|beam dalton performance fabric ottoman'
    NEW = 'kanepe|beam dalton performance fabric sofa charcoal'

    def rows(self):
        def row(cid, pt, ext, name):
            return dict(id=cid, item_id=cid, slug='puf', pt=pt, name=name, ext=ext, family=self.KEY, siblingOfSeeded=False)
        return [row('B072C8Q9JB', 'HOME_FURNITURE_AND_DECOR', [2.189, .939, 2.182], 'Stone & Beam Dalton Performance Fabric Ottoman, 23"W, Charcoal'),
                row('B071SLGZ3X', 'OTTOMAN', [.848, .508, .611], 'Amazon Brand - Stone & Beam Dalton Performance Fabric Ottoman, 33"W, Stone'),
                row('B072FVHP11', 'HOME_FURNITURE_AND_DECOR', [2.188, .936, 2.211], 'Stone & Beam Dalton Performance Fabric Ottoman, 23"W, Charcoal'),
                row('B072635FKJ', 'OTTOMAN', [.848, .482, .611], 'Amazon Brand - Stone & Beam Dalton Performance Fabric Ottoman, 33"W, Sand')]

    def test_the_two_sofa_models_move_to_kanepe_and_get_a_family_of_their_own(self):
        out, counts = rules_mod.derive_rows(RULES, self.rows(), WIDENED, DEFAULTS)
        by = {r['id']: r for r in out}
        for cid in ('B072C8Q9JB', 'B072FVHP11'):
            self.assertEqual((by[cid]['slug'], by[cid]['slugMapped'], by[cid]['categoryRule'], by[cid]['family'], by[cid]['familyMapped']), ('kanepe', 'puf', 'override', self.NEW, self.KEY))
        for cid in ('B071SLGZ3X', 'B072635FKJ'):      # the real ottomans stay puf in the old family, unchanged rows
            self.assertEqual((by[cid]['slug'], by[cid]['family'], 'familyMapped' in by[cid]), ('puf', self.KEY, False))
        self.assertEqual(DEFAULTS['kanepe'], DEFAULTS['puf'])      # label only: same FLOOR default and anchor
        # without the family detachment the family-split guard stops the same category move
        no_family = json.loads((HERE / 'category-rules.json').read_text())
        for cid in ('B072C8Q9JB', 'B072FVHP11'):
            no_family['itemOverrides'][cid] = dict(to='kanepe', why='x')
        with self.assertRaisesRegex(ValueError, 'recategorise_family_split_1'):
            rules_mod.derive_rows(rules_mod.compile_rules(json.dumps(no_family).encode()), self.rows(), WIDENED, DEFAULTS)
        # round 1 rules do not know the detachment: a second round re-derives from the original family and the override can be taken back
        again, _ = rules_mod.derive_rows(RULES, out, WIDENED, DEFAULTS, rederive=True)
        self.assertEqual(json.dumps(again, sort_keys=True), json.dumps(out, sort_keys=True))
        back, _ = rules_mod.derive_rows(RULES_V1, out, WIDENED, DEFAULTS, rederive=True)
        self.assertEqual([(r['slug'], r['family'], 'familyMapped' in r) for r in back], [('puf', self.KEY, False)] * 4)

    def test_amend_families_is_pure_deterministic_and_strict(self):
        families = {self.KEY: ['B072C8Q9JB', 'B071SLGZ3X', 'B072FVHP11', 'B072635FKJ'], 'sehpa|other': ['B000000002']}
        amended = rules_mod.amend_families(families, RULES)
        self.assertEqual(amended, {self.KEY: ['B071SLGZ3X', 'B072635FKJ'], 'sehpa|other': ['B000000002'], self.NEW: ['B072C8Q9JB', 'B072FVHP11']})
        self.assertEqual(list(amended), [self.KEY, 'sehpa|other', self.NEW])      # new keys are appended
        self.assertEqual(families[self.KEY][0], 'B072C8Q9JB')                       # the input is not modified
        no_moves = rules_mod.compile_rules(json.dumps(dict(json.loads((HERE / 'category-rules.json').read_text()), itemOverrides={})).encode())
        self.assertIs(rules_mod.amend_families(families, no_moves), families)
        unrelated = {'x|y': ['B000000009']}
        self.assertIs(rules_mod.amend_families(unrelated, RULES), unrelated)      # overrides of ids that are in no family of the file are ignored
        for bad, reason in ((dict(families, **{self.NEW: ['B000000003']}), 'family_amendment_key_exists'),
                            ({self.KEY: ['B072C8Q9JB', 'B071SLGZ3X'], 'sehpa|o': ['B072FVHP11']}, 'family_amendment_mixed_sources')):
            with self.assertRaisesRegex(ValueError, reason):
                rules_mod.amend_families(bad, RULES)

    def test_family_overrides_are_strict_and_never_touch_a_seeded_sibling(self):
        doc = json.loads((HERE / 'category-rules.json').read_text())
        for bad in ('nobar', ' kanepe|x', 'kanepe|' + 'x' * 130, '', 7):
            changed = json.loads(json.dumps(doc))
            changed['itemOverrides']['B072C8Q9JB']['family'] = bad
            with self.assertRaisesRegex(ValueError, 'category_override_family'):
                rules_mod.compile_rules(json.dumps(changed).encode())
        sibling = dict(self.rows()[0], siblingOfSeeded=True)
        with self.assertRaisesRegex(ValueError, 'recategorise_seeded_sibling_moved'):
            rules_mod.derive_rows(RULES, [sibling], WIDENED, DEFAULTS)


class FlowBase(unittest.TestCase):
    """Synthetic world with test rules over the synthetic names (fake executor)."""

    def setUp(self):
        self.w = kit.World()
        self.addCleanup(self.w.close)
        # a test rule over the synthetic names: A1 (sehpa) becomes kanepe, A3 (kanepe, meshopt) becomes tablo (wall mount)
        rules = json.loads((self.w.tools / 'category-rules.json').read_text())
        rules['rules'] = [dict(id='t-a1', to='kanepe', **{'from': ['sehpa']}, name='B0000000A1$'), dict(id='t-a3', to='tablo', **{'from': ['kanepe']}, name='B0000000A3$')]
        rules['itemOverrides'] = {}
        rules['mountRules'] = [dict(id='t-a4-surface', category=['sehpa'], mount='surface', name='B0000000A2$')]
        self.new_rules = (json.dumps(rules) + '\n').encode()
        widening = json.loads((self.w.tools / 'category-mount-widening.json').read_text())
        widening['categories'] = {'sehpa': dict(add=['surface'], source='test')}
        self.new_widening = (json.dumps(widening) + '\n').encode()

    def roles(self):
        path = self.w.base / 'control-v1/category-roles.json'
        return path, kit.sha(path.read_bytes())

    def new_inputs(self, widened_sha):
        inputs = json.loads((self.w.base / 'inputs.json').read_text())
        widened = self.w.base / 'control-v1/category-roles-widened.json'
        return dict(inputs, roles=dict(path=str(widened), sha256=widened_sha))

    def stage_rules(self):
        import shutil
        self.old_tools_sha = self.w.tools_sha
        self.old_tools = self.w.base / 'tools-prior-1'
        if not self.old_tools.exists():
            shutil.copytree(self.w.tools, self.old_tools)
        (self.w.tools / 'category-rules.json').write_bytes(self.new_rules)
        (self.w.tools / 'category-mount-widening.json').write_bytes(self.new_widening)
        (self.w.tools / runner.TOOLS_LIST).write_text(runner.make_tools_list(self.w.tools, self.w.tools))
        self.w.tools_sha = kit.sha((self.w.tools / runner.TOOLS_LIST).read_bytes())



class Flow(FlowBase):
    """recategorise -> control-v2 -> rebind -> supersede -> drive again -> build."""

    def test_the_whole_flow(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        old_control, old_sha = self.w.base / 'control-v1/control.json', self.w.control_sha
        self.stage_rules()
        cand_sha = kit.sha((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes())
        out = runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles())
        self.assertEqual(out['table'], {'kanepe -> tablo': 1, 'sehpa -> kanepe': 1})
        self.assertEqual(out['byRule'], {'t-a1': 1, 't-a3': 1, 't-a4-surface': 1})
        self.assertEqual(out['mountOverrides'], {'sehpa: floor -> surface': 1})
        widened = json.loads((self.w.base / 'control-v1/category-roles-widened.json').read_text())
        self.assertEqual(widened['sehpa']['mounts'], ['floor', 'surface'])
        self.assertEqual(json.loads((self.w.base / 'control-v1/category-roles.json').read_text())['sehpa']['mounts'], ['floor'])
        rows = {r['id']: r for r in base.rows((self.w.base / 'control-v1/candidates-v2.jsonl').read_bytes())}
        self.assertEqual((rows['B0000000A1']['slug'], rows['B0000000A1']['slugMapped'], rows['B0000000A1']['categoryRule']), ('kanepe', 'sehpa', 't-a1'))
        self.assertEqual((rows['B0000000A2']['slug'], rows['B0000000A2']['slugMapped'], rows['B0000000A2']['categoryRule']), ('sehpa', 'sehpa', None))
        self.assertEqual((rows['B0000000A2']['mountOverride'], rows['B0000000A2']['mountRule']), ('surface', 't-a4-surface'))
        # the exclusive target cannot be overwritten, and an already recategorised file is refused as a source
        with self.assertRaises(OSError):
            runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles())
        v2_sha = kit.sha((self.w.base / 'control-v1/candidates-v2.jsonl').read_bytes())
        with self.assertRaisesRegex(ValueError, 'candidates_already_recategorised'):
            runner.recategorise(self.w.base, self.w.tools_sha, v2_sha, *self.roles(), source='candidates-v2.jsonl', target='candidates-v3.jsonl', roles_target='roles-v3.json')
        # the control is rebuilt (the old control.json stays), STATE re-pointed, nothing in the summaries touched
        policy = (self.w.base / 'control-v1/cv2-05f-policy.json').read_bytes()
        new = runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json')
        self.assertEqual(policy, (self.w.base / 'control-v1/cv2-05f-policy.json').read_bytes())
        s4_before = {p.name: kit.sha(p.read_bytes()) for p in (self.w.base / 's4-v1').glob('shard-*/SUMMARY.json')}
        result = runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))
        self.assertTrue({'candidatesFile', 'candidatesSha256', 'inputs', 'toolsListSha256'} <= set(result['changed']) <= {'candidatesFile', 'candidatesSha256', 'inputs', 'workerIdentity', 'toolsListSha256'})
        self.assertEqual(json.loads((self.w.base / 'STATE.json').read_text())['control_sha256'], new['sha256'])
        self.assertTrue(list(self.w.base.glob('STATE.json.control-prior-*')))
        self.assertEqual(s4_before, {p.name: kit.sha(p.read_bytes()) for p in (self.w.base / 's4-v1').glob('shard-*/SUMMARY.json')})
        events = [e['event'] for e in runner.read_observations(self.w.base)]
        self.assertIn('control_rebound', events)
        # the old control belongs to the old tools list: it cannot drive under the new tools
        with self.assertRaises(ValueError):
            runner.drive(runner.Ctx(self.w.base, self.w.tools_sha, old_control, old_sha, execute=kit.FakeDocker(self.w)), 's4')
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        self.assertEqual(ctx2.candidates['B0000000A1']['slug'], 'kanepe')
        # supersede from s2 for the corrected ids: only their shard's s2..s4 move, S1/S1f stay
        moved = runner.supersede(ctx2, 's2')
        self.assertEqual(moved['items'], 3)                                   # A1, A3 (categories) and A2 (per-item mount): derived from the candidates, no typed ids
        self.assertTrue(moved['moved'])
        self.assertTrue(all(stage in ('s2', 's3', 's4') for stage, _, _ in moved['moved']))
        self.assertTrue(list((self.w.base / 's2-v1').glob('shard-*-superseded-1')))
        state = json.loads((self.w.base / 'STATE.json').read_text())
        self.assertNotIn('0', state['stages'].get('s2', {}))
        self.assertIn('0', state['stages']['s1f'])
        ran = runner.drive(ctx2, 's4')
        self.assertEqual({stage for stage, _ in ran}, {'s2', 's3', 's4'})
        self.assertEqual(runner.verify(ctx2, 's4')['items'], len(ctx2.candidates))
        # the new S2 rows carry the corrected category (and its anchor) in the rationale
        rows = base.rows(next((self.w.base / 's2-v1/shard-000/in').iterdir()).read_bytes())
        by_id = {r['source_id']: r for r in rows}
        self.assertIn('kanepe: FLOOR anchor', by_id['abo-B0000000A1']['placement_evidence']['rationale'])
        self.assertIn('tablo: WALL anchor', by_id['abo-B0000000A3']['placement_evidence']['rationale'])
        self.assertEqual(by_id['abo-B0000000A2']['anchor'], 'FLOOR')                                  # per-item mount SURFACE keeps the FLOOR anchor with the hint
        self.assertIn('hint SURFACE', by_id['abo-B0000000A2']['placement_evidence']['rationale'])
        events = [e['event'] for e in runner.read_observations(self.w.base)]
        self.assertGreaterEqual(events.count('stage_superseded'), 3)

    def test_a_second_round_recategorise_and_rebind_from_control_v2_to_control_v3(self):
        import shutil
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        old_control, old_sha = self.w.base / 'control-v1/control.json', self.w.control_sha
        self.stage_rules()
        cand_sha = kit.sha((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes())
        out = runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles())
        c2 = runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json')
        runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v2.json', c2['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))
        v2_sha = kit.sha((self.w.base / 'control-v1/candidates-v2.jsonl').read_bytes())
        # round 2: one more rule over the synthetic names (A2 sehpa -> kanepe) in a new tools list
        tools_v2, tools_v2_sha = self.w.base / 'tools-prior-2', self.w.tools_sha
        shutil.copytree(self.w.tools, tools_v2)
        rules = json.loads(self.new_rules)
        rules['version'] = 'cv2-05f-category-rules-v2'
        rules['rules'].append(dict(id='t-a2', to='kanepe', **{'from': ['sehpa']}, name='B0000000A2$'))
        (self.w.tools / 'category-rules.json').write_bytes((json.dumps(rules) + '\n').encode())
        (self.w.tools / runner.TOOLS_LIST).write_text(runner.make_tools_list(self.w.tools, self.w.tools))
        self.w.tools_sha = kit.sha((self.w.tools / runner.TOOLS_LIST).read_bytes())
        # without a source file nothing changes: the default source is candidates-v1 and the already corrected v2 is refused
        with self.assertRaisesRegex(ValueError, 'candidates_already_recategorised'):
            runner.recategorise(self.w.base, self.w.tools_sha, v2_sha, *self.roles(), source='candidates-v2.jsonl', target='candidates-v3.jsonl')
        # the reference: the round-2 rules applied to the ORIGINAL mapping (candidates-v1)
        direct = runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles(), target='candidates-v3-direct.jsonl', roles_target='roles-direct.json')
        # the second round from the corrected file (rederive): same bytes, the unchanged widened roles file is reused, a changed one would still be refused
        # through the command line: --source-file means rederive; the default source (candidates-v1) with the default target (candidates-v2, already written) is an exclusive-write error
        import contextlib
        import io
        roles_path, roles_sha = self.roles()
        argv = ['recategorise', '--base', str(self.w.base), '--tools-list-sha256', self.w.tools_sha, '--roles', str(roles_path), '--roles-sha256', roles_sha]
        for bad_argv in (argv + ['--candidates-sha256', cand_sha], argv + ['--candidates-sha256', v2_sha, '--target-file', 'candidates-v3.jsonl']):     # no source file: v1 behaviour (exists / refused)
            with contextlib.redirect_stderr(io.StringIO()) as err:
                self.assertEqual(runner.main(bad_argv), 1)
            self.assertIn('"success": false', err.getvalue())      # (1) the exclusive default target candidates-v2 exists; (2) the corrected file is not the default source: its sha does not match candidates-v1
        out_text = io.StringIO()
        with contextlib.redirect_stdout(out_text):
            self.assertEqual(runner.main(argv + ['--candidates-sha256', v2_sha, '--source-file', 'candidates-v2.jsonl', '--target-file', 'candidates-v3.jsonl']), 0)
        third = json.loads(out_text.getvalue())
        self.assertEqual((self.w.base / 'control-v1/candidates-v3.jsonl').read_bytes(), (self.w.base / 'control-v1/candidates-v3-direct.jsonl').read_bytes())
        self.assertEqual(third['sha256'], direct['sha256'])
        self.assertEqual(third['table'], direct['table'])
        self.assertEqual(third['widenedRoles']['sha256'], out['widenedRoles']['sha256'])
        self.assertEqual(third['table'], {'kanepe -> tablo': 1, 'sehpa -> kanepe': 2})
        rows = {r['id']: r for r in base.rows((self.w.base / 'control-v1/candidates-v3.jsonl').read_bytes())}
        self.assertEqual((rows['B0000000A2']['slug'], rows['B0000000A2']['slugMapped'], rows['B0000000A2']['categoryRule'], rows['B0000000A2']['mountOverride']), ('kanepe', 'sehpa', 't-a2', None))
        # control-v3 and the rebind from control-v2 (old tools = the round-1 tools)
        c3 = runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v3.jsonl', name='control-v3.json')
        result = runner.rebind(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', c2['sha256'], self.w.base / 'control-v1/control-v3.json', c3['sha256'], tools_v2, tools_v2_sha, execute=kit.FakeDocker(self.w))
        self.assertIn('candidatesSha256', result['changed'])
        self.assertEqual(json.loads((self.w.base / 'STATE.json').read_text())['control_sha256'], c3['sha256'])
        ctx3 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v3.json', c3['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        self.assertEqual(ctx3.candidates['B0000000A2']['slug'], 'kanepe')

    def test_a_family_detachment_runs_end_to_end_and_a_later_round_can_take_it_back(self):
        """recategorise -> control -> rebind -> build (bundle pins) on the synthetic world; then a round that drops the detachment returns to the original families."""
        import shutil
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        old_control, old_sha = self.w.base / 'control-v1/control.json', self.w.control_sha
        rules = json.loads(self.new_rules)
        rules['itemOverrides'] = {'B0000000A5': dict(to='kanepe', family='kanepe|detached a5', why='test: a detached family'), 'B0000000ZZ': dict(to='kanepe', why='test: a stale id')}
        self.new_rules = (json.dumps(rules) + '\n').encode()
        self.stage_rules()
        cand_sha = kit.sha((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes())
        inputs = json.loads((self.w.base / 'inputs.json').read_text())
        with self.assertRaisesRegex(ValueError, 'families_input_required'):      # the amended families file needs the pinned original
            runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles())
        # the real run (families input = A's production pin): a stale override id stops it; the shared rules file stays lenient for every other run
        real_pin = runner.production_families_sha
        runner.production_families_sha = lambda _base: inputs['families']['sha256']
        try:
            with self.assertRaisesRegex(ValueError, 'recategorise_override_id_not_in_families'):
                runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles(), families_path=inputs['families']['path'], families_sha=inputs['families']['sha256'])
        finally:
            runner.production_families_sha = real_pin
        # the real function reads A's pin from the first control's base INPUTS (here the fixture's fake 'aaaa...' pin), so the synthetic run is lenient; a broken control is loud
        self.assertEqual(runner.production_families_sha(self.w.base), 'a' * 64)
        self.assertNotEqual(runner.production_families_sha(self.w.base), inputs['families']['sha256'])
        control_json = self.w.base / 'control-v1/control.json'
        kept = control_json.read_bytes()
        control_json.write_bytes(b'{}')
        try:
            with self.assertRaisesRegex(ValueError, 'production_families_pin_unreadable'):
                runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles(), families_path=inputs['families']['path'], families_sha=inputs['families']['sha256'])
        finally:
            control_json.write_bytes(kept)
        out = runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles(), families_path=inputs['families']['path'], families_sha=inputs['families']['sha256'])
        self.assertEqual(out['families']['detached'], ['B0000000A5'])
        self.assertIs(out['strict'], False)      # the synthetic families sha is not A's production pin
        original_raw = Path(inputs['families']['path']).read_bytes()
        original = json.loads(original_raw)
        amended_raw = (self.w.base / 'control-v1/abo-families-amended.json').read_bytes()
        amended = json.loads(amended_raw)
        self.assertEqual(amended['kanepe|detached a5'], ['B0000000A5'])
        self.assertNotIn('sehpa|B0000000A5', amended)
        self.assertEqual({k: v for k, v in amended.items() if k != 'kanepe|detached a5'}, {k: sorted(v) for k, v in original.items() if k != 'sehpa|B0000000A5'})
        row = {r['id']: r for r in base.rows((self.w.base / 'control-v1/candidates-v2.jsonl').read_bytes())}['B0000000A5']
        self.assertEqual((row['slug'], row['family'], row['familyMapped'], row['slugMapped']), ('kanepe', 'kanepe|detached a5', 'sehpa|B0000000A5', 'sehpa'))
        new_inputs = dict(self.new_inputs(out['widenedRoles']['sha256']), families=dict(path=str(self.w.base / 'control-v1/abo-families-amended.json'), sha256=out['families']['sha256']))
        # a hand-edited families file is refused, the pinned amendment is accepted
        hand = dict(amended, **{'kanepe|extra': ['B0000000A6']})
        hand[next(k for k, v in hand.items() if 'B0000000A6' in v and k != 'kanepe|extra')].remove('B0000000A6')
        (self.w.base / 'control-v1/abo-families-hand.json').write_bytes(base.encode(hand))
        bad_inputs = dict(new_inputs, families=dict(path=str(self.w.base / 'control-v1/abo-families-hand.json'), sha256=kit.sha((self.w.base / 'control-v1/abo-families-hand.json').read_bytes())))
        bad = runner.make_control(self.w.base, self.w.tools_sha, 2, False, bad_inputs, execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v9.json')
        with self.assertRaisesRegex(ValueError, 'rebind_families_not_the_pinned_amendment'):
            runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v9.json', bad['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))
        # the ORIGINAL families file under detached candidates is refused too (judged although the input did not change)
        unchanged = runner.make_control(self.w.base, self.w.tools_sha, 2, False, dict(new_inputs, families=inputs['families']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v8.json')
        with self.assertRaisesRegex(ValueError, 'rebind_families_not_the_pinned_amendment'):
            runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v8.json', unchanged['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))
        new = runner.make_control(self.w.base, self.w.tools_sha, 2, False, new_inputs, execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json')
        result = runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))
        self.assertIn('inputs', result['changed'])
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        self.assertEqual(ctx2.candidates['B0000000A5']['family'], 'kanepe|detached a5')
        # the build: A's base INPUTS keep the ORIGINAL abo_families pin, the bundle adds the amended file as bulk_families; the manifest familyKey follows the candidates
        base_inputs = json.loads((self.w.base / 'control-v1/final-v1-INPUTS.json').read_text())
        for pin in base_inputs['artifacts']:
            if pin['kind'] == 'abo_families':
                (self.w.catalog / pin['path']).parent.mkdir(parents=True, exist_ok=True)
                (self.w.catalog / pin['path']).write_bytes(original_raw)
                pin['sha256'], pin['bytes'] = kit.sha(original_raw), len(original_raw)
        a = builder.load_a(kit.A_TOOLS / 'build-a09-final-manifest.py')
        store = a.Store(dict(catalog=self.w.catalog, abo=self.w.abo, fixtures=self.w.parent / 'seed-fixtures', sam=self.w.parent / 'seed-sam3d'))
        files, summary, report = builder.build(runner, ctx2, a, store, base.encode(base_inputs), self.w.mapped_sha)
        pins = json.loads(files['INPUTS.json'])['artifacts']
        self.assertEqual([p['sha256'] for p in pins if p['kind'] == 'abo_families'], [kit.sha(original_raw)])
        self.assertEqual([p['sha256'] for p in pins if p['kind'] == 'bulk_families'], [out['families']['sha256']])
        self.assertEqual({r['sourceId']: r['familyKey'] for r in base.rows(files['final-manifest-v1.jsonl'])}['abo-B0000000A5'], 'kanepe|detached a5')
        # the builder refuses an unamended families input under detached candidates and a hand-edited amendment
        genuine = ctx2.control['inputs']['families']
        ctx2.control['inputs']['families'] = inputs['families']
        with self.assertRaisesRegex(ValueError, 'candidate_family_not_in_families'):
            builder.build(runner, ctx2, a, store, base.encode(base_inputs), self.w.mapped_sha)
        # a hand edit that keeps every candidate family a valid key (a duplicate member) is stopped by the amendment check alone
        edited = json.loads(amended_raw)
        edited['kanepe|detached a5'].append('B0000000A6')
        (self.w.base / 'control-v1/abo-families-edited.json').write_bytes(base.encode(edited))
        ctx2.control['inputs']['families'] = dict(path=str(self.w.base / 'control-v1/abo-families-edited.json'), sha256=kit.sha((self.w.base / 'control-v1/abo-families-edited.json').read_bytes()))
        with self.assertRaisesRegex(ValueError, '^families_not_the_pinned_amendment$'):
            builder.build(runner, ctx2, a, store, base.encode(base_inputs), self.w.mapped_sha)
        ctx2.control['inputs']['families'] = genuine
        # round 3 takes the detachment back: rules without it, families input back to the original, rebind from control-v2 accepts exactly that
        tools_v2, tools_v2_sha = self.w.base / 'tools-prior-3', self.w.tools_sha
        shutil.copytree(self.w.tools, tools_v2)
        rules3 = json.loads(self.new_rules)
        rules3['version'] = 'cv2-05f-category-rules-v2'
        rules3['itemOverrides'] = {}
        (self.w.tools / 'category-rules.json').write_bytes((json.dumps(rules3) + '\n').encode())
        (self.w.tools / runner.TOOLS_LIST).write_text(runner.make_tools_list(self.w.tools, self.w.tools))
        self.w.tools_sha = kit.sha((self.w.tools / runner.TOOLS_LIST).read_bytes())
        v2_sha = kit.sha((self.w.base / 'control-v1/candidates-v2.jsonl').read_bytes())
        third = runner.recategorise(self.w.base, self.w.tools_sha, v2_sha, *self.roles(), source='candidates-v2.jsonl', target='candidates-v3.jsonl', rederive=True)
        self.assertIsNone(third['families'])
        rows3 = {r['id']: r for r in base.rows((self.w.base / 'control-v1/candidates-v3.jsonl').read_bytes())}
        self.assertEqual((rows3['B0000000A5']['family'], 'familyMapped' in rows3['B0000000A5']), ('sehpa|B0000000A5', False))
        c3_inputs = dict(new_inputs, families=inputs['families'])
        c3 = runner.make_control(self.w.base, self.w.tools_sha, 2, False, c3_inputs, execute=kit.FakeDocker(self.w), candidates_file='candidates-v3.jsonl', name='control-v3.json')
        (self.w.base / 'control-v1/abo-families-copy.json').write_bytes(base.encode(original))      # the same families, other bytes: not A's original file
        recopied = runner.make_control(self.w.base, self.w.tools_sha, 2, False, dict(new_inputs, families=dict(path=str(self.w.base / 'control-v1/abo-families-copy.json'), sha256=kit.sha((self.w.base / 'control-v1/abo-families-copy.json').read_bytes()))), execute=kit.FakeDocker(self.w), candidates_file='candidates-v3.jsonl', name='control-v5.json')
        with self.assertRaisesRegex(ValueError, 'rebind_families_not_the_original'):
            runner.rebind(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.w.base / 'control-v1/control-v5.json', recopied['sha256'], tools_v2, tools_v2_sha, execute=kit.FakeDocker(self.w))
        wrong = runner.make_control(self.w.base, self.w.tools_sha, 2, False, new_inputs, execute=kit.FakeDocker(self.w), candidates_file='candidates-v3.jsonl', name='control-v4.json')
        with self.assertRaisesRegex(ValueError, 'rebind_families_not_the_pinned_amendment'):      # the amended file under rules without the detachment
            runner.rebind(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.w.base / 'control-v1/control-v4.json', wrong['sha256'], tools_v2, tools_v2_sha, execute=kit.FakeDocker(self.w))
        runner.rebind(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.w.base / 'control-v1/control-v3.json', c3['sha256'], tools_v2, tools_v2_sha, execute=kit.FakeDocker(self.w))
        self.assertEqual(json.loads((self.w.base / 'STATE.json').read_text())['control_sha256'], c3['sha256'])

    def test_rebind_refuses_other_differences(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        self.stage_rules()
        cand_sha = kit.sha((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes())
        out = runner.recategorise(self.w.base, self.w.tools_sha, cand_sha, *self.roles())
        # a different concurrency is not a candidates-only change
        new = runner.make_control(self.w.base, self.w.tools_sha, 3, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json')
        with self.assertRaisesRegex(ValueError, 'rebind_control_differs_beyond_candidates'):
            runner.rebind(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control.json', self.w.control_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))

    def test_recategorise_refuses_other_field_changes_and_family_splits(self):
        self.w.full()
        self.stage_rules()
        # split a family: the rule moves A1 only; give the family of A1 a second member by putting A4 into the same family key and keep it sehpa
        path = self.w.base / 'control-v1/candidates-v1.jsonl'
        rows = base.rows(path.read_bytes())
        a1_family = next(r['family'] for r in rows if r['id'] == 'B0000000A1')
        for r in rows:
            if r['id'] == 'B0000000A2':
                r['family'] = a1_family
        path.write_bytes(b''.join(base.encode(r) for r in rows))
        with self.assertRaisesRegex(ValueError, 'recategorise_family_split_1'):
            runner.recategorise(self.w.base, self.w.tools_sha, kit.sha(path.read_bytes()), *self.roles())
        self.assertFalse((self.w.base / 'control-v1/candidates-v2.jsonl').exists())

    def test_builder_uses_the_corrected_category_mount_and_reports_the_corrections(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        old_control, old_sha = self.w.base / 'control-v1/control.json', self.w.control_sha
        self.stage_rules()
        out = runner.recategorise(self.w.base, self.w.tools_sha, kit.sha((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes()), *self.roles())
        new = runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json')
        runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        a, store, ctx2, (files, summary, report) = tb.build_world(self.w, ctx2)
        records = {r['sourceId']: r for r in base.rows(files['final-manifest-v1.jsonl'])}
        self.assertEqual(records['abo-B0000000A1']['categorySlug'], 'kanepe')
        self.assertEqual(records['abo-B0000000A3']['categorySlug'], 'tablo')
        self.assertEqual(records['abo-B0000000A3']['mount'], 'wall')               # the corrected category's mount default
        self.assertEqual(records['abo-B0000000A2']['mount'], 'surface')            # the per-item mount (allowed by the widened role table the control now points at)
        self.assertEqual(json.loads(json.dumps(report['categoryCorrections'])), dict(count=2, rules=[['t-a1', 1], ['t-a3', 1]], table=[['kanepe -> tablo', 1], ['sehpa -> kanepe', 1]]))
        self.assertEqual(json.loads(json.dumps(report['mountOverrides'])), dict(count=1, rules=[['t-a4-surface', 1]], table=[['sehpa: floor -> surface', 1]]))
        kinds = {p['kind'] for p in base.rows(files['INPUTS.json'] and b'')} if False else {p['kind'] for p in json.loads(files['INPUTS.json'])['artifacts']}
        self.assertIn('bulk_category_rules', kinds)
        self.assertIn('bulk_mount_widening', kinds)
        cand = [p for p in json.loads(files['INPUTS.json'])['artifacts'] if p['kind'] == 'bulk_candidates']
        self.assertEqual([p['path'].endswith('candidates-v2.jsonl') for p in cand], [True])
        margins = []
        files2, _, _ = builder.build(runner, ctx2, a, store, (self.w.base / 'control-v1/final-v1-INPUTS.json').read_bytes(), self.w.mapped_sha, None, margins)
        m1 = next(m for m in margins if m['id'] == 'abo-B0000000A1')
        self.assertEqual((m1['category'], m1['slugMapped'], m1['categoryRule']), ('kanepe', 'sehpa', 't-a1'))


if __name__ == '__main__':
    unittest.main()


class Safety(FlowBase):
    """R1-R3 and the crash windows of the review (CATEGORY-CORRECTIONS-CODE-REVIEW.md)."""

    def prepared(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        old_control, old_sha = self.w.base / 'control-v1/control.json', self.w.control_sha
        self.stage_rules()
        out = runner.recategorise(self.w.base, self.w.tools_sha, kit.sha((self.w.base / 'control-v1/candidates-v1.jsonl').read_bytes()), *self.roles())
        return old_control, old_sha, out

    def control_v2(self, out, concurrency=2):
        return runner.make_control(self.w.base, self.w.tools_sha, concurrency, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json')

    def rebind(self, old_control, old_sha, new, tools=None):
        return runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], tools or self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))

    def test_r1_the_bundle_pins_the_active_control_and_the_widened_roles(self):
        old_control, old_sha, out = self.prepared()
        new = self.control_v2(out)
        self.rebind(old_control, old_sha, new)
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        a, store, ctx2, (files, summary, report) = tb.build_world(self.w, ctx2)
        pins = {p['kind']: p for p in json.loads(files['INPUTS.json'])['artifacts'] if p['kind'].startswith('bulk_')}
        self.assertEqual(pins['bulk_control']['sha256'], new['sha256'])
        self.assertNotEqual(pins['bulk_control']['sha256'], old_sha)
        self.assertTrue(pins['bulk_control']['path'].endswith('control-v2.json'))
        self.assertEqual(pins['bulk_roles']['sha256'], out['widenedRoles']['sha256'])
        self.assertEqual(pins['bulk_candidates']['sha256'], json.loads((self.w.base / 'control-v1/control-v2.json').read_text())['candidatesSha256'])
        self.assertEqual(pins['bulk_tools_list']['sha256'], json.loads((self.w.base / 'control-v1/control-v2.json').read_text())['toolsListSha256'])

    def test_the_front_screen_policy_change_is_rebindable_but_nothing_else_in_the_policy(self):
        old_control, old_sha, out = self.prepared()
        old_policy = json.loads((self.w.base / 'control-v1/cv2-05f-policy.json').read_text())

        def control_with(policy, name):
            (self.w.base / 'control-v1' / name).write_bytes(base.encode(policy))
            return runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json', policy_file=name)
        # a policy that changes a limit the S1-S4 stages read is refused
        bad = copy.deepcopy(old_policy)
        bad['images']['dhashHammingThreshold'] = 3
        new = control_with(bad, 'cv2-05f-policy-v2.json')
        with self.assertRaisesRegex(ValueError, 'rebind_policy_differs_beyond_allowed'):
            self.rebind(old_control, old_sha, new)
        (self.w.base / 'control-v1/control-v2.json').unlink()
        good = copy.deepcopy(old_policy)
        good['status'] = 'fourth staging: front screen not blocking'
        good['frontScreen']['blocking'] = False
        good.setdefault('calibration', {})['frontScreenNote'] = 'owner evidence 0 of 34'
        new = control_with(good, 'cv2-05f-policy-v3.json')
        result = self.rebind(old_control, old_sha, new)
        self.assertTrue({'policyFile', 'policySha256'} <= set(result['changed']))
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        self.assertEqual((ctx2.policy_name, ctx2.policy['frontScreen']['blocking']), ('cv2-05f-policy-v3.json', False))
        self.assertTrue((self.w.base / 'control-v1/cv2-05f-policy.json').exists())          # the old policy stays for the old control
        with self.assertRaisesRegex(ValueError, 'control_policy_file'):
            runner.make_control(self.w.base, self.w.tools_sha, 2, False, {}, execute=kit.FakeDocker(self.w), policy_file='../x.json')

    def test_the_kirlent_cap_widening_is_rebindable_but_no_other_cap(self):
        old_control, old_sha, out = self.prepared()
        old_policy = json.loads((self.w.base / 'control-v1/cv2-05f-policy.json').read_text())

        def control_with(policy, name):
            (self.w.base / 'control-v1' / name).write_bytes(base.encode(policy))
            return runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v2.json', policy_file=name)
        bad = copy.deepcopy(old_policy)
        bad.setdefault('categoryCaps', {})['sehpa'] = dict(maxHeightM=2.0)           # another category's cap is not rebindable
        new = control_with(bad, 'cv2-05f-policy-v2.json')
        with self.assertRaisesRegex(ValueError, 'rebind_policy_differs_beyond_allowed'):
            self.rebind(old_control, old_sha, new)
        (self.w.base / 'control-v1/control-v2.json').unlink()
        good = copy.deepcopy(old_policy)
        good.setdefault('categoryCaps', {})['kirlent'] = dict(maxDepthM=1.8, maxHeightM=.92, maxWidthM=1.25)
        good['status'] = 'fifth staging: kirlent caps widened'
        new = control_with(good, 'cv2-05f-policy-v3.json')
        self.rebind(old_control, old_sha, new)
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        self.assertEqual(ctx2.policy['categoryCaps']['kirlent'], dict(maxDepthM=1.8, maxHeightM=.92, maxWidthM=1.25))

    def test_r2_rebind_refuses_a_hand_edited_candidates_file(self):
        old_control, old_sha, out = self.prepared()
        path = self.w.base / 'control-v1/candidates-v2.jsonl'
        rows = base.rows(path.read_bytes())
        for row in rows:
            if row['id'] == 'B0000000A2':
                row['slug'] = 'perde'                       # keeps the five allowed field names but is not what the rules derive
        path.write_bytes(b''.join(base.encode(r) for r in rows))
        new = self.control_v2(out)
        with self.assertRaisesRegex(ValueError, 'rebind_candidates_not_the_derivation'):
            self.rebind(old_control, old_sha, new)
        self.assertEqual(json.loads((self.w.base / 'STATE.json').read_text())['control_sha256'], old_sha)       # nothing was written
        self.assertEqual([e['event'] for e in runner.read_observations(self.w.base)].count('control_rebound'), 0)

    def test_r2_derive_rows_refuses_openings_unknown_targets_and_moved_seeded_siblings(self):
        rows = [dict(id='B000000010', slug='sehpa', pt='TABLE', name='Plain table', family='f1')]
        compiled = dict(RULES)
        with self.assertRaisesRegex(ValueError, 'category_rule_target_unknown'):
            rules_mod.derive_rows(compiled, rows, {k: v for k, v in WIDENED.items() if k != 'kirlent'}, DEFAULTS)
        moved = rules_mod.compile_rules((HERE / 'category-rules.json').read_bytes())
        moved['overrides'] = {'B000000010': dict(to='perde', why='x')}
        with self.assertRaisesRegex(ValueError, 'recategorise_opening_category'):
            rules_mod.derive_rows(moved, rows, WIDENED, DEFAULTS)

    def test_r3_rebind_verifies_the_old_tools_and_limits_the_tool_list_difference(self):
        old_control, old_sha, out = self.prepared()
        new = self.control_v2(out)
        old_front = self.old_tools / 'front-features.mjs'
        old_front.write_bytes(old_front.read_bytes() + b'\n// tampered after the list was written\n')
        with self.assertRaises(ValueError):
            self.rebind(old_control, old_sha, new)
        old_front.write_bytes(old_front.read_bytes().replace(b'\n// tampered after the list was written\n', b''))
        extra = self.old_tools / 'extra.txt'
        extra.write_text('x')
        with self.assertRaisesRegex(ValueError, 'rebind_old_tools_file_set'):
            self.rebind(old_control, old_sha, new)
        extra.unlink()
        # a changed tool outside the allow-list in the NEW list (reason-codes.json feeds S4 outcomes) is refused
        (self.w.tools / 'reason-codes.json').write_text('{}\n')
        (self.w.tools / runner.TOOLS_LIST).write_text(runner.make_tools_list(self.w.tools, self.w.tools))
        self.w.tools_sha = kit.sha((self.w.tools / runner.TOOLS_LIST).read_bytes())
        new2 = runner.make_control(self.w.base, self.w.tools_sha, 2, False, self.new_inputs(out['widenedRoles']['sha256']), execute=kit.FakeDocker(self.w), candidates_file='candidates-v2.jsonl', name='control-v3.json')
        with self.assertRaisesRegex(ValueError, 'rebind_tool_list_differs_beyond_allowed'):
            runner.rebind(self.w.base, self.w.tools_sha, old_control, old_sha, self.w.base / 'control-v1/control-v3.json', new2['sha256'], self.old_tools, self.old_tools_sha, execute=kit.FakeDocker(self.w))

    def test_rebind_crash_between_the_observation_and_the_state_write_is_resumed_not_repeated(self):
        old_control, old_sha, out = self.prepared()
        new = self.control_v2(out)
        real = runner.save_state
        calls = []

        def crash(ctx, state):
            calls.append(1)
            raise OSError('simulated crash before the STATE write')
        runner.save_state = crash
        try:
            with self.assertRaises(OSError):
                self.rebind(old_control, old_sha, new)
        finally:
            runner.save_state = real
        self.assertEqual(json.loads((self.w.base / 'STATE.json').read_text())['control_sha256'], old_sha)
        result = self.rebind(old_control, old_sha, new)
        self.assertTrue(result['rebound'])
        self.assertEqual([e['event'] for e in runner.read_observations(self.w.base)].count('control_rebound'), 1)    # logged once
        again = self.rebind(old_control, old_sha, new)
        self.assertTrue(again.get('resumed'))
        self.assertEqual([e['event'] for e in runner.read_observations(self.w.base)].count('control_rebound'), 1)

    def test_supersede_crash_leaves_a_pending_intent_that_blocks_drive_and_a_repeat_finishes(self):
        old_control, old_sha, out = self.prepared()
        new = self.control_v2(out)
        self.rebind(old_control, old_sha, new)
        ctx2 = runner.Ctx(self.w.base, self.w.tools_sha, self.w.base / 'control-v1/control-v2.json', new['sha256'], execute=kit.FakeDocker(self.w), hooks=self.w.hooks())
        real_rename = Path.rename
        count = []

        def flaky(self_path, target):
            count.append(1)
            if len(count) == 2:
                raise OSError('simulated crash during the second rename')
            return real_rename(self_path, target)
        Path.rename = flaky
        try:
            with self.assertRaises(OSError):
                runner.supersede(ctx2, 's2')
        finally:
            Path.rename = real_rename
        state = json.loads((self.w.base / 'STATE.json').read_text())
        self.assertTrue(state['supersede_pending'])                       # the intent was saved before any rename
        with self.assertRaisesRegex(ValueError, 'supersede_pending_repeat_supersede'):
            runner.drive(ctx2, 's4')
        result = runner.supersede(ctx2, 's2')                                 # the repeat finishes the rest
        self.assertTrue(result['moved'])
        self.assertNotIn('supersede_pending', json.loads((self.w.base / 'STATE.json').read_text()))
        ran = runner.drive(ctx2, 's4')
        self.assertEqual({stage for stage, _ in ran}, {'s2', 's3', 's4'})
        self.assertEqual(runner.verify(ctx2, 's4')['items'], len(ctx2.candidates))
        # nothing is ever deleted: every superseded directory still has its SUMMARY
        for old_dir in (self.w.base / 's2-v1').glob('*-superseded-*'):
            self.assertTrue((old_dir / 'SUMMARY.json').exists())

    def test_supersede_needs_corrected_items(self):
        ctx = self.w.full()
        runner.drive(ctx, 's4')
        with self.assertRaisesRegex(ValueError, 'supersede_nothing_corrected'):
            runner.supersede(ctx, 's2')
