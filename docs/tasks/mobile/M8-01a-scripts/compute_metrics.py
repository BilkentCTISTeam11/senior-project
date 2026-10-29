import json,collections,math,sys
import numpy as np
from metric_utils import read,save,iou,set_root
CANDIDATES=['A','B1_A_proposals','B1_clean_proposals','B2_A_proposals','B2_clean_proposals']
def wilson(k,n):
 if not n:return None
 z=1.959963984540054;p=k/n;den=1+z*z/n; center=(p+z*z/(2*n))/den; half=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/den
 return [max(0,center-half),min(1,center+half)]
def ap101(tp,fp,total):
 if total<=0:return None
 if not len(tp):return 0.0
 ct=np.cumsum(tp);cf=np.cumsum(fp);rec=ct/total;prec=ct/np.maximum(ct+cf,1e-15);envelope=np.maximum.accumulate(prec[::-1])[::-1]
 pos=np.searchsorted(rec,np.linspace(0,1,101),side='left');v=np.zeros(101);valid=pos<len(envelope);v[valid]=envelope[pos[valid]]
 return float(v.mean())
def ignore_filter(preds,ignored): return [p for p in preds if not any(iou(p['box'],b['box'])>=.5 for b in ignored)]
def match(gt,predictions):
 # Global score sort, one-to-one within frame, already restricted to an evaluation class/group.
 ordered=sorted(predictions,key=lambda x:-x['score']); used=collections.defaultdict(set); events=[]
 for p in ordered:
  candidates=[(iou(p['box'],b['box']),idx,b) for idx,b in enumerate(gt.get(p['frame'],[])) if idx not in used[p['frame']]]
  best=max(candidates,key=lambda x:x[0],default=None)
  obj=None
  if best and best[0]>=.5: used[p['frame']].add(best[1]);obj=best[2]['instance_id']
  events.append({'frame':p['frame'],'score':p['score'],'object':obj})
 return events

def evaluate(gt,preds,eligible,bootstrap_weights,object_index,spotlight_scope=False):
 total=sum(len(v) for v in gt.values()); tracks=collections.defaultdict(set); occurrences=collections.Counter()
 for f,bs in gt.items():
  for b in bs:
   tracks[b['instance_id']].add(f);occurrences[b['instance_id']]+=1
 events=match(gt,preds);tp=np.array([int(e['object'] is not None) for e in events]);fp=1-tp
 point=ap101(tp,fp,total);active=[e for e in events if e['score']>=.3];hits=collections.defaultdict(set)
 for e in active:
  if e['object'] is not None:hits[e['object']].add(e['frame'])
 precision=sum(e['object'] is not None for e in active)/len(active) if active else None
 recall=sum(e['object'] is not None for e in active)/total if total else None
 reliable={k:v for k,v in tracks.items() if k in eligible};found=sum(len(hits[k])/len(v)>=.3 for k,v in reliable.items());n=len(reliable)
 output={'GT_boxes':total,'objects':n,'AP50':point,'precision':precision,'recall':recall,'TP':sum(e['object'] is not None for e in active),'FP':sum(e['object'] is None for e in active),'FN':total-sum(e['object'] is not None for e in active),'instance_found':found,'instance_recall':found/n if n else None,'instance_wilson95':wilson(found,n),'AP50_object_bootstrap95':None,'AP50_bootstrap_valid_repetitions':0}
 if total and not spotlight_scope:
  # Each column is an object's multiplicity in a complete track resample.
  denom=np.zeros(len(bootstrap_weights)); visible={f:sorted({object_index[b['instance_id']] for b in bs if b['instance_id'] in eligible}) for f,bs in gt.items()}
  for obj,num in occurrences.items():denom+=num*bootstrap_weights[:,object_index[obj]]
  weights=np.ones((len(bootstrap_weights),len(events)))
  for idx,e in enumerate(events):
   if e['object'] is not None:weights[:,idx]=bootstrap_weights[:,object_index[e['object']]]
   elif visible.get(e['frame']):weights[:,idx]=bootstrap_weights[:,visible[e['frame']]].mean(axis=1)
  ct=np.cumsum(weights*tp,axis=1);cf=np.cumsum(weights*fp,axis=1); prec=ct/np.maximum(ct+cf,1e-15); env=np.maximum.accumulate(prec[:,::-1],axis=1)[:,::-1] if len(events) else prec
  values=[]
  for idx,d in enumerate(denom):
   if d<=0:continue
   if not len(events):values.append(0.);continue
   pos=np.searchsorted(ct[idx]/d,np.linspace(0,1,101),side='left');a=np.zeros(101);valid=pos<len(events);a[valid]=env[idx,pos[valid]];values.append(float(a.mean()))
  if values:output['AP50_object_bootstrap95']=np.quantile(values,[.025,.975]).tolist();output['AP50_bootstrap_valid_repetitions']=len(values)
 return output

def main():
 protocol=read('metrics/protocol.json');config=read('config.json');labels=read('metrics/ground-truth.json');ids=protocol['selected_frames'];assert set(labels['frames'])==set(ids)
 frames=labels['frames']; inventory={o['id']:o['class'] for o in labels['objects']};gt={k:[b for b in f['boxes'] if not b['ignore']] for k,f in frames.items()};ignored={k:[b for b in f['boxes'] if b['ignore']] for k,f in frames.items()}
 for k,bs in gt.items():
  for b in bs: assert b['accepted'] and b['class']==inventory[b['instance_id']]
 refs={b['instance_id'] for bs in gt.values() for b in bs};allrefs={b.get('instance_id') for f in frames.values() for b in f['boxes'] if b.get('instance_id')};eligible=sorted(obj for obj in refs if inventory[obj]!='spotlight');object_index={obj:idx for idx,obj in enumerate(eligible)}
 rng=np.random.default_rng(801);draws=rng.integers(0,len(eligible),(1000,len(eligible)));weights=np.stack([np.bincount(x,minlength=len(eligible)) for x in draws])
 groups={**config['superclasses'],'laundry':['washing_machine','dryer']}; results={}
 metadata={'frames':len(ids),'GT_boxes':sum(map(len,gt.values())),'ignored_boxes':sum(map(len,ignored.values())),'all_inventory_entries':len(inventory),'inventory_unreferenced_all_boxes':len(set(inventory)-allrefs),'inventory_excluded_nonignored':len(set(inventory)-refs),'referenced_nonignored_ids_including_spotlight':len(refs),'eligible_physical_objects_excluding_spotlight':len(eligible),'GT_origin_counts':dict(collections.Counter(b.get('origin') for bs in gt.values() for b in bs)),'GT_class_counts':dict(collections.Counter(b['class'] for bs in gt.values() for b in bs)),'owner_timing_seconds':labels['timing']}
 for candidate in CANDIDATES:
  source=read('predictions/'+candidate+'.json');records=source['frames'];assert len(records)==60 and {f['id'] for f in records}==set(ids)
  cleaned={f['id']:ignore_filter(f['predictions'],ignored[f['id']]) for f in records};discarded=sum(len(f['predictions'])-len(cleaned[f['id']]) for f in records)
  def scope(classes,coarse_labels=()):
   g={k:[b for b in bs if b['class'] in classes] for k,bs in gt.items()}
   p=[dict(b,frame=k) for k,bs in cleaned.items() for b in bs if b['class'] in classes or b['class'] in coarse_labels]
   return evaluate(g,p,set(eligible),weights,object_index,'spotlight' in classes)
  fine={c:scope([c]) for c in config['classes']}
  group={name:scope(cs,[k for k,v in protocol['coarse_superclass'].items() if v==name]+(['ambiguous_laundry'] if name=='laundry' else [])) for name,cs in groups.items()}
  matched_total=sum(v['instance_found'] for k,v in fine.items() if k!='spotlight');total=len(eligible)
  macro=[v['AP50'] for v in fine.values() if v['AP50'] is not None]
  timing={}
  for field in ['latency_s','classifier_latency_s','crop_count']:
   vals=[f[field] for f in records if field in f]
   if vals:timing[field]={'mean':float(np.mean(vals)),'median':float(np.median(vals)),'p90':float(np.quantile(vals,.9)),'total':float(np.sum(vals)),'min':float(np.min(vals)),'max':float(np.max(vals))}
  spot_per_frame={k:evaluate({k:[b for b in gt[k] if b['class']=='spotlight']},[dict(b,frame=k) for b in cleaned[k] if b['class']=='spotlight'],set(),np.empty((0,0)),{},True) for k in ids}
  results[candidate]={'spotlight_per_frame':spot_per_frame,'classes':fine,'groups':group,'macro_AP50_positive_classes':float(np.mean(macro)),'instance_found':matched_total,'instance_total':total,'instance_recall':matched_total/total,'instance_wilson95':wilson(matched_total,total),'ignored_predictions_discarded':discarded,'timing':timing,'cpu_fallback_ops':source.get('cpu_fallback_ops',[]),'vision_revision':source.get('vision_revision')}
  print(json.dumps({'candidate':candidate,'macro_AP50':results[candidate]['macro_AP50_positive_classes'],'instance_found':matched_total,'instance_total':total}),flush=True)
 proposal_results={}
 for source in ['A-proposals','clean-proposals']:
  data=read('predictions/'+source+'.json')['frames']; assert {f['id'] for f in data}==set(ids); ps={f['id']:ignore_filter(f['proposals'],ignored[f['id']]) for f in data}
  covered=collections.Counter();totals=collections.Counter()
  for k,bs in gt.items():
   for b in bs:totals[b['class']]+=1;covered[b['class']]+=any(iou(b['box'],p['box'])>=.5 for p in ps[k])
  proposal_results[source]={'GT_boxes':sum(totals.values()),'covered':sum(covered.values()),'recall':sum(covered.values())/sum(totals.values()),'classes':{c:{'covered':covered[c],'GT':totals[c],'recall':covered[c]/totals[c] if totals[c] else None} for c in config['classes']},'proposal_count':sum(len(f['proposals']) for f in data),'latency_s':{q:float(fn([f['latency_s'] for f in data])) for q,fn in [('mean',np.mean),('median',np.median)]}}
  if source=='clean-proposals':
   for field in ['proposal_latency_s','horizon_latency_s']:
    vals=[f[field] for f in data];proposal_results[source][field]={'mean':float(np.mean(vals)),'median':float(np.median(vals)),'p90':float(np.quantile(vals,.9)),'total':float(np.sum(vals))}
 save('metrics/results.json',{'protocol':protocol,'ground_truth':metadata,'candidates':results,'proposal_coverage':proposal_results})
if __name__=='__main__':
 import argparse
 from pathlib import Path
 parser=argparse.ArgumentParser(description='Evaluate local label/prediction JSON; never reads pixels.')
 parser.add_argument('--root',type=Path,required=True)
 args=parser.parse_args();set_root(args.root)
 try:main()
 except Exception as e:print(json.dumps({'metrics_failed':type(e).__name__}),file=sys.stderr);sys.exit(1)
