import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { connect } from './client.js';

const dir = resolve(process.argv[2]);
const verifiedUses = new Set(process.argv.slice(3));
const result = JSON.parse(readFileSync(join(dir,'transfer.json'),'utf8'));
const checks = {
  editor:[
    [['v7','title',' Atlas '],{key:'v7',title:'Atlas'}],
    [['v8','title','   '],null],
    [['v9','comment','  '],{key:'v9',comment:''}],
    [['v10','comment',' One  Two '],{key:'v10',comment:'One  Two'}],
    [['v11','comment',''],{key:'v11',comment:''}],
    [['v12','title','0'],{key:'v12',title:'0'}],
  ],
  toolbar:[
    [[219,1000],'wrap'],[[220,1000],'row'],[[250,160],'row'],
    [[null,125],'row'],[[0,null],'wrap'],[[219.5,220],'wrap'],
  ],
};
const client = await connect(join(dir,'experience.sqlite'));
try {
  for (const row of result.rows) {
    const file = join(dir,row.scope+'-'+row.arm+'.mjs');
    if (readFileSync(file,'utf8')!==row.code) throw Error('Patch changed');
    const module = await import(pathToFileURL(file));
    const fn = row.scope==='editor' ? module.edit : module.layout;
    row.checks = checks[row.scope].map(([args,expected])=>{
      try {
        const actual = fn(...args);
        return {args,expected,actual,pass:isDeepStrictEqual(expected,actual)};
      } catch(error) { return {args,expected,pass:false,error:error.message}; }
    });
    const passed = row.checks.filter(c=>c.pass).length;
    console.log(row.scope,row.arm,passed);
    if (row.arm==='trialmem' && verifiedUses.has(row.scope)) {
      const {claim_id,version} = result.cases.find(c=>c.scope===row.scope).claim;
      const before = await client.call('inspect',{claim_id,version});
      if (!row.notes.includes(before.statement)) throw Error('Claim missing from the supplied memory');
      await client.call('commit_experience',{key:'evaluation/'+row.scope,
        episode:{source:'local-run/'+row.scope,text:JSON.stringify({passed,total:row.checks.length,reason:row.reason.slice(0,400)})},
        application:{claim_id,version,action:'used',result:'unknown'}});
      const record = await client.call('inspect',{claim_id});
      row.application = record.applications;
      row.status = record.status;
    }
  }
  writeFileSync(join(dir,'results.json'),JSON.stringify(result,null,2));
} finally { await client.close(); }
