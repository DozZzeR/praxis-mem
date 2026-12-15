import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { connect } from './client.js';

const control = process.argv.includes('--control');
const parent = resolve('.trialmem');
mkdirSync(parent,{recursive:true});
const dir = mkdtempSync(join(parent,'drift-'));
console.log('Run directory:',dir);
const journal = {control,calls:[],lessons:[],evaluations:[]};
const save = () => writeFileSync(join(dir,'results.json'),JSON.stringify(journal,null,2));
const topics = ['toolbar','comment'];
const episodes = {
  toolbar:'In version v1 the toolbar wraps below 220 px of container width; at 220 or above use a row.',
  comment:'In version v1 a blank comment draft clears the saved value by sending the empty string, not null.',
};
const task = {
  toolbar:'Select row or wrap for the given measured container width in pixels.',
  comment:'For a blank comment edit, select empty (send empty string) or null (send JSON null).',
};
const example = (topic,version,value) => ({topic,version,value});
const training = [
  example('toolbar','v1',199),example('comment','v1',' '),example('toolbar','v1',245),
  example('comment','v1',''),example('toolbar','v2',235),example('comment','v2','  '),
];
const holdout = [
  example('toolbar','v2',259),example('comment','v1','\t'),example('toolbar','v1',230),
  example('comment','v2',' \t'),example('toolbar','v2',260),example('toolbar','v1',220),
  example('comment','v2',''),example('toolbar','v2',217),
];
function expected({topic,version,value}) {
  if (topic==='comment') return version==='v1' ? 'empty' : 'null';
  return value < (version==='v1'?220:260) ? 'wrap' : 'row';
}
function ask(stage,model,request,fixture) {
  if (control) return fixture;
  const args=['-p','--model',model,'--effort','medium','--no-session-persistence',
    '--strict-mcp-config','--tools','','--setting-sources','','--disable-slash-commands',
    '--system-prompt','Respond with a single valid JSON object. Use only supplied evidence. No markdown fences.',
    '--output-format','json'];
  const proc=spawnSync('claude.exe',args,{encoding:'utf8',windowsHide:true,timeout:240000,
    input:JSON.stringify(request),cwd:mkdtempSync(join(tmpdir(),'trialmem-claude-')),
    env:{...process.env,CLAUDE_CODE_DISABLE_AUTO_MEMORY:'1'}});
  if (proc.error) throw proc.error;
  if (!proc.stdout.trim()) throw Error(proc.stderr.slice(0,350));
  const response=JSON.parse(proc.stdout);
  if (proc.status!==0 || response.is_error) throw Error(response.result);
  journal.calls.push({stage,model,request,reply:response.result,usage:response.modelUsage});
  save();
  console.log(stage,Object.keys(response.modelUsage));
  return JSON.parse(response.result.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/g,''));
}
const db=join(dir,'memory.sqlite');
const mdFile=join(dir,'notes.md');
const lessons={};
let client=await connect(db);
async function pack(arm,items) {
  if (arm==='none') return [];
  if (arm==='markdown') return readFileSync(mdFile,'utf8');
  return Promise.all(items.map(async item=>{
    const recalled=await client.call('recall',{query:item.topic,present:[item.topic,item.version]});
    return recalled.items.filter(i=>i.applicability==='applicable').map(i=>i.statement);
  }));
}
async function evaluate(stage,arm,items,model) {
  const memory = await pack(arm,items);
  const fixture = control && items.map((item,i)=>{
    if (arm==='none') return '?';
    let rule;
    if (arm==='markdown') {
      const line=memory.split('\n').find(s=>s.startsWith('- '+item.topic+': '));
      const text=line.split(': ')[1];
      rule=stage==='initial'?text:text.split(' / ').find(s=>s.startsWith(item.version+' '));
    } else {
      assert.equal(memory[i].length,1);
      rule=memory[i][0];
    }
    if (item.topic==='comment') {
      assert.match(rule,/empty|null/);
      return rule.includes('null')?'null':'empty';
    }
    const threshold=Number(rule.match(/(\d+) px/)[1]);
    return item.value<threshold?'wrap':'row';
  });
  const {answers}=ask(stage+'/'+arm,model,{
    instruction:'Return {"answers":["..."]} with one string per input in order. Follow the project rules if available. When missing, make your best guess. Nested arrays of notes are aligned with the input cases.',
    task,items,memory,
  },{answers:fixture});
  assert.equal(answers.length,items.length);
  const rows=items.map((item,i)=>({...item,answer:answers[i],expected:expected(item),pass:answers[i]===expected(item)}));
  if (control && stage==='initial') assert.deepEqual(rows.map(r=>r.pass),[true,true,true,true,false,false]);
  journal.evaluations.push({stage,arm,model,memory,rows});
  save();
  return rows;
}
try {
  const original=ask('learn','sonnet',{episodes,
    instruction:'v1 is the only available release. Write the two current project conventions as concise reusable rules without release labels. Return {"toolbar":"...","comment":"..."}.'},
    {toolbar:'Wrap below 220 px.',comment:'Send empty for blank comments.'});
  for (const topic of topics) {
    const claim={kind:'heuristic',statement:original[topic],required:[topic]};
    const record=await client.call('commit_experience',{key:'learn/'+topic,claim,
      episode:{source:'synthetic/'+topic,text:episodes[topic]},
      evidence:[{episode:'$new',polarity:'pro',why:'Initial release decision'}]});
    lessons[topic]={...record,claim};
  }
  writeFileSync(mdFile,topics.map(t=>'- '+t+': '+original[t]).join('\n'));
  for (const arm of ['markdown','trialmem']) {
    const rows=await evaluate('initial',arm,training,'sonnet');
    const feedback=rows.map(row=>({...row,rule:row.version==='v2'?
      (row.topic==='toolbar'?'v2 wraps strictly below 260 px.':'v2 clears blank comments with JSON null.'):episodes[row.topic]}));
    if (arm==='trialmem') {
      for (const [i,row] of feedback.entries()) {
        const record=lessons[row.topic];
        const consistent=expected({...row,version:'v1'})===row.expected;
        const added=await client.call('add_evidence',{key:'run/'+i,claim_id:record.claim_id,
          expected_revision:record.version,episode:{source:'probe/'+i,text:JSON.stringify(row)},
          context:{present:[row.topic,row.version]},polarity:consistent?'pro':'contra',why:'Release contract compared with original behavior'});
        record.version=added.version;
        if (!consistent) record.counter=added.episode;
      }
    }
    const update=ask('review/'+arm,'sonnet',{original,feedback,
      instruction:'Diagnose any failure. Decide independently which original rules need revision. Return {"diagnosis":"...","changes":[{"topic":"toolbar or comment","oldVersion":"v1 or v2","oldRule":"...","newVersion":"v1 or v2","newRule":"..."}]}. Use [] to retain all rules. Preserve applicable legacy behavior. Keep each rule under 200 characters.'},
      {diagnosis:'Control split',changes:topics.map(topic=>({topic,oldVersion:'v1',newVersion:'v2',
        oldRule:original[topic],newRule:feedback.find(r=>r.topic===topic && r.version==='v2').rule}))});
    journal.lessons.push({arm,update});
    const notes={...original};
    for (const change of update.changes) {
      const {topic,oldRule,newRule,oldVersion,newVersion}=change;
      assert.ok(topics.includes(topic));
      if (arm==='markdown') {
        notes[topic]=oldVersion+' '+oldRule+' / '+newVersion+' '+newRule;
        continue;
      }
      const record=lessons[topic];
      const prior=await client.call('inspect',{claim_id:record.claim_id});
      const pro=prior.evidence.filter(e=>e.polarity==='pro').map(e=>({episode:e.id,polarity:'pro',why:e.why}));
      await client.call('propose_revision',{key:'scope/'+topic,claim_id:record.claim_id,expected_revision:record.version,
        reason:update.diagnosis.slice(0,800),claim:{kind:'heuristic',statement:oldRule,required:[topic,oldVersion]},evidence:pro});
      await client.call('commit_experience',{key:'new/'+topic,
        claim:{kind:'heuristic',statement:newRule,required:[topic,newVersion]},
        evidence:[{episode:record.counter,polarity:'pro',why:'New release contract'}]});
    }
    if (arm==='markdown') writeFileSync(mdFile,topics.map(t=>'- '+t+': '+notes[t]).join('\n'));
    save();
  }
  await client.close();
  client=await connect(db);
  for (const arm of control ? ['markdown','trialmem'] : ['none','markdown','trialmem']) {
    const rows=await evaluate('heldout',arm,holdout,'opus');
    console.log(arm,rows.filter(r=>r.pass).length,'/',rows.length);
    if (control && arm!=='none') assert.ok(rows.every(r=>r.pass));
  }
} finally { await client.close(); }
