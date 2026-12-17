
import math
k=1.43
pts=[(0,80),(95,80),(105,70),(125,55),(150,50),(180,52),(220,60),(250,66),(275,62),(300,68),(320,72)]
def t(s):
    for i in range(len(pts)-1):
        a,b=pts[i],pts[i+1]
        if a[0]<=s<=b[0]:
            u=(s-a[0])/(b[0]-a[0]); u=(1-math.cos(u*math.pi))/2
            return a[1]+(b[1]-a[1])*u
    return pts[-1][1]
N=120
prof=[(-320,630)]
for i in range(N+1):
    x=-320+640*i/N
    s=min(x+320,320-x)
    prof.append((round(x,2),round(630-t(s)*k,2)))
prof.append((320,630))
pl=",".join("(%s,%s)"%p for p in prof)
print('units("mm")')
print('_a = extrude2d([%s],0,640) | rot(90,0,0) | move(0,320,0)'%pl)
print('_b = _a | rot(0,0,90)')
print('top = _a | intersect(_b) | mat("walnut",color=(0.2,0.1,0.06),metallic=0,roughness=0.08)')
def sq(w): h=w/2; return "[(%s,%s),(%s,%s),(%s,%s),(%s,%s)]"%(-h,-h,h,-h,h,h,-h,h)
print('base = loft([(0,%s),(%s,%s)]) | mat("beige",color=(0.62,0.55,0.45),metallic=0,roughness=0.45)'%(sq(176),70*k,sq(158)))
print('shaft = loft([(%s,%s),(560,%s)]) | mat("beige",color=(0.62,0.55,0.45),metallic=0,roughness=0.45)'%(60*k,sq(158),sq(147)))
print('last = top')
