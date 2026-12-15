import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';

export function runCodex(model,prompt,format) {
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
  return {response:message.text,prompt_eval_count:usage.input_tokens,eval_count:usage.output_tokens,
    done_reason:'turn.completed',modelUsage:usage};
}
