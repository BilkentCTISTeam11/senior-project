import importlib.util,unittest
from pathlib import Path
try:
 import cv2,numpy as np
 spec=importlib.util.spec_from_file_location('a05b',Path(__file__).with_name('inpaint-fridge-magnet.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
except ImportError:m=None
@unittest.skipIf(m is None,'OpenCV/Pillow/numpy tooling environment required')
class ObjectMask(unittest.TestCase):
 def scene(self):
  a=np.full((50,80,3),180,dtype=np.uint8);a[8:20,8:72]=220;a[18:28,15:35]=[40,60,100];a[23:34,32:43]=[140,20,30];a[23:26,42:66]=75
  return a
 def test_object_mask_protects_handle_and_stays_in_bounds(self):
  a=self.scene();regions=[('all',[10,15,69,38])];mask,e=m.object_mask(a,regions,(40,48));outer=m.a05.mask_for(a.shape,[regions[0][1]])
  self.assertFalse((mask&~outer).any());self.assertLess(mask.sum(),outer.sum());self.assertFalse(mask[15:18,40:65].any());self.assertTrue(mask[24,60]);self.assertTrue(mask[28,38]);self.assertEqual(e['dilation']['radius_px'],2)
 def test_saved_mask_diff_detects_leak_and_mask_shape(self):
  a=self.scene();mask,e=m.object_mask(a,[('all',[10,15,69,38])],(40,48));b=m.inpaint(a,mask);d=m.mask_diff(a,b,mask)
  self.assertGreater(d['inside_changed_pixels'],0);self.assertEqual(d['outside_changed_pixels'],0);self.assertEqual(d['outside_source_sha256'],d['outside_output_sha256'])
  b[0,0]=0;self.assertEqual(m.mask_diff(a,b,mask)['outside_changed_pixels'],1)
  with self.assertRaises(ValueError):m.mask_diff(a,b,mask.astype(np.uint8))
 def test_handle_edge_and_remote_pixels_exact(self):
  a=self.scene();mask,e=m.object_mask(a,[('all',[10,15,69,38])],(40,48));b=m.inpaint(a,mask)
  self.assertTrue(np.array_equal(a[~mask],b[~mask]));self.assertTrue(np.array_equal(a[8:16],b[8:16]));self.assertTrue(np.array_equal(a[:,72:],b[:,72:]))
 def test_background_overlap_and_empty_object_reject(self):
  a=np.full((50,80,3),180,dtype=np.uint8)
  with self.assertRaises(ValueError):m.object_mask(a,[('x',[10,10,20,30])],(20,25))
  with self.assertRaises(ValueError):m.object_mask(a,[('x',[10,10,20,30])],(40,48))
 def test_guided_solver_converges_keeps_boundary_and_rejects_masked_donor(self):
  a=np.full((50,80,3),180,dtype=np.uint8);a[8:20]=220;a[18:29,20:45]=[40,60,100]
  mask,_=m.object_mask(a,[('object',[18,16,48,33])],(40,48))
  result,e=m.guided_inpaint(a,mask,(10,68),(12,24),(72,76))
  self.assertLess(e['residual_delta'],0.001);self.assertTrue(np.array_equal(a[~mask],result[~mask]));self.assertTrue((result[19,25]>result[27,25]).all())
  with self.assertRaises(ValueError):m.guided_inpaint(a,mask,(10,68),(12,24),(25,28))
 def test_final_authorized_outer_bounds(self):
  self.assertEqual(m.REGIONS,[('MAG-BLUE',[413,62,466,85]),('MAG-RED',[459,67,494,96]),('BLADE',[485,68,542,93])])
if __name__=='__main__':unittest.main()
