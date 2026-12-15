import { performance } from 'node:perf_hooks';
import { estimateTokens } from './projection.js';

function tryParseBareJsonToolCalls(content, allowedToolNames) {
  if (!content || !allowedToolNames.size) return [];
  const trimmed = String(content).trim().replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return [];
  try {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const out = [];
    for (const item of list) {
      if (item && typeof item === 'object' && typeof item.name === 'string' && allowedToolNames.has(item.name) && item.arguments && typeof item.arguments === 'object') {
        out.push({ function: { name: item.name, arguments: item.arguments }, _parsed_from_content: true });
      }
    }
    return out;
  } catch {
    return [];
  }
}

// Minimal diagnostic Ollama /api/chat tool-loop adapter (P1.6.2)
// Never injects hidden fallback memory when a model declines to call tools.
export async function runOllamaToolLoop({
  model,
  messages,
  tools = [],
  executeTool,
  parseBareJsonToolCalls = false,
  options = { temperature: 0, seed: 17, num_ctx: 8192, num_predict: 512 },
  maxTurns = 4,
  ollamaUrl = `http://127.0.0.1:${process.env.TRIALMEM_OLLAMA_PORT || '11434'}`,
  tracer = null,
}) {
  const allowedToolNames = new Set(tools.map(t => t?.function?.name).filter(Boolean));
  const history = messages.map(m => ({ ...m }));
  const executedCalls = [];
  let finalMessage = null;
  let totalPromptActual = 0;
  let totalOutputActual = 0;
  let error = null;

  tracer?.setToolDefinitions(tools);

  for (let turn = 1; turn <= maxTurns; turn++) {
    const requestPayload = {
      model,
      messages: history,
      stream: false,
      options,
      ...(tools.length ? { tools } : {}),
    };
    const promptEst = estimateTokens(JSON.stringify({ messages: history, tools }));
    const t0 = performance.now();
    let responsePayload;
    try {
      const resp = await fetch(`${ollamaUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(180000),
        body: JSON.stringify(requestPayload),
      });
      if (!resp.ok) throw Error(`ollama_http_${resp.status}:${(await resp.text()).slice(0, 200)}`);
      responsePayload = await resp.json();
    } catch (err) {
      error = String(err.message || err);
      tracer?.recordModelTurn(turn, requestPayload, { error }, {
        prompt_tokens_actual: null,
        output_tokens_actual: null,
        prompt_tokens_est: promptEst,
        latency_ms: Number((performance.now() - t0).toFixed(1)),
      });
      break;
    }

    const latencyMs = Number((performance.now() - t0).toFixed(1));
    const promptActual = responsePayload.prompt_eval_count ?? null;
    const outputActual = responsePayload.eval_count ?? null;
    if (typeof promptActual === 'number') totalPromptActual += promptActual;
    if (typeof outputActual === 'number') totalOutputActual += outputActual;

    tracer?.recordModelTurn(turn, requestPayload, responsePayload, {
      prompt_tokens_actual: promptActual,
      output_tokens_actual: outputActual,
      prompt_tokens_est: promptEst,
      done_reason: responsePayload.done_reason ?? null,
      latency_ms: latencyMs,
    });

    const msg = responsePayload.message || { role: 'assistant', content: '' };
    const nativeToolCalls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
    const fallbackToolCalls = (!nativeToolCalls.length && parseBareJsonToolCalls)
      ? tryParseBareJsonToolCalls(msg.content, allowedToolNames)
      : [];
    const toolCalls = nativeToolCalls.length ? nativeToolCalls : fallbackToolCalls;
    const toolCallSource = nativeToolCalls.length ? 'native' : (fallbackToolCalls.length ? 'bare_json_content' : 'none');

    // Note: Qwen's Ollama template drops .ToolCalls if .Content is non-empty when replaying history!
    if (toolCalls.length > 0) {
      history.push({ role: 'assistant', content: '', tool_calls: toolCalls.map(tc => ({ function: tc.function })) });
    } else {
      history.push({ role: 'assistant', content: msg.content || '' });
      finalMessage = msg;
      break;
    }

    if (!executeTool) {
      error = 'tool_calls_received_without_executor';
      finalMessage = msg;
      break;
    }

    for (const tc of toolCalls) {
      const name = tc?.function?.name ?? 'unknown';
      const rawArgs = tc?.function?.arguments ?? {};
      let parsedArgs = rawArgs;
      let parseError = null;
      if (typeof rawArgs === 'string') {
        try { parsedArgs = JSON.parse(rawArgs); } catch (e) { parseError = e.message; }
      }
      const tTool0 = performance.now();
      let toolResultText = '';
      let toolOk = false;
      let toolError = null;
      if (parseError) {
        toolError = `invalid_json_arguments:${parseError}`;
        toolResultText = JSON.stringify({ error: toolError });
      } else {
        try {
          const res = await executeTool(name, parsedArgs);
          toolOk = !res?.isError;
          toolResultText = typeof res === 'string' ? res : (res?.text ?? JSON.stringify(res));
          if (res?.isError) toolError = toolResultText;
        } catch (err) {
          toolError = String(err.message || err);
          toolResultText = JSON.stringify({ error: toolError });
        }
      }
      const toolMs = Number((performance.now() - tTool0).toFixed(2));
      const callRecord = {
        turn,
        source: toolCallSource,
        name,
        arguments: parsedArgs,
        ok: toolOk,
        error: toolError,
        result_text: toolResultText,
        latency_ms: toolMs,
      };
      executedCalls.push(callRecord);
      tracer?.recordToolCall(callRecord);
      history.push({ role: 'tool', tool_name: name, content: toolResultText });
    }
  }

  return {
    final_content: finalMessage?.content ?? '',
    turns: tracer ? tracer.requests.length : history.filter(m => m.role === 'assistant').length,
    tool_calls: executedCalls,
    total_prompt_tokens_actual: totalPromptActual,
    total_output_tokens_actual: totalOutputActual,
    error,
    history,
  };
}
