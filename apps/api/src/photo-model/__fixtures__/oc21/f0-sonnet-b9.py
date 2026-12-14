
H=630.0
sz=1.25
half=[(0,69),(112,56),(135,48),(180,50),(217,59),(240,65),(262,64),(281,60),(307,65),(320,66)]
pts=[(-320+x,h*sz) for x,h in half]
right=[(-x,h) for x,h in reversed(pts[:-1])]
prof=pts+right
poly=[(x,H-h) for x,h in prof]+[(320,H),(-320,H)]
ps=",".join("(%.1f,%.1f)"%p for p in poly)
t=34
L='mat("lacq",color=(0.2,0.1,0.06),metallic=0,roughness=0.08)'
B='mat("beige",color=(0.7,0.63,0.52),metallic=0,roughness=0.4)'
out=['units("mm")']
out.append('_plate = box(640,640,%d) | move(0,0,%.1f)'%(t,H-t/2))
for i,r in enumerate([0,90,180,270]):
    out.append('_sk%d = extrude2d([%s],0,%d) | rot(90,0,0) | move(0,-286,0) | rot(0,0,%d)'%(i,ps,t,r))
out.append('top = _plate | add(_sk0) | add(_sk1) | add(_sk2) | add(_sk3) | '+L)
def sq(w): return "[(%.1f,%.1f),(%.1f,%.1f),(%.1f,%.1f),(%.1f,%.1f)]"%(-w/2,-w/2,w/2,-w/2,w/2,w/2,-w/2,w/2)
out.append('plinth = loft([(0,%s),(100,%s)]) | '%(sq(190),sq(164))+B)
out.append('shaft = loft([(100,%s),(%.1f,%s)]) | '%(sq(156),H-t,sq(146))+B)
print("\n".join(out))
