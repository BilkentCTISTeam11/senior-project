import unittest
import numpy as np
from compute_metrics import match,ap101,wilson,ignore_filter,evaluate
B=[0,0,10,10]
def g(obj='x'):return {'box':B,'instance_id':obj,'class':'radiator'}
def p(score=.9,box=B):return {'box':box,'frame':'f1','score':score,'class':'radiator'}
class MetricsTest(unittest.TestCase):
 def test_duplicate_fp(self):
  events=match({'f1':[g()]},[p(),p(.8)]);self.assertEqual([e['object'] for e in events],['x',None])
 def test_wrong_frame_is_negative(self):self.assertIsNone(match({'f2':[g()]},[p()])[0]['object'])
 def test_ignore_class_agnostic(self):self.assertEqual(ignore_filter([p()], [{'box':B,'class':'glass_door'}]),[])
 def test_iou_boundary(self):self.assertEqual(len(ignore_filter([p(box=[0,0,20,10])],[g()])),0)
 def test_ap(self):
  self.assertAlmostEqual(ap101(np.array([1,1]),np.array([0,0]),2),1.);self.assertAlmostEqual(ap101(np.array([0,1]),np.array([1,0]),1),.5);self.assertIsNone(ap101([],[],0))
 def test_owner_object_and_unreferenced(self):
  result=evaluate({'f1':[g()]},[p()],{'x','unused'},np.ones((1000,1)),{'x':0});self.assertEqual(result['objects'],1);self.assertEqual(result['instance_found'],1);self.assertEqual(result['AP50'],1.)
 def test_fraction_and_whole_track(self):
  gt={f'f{i}':[g()] for i in range(10)};result=evaluate(gt,[dict(p(),frame='f0'),dict(p(),frame='f1')],{'x'},np.ones((1000,1)),{'x':0});self.assertEqual(result['instance_found'],0)
  result=evaluate(gt,[dict(p(),frame=f'f{i}') for i in range(3)],{'x'},np.ones((1000,1)),{'x':0});self.assertEqual(result['instance_found'],1)
 def test_wilson(self):self.assertAlmostEqual(wilson(0,1)[1],.7934507,places=6)
 def test_no_identity_interval_for_spotlight(self):
  result=evaluate({'f1':[g()]},[p()],set(),np.ones((1000,0)),{},True);self.assertIsNone(result['AP50_object_bootstrap95']);self.assertEqual(result['objects'],0)
 def test_background_fp_retained(self):
  gt={'f2':[g()]};ps=[p(),dict(p(.8),frame='f2')];r=evaluate(gt,ps,{'x'},np.ones((1000,1)),{'x':0});self.assertEqual(r['AP50'],.5);self.assertEqual(r['AP50_object_bootstrap95'],[.5,.5])
 def test_bootstrap_resamples_objects_not_frames(self):
  gt={'f1':[g('x')],'f2':[g('x')],'f3':[g('y')]}
  draws=np.tile(np.array([[2,0],[0,2],[1,1]]),(334,1))[:1000]
  r=evaluate(gt,[p(),dict(p(),frame='f2')],{'x','y'},draws,{'x':0,'y':1})
  self.assertEqual(r['objects'],2);self.assertEqual(r['instance_found'],1)
  self.assertEqual(r['AP50_object_bootstrap95'],[0.,1.])
 def test_no_gt_does_not_hide_false_positives(self):
  r=evaluate({'f1':[]},[p()],set(),np.empty((1000,0)),{})
  self.assertIsNone(r['AP50']);self.assertEqual(r['FP'],1);self.assertEqual(r['precision'],0.)
if __name__=='__main__':unittest.main()
