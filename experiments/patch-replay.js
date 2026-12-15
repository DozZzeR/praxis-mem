import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { connect } from './client.js';
import { model as localModel } from './inference.js';

const repo = process.argv[2];
if (!repo) throw Error('Usage: node experiments/patch-replay.js SOURCE_REPO');
const useCodex = process.argv.includes('--codex');
const previousRun = process.argv.slice(3).filter(a=>a!=='--codex')[0];
const model = useCodex ? 'gpt-6.2-astra' : localModel;
const previous = previousRun ? JSON.parse(readFileSync(join(previousRun,'generation.json'),'utf8')) : null;
const base = '8a3b8de7434ca2deffb7dad4ff9df19709b15b3f';
const earlier = 'cc2ef68410d1e49bf207e5df92d3e867fb5e4039';
const paths = {types:'apps/extension/src/shared/types.ts',store:'apps/extension/src/background/settings-store.ts'};
const source = (sha,path) => execFileSync('git',['-C',repo,'show',sha+':'+path],{encoding:'utf8'});
const slots = {
  profileType:['types',90,94], publicMethod:['store',29,29], readProfile:['store',68,79],
  writeMethod:['store',166,197],
};
const contents = Object.fromEntries(Object.entries(paths).map(([k,path])=>[k,source(base,path).split('\n')]));
const snippets = Object.fromEntries(Object.entries(slots).map(([slot,[file,start,end]])=>
  [slot,contents[file].slice(start-1,end).join('\n')]));
const notes = [
  {scope:'storage',quote:'candidate.profiles.map(sanitizeProfile)',statement:'Profile records are reconstructed on load. Verify a save/load round trip whenever adding a stored field.'},
  {scope:'storage',quote:'label: options.label?.trim() ? options.label.trim() : target.label',statement:'Server profile updates preserve existing optional metadata when the caller omits it. Other fields and the profile ID must survive.'},
  {scope:'layout',quote:'Only a very narrow popup',statement:'Popup row buttons wrap below the server selector only in narrow layouts.'},
];
// Check training citations before contacting the model. No post-base data is used.
for (const n of notes.slice(0,2)) if (!source(earlier,paths.store).includes(n.quote)) throw Error('Missing historical excerpt');
const layoutSha='e71e7f5e5e4cbb1c440a8dbd315d9519ffe9d3fd';
const layoutMessage=execFileSync('git',['-C',repo,'show','-s','--format=%B',layoutSha],{encoding:'utf8'});
if (!layoutMessage.replace(/\s+/g,' ').includes(notes[2].quote)) throw Error('Missing layout excerpt');
const task = 'Implement optional local server profile descriptions in TypeScript. Callers can supply description when creating or updating a profile. Trim spaces, keep up to 500 characters, an empty string clears it. Existing callers and profiles must keep working. Strict TypeScript. Return full replacements for each named snippet, retaining its syntactic role. Use only existing names or define helpers inside a replacement. No external dependencies. Surrounding code handles loading via sanitizeProfile and persists state via persist.';
const options = useCodex ? {provider:'Codex CLI',effort:'medium',fresh_session:true}
  : {temperature:0,seed:17,num_ctx:8192,num_predict:1700};
const format = {type:'object',required:Object.keys(slots),properties:Object.fromEntries(Object.keys(slots).map(k=>[k,{type:'string'}]))};
const parent = resolve('.trialmem');
mkdirSync(parent,{recursive:true});
const run = mkdtempSync(join(parent,'patch-'));
const client = await connect(join(run,'memory.sqlite'));
const result = {model,options,base,earlier,layoutSha,paths,slots,task,notes,rows:[]};
console.log('Run directory:',run);
try {
  for (const [i,n] of notes.entries()) await client.call('commit_experience',{key:'lesson/'+i,
    claim:{kind:'heuristic',statement:n.statement,required:[n.scope]},
    episode:{source:i<2?earlier:layoutSha,text:n.quote},evidence:[{episode:'$new',polarity:'pro',why:'Historical observation'}]});
  const {items} = await client.call('recall',{query:'profile stored metadata save',present:['storage'],absent:['layout']});
  const memories = {none:[],flat:notes,trialmem:notes.filter(n=>items.some(i=>i.statement===n.statement))};
  if (memories.trialmem.length!==2) throw Error('Unexpected retrieval');
  for (const [arm,pack] of Object.entries(memories)) {
    let sourceSnippets=snippets, feedback='';
    if (previous) {
      if (previous.base!==base || previous.model!==model || previous.repair) throw Error('Expected initial patches for this protocol');
      sourceSnippets=JSON.parse(previous.rows.find(r=>r.arm===arm).raw);
      const report=JSON.parse(readFileSync(join(previousRun,'snapshot-'+arm,'vitest.json'),'utf8').replace(/^\uFEFF/,''));
      const test=report.testResults.flatMap(s=>s.assertionResults).find(t=>t.title==='keeps the description through URL and name changes and clears it with an empty string');
      if (test?.status!=='failed') throw Error('Expected failed historical test');
      feedback='\nRepair the previous snippets. Visible test: '+test.title+'\n'+test.failureMessages[0].split('\n')[0];
      result.repair=true;
    }
    const prompt = task+feedback+'\nSource snippets:\n'+JSON.stringify(sourceSnippets)+'\nExperience:\n'+
      JSON.stringify(pack.map(n=>({scope:n.scope,statement:n.statement})));
    let out;
    if (useCodex) {
      const cwd=mkdtempSync(join(tmpdir(),'trialmem-codex-'));
      writeFileSync(join(cwd,'schema.json'),JSON.stringify({...format,additionalProperties:false}));
      const cli=join(dirname(process.execPath),'node_modules','@openai','codex','bin','codex.js');
      const args=[cli,'exec','--ignore-user-config','--ephemeral','--skip-git-repo-check',
        '--sandbox','read-only','--disable','memories','--disable','shell_tool',
        '-c','web_search="disabled"','-c','project_doc_max_bytes=0','-c','model_reasoning_effort="medium"',
        '--model',model,'--output-schema','schema.json','--json','-'];
      const stream=execFileSync(process.execPath,args,{cwd,input:prompt+'\nUse only the supplied text. Do not call tools.',
        encoding:'utf8',windowsHide:true,timeout:300000,stdio:['pipe','pipe','pipe']});
      const events=stream.trim().split(/\r?\n/).map(line=>JSON.parse(line));
      const items=events.filter(e=>e.type==='item.completed').map(e=>e.item);
      if (items.some(i=>!['reasoning','agent_message'].includes(i.type))) throw Error('Unexpected tool activity in blind replay');
      const usage=events.findLast(e=>e.type==='turn.completed')?.usage;
      const message=items.findLast(i=>i.type==='agent_message');
      if (!usage || !message) throw Error('Incomplete Codex reply');
      out={response:message.text,prompt_eval_count:usage.input_tokens,eval_count:usage.output_tokens,
        done_reason:'turn.completed',modelUsage:usage};
    } else {
      const response = await fetch('http://127.0.0.1:'+(process.env.TRIALMEM_OLLAMA_PORT||'11434')+'/api/generate',{
        method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(600000),
        body:JSON.stringify({model,options,prompt,format,stream:false})});
      if (!response.ok) throw Error(await response.text());
      out = await response.json();
    }
    const row = {arm,prompt_tokens:out.prompt_eval_count,output_tokens:out.eval_count,stop:out.done_reason,raw:out.response};
    if (out.modelUsage) row.modelUsage=out.modelUsage;
    if (feedback) row.feedback=feedback;
    try {
      const edits=JSON.parse(out.response);
      const folder=join(run,arm);
      mkdirSync(folder);
      for (const [file,path] of Object.entries(paths)) {
        const lines=[...contents[file]];
        for (const [slot,[target,start,end]] of Object.entries(slots).reverse()) {
          if (target!==file) continue;
          if (typeof edits[slot]!=='string') throw Error('Invalid replacement: '+slot);
          lines.splice(start-1,end-start+1,edits[slot]);
        }
        writeFileSync(join(folder,path.split('/').at(-1)),lines.join('\n'));
      }
      row.generated=true;
    } catch (err) { row.generated=false; row.error=err.message; }
    result.rows.push(row);
    writeFileSync(join(run,'generation.json'),JSON.stringify(result,null,2));
    console.log(arm,row.generated,row.output_tokens);
  }
} finally { await client.close(); }
