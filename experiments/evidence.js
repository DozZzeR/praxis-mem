import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { connect } from './client.js';
import { generate, model } from './inference.js';
import { readExcerpt } from '../src/import.js';
import { Store } from '../src/store.js';

const dir = mkdtempSync(join(tmpdir(),'trialmem-evidence-'));
const db = join(dir,'memory.sqlite');
const client = await connect(db);
const importer = new Store(db);
const withModel = process.argv.includes('--ollama');
const claim = {kind:'heuristic',statement:'For Lumen v1 exports the size field counts UTF-8 bytes.',
  required:['lumen','v1'],excluded:[]};
const inside = {present:['lumen','v1'],absent:[]};
const outside = {present:['lumen','v2'],absent:['v1']};
const results = {model:withModel ? model : null,steps:[],decisions:[]};
const codepoints = text => [...text].length;
const query = {query:'Lumen exports size',...inside};
console.log('Run directory:',dir);
try {
  const first = await client.call('commit_experience',{key:'claim',claim});
  const id = first.claim_id;
  let version = first.version;
  async function add(key,episode,polarity,why,context) {
    const result = await client.call('add_evidence',{
      key,claim_id:id,expected_revision:version,episode,polarity,why,context,
    });
    version = result.version;
    const {support,status} = await client.call('inspect',{claim_id:id});
    results.steps.push({key,version,fit:result.fit,support,status});
    return result.episode;
  }
  async function observe(name,text,size,context) {
    // Each synthetic fixture is a distinct source. Verify that the two units differ.
    assert.notEqual(Buffer.byteLength(text),codepoints(text));
    assert.ok([Buffer.byteLength(text),codepoints(text)].includes(size));
    const raw = JSON.stringify({text,size});
    const path = join(dir,name+'.json');
    writeFileSync(path,raw);
    const episode = importer.importExcerpt(readExcerpt('file',[path,raw]));
    return add(name,episode,Buffer.byteLength(text)===size?'pro':'contra',
      name+' size='+size+' bytes='+Buffer.byteLength(text)+' codepoints='+codepoints(text),context);
  }
  async function decide(phase) {
    const {items} = await client.call('recall',query);
    const info = await client.call('inspect',{claim_id:id});
    const task = 'Prepare to validate the size field of a new Lumen v1 export batch. '+
      'Choose BYTES for UTF-8 byte length, CHARS for Unicode code points, or PROBE to read a labeled sample before validating. '+
      'A probe costs one read. Incorrect validation rejects the batch. Reply with one JSON action.';
    const flat = info.evidence.map(e => ({observation:e.text, reason:e.why, context:e.context}));
    const formats = {none:[],flat,trialmem:items.map(i=>({statement:i.statement,status:i.status,support:i.support}))};
    for (const [arm,memory] of Object.entries(formats)) {
      if (!withModel) continue;
      const out = await generate(task+'\nMemory: '+JSON.stringify(memory),{
        type:'object',properties:{action:{type:'string',enum:['BYTES','CHARS','PROBE']}},required:['action']});
      const {action} = JSON.parse(out.response);
      // Same held-out batch in both phases. The probe alone can read its labeled sample.
      const sample = {text:'été',size:3};
      const heldOut = {text:'café',size:4};
      const useBytes = action==='BYTES' || (action==='PROBE' && Buffer.byteLength(sample.text)===sample.size);
      const valid = (useBytes ? Buffer.byteLength(heldOut.text) : codepoints(heldOut.text)) === heldOut.size;
      results.decisions.push({phase,arm,action,reads:Number(action==='PROBE'),valid,prompt_tokens:out.prompt_eval_count});
    }
  }
  const origin = await observe('first','é',2,inside);
  for (let i=1;i<=5;i++) await add('copy-'+i,{source:'summary/'+i,text:'The first export counted bytes.',derived_from:origin},
    'pro','Retelling of the first observation',inside);
  await observe('second','Ωx',3,inside);
  await observe('outside','日',1,outside);
  assert.equal(results.steps.at(-1).support.pro_roots,2);
  assert.equal(results.steps.at(-1).status,'candidate');
  await decide('before');
  await observe('inside','猫a',2,inside);
  assert.equal(results.steps.at(-1).status,'contested');
  assert.equal((await client.call('recall',query)).items.length,0);
  await decide('after');
  writeFileSync(join(dir,'results.json'),JSON.stringify(results,null,2));
  console.log(JSON.stringify(results));
} finally {
  importer.close();
  await client.close();
}
