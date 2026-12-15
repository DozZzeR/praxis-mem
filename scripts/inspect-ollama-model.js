import { model } from '../experiments/inference.js';

const base = `http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}`;
const tags = await (await fetch(`${base}/api/tags`)).json();
const tagEntry = (tags.models || []).find(m => m.name === model) || null;
const show = await (await fetch(`${base}/api/show`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ model }),
})).json();

console.log(JSON.stringify({
  model,
  digest: tagEntry?.digest ?? null,
  size_bytes: tagEntry?.size ?? null,
  details: show.details ?? null,
  capabilities: show.capabilities ?? null,
  parameters: show.parameters ?? null,
  template: show.template ?? null,
  context_length: show.model_info?.['qwen2.context_length'] ?? show.model_info?.['general.context_length'] ?? null,
}, null, 2));
