/** Browser replay of a real proposal-worker result. All HTTP is intercepted; no account, server or model is required. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const web = fileURLToPath(new URL('../../', import.meta.url));
const readFixture = async name => JSON.parse(await readFile(new URL('../../src/editor/ai/__fixtures__/' + name, import.meta.url), 'utf8'));
const fixture = await readFixture('proposal.phase4.json');
const { response } = await readFixture('proposal.full-room.json');
const entry = 'virtual:phase4-replay';
const testModule = `
  import { candidateIdOf } from '@keyif/scene-engine';
  import { SceneDocumentSchema, RoomDocumentSchema } from '@keyif/scene-schema';
  import { useAiStore } from '/src/editor/ai/ai.store';
  import { useEditorStore } from '/src/editor/editor.store';
  import { useAuthStore } from '/src/auth/auth.store';
  const editor = useEditorStore.getState;
  const ai = useAiStore.getState;
  window.replay = {
    start(f) {
      const scene = SceneDocumentSchema.parse(f.start);
      useAuthStore.setState({ principal:{id:'replay',email:'replay@example.test',role:'END_USER'},accessToken:'offline' });
      editor().load({ designId:f.core.designId, roomId:scene.roomId, version:f.core.baseVersion,
        name:'Offline replay',room:RoomDocumentSchema.parse(f.room),scene,products:f.products });
      ai().setForm({brief:'Arrange the furniture in this room logically.',mode:'PLACE_ONLY',moveConsent:true,max:60000});
      return {scene:editor().scene,submitted:ai().submit()};
    },
    phase:() => ai().phase,
    preview:() => candidateIdOf(ai().previewScene),
    apply() {
      const result = ai().applySelected();
      return {ok:result.ok,id:candidateIdOf(editor().scene),count:editor().scene.items.length};
    },
    undo(){editor().undo();return editor().scene}
  };
`;
const built = await build({
  root:web, configFile:false, envFile:false, logLevel:'error',
  plugins:[{name:'offline-entry',resolveId(id){if(id === entry) return '\0'+entry},
    load(id){if(id === '\0'+entry) return testModule}}],
  build:{write:false,minify:false,rollupOptions:{input:entry,output:{format:'iife'}}},
});
const script = built.output.find(chunk => chunk.type === 'chunk' && chunk.isEntry).code;
const browser = await chromium.launch(process.env.CHROME_CHANNEL ? {channel:process.env.CHROME_CHANNEL} : {});
try {
  const page = await browser.newPage();
  const unexpected = [];
  const calls = [];
  await page.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Offline editor replay</title>'});
    if (path === '/replay.js') return route.fulfill({contentType:'application/javascript',body:script});
    calls.push(path);
    if (path.endsWith('/ai/propose')) return route.fulfill({json:{...response,...fixture.core}});
    if (path.endsWith('/ai/accept')) return route.fulfill({json:{ok:true}});
    if (path.endsWith('/products/batch')) return route.fulfill({json:fixture.products});
    unexpected.push(path);
    return route.abort();
  });
  await page.goto('http://phase4.test/');
  await page.addScriptTag({url:'/replay.js'});
  const start = await page.evaluate(f => window.replay.start(f),fixture);
  assert.equal(start.submitted,true);
  await page.waitForFunction(() => window.replay.phase() === 'review');
  assert.equal(await page.evaluate(() => window.replay.preview()),fixture.selected);
  const accepted = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/ai/accept'));
  assert.deepEqual(await page.evaluate(() => window.replay.apply()),{ok:true,id:fixture.selected,count:8});
  assert.deepEqual(await page.evaluate(() => window.replay.undo()),start.scene);
  assert.equal((await accepted).ok(),true);
  assert.equal(calls.filter(p => p.endsWith('/ai/propose')).length,1);
  assert.equal(calls.filter(p => p.endsWith('/ai/accept')).length,1);
  assert.deepEqual(unexpected,[]);
  console.log(JSON.stringify({browser:browser.version(),candidate:fixture.selected,placed:8,preview:true,apply:true,undo:true}));
} finally {
  await browser.close();
}
