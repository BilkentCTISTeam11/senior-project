import { describe, expect, it } from 'vitest';
import { RelationsOutput } from '../../src/ai/propose/stages/relations';
import type { AiRequest } from '../../src/ai/ai.types';
import { answer } from './d2';
describe('D2 paired relation scripts', () => {
  it('uses identical aliases and changes main seat target', () => {
    const items = [{alias:'a1',category:'kanepe',sizeM:[2,1,1]}, {alias:'a2',category:'kanepe',sizeM:[1.5,1,1]}, {alias:'a3',category:'berjer',sizeM:[1,1,1]}, {alias:'a4',category:'sehpa',sizeM:[1,0.5,0.5]}, {alias:'a5',category:'tv-unitesi',sizeM:[2,0.4,0.5]}, {alias:'a6',category:'hali',sizeM:[3,2,0.01]}];
    const req = {messages:[{content:[{type:'text',text:JSON.stringify({items})}]}]} as unknown as AiRequest<unknown>;
    const tv=answer(req,'tv'), conversation=answer(req,'conversation');
    expect(RelationsOutput.safeParse(tv).success).toBe(true);
    expect(RelationsOutput.safeParse(conversation).success).toBe(true);
    expect(tv.relations.find(r=>r.item==='a1')?.facing).toBe('a5');
    expect(conversation.relations.find(r=>r.item==='a1')?.facing).toBe('a2');
    expect(tv.relations.map(r=>r.item)).toEqual(conversation.relations.map(r=>r.item));
  });
});
