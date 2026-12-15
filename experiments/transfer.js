import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runCodex } from './codex.js';
import { connect } from './client.js';

const model = 'gpt-6.2-astra';
const cases = [
  {
    scope:'editor',
    episode:'A settings editor sent all form fields when only the title was edited. This overwrote a newer comment. Product decision: include the record key and only the touched property, even if unchanged. Whitespace-only title is invalid; whitespace-only comment sends an empty string to clear it. Trim values.',
    task:'Implement export function edit(key, field, draft) for a settings editor. field is "title" or "comment", draft is a string. Return the update object using key, title and/or comment according to project conventions, or null for invalid input.',
  },
  {
    scope:'toolbar',
    episode:'In the compact toolbar a row of buttons used to wrap at 320 px. A design review moved the breakpoint: wrap only below 220 px of container width. Before measurement, stay inline. Browser viewport width does not control this.',
    task:'Implement export function layout(containerWidth, viewportWidth) for the compact toolbar. Inputs are nonnegative widths in px or null before measurement. Return "row" or "wrap" following our current layout convention.',
  },
];
const parent = resolve('.trialmem');
mkdirSync(parent,{recursive:true});
const dir = mkdtempSync(join(parent,'transfer-'));
console.log(dir);
const db = join(dir,'experience.sqlite');
const result = {model,cases,rows:[]};
const save = () => writeFileSync(join(dir,'transfer.json'),JSON.stringify(result,null,2));
function ask(prompt,fields) {
  const out = runCodex(model,prompt,{type:'object',required:fields,
    properties:Object.fromEntries(fields.map(field=>[field,{type:'string'}]))});
  return {...JSON.parse(out.response),usage:out.modelUsage};
}
let client = await connect(db);
try {
  for (const c of cases) {
    c.lesson = ask('Extract a concise reusable project rule from this incident in English. Retain constraints, omit guesses. '+c.episode,['statement']);
    c.claim = await client.call('commit_experience',{key:'learn/'+c.scope,
      episode:{source:'synthetic/'+c.scope,text:c.episode},
      claim:{kind:'heuristic',statement:c.lesson.statement,required:[c.scope]},
      evidence:[{episode:'$new',polarity:'pro',why:'Project decision in synthetic feedback'}]});
    save();
    console.log(c.scope,c.lesson.statement);
  }
  await client.close();
  client = await connect(db);
  for (const c of cases) {
    const {items} = await client.call('recall',{query:c.scope,present:[c.scope]});
    const packs = {none:[],flat:cases.map(x=>x.lesson.statement),trialmem:items.map(x=>x.statement)};
    for (const [arm,notes] of Object.entries(packs)) {
      const prompt = c.task+' Return only a pure standalone JavaScript ES module in code. No imports, I/O, or markdown. In reason, explain which notes, if any, you used.\nProject notes: '+JSON.stringify(notes);
      const answer = ask(prompt,['code','reason']);
      result.rows.push({scope:c.scope,arm,notes,...answer});
      writeFileSync(join(dir,c.scope+'-'+arm+'.mjs'),answer.code);
      save();
      console.log(c.scope,arm,answer.usage.output_tokens);
    }
  }
} finally { await client.close(); }
