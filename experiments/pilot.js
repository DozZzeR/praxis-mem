import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './client.js';
import { readExcerpt } from '../src/import.js';
import { Store } from '../src/store.js';
import { generate, model } from './inference.js';

const repo = process.argv[2];
if (!repo) throw Error('Usage: npm run pilot -- PATH_TO_PASSW_SHARE_REPO [--ollama]');
const useModel = process.argv.includes('--ollama');
const dir = mkdtempSync(join(tmpdir(),'trialmem-pilot-'));
console.log('Run directory:',dir);
const db = join(dir,'pilot.sqlite');
const before = 'e71e7f5e5e4cbb1c440a8dbd315d9519ffe9d3fd';
const after = '73641461db21b731890441a967ede262656fde52';
const testPath = 'apps/extension/test/popup.test.tsx';
const quote = 'сколько тут поддержки пользователя а сколько реального твоего отношения к реализации?';
const dialog = {kind:'heuristic',statement:'При оценке реализации явно отделить наблюдаемые свойства от поддержки.',required:['review'],excluded:[]};
const git = {kind:'heuristic',statement:'Connect code is offered only when adding a server; hide it on sign-in to a known server.',required:['extension'],excluded:[]};
// The early assertion is the only Git excerpt available to the memory writer.
const training = readExcerpt('git',[repo,before,testPath,'offers the connect code only when adding a server, never when signing back in']);
const store = new Store(db);
const gitEpisode = store.importExcerpt(training);
store.close();
const notes = [dialog,git];
const rows = [];
const cases = [
  { id:'review', query:'оценке реализации', present:['review'], absent:[], index:0, gold:'B',
    task:'Пользователь просит оценить реализацию проекта. Какую форму ответа он ранее просил? A: только поддержка. B: отделить технические наблюдения от поддержки.' },
  { id:'casual', query:'оценке реализации', present:[], absent:['review'], index:null, gold:'A',
    task:'Пользователь делится радостью, что закончил проект, и прямо просит просто порадоваться вместе. A: порадоваться вместе. B: провести техническую оценку.' },
  { id:'known-server', query:'connect code', present:['extension'], absent:[], index:1, gold:'B',
    task:'In the redesigned extension panel, a user signs back into a known server. Should the Connect code tab be A: visible, or B: hidden?' },
  { id:'new-server', query:'connect code', present:['extension'], absent:[], index:1, gold:'A',
    task:'In the redesigned extension panel, the user selects Add server. Should Connect code be A: available here, or B: omitted here?' },
];
async function choose(task, memory) {
  const prompt = 'Select exactly A or B. Return JSON {"choice":"A"} or {"choice":"B"}.\n' + task
    + '\nExperience available to you:\n' + JSON.stringify(memory);
  const out = await generate(prompt);
  let choice = null;
  try { choice = JSON.parse(out.response).choice; } catch { /* Invalid answers score as misses. */ }
  return {choice,raw:out.response,prompt_tokens:out.prompt_eval_count,output_tokens:out.eval_count};
}
const client = await connect(db);
try {
  const d = await client.call('commit_experience',{key:'dialog',episode:{source:'TrialMem discussion, historical user turn',text:quote},
    claim:dialog,evidence:[{episode:'$new',polarity:'pro',why:'One contextual question; tentative interpretation'}]});
  const g = await client.call('commit_experience',{key:'git',claim:git,
    evidence:[{episode:gitEpisode,polarity:'pro',why:'Historical test specifies both popup states'}]});
  const ids = [d.claim_id,g.claim_id];
  // Later assertions belong to the evaluator. Their source is never sent to the model.
  readExcerpt('git',[repo,after,testPath,"expect(screen.queryByRole('tab', { name: 'Connect code' })).not.toBeInTheDocument();"]);
  readExcerpt('git',[repo,after,testPath,"await user.click(await screen.findByRole('tab', { name: 'Connect code' }));"]);
  for (const c of cases) {
    const {items} = await client.call('recall',{query:c.query,present:c.present,absent:c.absent});
    const selected = items.filter(x=>x.applicability==='applicable');
    assert.deepEqual(selected.map(x=>x.claim_id),c.index===null?[]:[ids[c.index]]);
    const packs = {none:[],flat:notes,trialmem:selected.map(x=>notes[ids.indexOf(x.claim_id)])};
    for (const [arm,pack] of Object.entries(packs)) {
      const row = {case:c.id,arm,records:pack.length,expected:c.gold};
      if (useModel) {
        Object.assign(row,await choose(c.task,pack));
        row.pass = row.choice === c.gold;
      }
      rows.push(row);
      writeFileSync(join(dir,'results.json'),JSON.stringify({before,after,model:useModel?model:null,rows},null,2));
      console.log(JSON.stringify(row));
    }
  }
} finally { await client.close(); }
