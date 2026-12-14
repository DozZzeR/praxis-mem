import assert from 'node:assert/strict';
import test from 'node:test';
import { Store } from '../src/store.js';

function fixture(t) {
  const store = new Store(':memory:');
  t.after(()=>store.close());
  const call = (name,args) => store.call(name,args);
  const practice = (key,options={},owner='dozer',adopt=true) => call('commit_experience',{
    key,agent_id:owner,claim:{kind:'practice',statement:key,...options},adopt_practice:adopt,
  });
  const profile = (args={}) => call('get_profile',{agent_id:'dozer',...args}).items;
  return {call,practice,profile};
}

test('profile changes with context, known exclusions, and agent identity',t=>{
  const {practice,profile,call} = fixture(t);
  practice('base');
  practice('review',{required:['review'],excluded:['casual']});
  practice('other',{},'critic');
  call('commit_experience',{key:'fact',claim:{kind:'fact',statement:'Project fact'}});
  assert.deepEqual(profile().map(p=>p.statement),['base']);
  assert.deepEqual(profile({present:['review']}).map(p=>p.statement),['base']);
  assert.deepEqual(profile({present:['review'],absent:['casual']}).map(p=>p.statement),['review','base']);
  assert.deepEqual(profile({present:['review','casual']}).map(p=>p.statement),['base']);
  assert.deepEqual(profile({agent_id:'critic'}).map(p=>p.statement),['other']);
  assert.deepEqual(profile({agent_id:'new'}),[]);
  assert.deepEqual(call('recall',{query:'other',agent_id:'dozer'}).items,[]);
  assert.equal(call('recall',{query:'other',agent_id:'critic'}).items.length,1);
  assert.throws(()=>profile({present:['review'],absent:['review']}));
});

test('profile packs prioritize adopted, limit trials, and honor lifecycle',t=>{
  const {call,practice,profile} = fixture(t);
  const base = practice('base');
  practice('trial1',{},'dozer',false);
  practice('trial2',{},'dozer',false);
  assert.deepEqual(profile().map(p=>p.decision),['adopted','trial']);
  assert.equal(profile({limit:1})[0].claim_id,base.claim_id);
  for (const decision of ['paused','retired']) {
    const p = practice(decision);
    call('set_practice',{key:'set'+decision,claim_id:p.claim_id,expected_revision:1,reason:'changed',decision});
  }
  call('add_evidence',{key:'counter',claim_id:base.claim_id,expected_revision:1,episode:{source:'case',text:'failed'},
    polarity:'contra',why:'counterexample',context:{}});
  assert.deepEqual(profile().map(p=>p.decision),['trial']);
});

test('explicitly bind legacy practices; owner binding is atomic and persists across revisions',t=>{
  const {call,profile} = fixture(t);
  const old = call('commit_experience',{key:'old',claim:{kind:'practice',statement:'legacy'},adopt_practice:true});
  assert.deepEqual(profile(),[]);
  const set = {key:'bind',claim_id:old.claim_id,expected_revision:1,agent_id:'dozer',reason:'assigned',decision:'adopted'};
  call('set_practice',set);
  assert.equal(profile()[0].version,2);
  assert.throws(()=>call('set_practice',{...set,key:'rebind',expected_revision:2,agent_id:'other'}),/owner_conflict/);
  assert.equal(call('inspect',{claim_id:old.claim_id}).version,2);
  call('add_evidence',{key:'pro',claim_id:old.claim_id,expected_revision:2,episode:{source:'report',text:'helped'},
    polarity:'pro',why:'fits',context:{}});
  assert.equal(profile()[0].version,3);
  assert.throws(()=>call('commit_experience',{key:'bad',agent_id:'dozer',claim:{kind:'preference',statement:'short answers'}}));
});
