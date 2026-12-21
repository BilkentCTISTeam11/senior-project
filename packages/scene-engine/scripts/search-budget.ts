/** Offline calibration over fixed engine scenes. Run with tsx from apps/api, passing an output JSON path. */
import { writeFileSync } from 'node:fs';
import { optimizeLayout, selectLayout, candidateIdOf, evaluateLayoutQuality, type SearchBudget } from '../src/layout';
import { exact7Bad, studyScene, multipleSeating } from '../src/layout/graph/objective.scenes.fixture';

const profiles: Record<string, Partial<SearchBudget>> = {
  compact:{zonePlans:2,beamWidth:2,maxExpansions:48,maxEvaluations:12,localIterations:1,groupVariants:4},
  default:{},
  wide:{zonePlans:4,beamWidth:6,maxExpansions:240,maxEvaluations:72,localIterations:3,groupVariants:12},
};
const rows = [];
for (const [factory,initial] of [[exact7Bad,'baseline'],[studyScene,'chairAway'],[multipleSeating,'turned']] as const) {
  const s = factory();
  for (const [name,budget] of Object.entries(profiles)) {
    const seed = { ...s.c[initial]!, id:candidateIdOf(s.c[initial]!.scene),payload:null };
    for (let repeat=0; repeat<4; repeat++) {
      const { candidates,stats } = optimizeLayout({seed,graph:s.graph,ctx:s.ctx,policy:s.policy,budget});
      const { winner } = selectLayout([seed,...candidates],s.graph,s.policy,s.ctx);
      const audit = evaluateLayoutQuality(winner.scene,{ mode:'full', room:s.room,products:s.ctx.products,scope:s.policy.scope });
      if (repeat) rows.push({ scene:s.name, profile:name, repeat, winner:winner.id, floors:audit.metrics.floorCount, comfort:audit.metrics.comfortCount,
        ...stats });
    }
  }
}
if (!process.argv[2]) throw new Error('Expected output JSON path');
writeFileSync(process.argv[2],JSON.stringify(rows,null,2)+'\n');
