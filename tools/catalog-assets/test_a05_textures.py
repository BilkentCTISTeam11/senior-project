import importlib.util, unittest
from pathlib import Path
try:
 import numpy as np
 from PIL import Image
 spec=importlib.util.spec_from_file_location('a05',Path(__file__).with_name('remove-brand-textures.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
except ImportError:
 m=None
@unittest.skipIf(m is None,'Pillow/numpy tooling environment required')
class A05Textures(unittest.TestCase):
 def test_half_open_union_and_outside_leak(self):
  a=np.zeros((20,20,3),dtype=np.uint8);b=a.copy();b[3,4]=2
  self.assertEqual(m.masked_diff(a,b,[[4,3,5,4]])['outside_changed_pixels'],0)
  self.assertEqual(m.masked_diff(a,b,[[3,2,4,3]])['outside_changed_pixels'],1)
  self.assertEqual(m.masked_diff(a,b,[[4,3,5,4],[4,3,6,5]])['approved_pixels'],4)
 def test_inside_feather_local_median_and_lossless_saved_diff(self):
  import io
  a=np.full((40,40,3),100,dtype=np.uint8);a[15:25,15:25]=10
  b,e=m.fill(a,[('x',[13,13,27,27])],3)
  self.assertEqual(e[0]['median'],[100,100,100]);self.assertTrue((b[16:24,16:24]==100).all())
  self.assertEqual(m.masked_diff(a,b,[[13,13,27,27]])['outside_changed_pixels'],0)
  f=io.BytesIO();Image.fromarray(b).save(f,format='WEBP',lossless=True,exact=True)
  self.assertIn('VP8L',m.codec(f.getvalue()));self.assertEqual(m.masked_diff(a,np.array(Image.open(f)),[[13,13,27,27]])['outside_max'],0)
 def test_flat_normal_and_unapproved_maps(self):
  a=np.full((30,30,3),[128,127,255],dtype=np.uint8);a[12:18,12:18]=[110,120,240]
  b,e=m.fill(a,[('badge',[10,10,20,20])],0)
  self.assertTrue((b[10:20,10:20]==[128,127,255]).all())
  unchanged,_=m.fill(a,[],3);self.assertTrue(np.array_equal(a,unchanged))
 def test_bounds_and_contract_rejected(self):
  a=np.zeros((10,10,3),dtype=np.uint8)
  for r in [[-1,0,2,2],[0,0,11,2],[2,2,2,3]]:
   with self.assertRaises(ValueError):m.mask_for(a.shape,[r])
  with self.assertRaises(ValueError):m.masked_diff(a,a[:5],[])
 def test_exact_approved_maps(self):
  self.assertEqual(set(m.ITEMS['abo-B07Y2C57KD']['maps']),{0,1,2})
  self.assertEqual(m.ITEMS['abo-B07Y2C57KD']['maps'][0],[('AC-B1',[1544,1103,1579,1138])])
  self.assertEqual(m.ITEMS['abo-B082MY2MX3']['maps'],{2:[('FAN-W1',[630,1920,724,2028])]})
if __name__=='__main__':unittest.main()
