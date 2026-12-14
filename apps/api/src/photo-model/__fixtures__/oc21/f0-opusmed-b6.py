import math
H=630;T=25
def d(u):
    if u<=100: return 73
    if u<=141: return 48+25*(1-math.sqrt(max(0,1-((141-u)/41)**2)))
    if u<=186: return 48+12*(1-math.cos(math.pi*(u-141)/45))/2
    t=((u-186)/89.333)%1.0
    return 60+8*math.sqrt(max(0,math.sin(math.pi*t)))
us=sorted(set([i*2.0 for i in range(0,161)]+[100+i*41/20 for i in range(21)]))
pts=[(-320+u,H-d(u)) for u in us]+[(320-u,H-d(u)) for u in reversed(us) if u<320]
poly=pts+[(320,H-T+10),(-320,H-T+10)]
ps="["+",".join("(%.2f,%.2f)"%p for p in poly)+"]"
W='mat("walnut_gloss", color=(0.27,0.16,0.09), roughness=0.08)'
B='mat("beige_lacquer", color=(0.80,0.74,0.64), roughness=0.4)'
print('units("mm")')
for n,r in (("a",0),("b",90),("c",180),("d",270)):
    print('_%s = extrude2d(%s,0,20) | rot(90,0,0) | move(0,-300,0) | rot(0,0,%d)'%(n,ps,r))
print('top = box(640,640,%g, at=(0,0,%g)) | add(_a) | add(_b) | add(_c) | add(_d) | %s'%(T,H-T/2,W))
zc0=90; zc1=H-T
print('column = loft([(%g,[(-86,-86),(86,-86),(86,86),(-86,86)]),(%g,[(-77.5,-77.5),(77.5,-77.5),(77.5,77.5),(-77.5,77.5)])]) | %s'%(zc0,zc1,B))
print('_cap = box(182,182,10, at=(0,0,85))')
print('plinth = loft([(0,[(-105,-105),(105,-105),(105,105),(-105,105)]),(80,[(-91,-91),(91,-91),(91,91),(-91,91)])]) | add(_cap) | %s'%B)
