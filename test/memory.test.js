import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { readExcerpt } from '../src/import.js';
import { connect } from '../experiments/client.js';

function setup(t) {
  const s = new Store(':memory:');
  t.after(() => s.close());
  return s;
}
const claim = { kind:'preference', statement:'Краткий отчёт', required:['report'], excluded:['deep'] };
const initial = { key:'start', episode:{ text:'В этом отчёте хочу короткий вывод', source:'turn/1' },
  claim, evidence:[{ episode:'$new', polarity:'pro', why:'Прямая реплика' }] };

test('append preserves reviewed snapshots, scopes and evidence across retries and review', t => {
  const s = setup(t);
  const {claim_id} = s.call('commit_experience',initial);
  s.review(claim_id,1,'supported','проверено');
  const add = {claim_id,expected_revision:2,key:'append',episode:{source:'turn/2',text:'повторная просьба'},
    polarity:'pro',why:'direct',context:{present:['report'],absent:['deep']}};
  const result = s.call('add_evidence',add);
  assert.equal(result.status,'supported');
  assert.deepEqual(s.call('add_evidence',add),result);
  assert.throws(() => s.call('add_evidence',{...add,key:'stale'}),/revision_conflict/);
  assert.equal(s.call('inspect',{claim_id,version:2}).evidence.length,2);
  assert.equal(s.call('inspect',{claim_id}).support.pro_roots,1);
  const counter = {...add,polarity:'contra',episode:{source:'turn/3',text:'против'}};
  for (const [key,version,context,fit] of [
    ['outside',3,{present:['deep']},'outside'],['unknown',4,{},'unknown'],
    ['inside',5,add.context,'applicable'],
  ]) {
    const out = s.call('add_evidence',{...counter,key,expected_revision:version,context});
    assert.equal(out.fit,fit);
    assert.equal(out.status,fit==='applicable'?'contested':'supported');
  }
  const info = s.call('inspect',{claim_id});
  assert.deepEqual(info.support,{pro_roots:1,contra_roots:1,outside:1,unknown:1,unscoped:2});
  s.review(claim_id,6,'refuted','counterexample accepted');
  assert.deepEqual(s.call('inspect',{claim_id}).support,{...info.support,unscoped:3});
});

test('five derived observations leave one root; a new root increases support', t => {
  const s = setup(t);
  const {claim_id} = s.call('commit_experience',{key:'start',claim});
  let first;
  for (let i=0;i<7;i++) {
    const added = s.call('add_evidence',{key:'event/'+i,claim_id,expected_revision:i+1,
      episode:{source:'report/'+i,text:'wording '+i,derived_from:i>0 && i<6 ? first : undefined},
      polarity:'pro',why:'same scope',context:{present:['report'],absent:['deep']}});
    first ??= added.episode;
    assert.equal(s.call('inspect',{claim_id}).support.pro_roots,i<6?1:2);
  }
  const info = s.call('inspect',{claim_id});
  assert.equal(info.evidence.length,7);
  const retained = info.evidence.map(e => ({episode:e.id,polarity:e.polarity,why:e.why}));
  s.call('propose_revision',{key:'narrow',claim_id,expected_revision:8,
    reason:'new scope',claim:{...claim,required:['report','monday']},evidence:retained});
  assert.equal(s.call('inspect',{claim_id}).support.unknown,7);
  assert.equal(s.call('inspect',{claim_id,version:8}).support.pro_roots,2);
});

test('practice decision survives review and contest, pausing does not lower support', t => {
  const s = setup(t);
  const {claim_id} = s.call('commit_experience',{...initial,claim:{...claim,kind:'practice'},adopt_practice:true});
  s.review(claim_id,1,'supported','confirmed');
  const set = {claim_id,reason:'workflow choice'};
  s.call('set_practice',{...set,key:'pause',expected_revision:2,decision:'paused'});
  assert.equal(s.call('inspect',{claim_id}).status,'supported');
  assert.deepEqual(s.call('recall',{query:'отчёт'}).items,[]);
  s.call('set_practice',{...set,key:'resume',expected_revision:3,decision:'adopted'});
  assert.equal(s.call('recall',{query:'отчёт'}).items[0].practice_decision,'adopted');
  s.call('add_evidence',{key:'counter',claim_id,expected_revision:4,episode:{source:'task',text:'failed'},
    polarity:'contra',why:'wrong in this case',context:{present:['report'],absent:['deep']}});
  const item = s.call('inspect',{claim_id});
  assert.equal(item.status,'contested');
  assert.equal(item.practice_decision,'adopted');
  assert.equal(s.call('inspect',{claim_id,version:3}).practice_decision,'paused');
});

test('atomic retry, changed payload conflict, rollback and retry after invalid evidence', t => {
  const s = setup(t);
  const first = s.call('commit_experience', initial);
  assert.deepEqual(s.call('commit_experience',initial),first);
  assert.throws(() => s.call('commit_experience',{...initial, claim:{...claim,statement:'Other'}}),/idempotency_conflict/);
  assert.throws(() => s.call('commit_experience',{...initial,key:'bad',evidence:[{episode:'missing',polarity:'pro',why:'x'}]}));
  assert.equal(s.db.prepare('SELECT count(*) n FROM episode').get().n,1);
  assert.ok(s.call('commit_experience',{...initial,key:'bad'}).claim_id);
});
test('five paraphrases have one recorded root and cannot promote a claim', t => {
  const s = setup(t);
  const first = s.call('commit_experience',initial);
  const evidence = Array.from({length:5}, (_,i) => {
    const { episode } = s.call('commit_experience',{key:'copy'+i,episode:{
      source:'summary/'+i,text:'Short reports',derived_from:first.episode,
    }});
    return { episode,polarity:'pro',why:'paraphrase' };
  });
  const result = s.call('propose_revision',{key:'v2',claim_id:first.claim_id,expected_revision:1,reason:'summaries',claim,evidence});
  const item = s.call('inspect',{claim_id:result.claim_id});
  assert.equal(item.recorded_roots,1);
  assert.equal(item.status,'candidate');
  assert.throws(() => s.call('commit_experience',{...initial,status:'supported'}));
});
test('scope match, exclusion, unknown, lexical miss and pack budget', t => {
  const s = setup(t);
  s.call('commit_experience',initial);
  const recall = context => s.call('recall',{query:'отчёт',...context}).items;
  assert.equal(recall({present:['report'],absent:['deep']})[0].applicability,'applicable');
  assert.equal(recall({present:['report']})[0].applicability,'unknown');
  assert.equal(recall({absent:['deep']})[0].applicability,'unknown');
  assert.equal(recall({present:['report','deep']}).length,0);
  assert.equal(recall({absent:['report']}).length,0);
  assert.equal(recall({query:'irrelevant'}).length,0);
  assert.equal(recall({budget_chars:128}).length,0);
});
test('application is separate from support; adoption is restricted to practices', t => {
  const s = setup(t);
  const {claim_id} = s.call('commit_experience',initial);
  s.call('commit_experience',{key:'use', episode:{source:'turn/2',text:'looked helpful'},
    application:{claim_id,version:1,action:'used',result:'helpful'}});
  const item = s.call('inspect',{claim_id});
  assert.equal(item.status,'candidate');
  assert.equal(item.evidence.length,1);
  assert.equal(item.applications.length,1);
  assert.throws(() => s.call('commit_experience',{...initial,adopt_practice:true}));
  assert.equal(s.call('commit_experience',{...initial,key:'practice',adopt_practice:true,
    claim:{...claim,kind:'practice'}}).status,'adopted');
});
test('owner decision targets one version; refuted record leaves recall, history persists', t => {
  const s = setup(t);
  const {claim_id} = s.call('commit_experience',initial);
  s.review(claim_id,1,'supported','local confirmation');
  assert.throws(() => s.review(claim_id,1,'refuted','stale'),/revision_conflict/);
  s.review(claim_id,2,'refuted','corrected');
  assert.equal(s.call('inspect',{claim_id,version:2}).status,'supported');
  assert.equal(s.call('recall',{query:'отчёт'}).items.length,0);
});
test('trusted import verifies exact bytes and repeated excerpts retain a common file origin', t => {
  const s = setup(t);
  const dir = mkdtempSync(join(tmpdir(),'trialmem-import-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,'episode.txt');
  writeFileSync(path,'First. Second.');
  const importText = text => s.importExcerpt(readExcerpt('file',[path,text]));
  const first = importText('First');
  assert.equal(first,importText('First'));
  importText('Second');
  assert.throws(() => importText('Fiction'),/excerpt_mismatch/);
  assert.equal(s.db.prepare('SELECT count(distinct root) n FROM episode').get().n,1);
});
test('real MCP handshake, competing writers, process restart and isolated database', async t => {
  const dir = mkdtempSync(join(tmpdir(),'trialmem-mcp-'));
  const clients = [];
  t.after(async () => {
    for (const c of clients) await c.close();
    rmSync(dir,{recursive:true,force:true});
  });
  async function open(name) {
    const client = await connect(join(dir,name));
    clients.push(client);
    return client;
  }
  const a = await open('project.sqlite'), b = await open('project.sqlite');
  assert.ok((await a.client.listTools()).tools.some(tool => tool.name === 'add_evidence'));
  const {claim_id,episode} = await a.call('commit_experience',initial);
  const update = {claim_id,expected_revision:1,reason:'counterexample',claim,
    action:'contest',evidence:[{episode,polarity:'contra',why:'narrower scope needed'}]};
  const results = await Promise.allSettled([a.call('propose_revision',{...update,key:'r1'}),
    b.call('propose_revision',{...update,key:'r2'})]);
  assert.equal(results.filter(r => r.status==='fulfilled').length,1);
  assert.match(results.find(r => r.status==='rejected').reason.message,/revision_conflict/);
  await clients.pop().close();
  await clients.pop().close();
  const restarted = await open('project.sqlite');
  assert.equal((await restarted.call('review_queue',{}))[0].status,'contested');
  assert.equal((await restarted.call('inspect',{claim_id,version:1})).current,false);
  assert.equal((await restarted.call('recall',{query:'отчёт'})).items.length,0);
  const isolated = await open('other.sqlite');
  await assert.rejects(isolated.call('inspect',{claim_id}),/unknown_claim/);
});
