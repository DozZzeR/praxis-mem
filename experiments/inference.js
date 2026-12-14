export const model = 'qwen2.5-coder:7b-instruct';
export async function generate(prompt, format = 'json', maxTokens = 40) {
  const endpoint = 'http://127.0.0.1:' + (process.env.TRIALMEM_OLLAMA_PORT || '11434');
  const response = await fetch(endpoint+'/api/generate',{method:'POST',
    signal:AbortSignal.timeout(240000),headers:{'content-type':'application/json'},
    body:JSON.stringify({model,prompt,stream:false,format,
      options:{temperature:0,seed:17,num_predict:maxTokens,num_ctx:2048}})});
  if (!response.ok) throw Error('Ollama '+response.status+' '+await response.text());
  return response.json();
}
