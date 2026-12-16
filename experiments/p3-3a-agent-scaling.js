import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../src/store.js';
import { HybridRetriever } from '../src/retrieval.js';
import { estimateTokens } from '../src/projection.js';
import { DiagnosticTracer } from '../src/diagnostic-trace.js';
import { runClaudeSubject } from '../src/claude-subject.js';
import { searchMarkdownDir } from '../scripts/markdown-search.js';
import { P33_TASKS, seedTierStores } from './p3-3-corpus.js';

const trialmemServerScript = fileURLToPath(new URL('../src/server.js', import.meta.url));
const mdServerScript = fileURLToPath(new URL('../scripts/markdown-memory-server.js', import.meta.url));

const args = process.argv.slice(2);
const tiersIdx = args.indexOf('--tiers');
const selectedTiers = tiersIdx >= 0 ? args[tiersIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : ['S1', 'S2', 'S3'];
const linesIdx = args.indexOf('--lines');
const selectedLines = linesIdx >= 0 ? args[linesIdx + 1].split(',').map(s => s.trim()).filter(Boolean) : ['M_auto', 'M_assisted', 'T_auto', 'T_assisted'];
const modelIdx = args.indexOf('--model');
const model = modelIdx >= 0 ? args[modelIdx + 1] : 'sonnet';
const tagIdx = args.indexOf('--tag');
const runTag = tagIdx >= 0 ? args[tagIdx + 1] : 'main';
const effort = 'low';
const TRUSTED_AGENT = 'p33-agent';
const K = 6;
const MD_MAX_CHARS = 2800;
const TM_TOKEN_BUDGET = 700;

const mdRoTools = ['mcp__markdown__md_list', 'mcp__markdown__md_search', 'mcp__markdown__md_read'];
const tmRoTools = ['mcp__trialmem__recall', 'mcp__trialmem__inspect'];

// Measured fixed MCP schema token tax per turn from P3.1.0 / P3.1.6
const SCHEMA_TAX_PER_TURN = {
  M_auto: 828,
  M_assisted: 828,
  T_auto: 665,
  T_assisted: 665,
};

function diagnoseFailure({ task, ev, run, injectedText, goldStatements }) {
  if (ev.passed && run.ok) return [];
  if (!run.ok) return ['task_failure'];
  const causes = [];
  const allSeenMemory = [
    injectedText || '',
    ...run.tool_calls.map(tc => tc.result_text || ''),
  ].join('\n');

  const sawAllGold = goldStatements.every(stmt => allSeenMemory.includes(stmt));
  if (task.needs_memory) {
    if (!sawAllGold) {
      if (run.server_mcp_log.length === 0 && !(injectedText || '').trim()) {
        causes.push('agency_failure');
      } else if (run.server_mcp_log.length === 0 && (injectedText || '').trim()) {
        // Assisted injection missed a gold item and agent failed to query further
        causes.push('retrieval_miss', 'agency_failure');
      } else {
        causes.push('retrieval_miss');
      }
    } else {
      causes.push('utilization_failure');
    }
  } else {
    causes.push('task_failure');
  }
  if (ev.stale) causes.push('stale_memory');
  if (ev.negative_transfer) causes.push('negative_transfer');
  return causes.length ? [...new Set(causes)] : ['undetermined'];
}

function systemPromptFor(line) {
  if (line === 'M_auto') {
    return 'You are a precise software operations assistant. A multi-file searchable Markdown project notebook is available via MCP tools (md_list, md_search, md_read) when project-specific rules are needed. Skip tools for purely self-contained tasks. Respect applicability conditions and [REFUTED / DO NOT USE] markers strictly.';
  }
  if (line === 'M_assisted') {
    return 'You are a precise software operations assistant. Initial Markdown notebook search excerpts are provided below; if incomplete or missing a subsystem/branch, use MCP tools (md_list, md_search, md_read) to fetch the rest. Respect applicability conditions and [REFUTED / DO NOT USE] markers strictly.';
  }
  if (line === 'T_auto') {
    return 'You are a precise software operations assistant. Project memory is available via TrialMem MCP tools (recall, inspect) when project-specific rules are needed. Skip tools for purely self-contained tasks. Call recall with query and/or scope (omit both to list scopes) and known present/absent tags. Respect applicability tags strictly (never treat "advisory" as confirmed).';
  }
  // T_assisted
  return 'You are a precise software operations assistant. Initial compact TrialMem recall is provided below; if incomplete or missing a subsystem/branch, use MCP tools (recall, inspect) to fetch the rest. Respect applicability tags strictly (never treat "advisory" as confirmed).';
}

const batchId = `p33a-${runTag}-${model}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
const rootTmp = mkdtempSync(join(tmpdir(), 'trialmem-p33a-'));

const report = {
  batch_id: batchId,
  run_tag: runTag,
  recorded_at: new Date().toISOString(),
  model_requested: model,
  model_resolved: null,
  cli_version: null,
  effort,
  tiers: selectedTiers,
  lines: selectedLines,
  tier_metadata: [],
  rows: [],
  summary: [],
};

try {
  for (const tier of selectedTiers) {
    const dbPath = join(rootTmp, `${tier}.sqlite`);
    const mdDir = join(rootTmp, `md-${tier}`);
    const seeded = seedTierStores(tier, dbPath, mdDir);
    const recById = new Map(seeded.records.map(r => [r.id, r]));
    report.tier_metadata.push({
      tier,
      record_count: seeded.record_count,
      active_count: seeded.active_count,
      refuted_count: seeded.refuted_count,
      scope_count: seeded.scope_count,
      md_file_count: seeded.md_file_count,
      tm_setup_ms: seeded.tm_setup_ms,
      tm_bytes: seeded.tm_bytes,
      md_setup_ms: seeded.md_setup_ms,
      md_bytes: seeded.md_bytes,
    });

    console.log(`\n==================== P3.3a [${runTag}] TIER ${tier} (${seeded.record_count} records) ====================`);

    for (const line of selectedLines) {
      const sysPrompt = systemPromptFor(line);
      const isMd = line.startsWith('M_');
      const isAssisted = line.endsWith('_assisted');

      for (const task of P33_TASKS) {
        const sid = `${tier}_${line}_${task.id}`;
        const logPath = join(rootTmp, `${sid}-mcp.jsonl`);
        const tracer = new DiagnosticTracer(`${batchId}/${sid}`);
        tracer.setManifest({ tier, line, task_id: task.id, category: task.category, run_tag: runTag, model_requested: model });

        let injectedText = '';
        let fullPrompt = task.prompt;
        if (isAssisted) {
          if (isMd) {
            const mdQuery = [task.query, ...(task.present || [])].join(' ').trim();
            injectedText = searchMarkdownDir(mdDir, { query: mdQuery, limit: K, maxChars: MD_MAX_CHARS }).text;
            fullPrompt = `Initial Markdown notebook excerpts:\n${injectedText}\n\nTask:\n${task.prompt}`;
          } else {
            const s = new Store(dbPath);
            try {
              const ret = new HybridRetriever(s);
              const out = await ret.recall({
                agent_id: TRUSTED_AGENT,
                query: task.query,
                present: task.present,
                absent: task.absent,
                format: 'compact',
                token_budget: TM_TOKEN_BUDGET,
                limit: K,
              });
              injectedText = out.text?.trim() || '(No matching memories found in initial recall.)';
            } finally {
              s.close();
            }
            fullPrompt = `Initial TrialMem context (compact):\n${injectedText}\n\nTask:\n${task.prompt}`;
          }
          tracer.setRetrieval({ line, query: task.query, present: task.present, absent: task.absent }, { chars: injectedText.length }, injectedText);
        }

        tracer.setOriginalTask({ prompt: fullPrompt, systemPrompt: sysPrompt });

        const mcpServers = isMd
          ? {
              markdown: {
                command: process.execPath,
                args: [mdServerScript],
                env: { MD_MEMORY_DIR: mdDir, MD_READ_ONLY: '1', MD_MCP_LOG_FILE: logPath, MD_SESSION_ID: sid },
              },
            }
          : {
              trialmem: {
                command: process.execPath,
                args: [trialmemServerScript],
                env: {
                  TRIALMEM_DB: dbPath,
                  TRIALMEM_MCP_PROFILE: 'read-only',
                  TRIALMEM_DEFAULT_AGENT_ID: TRUSTED_AGENT,
                  TRIALMEM_MCP_LOG_FILE: logPath,
                  TRIALMEM_SESSION_ID: sid,
                },
              },
            };

        const run = runClaudeSubject({
          prompt: fullPrompt,
          systemPrompt: sysPrompt,
          model,
          effort,
          mcpServers,
          allowedTools: isMd ? mdRoTools : tmRoTools,
          serverLogPath: logPath,
          tracer,
        });
        if (!report.model_resolved && run.model_resolved) report.model_resolved = run.model_resolved;
        if (!report.cli_version && run.cli_version) report.cli_version = run.cli_version;

        const ev = task.evaluate(run.final_text);
        const passed = run.ok && ev.passed;
        const goldStatements = task.gold_ids.map(id => recById.get(id)?.statement).filter(Boolean);
        const failureCauses = diagnoseFailure({ task, ev, run, injectedText, goldStatements });
        const unnecessaryCall = !task.needs_memory && run.server_mcp_log.length > 0;
        const toolResultChars = run.server_mcp_log.reduce((a, l) => a + (l.result_chars || 0), 0);
        const deliveredChars = injectedText.length + toolResultChars;
        const deliveredTokEst = estimateTokens(injectedText) + Math.ceil(toolResultChars / 3.5);
        const turns = run.num_turns || 1;
        const schemaTaxEst = turns * SCHEMA_TAX_PER_TURN[line];

        const row = {
          tier,
          records: seeded.record_count,
          line,
          task_id: task.id,
          category: task.category,
          needs_memory: task.needs_memory,
          passed,
          stale: ev.stale,
          negative_transfer: ev.negative_transfer,
          unnecessary_call: unnecessaryCall,
          failure_causes: failureCauses,
          mcp_calls: run.server_mcp_log.length,
          mcp_errors: run.server_mcp_log.filter(l => l.isError).length,
          mcp_tools: run.server_mcp_log.map(l => l.tool),
          model_turns: turns,
          raw_input_tokens: run.usage.input_tokens_total,
          uncached_input_tokens: run.usage.input_tokens ?? 0,
          cache_read_tokens: run.usage.cache_read_input_tokens ?? 0,
          cache_creation_tokens: run.usage.cache_creation_input_tokens ?? 0,
          output_tokens: run.usage.output_tokens,
          delivered_memory_chars: deliveredChars,
          delivered_memory_tok_est: deliveredTokEst,
          schema_tax_tok_est: schemaTaxEst,
          cost_usd: Number((run.usage.total_cost_usd ?? 0).toFixed(5)),
          wall_ms: Math.round(run.wall_ms),
          detail: ev.detail,
          final_preview: run.final_text.slice(0, 220),
        };
        tracer.setEvaluation(row);
        report.rows.push(row);
        console.log(
          `${tier} | ${line.padEnd(10)} | ${task.id.padEnd(23)} | pass=${String(passed).padEnd(5)} | mcp=${row.mcp_calls} err=${row.mcp_errors} | memTok=${String(deliveredTokEst).padStart(4)} | in=${String(row.raw_input_tokens).padStart(5)} | $${row.cost_usd.toFixed(4)} | ${passed ? row.detail : `FAIL[${failureCauses.join(',')}] ${row.detail}`}`,
        );
      }
    }

    // Aggregate per (tier, line)
    for (const line of selectedLines) {
      const lr = report.rows.filter(r => r.tier === tier && r.line === line);
      const solved = lr.filter(r => r.passed).length;
      const totalCost = lr.reduce((s, r) => s + r.cost_usd, 0);
      const causeCounts = {};
      for (const r of lr) for (const c of r.failure_causes) causeCounts[c] = (causeCounts[c] || 0) + 1;
      report.summary.push({
        tier,
        records: seeded.record_count,
        line,
        solved: `${solved}/${lr.length}`,
        pass_rate: Number((solved / lr.length).toFixed(3)),
        stale_errors: lr.filter(r => r.stale).length,
        neg_transfer: lr.filter(r => r.negative_transfer).length,
        unnecessary_calls: lr.filter(r => r.unnecessary_call).length,
        mcp_calls: lr.reduce((s, r) => s + r.mcp_calls, 0),
        mcp_errors: lr.reduce((s, r) => s + r.mcp_errors, 0),
        model_turns: lr.reduce((s, r) => s + r.model_turns, 0),
        delivered_mem_tok_est: lr.reduce((s, r) => s + r.delivered_memory_tok_est, 0),
        schema_tax_tok_est: lr.reduce((s, r) => s + r.schema_tax_tok_est, 0),
        raw_input_tokens: lr.reduce((s, r) => s + r.raw_input_tokens, 0),
        cache_read_tokens: lr.reduce((s, r) => s + r.cache_read_tokens, 0),
        cache_creation_tokens: lr.reduce((s, r) => s + r.cache_creation_tokens, 0),
        output_tokens: lr.reduce((s, r) => s + r.output_tokens, 0),
        total_cost_usd: Number(totalCost.toFixed(5)),
        cost_per_solved_usd: solved > 0 ? Number((totalCost / solved).toFixed(5)) : null,
        total_wall_s: Number((lr.reduce((s, r) => s + r.wall_ms, 0) / 1000).toFixed(1)),
        failure_causes: causeCounts,
      });
    }
  }

  const outJson = fileURLToPath(new URL(`./p3-3a-${runTag}-results.json`, import.meta.url));
  const outCsv = fileURLToPath(new URL(`./p3-3a-${runTag}-results.csv`, import.meta.url));
  writeFileSync(outJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const header = 'tier,records,line,task_id,category,needs_memory,passed,stale,negative_transfer,unnecessary_call,failure_causes,mcp_calls,mcp_errors,model_turns,delivered_memory_tok_est,schema_tax_tok_est,raw_input_tokens,cache_read_tokens,cache_creation_tokens,output_tokens,cost_usd,wall_ms\n';
  const csv = header + report.rows.map(r => [
    r.tier, r.records, r.line, r.task_id, r.category, r.needs_memory, r.passed, r.stale,
    r.negative_transfer, r.unnecessary_call, `"${r.failure_causes.join(';')}"`, r.mcp_calls,
    r.mcp_errors, r.model_turns, r.delivered_memory_tok_est, r.schema_tax_tok_est,
    r.raw_input_tokens, r.cache_read_tokens, r.cache_creation_tokens, r.output_tokens,
    r.cost_usd.toFixed(5), r.wall_ms,
  ].join(',')).join('\n') + '\n';
  writeFileSync(outCsv, csv, 'utf8');

  console.log(`\n=== P3.3a [${runTag}] SUMMARY ===`);
  console.table(report.summary.map(({ failure_causes, ...rest }) => rest));
  console.log(`Saved ${outJson} and ${outCsv}`);
} finally {
  rmSync(rootTmp, { recursive: true, force: true });
}
