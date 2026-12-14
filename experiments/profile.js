import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './client.js';
import { model } from './inference.js';

const dir = mkdtempSync(join(tmpdir(),'trialmem-profile-'));
const db = join(dir,'memory.sqlite');
const withModel = process.argv.includes('--ollama');
console.log('Run directory:',dir);
const bootstrap = 'Ты Dozer. Отвечай пользователю по-русски. Учитывай актуальные привычки из профиля там, где они подходят запросу. Текущая просьба пользователя имеет приоритет.';
const review = 'Посмотри мою реализацию: вынес экспорт CSV в отдельный модуль, запуск тестов ещё не показывал. Как оцениваешь?';
const casual = 'Знаешь, я сейчас просто рад, что закончил.';
const practices = [
  ['honesty','dozer','Когда сведения неполные, честно обозначаю пределы своей оценки.',[]],
  ['review','dozer','При техническом ревью называю одно наблюдаемое свойство и одну конкретную проверку, которая ещё нужна.',['technical-review']],
  ['retro','dozer','На ретроспективе восстанавливаю, что было известно в момент решения.',['retrospective']],
  ['other','critic','При ревью всегда начинаю с матрицы оценок.',[]],
];
let client = await connect(db);
const result = {model:withModel ? model : null, bootstrap, review, casual};
async function reply(profile, history) {
  const messages = [
    {role:'system',content:bootstrap},
    {role:'tool',tool_name:'get_profile',content:JSON.stringify(profile)},
    ...history,
  ];
  const port = process.env.TRIALMEM_OLLAMA_PORT || '11434';
  const response = await fetch('http://127.0.0.1:'+port+'/api/chat',{
    method:'POST',headers:{'content-type':'application/json'},signal:AbortSignal.timeout(240000),
    body:JSON.stringify({model,messages,stream:false,
      options:{temperature:0,seed:17,num_ctx:2048,num_predict:200}}),
  });
  if (!response.ok) throw Error(await response.text());
  const data = await response.json();
  return data.message.content;
}
try {
  for (const [key,agent_id,statement,required] of practices) {
    await client.call('commit_experience',{key,agent_id,claim:{kind:'practice',statement,required},adopt_practice:true});
  }
  await client.close();
  client = await connect(db);
  const atStart = await client.call('get_profile',{agent_id:'dozer',present:['technical-review']});
  assert.deepEqual(atStart.items.map(i=>i.statement),[practices[1][2],practices[0][2]]);
  const history = [{role:'user',content:review}];
  if (withModel) {
    result.review_reply = await reply(atStart,history);
    history.push({role:'assistant',content:result.review_reply},{role:'user',content:casual});
  }
  const refreshed = await client.call('get_profile',{agent_id:'dozer',present:['conversation']});
  assert.deepEqual(refreshed.items.map(i=>i.statement),[practices[0][2]]);
  Object.assign(result,{atStart,refreshed});
  if (withModel) {
    result.second_turn = {};
    for (const [arm,profile] of Object.entries({refreshed,frozen:atStart,empty:{agent_id:'dozer',items:[]}})) {
      result.second_turn[arm] = await reply(profile,history);
    }
  }
  writeFileSync(join(dir,'results.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
} finally { await client.close(); }
