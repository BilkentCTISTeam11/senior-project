import os
import json, math, re
L='/tmp/renoda-s3-4/live/'
rs=[json.loads(l) for l in open(L+'runs-s34.jsonl')]
det={r['key']:r['deterministicB'] for r in json.load(open(L+'offline-analysis-s34.json'))}
src=open(os.path.join(os.path.dirname(os.path.abspath(__file__)),'../../../apps/api/test/live/renoda-s34-cases.ts')).read()
prim={}
for m in re.finditer(r"id: '(S\d+)'.*?primary: '([\w-]+)'", src, re.S): prim.setdefault(m.group(1), m.group(2))
def pct(p,xs):
    xs=sorted(xs); return xs[min(len(xs)-1,max(0,math.ceil(p/100*len(xs))-1))] if xs else None
out={}
for block,sel in (('held',lambda r: not r['tuned']),('anchors',lambda r: r['tuned'])):
    A={r['key']:r for r in rs if r['arm']=='A' and sel(r)}; B={r['key']:r for r in rs if r['arm']=='B' and sel(r)}
    keys=sorted(A)
    def grp(k):
        p=prim.get(k.split(':')[0],'anchor')
        return 'feasible' if p in ('full','partial-needs-approval','legacy-card') else 'impossible' if p.startswith('refuse-imp') or p=='refuse-impossible' else 'ambiguous' if p=='clarify' else 'unsupported' if 'unsupported' in p else p
    res={}
    for arm,R in (('A',A),('B',B)):
        s=lambda f: sum(1 for k in keys if f(R[k]))
        lat=[(R[k]['latencyMs'] + (A[k]['latencyMs'] if arm=='B' else 0)) for k in keys]
        usd=sum(R[k]['costUsd'] for k in keys)+(sum(A[k]['costUsd'] for k in keys) if arm=='B' else 0)
        http=sum(R[k]['http'] for k in keys)+(sum(A[k]['http'] for k in keys) if arm=='B' else 0)
        res[arm]=dict(n=len(keys), correct=s(lambda r:r['score']['correct']),
          validCard=s(lambda r:r['diag']['finalCard']), executed=s(lambda r:r['diag']['executed']),
          full=s(lambda r:r['score']['full']), fullApproval=s(lambda r:r['score']['fullApproval']), partial=s(lambda r:r['score']['partial']),
          legacyUnexecuted=s(lambda r:r['score']['cls']=='legacy-card'),
          falseSuccess=s(lambda r:r['score']['falseSuccess']), unauthorized=s(lambda r:r['score']['unauthorized']),
          unnecessaryClar=s(lambda r:r['score']['unnecessaryClarification']), unnecessaryRefusal=s(lambda r:r['score']['unnecessaryRefusal']),
          approvalGatedCorrect=s(lambda r:r['score']['correct'] and r['diag'].get('requiresApproval') is True),
          autoApplicableCorrect=s(lambda r:r['score']['correct'] and r['diag'].get('applicable') is True),
          p50=pct(50,lat), p90=pct(90,lat), usd=round(usd,4), http=http,
          corrections=sum(R[k]['corrections'] for k in keys), verifications=sum(R[k]['verifications'] for k in keys),
          byGroup={g:f"{sum(1 for k in keys if grp(k)==g and R[k]['score']['correct'])}/{sum(1 for k in keys if grp(k)==g)}" for g in sorted({grp(k) for k in keys})})
    # verifier P/R vs deterministic-B ground truth (first-round card correctness)
    tp=fp=fn=tn=0; vrows=[]
    for k in keys:
        v=B[k]['diag'].get('firstVerdict')
        if v is None: continue
        truth=det.get(k,{}).get('correct')
        flagged=not v['verified']
        vrows.append((k,flagged,truth,v['codes']))
        if flagged and truth is False: tp+=1
        elif flagged and truth: fp+=1
        elif not flagged and truth is False: fn+=1
        else: tn+=1
    mech={}
    for k in keys:
        m=B[k]['diag'].get('mechanism'); n=B[k]['normalized']
        mech[k]=dict(mech=m,norm=n,A=A[k]['score']['cls'],Aok=A[k]['score']['correct'],B=B[k]['score']['cls'],Bok=B[k]['score']['correct'],det=det.get(k))
    res['verifier']=dict(tp=tp,fp=fp,fn=fn,tn=tn,rows=vrows,unverifiedLegacy=[k for k in keys if B[k]['score']['cls']=='legacy-card'])
    res['pairs']=mech
    res['degraded']=[k for k in keys if A[k]['score']['correct'] and not B[k]['score']['correct']]
    res['improved']=[k for k in keys if not A[k]['score']['correct'] and B[k]['score']['correct']]
    res['autoToApproval']=[k for k in keys if A[k]['diag'].get('applicable') is True and B[k]['diag'].get('requiresApproval') is True]
    out[block]=res
json.dump(out,open('/tmp/renoda-s3-4/analysis/analysis.json','w'),indent=1,default=str)
for b in out:
    print('==',b); 
    for arm in 'AB': print(arm, {k:v for k,v in out[b][arm].items()})
    print('verifier',{k:v for k,v in out[b]['verifier'].items() if k!='rows'}); print('degraded',out[b]['degraded'],'improved',out[b]['improved'],'auto->approval',out[b]['autoToApproval'])
