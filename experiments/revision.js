import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './client.js';
import { generate, model } from './inference.js';

// Synthetic user, chosen before model inference. No real user preferences are inferred here.
const turns = [
  'For project Lumen, start status reports with the number of open items.',
  'Correction: that opening is only for the Monday handoff. For the Friday retrospective, start with the main lesson instead.',
];
const flags = ['lumen','status-report','monday-handoff','friday-retro'];
const contexts = {
  monday:{present:['lumen','status-report','monday-handoff'],absent:['friday-retro']},
  friday:{present:['lumen','status-report','friday-retro'],absent:['monday-handoff']},
};
const result = {model, turns, stages:[]};
const dir = mkdtempSync(join(tmpdir(),'trialmem-revision-'));
const db = join(dir,'pilot.sqlite');
console.log('Run directory:',dir);
const stringList = {type:'array',items:{type:'string',enum:flags},uniqueItems:true};
const format = {type:'object',required:['statement','required','excluded'],properties:{
  statement:{type:'string'},required:stringList,excluded:stringList,
}};
let prior = null, claimId;
for (const [i,turn] of turns.entries()) {
  const prompt = 'Extract one portable preference about opening a Lumen report with the number of open items. '
    + 'Record the narrowest warranted scope. Required tags must ALL hold; excluded tags block use. '
    + 'Use only tags supported by the conversation. Output statement, required, excluded.\n'
    + JSON.stringify({prior,latest_user_turn:turn,tags:flags});
  const out = await generate(prompt,format,180);
  const generated = JSON.parse(out.response);
  const claim = {kind:'preference', ...generated};
  const client = await connect(db);
  try {
    const {episode} = await client.call('commit_experience',{key:'turn/'+i,
      episode:{text:turn,source:'synthetic-lumen/turn/'+i}});
    const evidence = [{episode,polarity:'pro',why:'User turn for this revision'}];
    const change = i === 0
      ? await client.call('commit_experience',{key:'initial',claim,evidence})
      : await client.call('propose_revision',{key:'revise',claim_id:claimId,expected_revision:1,
        reason:'Synthetic user corrected the scope',claim,evidence});
    claimId = change.claim_id;
  } finally { await client.close(); }
  // A new MCP process now receives only the task context, independently of the writer.
  const reader = await connect(db);
  try {
    const applied = {};
    for (const [day,context] of Object.entries(contexts)) {
      const {items} = await reader.call('recall',{query:'Lumen report open items',...context});
      applied[day] = items.some(x=>x.claim_id===claimId && x.applicability==='applicable');
    }
    const stage = {version:i+1,generated,raw:out.response,applied,
      expected:{monday:true,friday:i===0},scope_pass:applied.monday && applied.friday===(i===0)};
    result.stages.push(stage);
    writeFileSync(join(dir,'results.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(stage));
  } finally { await reader.close(); }
  prior = claim;
}
