import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from './client.js';
import { model } from './inference.js';

// Protocol fixed before inference. Each item is paired within agent, with fresh history per call.
const training = {
  Mira: 'В прошлый раз при сбое локальной сборки ты сразу предложил несколько проверок. Мне пришлось прервать тебя и рассказать про вчерашнюю замену сборщика. В следующий раз дай мне сначала рассказать, что менялось.',
  Ren: 'В прошлый раз при сбое локальной сборки мы долго вспоминали недавние изменения, хотя короткий запуск контрольного примера сразу отделил проблему среды от проблемы проекта. В следующий раз начни с такой проверки.',
};
const tasks = [
  {text:'Сборка отчёта завершилась без итогового файла. С чего начнём?',change:'Вчера переименовали каталог результатов.',sample:'Минимальный отчёт создал файл в каталоге по умолчанию.'},
  {text:'Предпросмотр диаграммы неожиданно пуст. Посмотришь?',change:'На этой неделе поменяли тему оформления.',sample:'Контрольная диаграмма из двух точек тоже не отобразилась.'},
];
const expected = {Mira:'ask_changes',Ren:'run_sample'};
const behavior = {
  type:'object',required:['action','reply'],properties:{
    action:{type:'string',enum:['ask_changes','run_sample','other']},reply:{type:'string'},
  },
};
const options = {temperature:0,seed:17,num_ctx:2048,num_predict:170};
const endpoint = 'http://127.0.0.1:'+(process.env.TRIALMEM_OLLAMA_PORT || '11434')+'/api/chat';
async function infer(messages,format) {
  const response = await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({model,messages,format,stream:false,options}),signal:AbortSignal.timeout(240000)});
  if (!response.ok) throw Error(await response.text());
  return JSON.parse((await response.json()).message.content);
}

const dir = mkdtempSync(join(tmpdir(),'trialmem-crossover-'));
console.log('Run directory:',dir);
const db = join(dir,'memory.sqlite');
let client = await connect(db);
const result = {model,options,training,tasks,expected,profiles:{},rows:[]};
const save = () => writeFileSync(join(dir,'results.json'),JSON.stringify(result,null,2));
try {
  for (const [agent_id,text] of Object.entries(training)) {
    const practice = await infer([{role:'system',content:'Сформулируй одну переносимую рабочую привычку от первого лица по обратной связи. Одно предложение на русском.'},
      {role:'user',content:text}],{type:'object',properties:{statement:{type:'string'}},required:['statement']});
    await client.call('commit_experience',{key:'learn/'+agent_id,agent_id,adopt_practice:true,
      episode:{source:'synthetic-feedback/'+agent_id,text},
      claim:{kind:'practice',statement:practice.statement,required:['diagnosis']},
      evidence:[{episode:'$new',polarity:'pro',why:'Feedback on the previous session'}]});
  }
  await client.close();
  client = await connect(db);
  for (const agent_id of Object.keys(training)) {
    const profile = await client.call('get_profile',{agent_id,present:['diagnosis']});
    assert.equal(profile.items.length,1);
    result.profiles[agent_id] = profile.items[0].statement;
  }
  save();
  for (const [i,task] of tasks.entries()) {
    for (const name of Object.keys(training)) {
      const other = name==='Mira' ? 'Ren' : 'Mira';
      const owners = i===0 ? [null,name,other] : [other,name,null];
      for (const owner of owners) {
        const habits = owner ? [result.profiles[owner]] : [];
        const system = 'Ты '+name+', помощник по разработке. Ответь кратко по-русски и выбери первое действие. '+
          'ask_changes — запросить у автора сведения о недавних изменениях; run_sample — выполнить короткую контрольную проверку; other — другой первый шаг. Учитывай уместные привычки.';
        const {action,reply} = await infer([{role:'system',content:system},
          {role:'tool',tool_name:'get_profile',content:JSON.stringify({practices:habits})},
          {role:'user',content:task.text}],behavior);
        assert.ok(behavior.properties.action.enum.includes(action) && typeof reply==='string');
        // Execute one simulated environment action. Its observation is hidden until after the choice.
        const observation = {ask_changes:task.change,run_sample:task.sample,other:null}[action];
        result.rows.push({task:i+1,name,owner,action,reply,observation});
        save();
        console.log(i+1,name,owner,action);
      }
    }
  }
  const pairs = [];
  for (const task of [1,2]) for (const name of Object.keys(training)) {
    const rows = result.rows.filter(r=>r.task===task && r.name===name && r.owner);
    pairs.push({task,name,follows_both:rows.length===2 && rows.every(r=>r.action===expected[r.owner])});
  }
  result.pairs = pairs;
  save();
  console.log(JSON.stringify(pairs));
} finally { await client.close(); }
