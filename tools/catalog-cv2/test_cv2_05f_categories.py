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
CASES = json.loads((HERE / 'category-rules-cases.json').read_text())  # [id, product type, abo-mapped slug, name, expected slug ('__unchanged__' = keeps the mapped slug), expected per-item mount or null = category default]


class Rules(unittest.TestCase):
    def test_every_owner_reviewed_card_gets_the_owner_decision(self):
        for cid, pt, slug, name, expected, mount in CASES:
            entry = rules_mod.apply_to_candidate(RULES, dict(id=cid, slug=slug, pt=pt, name=name), WIDENED, DEFAULTS)
            self.assertEqual(entry['slug'], slug if expected == '__unchanged__' else expected, f'{cid} {name}')
            self.assertEqual(entry['mountOverride'], mount, f'{cid} {name}')
            self.assertIn(entry['mountOverride'] or DEFAULTS[entry['slug']], WIDENED[entry['slug']]['mounts'], cid)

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

    def test_the_rules_never_change_a_family_split_check_is_in_recategorise(self):
        self.assertIn('recategorise_family_split', (HERE / 'run-cv2-05f.py').read_text())


class Flow(unittest.TestCase):
    """recategorise -> control-v2 -> rebind -> supersede -> drive again -> build, on the synthetic world (fake executor)."""

    def setUp(self):
        self.w = kit.World()
        self.addCleanup(self.w.close)
        # a test rule over the synthetic names: A1 (sehpa) becomes kanepe, A3 (kanepe, meshopt) becomes tablo (wall mount)
        rules = json.loads((self.w.tools / 'category-rules.json').read_text())
        rules['rules'] = [dict(id='t-a1', to='kanepe', **{'from': ['sehpa']}, name='B0000000A1$'), dict(id='t-a3', to='tablo', **{'from': ['kanepe']}, name='B0000000A3$')]
        rules['itemOverrides'] = {}
        rules['mountRules'] = [dict(id='t-a4-surface', category=['sehpa'], mount='surface', name='B0000000A4$')]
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
        self.assertEqual((rows['B0000000A4']['mountOverride'], rows['B0000000A4']['mountRule']), ('surface', 't-a4-surface'))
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
        moved = runner.supersede(ctx2, 's2', ['B0000000A1', 'B0000000A3'])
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
        self.assertEqual(by_id['abo-B0000000A4']['anchor'], 'FLOOR')                                  # per-item mount SURFACE keeps the FLOOR anchor with the hint
        self.assertIn('hint SURFACE', by_id['abo-B0000000A4']['placement_evidence']['rationale'])
        events = [e['event'] for e in runner.read_observations(self.w.base)]
        self.assertGreaterEqual(events.count('stage_superseded'), 3)

    def test_rebind_refuses_other_differences(self):
        ctx = self.w.full()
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
        self.assertEqual(records['abo-B0000000A4']['mount'], 'surface')            # the per-item mount (allowed by the widened role table the control now points at)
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
