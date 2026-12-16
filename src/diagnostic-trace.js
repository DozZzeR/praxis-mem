import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultTracesDir = fileURLToPath(new URL('../experiments/traces', import.meta.url));

export function sha256Short(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 16);
}

// Reproducible boundary trace writer (P1.6.1 §5)
// Writes structured artifacts under experiments/traces/<run_id>/ (gitignored).
export class DiagnosticTracer {
  constructor(runId, baseDir = defaultTracesDir) {
    this.runId = runId;
    this.dir = join(baseDir, runId);
    mkdirSync(this.dir, { recursive: true });
    this.requests = [];
    this.responses = [];
    this.toolCalls = [];
    this.tokenUsage = [];
  }

  writeJson(filename, data) {
    writeFileSync(join(this.dir, filename), JSON.stringify(data, null, 2), 'utf8');
  }

  writeText(filename, text) {
    writeFileSync(join(this.dir, filename), String(text ?? ''), 'utf8');
  }

  setManifest(manifest) {
    this.writeJson('manifest.json', { run_id: this.runId, created_at: new Date().toISOString(), ...manifest });
  }

  setOriginalTask(taskObj) {
    this.writeJson('original_task.json', taskObj);
  }

  setRetrieval(requestObj, responseObj, projectedText) {
    this.writeJson('retrieval_request.json', requestObj);
    this.writeJson('retrieval_response.json', responseObj);
    this.writeText('projected_memory.txt', projectedText ?? '');
  }

  setToolDefinitions(tools) {
    this.writeJson('tool_definitions.json', tools ?? []);
  }

  recordModelTurn(turnIndex, requestPayload, responsePayload, usageObj) {
    const rawContent = responsePayload?.message?.content ?? responsePayload?.response ?? '';
    this.requests.push({ turn: turnIndex, timestamp: new Date().toISOString(), payload: requestPayload });
    this.responses.push({
      turn: turnIndex,
      timestamp: new Date().toISOString(),
      raw_hash: sha256Short(JSON.stringify(responsePayload)),
      content_hash: sha256Short(rawContent),
      payload: responsePayload,
    });
    this.tokenUsage.push({ turn: turnIndex, ...usageObj });
    this.writeJson('model_request.json', this.requests);
    this.writeJson('model_response.json', this.responses);
    this.writeJson('token_usage.json', {
      turns: this.tokenUsage,
      totals: {
        prompt_tokens_actual: this.tokenUsage.reduce((s, t) => s + (t.prompt_tokens_actual ?? 0), 0),
        output_tokens_actual: this.tokenUsage.reduce((s, t) => s + (t.output_tokens_actual ?? 0), 0),
        prompt_tokens_est: this.tokenUsage.reduce((s, t) => s + (t.prompt_tokens_est ?? 0), 0),
      },
    });
  }

  recordToolCall(entry) {
    const record = { timestamp: new Date().toISOString(), ...entry };
    this.toolCalls.push(record);
    appendFileSync(join(this.dir, 'tool_calls.jsonl'), JSON.stringify(record) + '\n', 'utf8');
  }

  setExtractedPatch(diffText) {
    this.writeText('extracted_patch.diff', diffText ?? '');
  }

  setEvaluation(evalObj) {
    this.writeJson('evaluation.json', evalObj);
  }
}
